import type { Server as HttpServer } from 'node:http';
import { Server, type Socket } from 'socket.io';
import { CLIENT_EVENTS, SERVER_EVENTS } from '@pokemon-draft/shared';
import type { AckResult } from '@pokemon-draft/shared';
import { z } from 'zod';
import { resolveSession, SESSION_COOKIE_NAME } from '../lib/session.js';
import { createPrismaClient, getPrisma } from '../lib/prisma.js';
import type { PrismaClient } from '../lib/prisma.js';
import { serialQueueFor } from '../lib/serial.js';
import { AppError, toAppError } from '../lib/errors.js';
import { buildRoomSnapshot } from './snapshot.js';
import { AuctionEngine, AuctionError } from '../auction/engine.js';
import { TeamService } from '../team/service.js';
import { BattleService } from '../battle/service.js';
import { TournamentService } from '../tournament/service.js';
import type { AppEnv } from '../config.js';

/**
 * Gateway Socket.IO (README §7, §10.2).
 *
 * - Autenticação pelo cookie `pd_session` (mesma sessão do HTTP).
 * - Validação de origem: só `WEB_ORIGIN` (e variantes de loopback em dev).
 * - Autorização por evento: cada handler confere a pertença do membro.
 * - Nenhum token ou cookie é registrado em log.
 */

export const ROOM_NAMESPACE = '/room';

const joinSchema = z.object({
  roomId: z.string().min(1),
});

const readySchema = z.object({
  ready: z.boolean(),
});

const removeMemberSchema = z.object({
  memberId: z.string().min(1),
});

const bidSchema = z.object({
  lotId: z.string().min(1),
  amount: z.number().int(),
  operationId: z.string().min(1).max(128),
});

const selectPresetSchema = z.object({
  pokemonId: z.string().min(1).max(64),
  presetId: z.string().min(1).max(128),
});

const confirmTeamSchema = z.object({
  teamVersion: z.number().int(),
});

const battleChooseSchema = z.object({
  battleId: z.string().min(1).max(64),
  /** Comando no formato de escolha do simulador (ex.: "move 1", "switch 2"). */
  choice: z.string().trim().min(1).max(64),
  operationId: z.string().min(1).max(128),
});

const tournamentConfigureSchema = z.object({
  format: z.enum(['ELIMINATION', 'ROUND_ROBIN']),
});

const tournamentStartSchema = z.object({
  seed: z.string().optional(),
});

export interface GatewayOptions {
  env: AppEnv;
  prisma?: PrismaClient;
  /** Motor do leilão injetado (permite testes sem ticker). */
  auction?: AuctionEngine;
  /** Serviço de equipes injetado. */
  teams?: TeamService;
  /** Serviço de batalhas injetado. */
  battles?: BattleService;
  /** Serviço de torneios injetado. */
  tournaments?: TournamentService;
}

export interface Gateway {
  io: Server;
  /** Serviço de equipes (para as rotas HTTP). */
  teams: TeamService;
  /** Serviço de batalhas (para as rotas HTTP). */
  battles: BattleService;
  /** Serviço de torneios (para as rotas HTTP). */
  tournaments: TournamentService;
  close(): Promise<void>;
}

interface SocketState {
  sessionId: string;
  memberId: string | null;
  roomId: string | null;
}

/** Payload de `room:member-updated`. */
export interface MemberUpdatedPayload {
  memberId: string | null;
  isReady?: boolean;
  isConnected?: boolean;
}

