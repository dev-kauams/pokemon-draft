import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CLIENT_EVENTS, SERVER_EVENTS, type AckResult } from '@pokemon-draft/shared';
import type { FastifyInstance } from 'fastify';
import { io as ioClient, type Socket as ClientSocket } from 'socket.io-client';
import { buildServer } from '../server.js';
import { createSession, destroySession } from '../lib/session.js';
import { createRoom, joinRoom } from '../lib/rooms.js';
import { closePrisma, createPrismaClient } from '../lib/prisma.js';
import { importCatalog } from '../lib/catalog.js';
import { AuctionEngine } from '../auction/engine.js';
import type { PrismaClient } from '../lib/prisma.js';
import type { AppEnv } from '../config.js';

/**
 * E2E da Fase 7 (RF-01 a RF-25 ponta a ponta): 4 participantes entram na sala,
 * leilão completo (fila real do catálogo), Team Builder, torneio de eliminação
 * com as três batalhas reais decididas via Socket.IO, até o campeão.
 *
 * O fechamento dos lotes usa o motor diretamente (o ticker por expiração já é
 * coberto na Fase 3); todo o resto passa pelas rotas HTTP e pelo gateway reais.
 *
 * Sem `DATABASE_URL`, o teste é ignorado.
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

describeDb('E2E — 4 participantes até o campeão (Fase 7)', () => {
  let prisma: PrismaClient;
  let app: FastifyInstance;
  let port: number;

  beforeAll(async () => {
    prisma = createPrismaClient({ connectionString: databaseUrl, schema: databaseSchema });
    app = await buildServer(ENV);
    await app.ready();
    await app.listen({ port: 0, host: '127.0.0.1' });
    const address = app.server.address();
    port = typeof address === 'object' && address ? address.port : 0;

    await importCatalog(prisma, { formatId: ENV.SHOWDOWN_FORMAT_ID, limit: 120 });
  }, 180_000);

  afterAll(async () => {
    await app.close();
    await prisma.$disconnect();
    await closePrisma();
  });

  function connect(token: string): ClientSocket {
    return ioClient(`http://127.0.0.1:${port}/room`, {
      path: '/socket.io',
      transports: ['websocket'],
      extraHeaders: { cookie: `pd_session=${token}` },
      forceNew: true,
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

  it('leilão completo, equipes, semifinais e final decidem o campeão', async () => {
    const engine = new AuctionEngine({ prisma });
    const members: MemberSession[] = [];
    let roomId = '';

    try {
      // --- Sala, sessão e prontidão de 4 participantes -------------------
      const room = await createRoom({
        secret: ENV.INVITE_CODE_SECRET,
        prisma,
        rules: {
          teamSize: 6,
          maxParticipants: 4,
          lotDurationSeconds: 3600,
          unsoldLotMaxRetries: 0,
        },
      });
      roomId = room.id;

      for (let i = 0; i < 4; i += 1) {
        const { token, session } = await createSession({ secret: ENV.SESSION_SECRET, prisma });
        await joinRoom(room.code, { sessionId: session.id, prisma });
        const member = await prisma.member.findFirstOrThrow({ where: { userId: session.id } });
        await prisma.member.update({ where: { id: member.id }, data: { ready: true } });
        const socket = connect(token);
        await new Promise<void>((resolve, reject) => {
          socket.on('connect', () => resolve());
          socket.on('connect_error', reject);
        });
        const ack = await emitWithAck(socket, CLIENT_EVENTS.ROOM_JOIN, { roomId });
        expect(ack.ok).toBe(true);
        members.push({ token, sessionId: session.id, memberId: member.id, socket });
      }

      // --- Leilão: anfitrião inicia; cada lote vai para quem ainda precisa
      // de vagas (lance mínimo via socket) até a fila esgotar -------------
      const host = members[0]!;
      const startAck = await emitWithAck(host.socket, CLIENT_EVENTS.AUCTION_START, { roomId });
      expect(startAck.ok).toBe(true);

      const rules = await engine.loadRules(roomId);
      for (let guard = 0; guard < 200; guard += 1) {
        const current = await prisma.room.findUniqueOrThrow({ where: { id: roomId } });
        if (current.state === 'TEAM_BUILD') break;

        const lot = await prisma.lot.findFirst({
          where: { roomId, state: 'ACTIVE' },
          orderBy: { position: 'asc' },
        });
        expect(lot, `lote ativo no estado ${current.state}`).not.toBeNull();

        const sold = await prisma.lot.groupBy({
          by: ['winnerId'],
          where: { roomId, state: 'SOLD', winnerId: { not: null } },
          _count: { _all: true },
        });
        const countOf = new Map(sold.map((row) => [row.winnerId as string, row._count._all]));
        const buyer = members.find((m) => (countOf.get(m.memberId) ?? 0) < 6);

        if (buyer) {
          const bidAck = await emitWithAck(buyer.socket, CLIENT_EVENTS.AUCTION_BID, {
            lotId: lot!.id,
            amount: 1,
            operationId: `e2e-${lot!.id}`,
          });
          expect(bidAck.ok).toBe(true);
        }

        await engine.closeLot(roomId, lot!.id, rules);
      }

      const afterAuction = await prisma.room.findUniqueOrThrow({ where: { id: roomId } });
      expect(afterAuction.state).toBe('TEAM_BUILD');
      for (const member of members) {
        const acquired = await prisma.lot.count({
          where: { roomId, state: 'SOLD', winnerId: member.memberId },
        });
        expect(acquired).toBe(6);
        const row = await prisma.member.findUniqueOrThrow({ where: { id: member.memberId } });
        expect(row.balance).toBe(94);
      }

      // --- Team Builder: preset por slot via socket + confirmação --------
      for (const member of members) {
        const roster = await app.inject({
          method: 'GET',
          url: `/api/rooms/${roomId}/roster`,
          headers: { cookie: `pd_session=${member.token}` },
        });
        expect(roster.statusCode).toBe(200);
        const slots = roster.json().data.slots as Array<{
          pokemonId: string;
          presets: Array<{ id: string }>;
        }>;
        expect(slots).toHaveLength(6);

        for (const slot of slots) {
          const ack = await emitWithAck(member.socket, CLIENT_EVENTS.TEAM_SELECT_PRESET, {
            pokemonId: slot.pokemonId,
            presetId: slot.presets[0]!.id,
          });
          expect(ack.ok).toBe(true);
        }

        const team = await prisma.team.findUniqueOrThrow({
          where: { roomId_memberId: { roomId, memberId: member.memberId } },
        });
        const confirmed = await emitWithAck<{ team?: { state?: string } }>(
          member.socket,
          CLIENT_EVENTS.TEAM_CONFIRM,
          { teamVersion: team.version },
        );
        expect(confirmed.ok).toBe(true);
        if (confirmed.ok) expect(confirmed.data.team?.state).toBe('CONFIRMED');
      }

      // --- Torneio: configura, inicia e joga semifinal/final -------------
      const configure = await app.inject({
        method: 'POST',
        url: `/api/rooms/${roomId}/tournament`,
        headers: { cookie: `pd_session=${host.token}` },
        payload: { format: 'ELIMINATION' },
      });
      expect(configure.statusCode).toBe(200);

      const start = await app.inject({
        method: 'POST',
        url: `/api/rooms/${roomId}/tournament/start`,
        headers: { cookie: `pd_session=${host.token}` },
        payload: {},
      });
      expect(start.statusCode).toBe(200);
      expect(start.json().data.state).toBe('IN_PROGRESS');

      const tournament = await prisma.tournament.findUniqueOrThrow({ where: { roomId } });
      const counters = new Map<string, number>();
      const byMemberId = new Map(members.map((m) => [m.memberId, m]));

      const answer = (member: MemberSession) => {
        member.socket.on(SERVER_EVENTS.BATTLE_PRIVATE_REQUEST, async (payload: {
          matchId: string;
          type: string;
          payload: Record<string, unknown>;
        }) => {
          if (payload.type !== 'request') return;
          const key = `${payload.matchId}:${member.memberId}`;
          const n = (counters.get(key) ?? 0) + 1;
          counters.set(key, n);
          const choice = chooseFromRequest(payload.payload);
          const ack = await emitWithAck(member.socket, CLIENT_EVENTS.BATTLE_CHOOSE, {
            battleId: payload.matchId,
            choice,
            operationId: `${payload.matchId}:${member.memberId}:${n}`,
          });
          if (!ack.ok) throw new Error(`${member.memberId}: ${choice} -> ${JSON.stringify(ack.error)}`);
        });
      };
      for (const member of members) answer(member);

      async function playMatch(matchRow: { id: string; p1MemberId: string; p2MemberId: string }) {
        const p1 = byMemberId.get(matchRow.p1MemberId)!;
        const ended = new Promise<{ winnerId: string | null; isDraw: boolean }>((resolve) => {
          p1.socket.on(SERVER_EVENTS.BATTLE_ENDED, (payload: {
            matchId: string;
            winnerId: string | null;
            isDraw: boolean;
          }) => {
            if (payload.matchId === matchRow.id) resolve(payload);
          });
        });

        const started = await app.inject({
          method: 'POST',
          url: `/api/rooms/${roomId}/matches`,
          headers: { cookie: `pd_session=${p1.token}` },
          payload: { p1MemberId: matchRow.p1MemberId, p2MemberId: matchRow.p2MemberId },
        });
        expect(started.statusCode).toBe(200);
        // O confronto READY do torneio é reaproveitado, não duplicado.
        expect(started.json().data.matchId).toBe(matchRow.id);

        const result = await Promise.race([
          ended,
          new Promise<never>((_resolve, reject) =>
            setTimeout(() => reject(new Error(`batalha ${matchRow.id} não terminou`)), 240_000),
          ),
        ]);
        expect(result.isDraw).toBe(false);
        expect(result.winnerId).not.toBeNull();

        const finished = await prisma.match.findUniqueOrThrow({ where: { id: matchRow.id } });
        expect(finished.state).toBe('COMPLETED');
        expect(finished.winnerId).toBe(result.winnerId);
        expect(finished.resultAppliedAt).not.toBeNull();
        return finished;
      }

      const semifinals = await prisma.match.findMany({
        where: { tournamentId: tournament.id, state: 'READY' },
        orderBy: { bracketMatchId: 'asc' },
      });
      expect(semifinals).toHaveLength(2);
      for (const semi of semifinals) {
        await playMatch(semi);
      }

      const final = await prisma.match.findFirstOrThrow({
        where: { tournamentId: tournament.id, state: 'READY' },
        orderBy: [{ round: 'desc' }, { createdAt: 'asc' }],
      });
      const finalResult = await playMatch(final);

      const champion = await prisma.tournament.findUniqueOrThrow({ where: { roomId } });
      expect(champion.state).toBe('COMPLETED');
      expect(champion.championId).toBe(finalResult.winnerId);

      const roomState = await prisma.room.findUniqueOrThrow({ where: { id: roomId } });
      expect(roomState.state).toBe('COMPLETED');
    } finally {
      for (const member of members) {
        member.socket.disconnect();
        await destroySession(member.token, { secret: ENV.SESSION_SECRET, prisma });
      }
      if (roomId) await prisma.room.deleteMany({ where: { id: roomId } });
    }
  }, 600_000);
});
