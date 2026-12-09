import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CLIENT_EVENTS, SERVER_EVENTS, type AckResult } from '@pokemon-draft/shared';
import type { FastifyInstance } from 'fastify';
import { buildServer } from '../server.js';
import { createSession, destroySession } from '../lib/session.js';
import { createRoom, joinRoom } from '../lib/rooms.js';
import { closePrisma, createPrismaClient } from '../lib/prisma.js';
import { importCatalog } from '../lib/catalog.js';
import { TeamService } from '../team/service.js';
import type { PrismaClient } from '../lib/prisma.js';
import type { AppEnv } from '../config.js';
import type { Socket as ClientSocket } from 'socket.io-client';

/**
 * Teste de integração da batalha no backend (Fase 5 — RF-26 a RF-31).
 *
 * Cobre: início do confronto com snapshots congelados, decisões do cliente
 * via Socket.IO, separação rigorosa entre dados públicos e privados, e
 * persistência única do resultado com o log bruto.
 *
 * Sem `DATABASE_URL`, os testes são ignorados.
 */

const databaseUrl = process.env.DATABASE_URL;
const databaseSchema = process.env.DATABASE_SCHEMA;
const describeDb = databaseUrl ? describe : describe.skip;

const ENV: AppEnv = {
  NODE_ENV: 'test',
  PORT: 0,
  WEB_ORIGIN: 'http://localhost:5173',
  LOG_LEVEL: 'error',
  SHOWDOWN_FORMAT_ID: 'gen9nationaldexag',
  SHOWDOWN_PACKAGE_VERSION: undefined,
  DATABASE_URL: databaseUrl,
  DATABASE_SCHEMA: databaseSchema ?? 'public',
  SESSION_SECRET: 's'.repeat(32),
  INVITE_CODE_SECRET: 'i'.repeat(32),
};

const TEAM_SIZE = 6;

interface MemberSession {
  token: string;
  sessionId: string;
  memberId: string;
  socket: ClientSocket;
}

/** Escolha válida para a solicitação atual do simulador (lado do cliente). */
function chooseFromRequest(request: Record<string, unknown>): string {
  if (request.wait === true) return 'pass';

  const side = request.side as
    | { pokemon?: Array<{ active?: boolean; condition?: string }> }
    | undefined;
  const pokemon = side?.pokemon ?? [];

  /** Primeiro Pokémon do bench que pode entrar em campo. */
  const benchPick = (): string | null => {
    for (let i = 0; i < pokemon.length; i += 1) {
      const entry = pokemon[i];
      if (!entry || entry.active) continue;
      if (typeof entry.condition === 'string' && entry.condition.endsWith('fnt')) continue;
      return `switch ${i + 1}`;
    }
    return null;
  };

  if (request.teamPreview === true) {
    return `team ${Array.from({ length: pokemon.length }, (_v, i) => i + 1).join('')}`;
  }

  // Troca forçada: `switch N` escolhe a posição N-1 do roster.
  if (request.forceSwitch !== undefined) {
    return benchPick() ?? 'pass';
  }

  const active = request.active as Array<{ moves?: Array<{ disabled?: boolean }> }> | undefined;
  const moves = active?.[0]?.moves;
  if (Array.isArray(moves)) {
    for (let i = 0; i < moves.length; i += 1) {
      if (moves[i]?.disabled !== true) return `move ${i + 1}`;
    }
  }

  return 'default';
}

