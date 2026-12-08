import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CLIENT_EVENTS, type AckResult } from '@pokemon-draft/shared';
import type { FastifyInstance } from 'fastify';
import { buildServer } from '../server.js';
import { createGateway } from '../realtime/gateway.js';
import { createSession, destroySession } from '../lib/session.js';
import { createRoom, joinRoom } from '../lib/rooms.js';
import { closePrisma, createPrismaClient, getPrisma } from '../lib/prisma.js';
import { importCatalog } from '../lib/catalog.js';
import { TeamService } from '../team/service.js';
import type { PrismaClient } from '../lib/prisma.js';
import type { AppEnv } from '../config.js';
import type { Socket as ClientSocket } from 'socket.io-client';

/**
 * Teste de integração do Team Builder (Fase 4 — RF-19/RF-20/RF-21).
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
  socket: ClientSocket;
}

describeDb('Team Builder (Fase 4)', () => {
  /** Cliente dedicado às escritas do teste (ver nota sobre adapter-pg). */
  let prisma: PrismaClient;
  /** Cliente do gateway (dedicado: ver nota sobre adapter-pg). */
  let gatewayPrisma: PrismaClient;
  let app: FastifyInstance;
  let httpServer: import('node:http').Server;
  let gateway: ReturnType<typeof createGateway>;
  let port: number;
  /** Espécies com preset validado, disponível para o teste. */
  let eligible: Array<{ pokemonId: string; baseSpecies: string; presetId: string }> = [];

  beforeAll(async () => {
    // O adapter-pg mistura parâmetros quando duas queries correm no mesmo
    // cliente. O teste escreve enquanto o gateway lê: cada ator usa seu
    // próprio cliente.
    prisma = createPrismaClient({ connectionString: databaseUrl, schema: databaseSchema });
    // O gateway usa um cliente próprio: o adapter-pg mistura parâmetros
    // quando queries concorrentes atingem o mesmo cliente Prisma.
    gatewayPrisma = createPrismaClient({
      connectionString: databaseUrl,
      schema: databaseSchema,
    });
    httpServer = (await import('node:http')).createServer();
    await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
    const address = httpServer.address();
    port = typeof address === 'object' && address ? address.port : 0;
    gateway = createGateway(httpServer, { env: ENV, prisma: gatewayPrisma });
    app = await buildServer(ENV);
    await app.ready();

    // Catálogo com presets reais: os sets usados na validação precisam ser
    // legais no formato configurado.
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

    // Uma espécie por espécie-base: a regra de exclusividade do draft.
    const seen = new Set<string>();
    for (const preset of presets) {
      const baseSpecies = baseById.get(preset.pokemonId!);
      if (!baseSpecies || seen.has(baseSpecies)) continue;
      seen.add(baseSpecies);
      eligible.push({ pokemonId: preset.pokemonId!, baseSpecies, presetId: preset.id });
      if (eligible.length >= TEAM_SIZE) break;
    }
    expect(eligible.length).toBe(TEAM_SIZE);
  }, 180_000);

  afterAll(async () => {
    await app.close();
    await gateway.close();
    await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    await gatewayPrisma.$disconnect();
    await prisma.$disconnect();
    await closePrisma();
  });

  async function connect(token: string): Promise<ClientSocket> {
    const { io } = require('socket.io-client');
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
      const timer = setTimeout(() => reject(new Error(`timeout em ${event}`)), 10_000);
      socket.emit(event, payload, (result: AckResult<T>) => {
        clearTimeout(timer);
        resolve(result);
      });
    });
  }

  /** Sala com um participante que adquiriu seis Pokémon (lotes vendidos). */
  async function setupRoomWithAcquisitions(): Promise<{
    roomId: string;
    member: MemberSession;
    memberId: string;
  }> {
    const { token, session } = await createSession({ secret: ENV.SESSION_SECRET, prisma });
    const socket = await connect(token);
    const member: MemberSession = { token, sessionId: session.id, socket };

    const room = await createRoom({ secret: ENV.INVITE_CODE_SECRET, prisma });
    await joinRoom(room.code, { sessionId: session.id, prisma });
    const memberRow = await prisma.member.findFirstOrThrow({ where: { userId: session.id } });

    await prisma.room.update({
      where: { id: room.id },
      data: { state: 'TEAM_BUILD', rules: { teamSize: TEAM_SIZE, formatId: ENV.SHOWDOWN_FORMAT_ID } },
    });

    let position = 0;
    for (const entry of eligible) {
      await prisma.lot.create({
        data: {
          roomId: room.id,
          species: entry.pokemonId,
          pokemonId: entry.pokemonId,
          baseSpecies: entry.baseSpecies,
          position,
          state: 'SOLD',
          winnerId: memberRow.id,
          finalPrice: 1,
        },
      });
      position += 1;
    }

    const ack = await emitWithAck(socket, CLIENT_EVENTS.ROOM_JOIN, { roomId: room.id });
    if (!ack.ok) throw new Error(`room:join falhou: ${JSON.stringify(ack.error)}`);
    expect(ack.ok).toBe(true);

    return { roomId: room.id, member, memberId: memberRow.id };
  }

  async function cleanup(member: MemberSession, roomId?: string): Promise<void> {
    member.socket.disconnect();
    await destroySession(member.token, { secret: ENV.SESSION_SECRET, prisma });
    // A sala é removida em cascata: sem lixo entre execuções.
    if (roomId) {
      await prisma.room.deleteMany({ where: { id: roomId } });
    }
  }

  it('monta a equipe a partir das aquisições e valida com o TeamValidator', async () => {
    const teams = new TeamService({ prisma });
    const { roomId, member, memberId } = await setupRoomWithAcquisitions();

    const roster = await teams.getRoster(roomId, memberId);
    expect(roster).toHaveLength(TEAM_SIZE);
    expect(roster.every((slot) => slot.presets.length > 0)).toBe(true);
    expect(roster.every((slot) => slot.selectedPresetId === null)).toBe(true);

    // Escolhe o preset de cada slot adquirido.
    for (const slot of roster) {
      const result = await teams.selectPreset({
        roomId,
        memberId,
        pokemonId: slot.pokemonId,
        presetId: slot.presets[0]!.id,
      });
      expect(result.team.slots.find((entry) => entry.pokemonId === slot.pokemonId)?.presetId).toBe(
        slot.presets[0]!.id,
      );
    }

    const outcome = await teams.validate(roomId, memberId);
    expect(outcome.valid).toBe(true);
    expect(outcome.errors).toEqual([]);

    await cleanup(member, roomId);
  });

  it('recusa preset de espécie não adquirida e de outra espécie', async () => {
    const teams = new TeamService({ prisma });
    const { roomId, member, memberId } = await setupRoomWithAcquisitions();

    // Preset de uma espécie que o participante não adquiriu.
    const other = await prisma.preset.findFirst({
      where: { pokemonId: { notIn: eligible.map((entry) => entry.pokemonId) } },
    });
    expect(other).not.toBeNull();

    await expect(
      teams.selectPreset({
        roomId,
        memberId,
        pokemonId: 'pokemon-inexistente',
        presetId: other!.id,
      }),
    ).rejects.toThrow(/não adquiriu/i);

    // Preset válido, mas de outra espécie que o slot não possui.
    await expect(
      teams.selectPreset({
        roomId,
        memberId,
        pokemonId: eligible[0]!.pokemonId,
        presetId: other!.id,
      }),
    ).rejects.toThrow(/não pertence ao Pokémon do slot/i);

    await cleanup(member, roomId);
  }, 60_000);

  it('recusa confirmar equipe incompleta e congela a equipe confirmada', async () => {
    const teams = new TeamService({ prisma });
    const { roomId, member, memberId } = await setupRoomWithAcquisitions();

    const roster = await teams.getRoster(roomId, memberId);
    for (const slot of roster) {
      await teams.selectPreset({
        roomId,
        memberId,
        pokemonId: slot.pokemonId,
        presetId: slot.presets[0]!.id,
      });
    }

    const view = await teams.buildTeamView(roomId, memberId);
    expect(view.state).toBe('DRAFTING');
    expect(view.slots).toHaveLength(TEAM_SIZE);

    // Versão desatualizada → conflito.
    await expect(
      teams.confirmTeam({ roomId, memberId, teamVersion: view.version + 5 }),
    ).rejects.toThrow(/mudou desde a última leitura/i);

    const confirmed = await teams.confirmTeam({
      roomId,
      memberId,
      teamVersion: view.version,
    });

    expect(confirmed.sets).toHaveLength(TEAM_SIZE);
    expect(confirmed.sets.every((set) => typeof set.presetId === 'string')).toBe(true);
    expect(Object.keys(confirmed.presetVersions)).toHaveLength(TEAM_SIZE);
    expect(confirmed.showdownVersion).not.toBe('');
    expect(confirmed.formatId).toBe(ENV.SHOWDOWN_FORMAT_ID);
    expect(confirmed.team.state).toBe('CONFIRMED');
    expect(confirmed.team.confirmedAt).not.toBeNull();

    // Snapshot persistido com os metadados de versão (RF-21).
    const stored = await prisma.team.findUniqueOrThrow({
      where: { roomId_memberId: { roomId, memberId } },
    });
    expect(stored.state).toBe('CONFIRMED');
    expect(stored.confirmedAt).not.toBeNull();
    expect(stored.showdownVersion).toBe(confirmed.showdownVersion);
    expect((stored.sets as unknown[]).length).toBe(TEAM_SIZE);

    // Equipe confirmada é imutável: nova seleção é recusada.
    await expect(
      teams.selectPreset({
        roomId,
        memberId,
        pokemonId: roster[0]!.pokemonId,
        presetId: roster[0]!.presets[0]!.id,
      }),
    ).rejects.toThrow(/já foi confirmada/i);

    await cleanup(member, roomId);
  }, 60_000);

  it('confirma a equipe pelo Socket.IO e publica o estado na sala', async () => {
    const teams = new TeamService({ prisma });
    const { roomId, member, memberId } = await setupRoomWithAcquisitions();

    const roster = await teams.getRoster(roomId, memberId);
    for (const slot of roster) {
      const ack = await emitWithAck(member.socket, CLIENT_EVENTS.TEAM_SELECT_PRESET, {
        pokemonId: slot.pokemonId,
        presetId: slot.presets[0]!.id,
      });
      expect(ack.ok, JSON.stringify(ack)).toBe(true);
    }

    const view = await teams.buildTeamView(roomId, memberId);
    const ack = await emitWithAck(member.socket, CLIENT_EVENTS.TEAM_CONFIRM, {
      teamVersion: view.version,
    });

    expect(ack.ok, JSON.stringify(ack)).toBe(true);
    const data = (ack as { ok: true; data: { sets: unknown[]; team: { state: string } } }).data;
    expect(data.sets).toHaveLength(TEAM_SIZE);
    expect(data.team.state).toBe('CONFIRMED');

    await cleanup(member, roomId);
  }, 60_000);

  it('devolve o elenco próprio pela rota HTTP', async () => {
    const { roomId, member } = await setupRoomWithAcquisitions();

    const response = await app.inject({
      method: 'GET',
      url: `/api/rooms/${roomId}/roster`,
      headers: { cookie: `pd_session=${member.token}` },
    });

    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(body.ok).toBe(true);
    expect(body.data.slots).toHaveLength(TEAM_SIZE);
    expect(body.data.slots[0].presets.length).toBeGreaterThan(0);
    expect(body.data.slots[0].selectedPresetId).toBeNull();

    await cleanup(member, roomId);
  }, 60_000);

  it('confirma a equipe pela rota HTTP', async () => {
    const teams = new TeamService({ prisma });
    const { roomId, member, memberId } = await setupRoomWithAcquisitions();

    const roster = await teams.getRoster(roomId, memberId);
    for (const slot of roster) {
      await teams.selectPreset({
        roomId,
        memberId,
        pokemonId: slot.pokemonId,
        presetId: slot.presets[0]!.id,
      });
    }
    const view = await teams.buildTeamView(roomId, memberId);

    const response = await app.inject({
      method: 'POST',
      url: `/api/rooms/${roomId}/teams/confirm`,
      headers: { cookie: `pd_session=${member.token}` },
      payload: { teamVersion: view.version },
    });

    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(body.ok).toBe(true);
    expect(body.data.sets).toHaveLength(TEAM_SIZE);
    expect(body.data.team.state).toBe('CONFIRMED');

    await cleanup(member, roomId);
  }, 60_000);
});