export function createGateway(httpServer: HttpServer, options: GatewayOptions): Gateway {
  const { env } = options;
  const prisma = options.prisma ?? getPrisma({ schema: env.DATABASE_SCHEMA });

  const io = new Server(httpServer, {
    path: '/socket.io',
    // Origem validada explicitamente: sem CORS aberto (README §10.2).
    cors: { origin: allowedOrigins(env), credentials: true },
    maxHttpBufferSize: 64 * 1024,
  });

  // Fila única para o cliente do gateway: o adapter-pg cruza resultados
  // quando duas queries voam no mesmo cliente Prisma (ver lib/serial.ts).
  const db = serialQueueFor(prisma);

  const namespace = io.of(ROOM_NAMESPACE);

  const auction = options.auction ?? new AuctionEngine({ prisma });
  // O serviço de equipes usa um cliente próprio: as escritas da equipe não
  // disputam prepared statement com as leituras do gateway.
  const teamPrisma = options.teams ? null : createPrismaClient({ schema: env.DATABASE_SCHEMA });
  const teams = options.teams ?? new TeamService({ prisma: teamPrisma! });

  // O serviço de torneios usa um cliente próprio: a classificação é gravada
  // quando a batalha termina e não disputa prepared statement com o gateway.
  const tournamentPrisma = options.tournaments ? null : createPrismaClient({ schema: env.DATABASE_SCHEMA });
  const tournaments =
    options.tournaments ?? new TournamentService({ prisma: tournamentPrisma! });

  // O serviço de batalhas usa um cliente próprio e o emissor do gateway:
  // eventos públicos vão para a sala, privados apenas para o participante.
  const battlePrisma = options.battles ? null : createPrismaClient({ schema: env.DATABASE_SCHEMA });
  const battles =
    options.battles ??
    new BattleService({
      prisma: battlePrisma!,
      emitter: {
        public: (roomId, matchId, event, payload) => {
          if (event === 'ended') {
            namespace.to(roomChannel(roomId)).emit(SERVER_EVENTS.BATTLE_ENDED, payload);
            return;
          }
          namespace
            .to(roomChannel(roomId))
            .emit(SERVER_EVENTS.BATTLE_PUBLIC_UPDATE, { matchId, type: event, payload });
        },
        private: (roomId, matchId, memberId, event, payload) => {
          namespace
            .to(memberChannel(memberId))
            .emit(SERVER_EVENTS.BATTLE_PRIVATE_REQUEST, { matchId, type: event, payload });
        },
      },
      // Resultado final confirmado pelo simulador: a classificação do
      // torneio é atualizada e a chave avança (RF-24/RF-25).
      onMatchCompleted: async (matchId) => {
        const applied = await tournaments.applyResult(matchId);
        if (!applied) return;
        namespace.to(roomChannel(applied.roomId)).emit(SERVER_EVENTS.TOURNAMENT_UPDATED, {
          roomId: applied.roomId,
          tournament: applied.snapshot,
        });
      },
    });

  /**
   * Snapshot com presença real: membros com socket conectado no canal da
   * sala. Évita o `isConnected` sempre falso que obrigava o cliente a
   * rastrear presença por conta própria.
   */
  async function snapshotFor(roomId: string) {
    const sockets = await namespace.in(roomChannel(roomId)).fetchSockets();
    const connectedMemberIds = new Set<string>();
    for (const socket of sockets) {
      const memberId = (socket.data as SocketState).memberId;
      if (memberId) connectedMemberIds.add(memberId);
    }
    return db.run(() => buildRoomSnapshot(roomId, { prisma, connectedMemberIds }));
  }

  // Snapshot periódico: reconstrói a verdade para salas com gente conectada
  // (cobre divergências de eventos perdidos sem depender só do próximo ack).
  const snapshotTimer = setInterval(async () => {
    try {
      const rooms = await db.run(() =>
        prisma.room.findMany({
          where: { state: { in: ['LOBBY', 'AUCTION', 'TEAM_BUILD', 'TOURNAMENT', 'PAUSED'] } },
          select: { id: true },
        }),
      );
      for (const room of rooms) {
        const sockets = await namespace.in(roomChannel(room.id)).fetchSockets();
        if (sockets.length === 0) continue;
        const snapshot = await snapshotFor(room.id);
        if (snapshot) namespace.to(roomChannel(room.id)).emit(SERVER_EVENTS.ROOM_SNAPSHOT, snapshot);
      }
    } catch {
      // O próximo ciclo tenta de novo; snapshot periódico não derruba o servidor.
    }
  }, 30_000);
  snapshotTimer.unref?.();

  namespace.use(async (socket, next) => {
    const token = readSessionCookie(socket);
    if (!token) {
      next(new AppError('UNAUTHORIZED', 'Sessão de convidado ausente.'));
      return;
    }
    try {
      const session = await db.run(() =>
        resolveSession(token, { secret: env.SESSION_SECRET, prisma }),
      );
      if (!session) {
        next(new AppError('UNAUTHORIZED', 'Sessão de convidado inválida ou expirada.'));
        return;
      }
      (socket.data as SocketState).sessionId = session.id;
      next();
    } catch (error) {
      next(toAppError(error));
    }
  });

  namespace.on('connection', (socket) => {
    const state = socket.data as SocketState;
    state.memberId = null;
    state.roomId = null;

    socket.on(CLIENT_EVENTS.ROOM_JOIN, async (payload: unknown, ack?: (r: AckResult<unknown>) => void) => {
      try {
        const { roomId } = joinSchema.parse(payload ?? {});
        const member = await db.run(() => requireMembership(prisma, roomId, state.sessionId));
        state.memberId = member.id;
        state.roomId = roomId;

        await socket.join(roomChannel(roomId));
        // Canal privado do participante: as solicitações de batalha de um
        // lado nunca chegam ao socket do adversário (RF-30).
        await socket.join(memberChannel(member.id));
        const snapshot = await snapshotFor(roomId);
        namespace.to(roomChannel(roomId)).emit(SERVER_EVENTS.ROOM_SNAPSHOT, snapshot);
        ack?.({ ok: true, data: snapshot });
      } catch (error) {
        ack?.({ ok: false, error: toAckError(error) });
        socket.emit(SERVER_EVENTS.SYSTEM_ERROR, toAckError(error));
      }
    });

    socket.on(CLIENT_EVENTS.ROOM_READY, async (payload: unknown, ack?: (r: AckResult<unknown>) => void) => {
      try {
        const { ready } = readySchema.parse(payload ?? {});
        const { updated } = await db.run(async () => {
          const member = await requireCurrentMembership(prisma, state);
          await prisma.member.update({ where: { id: member.id }, data: { ready } });
          const updated = await prisma.member.findUniqueOrThrow({ where: { id: member.id } });
          return { updated };
        });
        namespace.to(roomChannel(state.roomId!)).emit(SERVER_EVENTS.ROOM_MEMBER_UPDATED, {
          memberId: updated.id,
          isReady: updated.ready,
        } satisfies MemberUpdatedPayload);

        const snapshot = await snapshotFor(state.roomId!);
        namespace.to(roomChannel(state.roomId!)).emit(SERVER_EVENTS.ROOM_SNAPSHOT, snapshot);
        ack?.({ ok: true, data: { ready: updated.ready } });
      } catch (error) {
        ack?.({ ok: false, error: toAckError(error) });
      }
    });

    socket.on(CLIENT_EVENTS.ROOM_REMOVE_MEMBER, async (payload: unknown, ack?: (r: AckResult<unknown>) => void) => {
      try {
        const { memberId: targetId } = removeMemberSchema.parse(payload ?? {});
        const member = await db.run(() => requireCurrentMembership(prisma, state));
        const roomId = state.roomId!;
        await db.run(() => requireHost(prisma, roomId, member.id));
        if (targetId === member.id) {
          throw new AppError('INVALID_REQUEST', 'O anfitrião não pode remover a si mesmo.');
        }
        await db.run(async () => {
          const room = await prisma.room.findUniqueOrThrow({ where: { id: roomId } });
          if (room.state !== 'LOBBY') {
            throw new AppError('CONFLICT', 'Só é possível remover participantes no lobby.');
          }
          const target = await prisma.member.findFirst({ where: { id: targetId, roomId } });
          if (!target) {
            throw new AppError('NOT_FOUND', 'Participante não encontrado nesta sala.');
          }
          await prisma.member.delete({ where: { id: target.id } });
        });
        // Avisa e desconecta o removido antes do snapshot (ele não o recebe).
        namespace.to(memberChannel(targetId)).emit(SERVER_EVENTS.SYSTEM_ERROR, {
          code: 'REMOVED_FROM_ROOM',
          message: 'Você foi removido da sala pelo anfitrião.',
        });
        const targets = await namespace.in(memberChannel(targetId)).fetchSockets();
        for (const targetSocket of targets) targetSocket.disconnect(true);
        const snapshot = await snapshotFor(roomId);
        namespace.to(roomChannel(roomId)).emit(SERVER_EVENTS.ROOM_SNAPSHOT, snapshot);
        ack?.({ ok: true, data: { removedMemberId: targetId } });
      } catch (error) {
        ack?.({ ok: false, error: toAckError(error) });
      }
    });

    socket.on(CLIENT_EVENTS.ROOM_CLOSE, async (_payload: unknown, ack?: (r: AckResult<unknown>) => void) => {
      try {
        const member = await db.run(() => requireCurrentMembership(prisma, state));
        const roomId = state.roomId!;
        await db.run(() => requireHost(prisma, roomId, member.id));
        await db.run(async () => {
          const room = await prisma.room.findUniqueOrThrow({ where: { id: roomId } });
          if (room.state !== 'LOBBY') {
            throw new AppError('CONFLICT', 'Só é possível fechar a sala no lobby.');
          }
          await prisma.room.update({ where: { id: roomId }, data: { state: 'CANCELLED' } });
        });
        const snapshot = await snapshotFor(roomId);
        namespace.to(roomChannel(roomId)).emit(SERVER_EVENTS.ROOM_SNAPSHOT, snapshot);
        ack?.({ ok: true, data: { state: 'CANCELLED' } });
      } catch (error) {
        ack?.({ ok: false, error: toAckError(error) });
      }
    });

    socket.on(CLIENT_EVENTS.AUCTION_START, async (payload: unknown, ack?: (r: AckResult<unknown>) => void) => {
      try {
        const member = await db.run(() => requireCurrentMembership(prisma, state));
        const roomId = state.roomId!;
        await db.run(() => requireHost(prisma, roomId, member.id));

        const rules = await auction.loadRules(roomId);
        const result = await auction.startAuction(roomId, rules);

        const snapshot = await snapshotFor(roomId);
        namespace.to(roomChannel(roomId)).emit(SERVER_EVENTS.ROOM_SNAPSHOT, snapshot);
        ack?.({ ok: true, data: { lotId: result.lotId } });
      } catch (error) {
        ack?.({ ok: false, error: toAckError(error) });
        socket.emit(SERVER_EVENTS.SYSTEM_ERROR, toAckError(error));
      }
    });

    socket.on(CLIENT_EVENTS.AUCTION_BID, async (payload: unknown, ack?: (r: AckResult<unknown>) => void) => {
      try {
        const body = bidSchema.parse(payload ?? {});
        const member = await db.run(() => requireCurrentMembership(prisma, state));
        const roomId = state.roomId!;

        const bid = await auction.placeBid({
          roomId,
          memberId: member.id,
          lotId: body.lotId,
          amount: body.amount,
          operationId: body.operationId,
        });

        const snapshot = await snapshotFor(roomId);
        namespace.to(roomChannel(roomId)).emit(SERVER_EVENTS.ROOM_SNAPSHOT, snapshot);
        ack?.({ ok: true, data: bid });
      } catch (error) {
        ack?.({ ok: false, error: toAckError(error) });
      }
    });

    socket.on(CLIENT_EVENTS.TEAM_SELECT_PRESET, async (payload: unknown, ack?: (r: AckResult<unknown>) => void) => {
      try {
        const body = selectPresetSchema.parse(payload ?? {});
        const member = await db.run(() => requireCurrentMembership(prisma, state));
        const roomId = state.roomId!;

        const result = await teams.selectPreset({
          roomId,
          memberId: member.id,
          pokemonId: body.pokemonId,
          presetId: body.presetId,
        });

        namespace.to(roomChannel(roomId)).emit(SERVER_EVENTS.TEAM_UPDATED, result);
        const snapshot = await snapshotFor(roomId);
        namespace.to(roomChannel(roomId)).emit(SERVER_EVENTS.ROOM_SNAPSHOT, snapshot);
        ack?.({ ok: true, data: result });
      } catch (error) {
        ack?.({ ok: false, error: toAckError(error) });
      }
    });

    socket.on(CLIENT_EVENTS.TEAM_CONFIRM, async (payload: unknown, ack?: (r: AckResult<unknown>) => void) => {
      try {
        const body = confirmTeamSchema.parse(payload ?? {});
        const member = await db.run(() => requireCurrentMembership(prisma, state));
        const roomId = state.roomId!;

        const confirmed = await teams.confirmTeam({
          roomId,
          memberId: member.id,
          teamVersion: body.teamVersion,
        });

        namespace.to(roomChannel(roomId)).emit(SERVER_EVENTS.TEAM_CONFIRMED, confirmed);
        const snapshot = await snapshotFor(roomId);
        namespace.to(roomChannel(roomId)).emit(SERVER_EVENTS.ROOM_SNAPSHOT, snapshot);
        ack?.({ ok: true, data: confirmed });
      } catch (error) {
        ack?.({ ok: false, error: toAckError(error) });
      }
    });

    socket.on(CLIENT_EVENTS.TOURNAMENT_CONFIGURE, async (
      payload: unknown,
      ack?: (r: AckResult<unknown>) => void,
    ) => {
      try {
        const body = tournamentConfigureSchema.parse(payload ?? {});
        const member = await db.run(() => requireCurrentMembership(prisma, state));
        const roomId = state.roomId!;

        const result = await tournaments.configure({
          roomId,
          memberId: member.id,
          format: body.format,
        });

        namespace.to(roomChannel(roomId)).emit(SERVER_EVENTS.TOURNAMENT_UPDATED, result);
        ack?.({ ok: true, data: result });
      } catch (error) {
        ack?.({ ok: false, error: toAckError(error) });
      }
    });

    socket.on(CLIENT_EVENTS.TOURNAMENT_START, async (
      payload: unknown,
      ack?: (r: AckResult<unknown>) => void,
    ) => {
      try {
        const body = tournamentStartSchema.parse(payload ?? {});
        const member = await db.run(() => requireCurrentMembership(prisma, state));
        const roomId = state.roomId!;

        const result = await tournaments.start({
          roomId,
          memberId: member.id,
          ...(body.seed === undefined ? {} : { seed: body.seed }),
        });

        namespace.to(roomChannel(roomId)).emit(SERVER_EVENTS.TOURNAMENT_UPDATED, result);
        const snapshot = await snapshotFor(roomId);
        namespace.to(roomChannel(roomId)).emit(SERVER_EVENTS.ROOM_SNAPSHOT, snapshot);
        ack?.({ ok: true, data: result });
      } catch (error) {
        ack?.({ ok: false, error: toAckError(error) });
      }
    });

    socket.on(CLIENT_EVENTS.BATTLE_CHOOSE, async (
      payload: unknown,
      ack?: (r: AckResult<unknown>) => void,
    ) => {
      try {
        const body = battleChooseSchema.parse(payload ?? {});
        const member = await db.run(() => requireCurrentMembership(prisma, state));

        const outcome = await battles.submitChoice({
          matchId: body.battleId,
          memberId: member.id,
          choice: body.choice,
          operationId: body.operationId,
        });

        if (!outcome.accepted) {
          ack?.({
            ok: false,
            error: {
              code: outcome.code ?? 'INVALID_CHOICE',
              message: outcome.message ?? 'Decisão recusada.',
            },
          });
          return;
        }

        namespace
          .to(roomChannel(state.roomId!))
          .emit(SERVER_EVENTS.BATTLE_CHOICE_ACCEPTED, {
            matchId: body.battleId,
            memberId: member.id,
            operationId: body.operationId,
          });
        ack?.({ ok: true, data: { matchId: body.battleId, accepted: true } });
      } catch (error) {
        ack?.({ ok: false, error: toAckError(error) });
      }
    });

    socket.on('disconnect', () => {
      if (!state.roomId) return;
      // O membro permanece na sala; apenas o estado "conectado" muda.
      namespace.to(roomChannel(state.roomId)).emit(SERVER_EVENTS.ROOM_MEMBER_UPDATED, {
        memberId: state.memberId,
        isConnected: false,
      } satisfies MemberUpdatedPayload);
    });
  });

  return {
    io,
    teams,
    battles,
    tournaments,
    close: async () => {
      clearInterval(snapshotTimer);
      await io.close();
      // Cliente exclusivo do serviço de equipes (criado aqui).
      await teamPrisma?.$disconnect();
      // Cliente exclusivo do serviço de batalhas (criado aqui).
      await battlePrisma?.$disconnect();
      // Cliente exclusivo do serviço de torneios (criado aqui).
      await tournamentPrisma?.$disconnect();
    },
  };
}