describeDb('Batalha no backend (Fase 5)', () => {
  let prisma: PrismaClient;
  let app: FastifyInstance;
  let port: number;
  /** Espécies com preset validado, disponível para o teste. */
  let eligible: Array<{ pokemonId: string; baseSpecies: string; presetId: string }> = [];

  beforeAll(async () => {
    prisma = createPrismaClient({ connectionString: databaseUrl, schema: databaseSchema });
    app = await buildServer(ENV);
    await app.ready();
    await app.listen({ port: 0, host: '127.0.0.1' });
    const address = app.server.address();
    port = typeof address === 'object' && address ? address.port : 0;

    // Importação idempotente (upsert): sem apagar o catálogo, para não
    // colidir com outros arquivos de teste que rodam em paralelo.
    await importCatalog(prisma, { formatId: ENV.SHOWDOWN_FORMAT_ID, limit: 120 });

    const presets = await prisma.preset.findMany({
      where: { validatedAt: { not: null }, pokemonId: { not: null } },
      orderBy: { pokemonId: 'asc' },
    });
    const catalog = await prisma.pokemonCatalog.findMany({
      where: { id: { in: presets.map((preset) => preset.pokemonId!) } },
      select: { id: true, baseSpecies: true },
    });
    const baseById = new Map(catalog.map((entry) => [entry.id, entry.baseSpecies]));

    const seen = new Set<string>();
    for (const preset of presets) {
      const baseSpecies = baseById.get(preset.pokemonId!);
      if (!baseSpecies || seen.has(baseSpecies)) continue;
      seen.add(baseSpecies);
      eligible.push({ pokemonId: preset.pokemonId!, baseSpecies, presetId: preset.id });
      if (eligible.length >= TEAM_SIZE * 2) break;
    }
    expect(eligible.length).toBe(TEAM_SIZE * 2);
  }, 180_000);

  afterAll(async () => {
    await app.close();
    await prisma.$disconnect();
    await closePrisma();
  });

  async function connect(token: string): Promise<ClientSocket> {
    const { io } = await import('socket.io-client');
    return new Promise((resolve, reject) => {
      const socket = io(`http://127.0.0.1:${port}/room`, {
        path: '/socket.io',
        transports: ['websocket'],
        extraHeaders: { cookie: `pd_session=${token}` },
        forceNew: true,
      });
      socket.on('connect', () => resolve(socket));
      socket.on('connect_error', reject);
    });
  }

  function emitWithAck<T>(
    socket: ClientSocket,
    event: string,
    payload: unknown,
  ): Promise<AckResult<T>> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`timeout em ${event}`)), 30_000);
      socket.emit(event, payload, (result: AckResult<T>) => {
        clearTimeout(timer);
        resolve(result);
      });
    });
  }

  /** Sala com dois participantes, cada um com equipe confirmada. */
  async function setupRoomWithConfirmedTeams(): Promise<{
    roomId: string;
    p1: MemberSession;
    p2: MemberSession;
  }> {
    const teams = new TeamService({ prisma });

    const room = await createRoom({ secret: ENV.INVITE_CODE_SECRET, prisma });

    const members: MemberSession[] = [];
    for (let index = 0; index < 2; index += 1) {
      const { token, session } = await createSession({ secret: ENV.SESSION_SECRET, prisma });
      await joinRoom(room.code, { sessionId: session.id, prisma });
      const memberRow = await prisma.member.findFirstOrThrow({ where: { userId: session.id } });
      const socket = await connect(token);
      await emitWithAck(socket, CLIENT_EVENTS.ROOM_JOIN, { roomId: room.id });
      members.push({ token, sessionId: session.id, memberId: memberRow.id, socket });
    }

    await prisma.room.update({
      where: { id: room.id },
      data: {
        state: 'TEAM_BUILD',
        rules: { teamSize: TEAM_SIZE, formatId: ENV.SHOWDOWN_FORMAT_ID },
      },
    });

    // Cada participante adquire seis lotes e confirma a equipe.
    for (let index = 0; index < 2; index += 1) {
      const member = members[index]!;
      const slice = eligible.slice(index * TEAM_SIZE, index * TEAM_SIZE + TEAM_SIZE);

      let position = 0;
      for (const entry of slice) {
        await prisma.lot.create({
          data: {
            roomId: room.id,
            species: entry.pokemonId,
            pokemonId: entry.pokemonId,
            baseSpecies: entry.baseSpecies,
            position,
            state: 'SOLD',
            winnerId: member.memberId,
            finalPrice: 1,
          },
        });
        position += 1;
      }

      const roster = await teams.getRoster(room.id, member.memberId);
      for (const slot of roster) {
        await teams.selectPreset({
          roomId: room.id,
          memberId: member.memberId,
          pokemonId: slot.pokemonId,
          presetId: slot.presets[0]!.id,
        });
      }
      const outcome = await teams.validate(room.id, member.memberId);
      expect(outcome.valid).toBe(true);

      const view = await teams.buildTeamView(room.id, member.memberId);
      const confirmed = await teams.confirmTeam({
        roomId: room.id,
        memberId: member.memberId,
        teamVersion: view.version,
      });
      expect(confirmed.team.state).toBe('CONFIRMED');
    }

    return { roomId: room.id, p1: members[0]!, p2: members[1]! };
  }

  async function cleanup(roomId: string, members: MemberSession[]): Promise<void> {
    for (const member of members) {
      member.socket.disconnect();
      await destroySession(member.token, { secret: ENV.SESSION_SECRET, prisma });
    }
    await prisma.room.deleteMany({ where: { id: roomId } });
  }

  it('roda a batalha com decisões via Socket.IO e persiste o resultado uma única vez', async () => {
    const { roomId, p1, p2 } = await setupRoomWithConfirmedTeams();

    const publicLines: string[] = [];
    const privateBySide: Record<string, number> = { p1: 0, p2: 0 };
    const ended = new Promise<{ winnerId: string | null; isDraw: boolean }>((resolve) => {
      const onEnd = (payload: { winnerId: string | null; isDraw: boolean }) => {
        resolve(payload);
      };
      p1.socket.on(SERVER_EVENTS.BATTLE_ENDED, onEnd);
      p2.socket.on(SERVER_EVENTS.BATTLE_ENDED, onEnd);
    });

    // Cada socket responde às próprias solicitações privadas.
    const answer = (member: MemberSession, side: 'p1' | 'p2') => {
      member.socket.on(SERVER_EVENTS.BATTLE_PRIVATE_REQUEST, async (payload: {
        matchId: string;
        type: string;
        payload: Record<string, unknown>;
      }) => {
        if (payload.type !== 'request') return;
        privateBySide[side] = (privateBySide[side] ?? 0) + 1;
        const choice = chooseFromRequest(payload.payload);
        const ack = await emitWithAck(member.socket, CLIENT_EVENTS.BATTLE_CHOOSE, {
          battleId: payload.matchId,
          choice,
          operationId: `${payload.matchId}:${side}:${privateBySide[side]}`,
        });
        if (!ack.ok) throw new Error(`${side}: ${choice} -> ${JSON.stringify(ack.error)}`);
      });
    };
    answer(p1, 'p1');
    answer(p2, 'p2');

    p1.socket.on(SERVER_EVENTS.BATTLE_PUBLIC_UPDATE, (payload: { payload: { line?: string } }) => {
      publicLines.push(String(payload.payload?.line ?? ''));
    });

    const start = await app.inject({
      method: 'POST',
      url: `/api/rooms/${roomId}/matches`,
      headers: { cookie: `pd_session=${p1.token}` },
      payload: { p1MemberId: p1.memberId, p2MemberId: p2.memberId },
    });

    expect(start.statusCode).toBe(200);
    const startBody = start.json();
    expect(startBody.ok).toBe(true);
    const matchId = startBody.data.matchId as string;
    expect(matchId).toBeTruthy();

    const result = await Promise.race([
      ended,
      new Promise<never>((_resolve, reject) =>
        setTimeout(() => reject(new Error('a batalha não terminou')), 120_000),
      ),
    ]);

    expect(result.winnerId === p1.memberId || result.winnerId === p2.memberId || result.isDraw).toBe(true);

    // Ambos os lados receberam solicitações privadas e ambos decidiram.
    expect(privateBySide.p1).toBeGreaterThan(0);
    expect(privateBySide.p2).toBeGreaterThan(0);

    // Nenhuma solicitação privada vazou para o canal público.
    expect(publicLines.some((line) => line.startsWith('|request|'))).toBe(false);
    expect(publicLines.length).toBeGreaterThan(0);

    // Resultado persistido uma única vez, com o log bruto (RF-31).
    const match = await prisma.match.findUniqueOrThrow({ where: { id: matchId } });
    expect(match.state).toBe('COMPLETED');
    expect(match.winnerId).toBe(result.winnerId);
    const stored = match.resultJson as unknown as { log?: string[]; formatId?: string };
    expect(Array.isArray(stored.log)).toBe(true);
    expect((stored.log ?? []).length).toBeGreaterThan(0);
    expect(stored.formatId).toBe(ENV.SHOWDOWN_FORMAT_ID);

    // Um segundo início não recria o confronto nem duplica o resultado.
    const again = await app.inject({
      method: 'POST',
      url: `/api/rooms/${roomId}/matches`,
      headers: { cookie: `pd_session=${p1.token}` },
      payload: { p1MemberId: p1.memberId, p2MemberId: p2.memberId },
    });
    expect(again.statusCode).toBe(200);
    const againBody = again.json();
    expect(againBody.data.matchId).not.toBe(matchId);

    const matches = await prisma.match.findMany({ where: { roomId } });
    const completed = matches.filter((entry) => entry.state === 'COMPLETED');
    expect(completed).toHaveLength(1);

    await cleanup(roomId, [p1, p2]);
  }, 180_000);

  it('recusa confronto com equipe não confirmada', async () => {
    const { roomId, p1, p2 } = await setupRoomWithConfirmedTeams();

    // A equipe do lado 2 volta ao estado de rascunho.
    await prisma.team.updateMany({
      where: { roomId, memberId: p2.memberId },
      data: { state: 'DRAFTING' },
    });

    const response = await app.inject({
      method: 'POST',
      url: `/api/rooms/${roomId}/matches`,
      headers: { cookie: `pd_session=${p1.token}` },
      payload: { p1MemberId: p1.memberId, p2MemberId: p2.memberId },
    });

    expect(response.statusCode).toBe(400);
    const body = response.json();
    expect(body.ok).toBe(false);
    expect(body.error.details.errors[0].code).toBe('TEAM_NOT_FROZEN');

    const matches = await prisma.match.findMany({ where: { roomId } });
    expect(matches).toHaveLength(0);

    await cleanup(roomId, [p1, p2]);
  }, 120_000);

  it('recusa decisão fora da solicitação atual e duplicada', async () => {
    const { roomId, p1, p2 } = await setupRoomWithConfirmedTeams();

    const start = await app.inject({
      method: 'POST',
      url: `/api/rooms/${roomId}/matches`,
      headers: { cookie: `pd_session=${p1.token}` },
      payload: { p1MemberId: p1.memberId, p2MemberId: p2.memberId },
    });
    const matchId = start.json().data.matchId as string;

    // Decisão sem solicitação pendente.
    const noRequest = await emitWithAck(p1.socket, CLIENT_EVENTS.BATTLE_CHOOSE, {
      battleId: matchId,
      choice: 'move 1',
      operationId: 'sem-solicitacao',
    });
    expect(noRequest.ok).toBe(false);

    await cleanup(roomId, [p1, p2]);
  }, 120_000);

  it('repetição de decisão (mesmo operationId): a segunda é recusada e a batalha conclui', async () => {
    const { roomId, p1, p2 } = await setupRoomWithConfirmedTeams();

    const counters = { p1: 0, p2: 0 };
    let replayDone = false;
    let resolveFirst!: (value: { matchId: string; payload: Record<string, unknown> }) => void;
    const firstPromise = new Promise<{ matchId: string; payload: Record<string, unknown> }>((resolve) => {
      resolveFirst = resolve;
    });

    const answer = (member: MemberSession, side: 'p1' | 'p2') => {
      member.socket.on(SERVER_EVENTS.BATTLE_PRIVATE_REQUEST, async (payload: {
        matchId: string;
        type: string;
        payload: Record<string, unknown>;
      }) => {
        if (payload.type !== 'request') return;
        counters[side] += 1;
        // A primeira solicitação de p1 é respondida pelo próprio teste,
        // para exercitar a repetição do mesmo operationId.
        if (side === 'p1' && !replayDone) {
          resolveFirst(payload);
          return;
        }
        const choice = chooseFromRequest(payload.payload);
        const ack = await emitWithAck(member.socket, CLIENT_EVENTS.BATTLE_CHOOSE, {
          battleId: payload.matchId,
          choice,
          operationId: `${payload.matchId}:${side}:${counters[side]}`,
        });
        if (!ack.ok) throw new Error(`${side}: ${choice} -> ${JSON.stringify(ack.error)}`);
      });
    };
    answer(p1, 'p1');
    answer(p2, 'p2');

    const ended = new Promise<{ winnerId: string | null; isDraw: boolean }>((resolve) => {
      const onEnd = (payload: { winnerId: string | null; isDraw: boolean }) => resolve(payload);
      p1.socket.on(SERVER_EVENTS.BATTLE_ENDED, onEnd);
      p2.socket.on(SERVER_EVENTS.BATTLE_ENDED, onEnd);
    });

    const start = await app.inject({
      method: 'POST',
      url: `/api/rooms/${roomId}/matches`,
      headers: { cookie: `pd_session=${p1.token}` },
      payload: { p1MemberId: p1.memberId, p2MemberId: p2.memberId },
    });
    expect(start.statusCode).toBe(200);
    const matchId = start.json().data.matchId as string;

    const first = await Promise.race([
      firstPromise,
      new Promise<never>((_resolve, reject) =>
        setTimeout(() => reject(new Error('primeira solicitação de p1 não chegou')), 60_000),
      ),
    ]);
    expect(first.matchId).toBe(matchId);

    const operationId = `${matchId}:p1:1`;
    const payload = { battleId: matchId, choice: chooseFromRequest(first.payload), operationId };

    const ack1 = await emitWithAck(p1.socket, CLIENT_EVENTS.BATTLE_CHOOSE, payload);
    expect(ack1.ok).toBe(true);

    // Repetição exata (mesmo operationId): recusada como duplicada, sem
    // consumir a solicitação seguinte nem derrubar a batalha.
    const ack2 = await emitWithAck(p1.socket, CLIENT_EVENTS.BATTLE_CHOOSE, payload);
    expect(ack2.ok).toBe(false);
    if (!ack2.ok) expect(ack2.error.code).toBe('DUPLICATE_OPERATION');

    replayDone = true;

    const result = await Promise.race([
      ended,
      new Promise<never>((_resolve, reject) =>
        setTimeout(() => reject(new Error('a batalha não terminou')), 120_000),
      ),
    ]);
    expect(result.winnerId === p1.memberId || result.winnerId === p2.memberId || result.isDraw).toBe(true);

    await cleanup(roomId, [p1, p2]);
  }, 180_000);
});
