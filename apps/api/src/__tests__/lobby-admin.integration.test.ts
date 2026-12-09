import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CLIENT_EVENTS, SERVER_EVENTS, type AckResult, type RoomSnapshot } from '@pokemon-draft/shared';
import type { FastifyInstance } from 'fastify';
import { io as ioClient, type Socket as ClientSocket } from 'socket.io-client';
import { buildServer } from '../server.js';
import { createSession, destroySession } from '../lib/session.js';
import { createRoom, joinRoom } from '../lib/rooms.js';
import { closePrisma, createPrismaClient } from '../lib/prisma.js';
import { importCatalog } from '../lib/catalog.js';
import { BattleService } from '../battle/service.js';
import { TeamService } from '../team/service.js';
import type { PrismaClient } from '../lib/prisma.js';
import type { AppEnv } from '../config.js';

/**
 * Lobby administrativo + preset manual + aviso de decisão expirada.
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

function chooseFromRequest(request: Record<string, unknown>): string {
  if (request.wait === true) return 'pass';
  const side = request.side as { pokemon?: Array<{ active?: boolean; condition?: string }> } | undefined;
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
  if (request.forceSwitch !== undefined) return benchPick() ?? 'pass';
  const active = request.active as Array<{ moves?: Array<{ disabled?: boolean }> }> | undefined;
  const moves = active?.[0]?.moves;
  if (Array.isArray(moves)) {
    for (let i = 0; i < moves.length; i += 1) {
      if (moves[i]?.disabled !== true) return `move ${i + 1}`;
    }
  }
  return 'default';
}

describeDb('Lobby administrativo, preset manual e timeout de decisão', () => {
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

  function emitWithAck<T>(socket: ClientSocket, event: string, payload: unknown): Promise<AckResult<T>> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`timeout em ${event}`)), 30_000);
      socket.emit(event, payload, (result: AckResult<T>) => {
        clearTimeout(timer);
        resolve(result);
      });
    });
  }

  async function setupRoom(count: number): Promise<{ roomId: string; members: MemberSession[] }> {
    const room = await createRoom({ secret: ENV.INVITE_CODE_SECRET, prisma });
    const members: MemberSession[] = [];
    for (let i = 0; i < count; i += 1) {
      const { token, session } = await createSession({ secret: ENV.SESSION_SECRET, prisma });
      await joinRoom(room.code, { sessionId: session.id, prisma });
      const member = await prisma.member.findFirstOrThrow({ where: { userId: session.id } });
      const socket = connect(token);
      await new Promise<void>((resolve, reject) => {
        socket.on('connect', () => resolve());
        socket.on('connect_error', reject);
      });
      const ack = await emitWithAck(socket, CLIENT_EVENTS.ROOM_JOIN, { roomId: room.id });
      expect(ack.ok).toBe(true);
      members.push({ token, sessionId: session.id, memberId: member.id, socket });
    }
    return { roomId: room.id, members };
  }

  async function cleanup(roomId: string, members: MemberSession[]): Promise<void> {
    for (const member of members) {
      member.socket.disconnect();
      await destroySession(member.token, { secret: ENV.SESSION_SECRET, prisma });
    }
    await prisma.room.deleteMany({ where: { id: roomId } });
  }

  it('anfitrião remove participante no lobby; não-anfitrião é recusado', async () => {
    const { roomId, members } = await setupRoom(3);
    const [host, guest, other] = members as [MemberSession, MemberSession, MemberSession];
    try {
      const forbidden = await emitWithAck(guest.socket, CLIENT_EVENTS.ROOM_REMOVE_MEMBER, {
        memberId: other.memberId,
      });
      expect(forbidden.ok).toBe(false);
      if (!forbidden.ok) expect(forbidden.error.code).toBe('FORBIDDEN');

      const removedNotice = new Promise<{ code?: string }>((resolve) => {
        guest.socket.on(SERVER_EVENTS.SYSTEM_ERROR, (p: { code?: string }) => resolve(p));
      });

      const ack = await emitWithAck(host.socket, CLIENT_EVENTS.ROOM_REMOVE_MEMBER, {
        memberId: guest.memberId,
      });
      expect(ack.ok).toBe(true);

      const notice = await Promise.race([
        removedNotice,
        new Promise<never>((_r, reject) => setTimeout(() => reject(new Error('sem aviso de remoção')), 10_000)),
      ]);
      expect(notice.code).toBe('REMOVED_FROM_ROOM');

      const snapshotAck = await emitWithAck<RoomSnapshot>(host.socket, CLIENT_EVENTS.ROOM_JOIN, { roomId });
      expect(snapshotAck.ok).toBe(true);
      if (snapshotAck.ok) {
        expect(snapshotAck.data.members.map((m) => m.id)).not.toContain(guest.memberId);
        expect(snapshotAck.data.members).toHaveLength(2);
        // Presença real: o anfitrião conectado aparece como conectado.
        expect(snapshotAck.data.members.find((m) => m.id === host.memberId)?.isConnected).toBe(true);
      }

      await cleanup(roomId, members);
    } catch (error) {
      await cleanup(roomId, members);
      throw error;
    }
  }, 120_000);

  it('anfitrião fecha a sala no lobby (CANCELLED)', async () => {
    const { roomId, members } = await setupRoom(2);
    const host = members[0]!;
    try {
      const ack = await emitWithAck(host.socket, CLIENT_EVENTS.ROOM_CLOSE, {});
      expect(ack.ok).toBe(true);

      const snapshotAck = await emitWithAck<RoomSnapshot>(host.socket, CLIENT_EVENTS.ROOM_JOIN, { roomId });
      expect(snapshotAck.ok).toBe(true);
      if (snapshotAck.ok) expect(snapshotAck.data.state).toBe('CANCELLED');

      await cleanup(roomId, members);
    } catch (error) {
      await cleanup(roomId, members);
      throw error;
    }
  }, 120_000);

  it('preset manual válido entra no detalhe da espécie; inválido é recusado', async () => {
    const room = await createRoom({ secret: ENV.INVITE_CODE_SECRET, prisma });
    const { token, session } = await createSession({ secret: ENV.SESSION_SECRET, prisma });
    await joinRoom(room.code, { sessionId: session.id, prisma });
    try {
      const preset = await prisma.preset.findFirstOrThrow({
        where: { validatedAt: { not: null }, pokemonId: { not: null }, isAutomatic: true },
      });
      const pokemonId = preset.pokemonId!;
      const sourceSet = (preset.species ?? {}) as { moves?: string[]; species?: string };

      const created = await app.inject({
        method: 'POST',
        url: `/api/pokemon/${pokemonId}/presets`,
        headers: { cookie: `pd_session=${token}` },
        payload: {
          name: 'Manual de teste',
          set: { species: sourceSet.species, moves: sourceSet.moves ?? ['Tackle'] },
        },
      });
      expect(created.statusCode, created.body).toBe(200);
      expect(created.json().data.source).toBe('manual');
      expect(created.json().data.valid).toBe(true);

      const detail = await app.inject({ method: 'GET', url: `/api/pokemon/${pokemonId}` });
      expect(detail.json().data.presets.some((p: { id: string }) => p.id === created.json().data.id)).toBe(true);

      const invalid = await app.inject({
        method: 'POST',
        url: `/api/pokemon/${pokemonId}/presets`,
        headers: { cookie: `pd_session=${token}` },
        payload: { set: { moves: ['GolpeQueNaoExisteXYZ'] } },
      });
      expect(invalid.statusCode).toBe(400);
    } finally {
      await destroySession(token, { secret: ENV.SESSION_SECRET, prisma });
      await prisma.room.deleteMany({ where: { id: room.id } });
    }
  }, 120_000);

  it('decisão expirada emite aviso público e a batalha conclui', async () => {
    const teams = new TeamService({ prisma });
    const { roomId, members } = await setupRoom(2);
    const [p1, p2] = members as [MemberSession, MemberSession];
    try {
      await prisma.room.update({
        where: { id: roomId },
        data: { state: 'TEAM_BUILD', rules: { teamSize: 6, formatId: ENV.SHOWDOWN_FORMAT_ID } },
      });

      const presets = await prisma.preset.findMany({
        where: { validatedAt: { not: null }, pokemonId: { not: null }, isAutomatic: true },
        orderBy: { pokemonId: 'asc' },
      });
      const catalog = await prisma.pokemonCatalog.findMany({
        where: { id: { in: presets.map((p) => p.pokemonId!) } },
        select: { id: true, baseSpecies: true },
      });
      const baseById = new Map(catalog.map((c) => [c.id, c.baseSpecies]));
      const eligible: Array<{ pokemonId: string; baseSpecies: string }> = [];
      const seen = new Set<string>();
      for (const preset of presets) {
        const base = baseById.get(preset.pokemonId!);
        if (!base || seen.has(base)) continue;
        seen.add(base);
        eligible.push({ pokemonId: preset.pokemonId!, baseSpecies: base });
        if (eligible.length >= 12) break;
      }
      expect(eligible.length).toBe(12);

      for (const [index, member] of members.entries()) {
        const slice = eligible.slice(index * 6, index * 6 + 6);
        let position = 0;
        for (const entry of slice) {
          await prisma.lot.create({
            data: {
              roomId,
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
        const roster = await teams.getRoster(roomId, member.memberId);
        for (const slot of roster) {
          await teams.selectPreset({ roomId, memberId: member.memberId, pokemonId: slot.pokemonId, presetId: slot.presets[0]!.id });
        }
        const view = await teams.buildTeamView(roomId, member.memberId);
        await teams.confirmTeam({ roomId, memberId: member.memberId, teamVersion: view.version });
      }

      const publicEvents: Array<{ type: string; payload: unknown }> = [];
      let resolveEnded!: (value: unknown) => void;
      const ended = new Promise<unknown>((resolve) => { resolveEnded = resolve; });
      let counter = 0;
      const battles = new BattleService({
        prisma,
        decisionTimeoutMs: 300,
        emitter: {
          public: (_roomId, _matchId, event, payload) => {
            publicEvents.push({ type: event, payload });
            if (event === 'ended') resolveEnded(payload);
          },
          private: async (_roomId, matchId, memberId, event, payload) => {
            if (event !== 'request' || memberId !== p2.memberId) return;
            counter += 1;
            await battles.submitChoice({
              matchId,
              memberId,
              choice: chooseFromRequest(payload as Record<string, unknown>),
              operationId: `timeout-test:${counter}`,
            }).catch(() => undefined);
          },
        },
      });

      const started = await battles.startBattle({ roomId, p1MemberId: p1.memberId, p2MemberId: p2.memberId });
      await Promise.race([
        ended,
        new Promise<never>((_r, reject) => setTimeout(() => reject(new Error('batalha não concluiu')), 180_000)),
      ]);
      expect(started.matchId).toBeTruthy();

      const timeouts = publicEvents.filter((e) => e.type === 'decision-timeout');
      expect(timeouts.length).toBeGreaterThan(0);
      expect(
        timeouts.some((e) => (e.payload as { memberId?: string }).memberId === p1.memberId),
      ).toBe(true);
    } finally {
      await cleanup(roomId, members);
    }
  }, 300_000);
});