export function roomChannel(roomId: string): string {
  return `room:${roomId}`;
}

/** Canal privado do participante: dados de batalha de um lado (RF-30). */
export function memberChannel(memberId: string): string {
  return `member:${memberId}`;
}

function allowedOrigins(env: AppEnv): string[] {
  const origins = new Set<string>([env.WEB_ORIGIN]);
  if (env.NODE_ENV !== 'production') {
    origins.add('http://localhost:5173');
    origins.add('http://127.0.0.1:5173');
  }
  return [...origins];
}

function readSessionCookie(socket: Socket): string | undefined {
  const header = socket.handshake.headers.cookie;
  if (!header) return undefined;
  for (const part of header.split(';')) {
    const [name, ...rest] = part.trim().split('=');
    if (name === SESSION_COOKIE_NAME) return decodeURIComponent(rest.join('='));
  }
  return undefined;
}

async function requireMembership(
  prisma: PrismaClient,
  roomId: string,
  sessionId: string,
): Promise<{ id: string }> {
  const member = await prisma.member.findFirst({ where: { roomId, userId: sessionId } });
  if (!member) {
    throw new AppError('FORBIDDEN', 'Você não participa desta sala.');
  }
  return member;
}

async function requireCurrentMembership(
  prisma: PrismaClient,
  state: SocketState,
): Promise<{ id: string }> {
  if (!state.roomId) {
    throw new AppError('FORBIDDEN', 'Entre na sala antes de executar esta ação.');
  }
  return requireMembership(prisma, state.roomId, state.sessionId);
}

/**
 * O anfitrião é o primeiro membro da sala (mesma regra do snapshot: ordem de
 * entrada). Só ele fecha o lobby e inicia o leilão.
 */
async function requireHost(
  prisma: PrismaClient,
  roomId: string,
  memberId: string,
): Promise<void> {
  const host = await prisma.member.findFirst({
    where: { roomId },
    orderBy: [{ joinedAt: 'asc' }, { id: 'asc' }],
    select: { id: true },
  });
  if (!host || host.id !== memberId) {
    throw new AppError('FORBIDDEN', 'Apenas o anfitrião pode iniciar o leilão.');
  }
}

function toAckError(error: unknown): { code: string; message: string; details?: unknown } {
  if (error instanceof AuctionError) {
    return {
      code: error.code,
      message: error.message,
      ...(error.details === undefined ? {} : { details: error.details }),
    };
  }
  const appError = toAppError(error);
  return {
    code: appError.code,
    message: appError.message,
    ...(appError.details === undefined ? {} : { details: appError.details }),
  };
}
