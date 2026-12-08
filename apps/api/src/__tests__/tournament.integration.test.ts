import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildServer } from '../server.js';
import { createSession, destroySession } from '../lib/session.js';
import { createRoom, joinRoom } from '../lib/rooms.js';
import { closePrisma, createPrismaClient } from '../lib/prisma.js';
import { importCatalog } from '../lib/catalog.js';
import { TeamService } from '../team/service.js';
import { TournamentService } from '../tournament/service.js';
import type { PrismaClient } from '../lib/prisma.js';
import type { AppEnv } from '../config.js';

/**
 * Teste de integração do torneio persistido (Fase 6 — RF-22 a RF-25).
 *
 * Cobre: configuração do formato antes do início, geração da chave a partir
 * do estado do banco, persistência da chave, aplicação idempotente do
 * resultado e atualização da classificação.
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

interface MemberFixture {
  token: string;
  sessionId: string;
  memberId: string;
}

describeDb('Torneio persistido (Fase 6)', () => {
  let prisma: PrismaClient;
  let app: Awaited<ReturnType<typeof buildServer>>;
  let eligible: Array<{ pokemonId: string; baseSpecies: string; presetId: string }> = [];

  beforeAll(async () => {
    prisma = createPrismaClient({ connectionString: databaseUrl, schema: databaseSchema });
    app = await buildServer(ENV);
    await app.ready();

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

  /** Sala com dois participantes e equipes confirmadas. */
  async function setupRoomWithConfirmedTeams(): Promise<{
    roomId: string;
    members: MemberFixture[];
  }> {
    const teams = new TeamService({ prisma });
    const room = await createRoom({ secret: ENV.INVITE_CODE_SECRET, prisma });

    const members: MemberFixture[] = [];
    for (let index = 0; index < 2; index += 1) {
      const { token, session } = await createSession({ secret: ENV.SESSION_SECRET, prisma });
      await joinRoom(room.code, { sessionId: session.id, prisma });
      const memberRow = await prisma.member.findFirstOrThrow({ where: { userId: session.id } });
      members.push({ token, sessionId: session.id, memberId: memberRow.id });
    }

    await prisma.room.update({
      where: { id: room.id },
      data: {
        state: 'TEAM_BUILD',
        rules: { teamSize: TEAM_SIZE, formatId: ENV.SHOWDOWN_FORMAT_ID },
      },
    });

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

    return { roomId: room.id, members };
  }

  async function cleanup(roomId: string, members: MemberFixture[]): Promise<void> {
    for (const member of members) {
      await destroySession(member.token, { secret: ENV.SESSION_SECRET, prisma });
    }
    await prisma.room.deleteMany({ where: { id: roomId } });
  }

  it('configura o formato e gera a chave persistida a partir do banco', async () => {
    const { roomId, members } = await setupRoomWithConfirmedTeams();
    const tournaments = new TournamentService({ prisma });

    const configured = await tournaments.configure({
      roomId,
      memberId: members[0]!.memberId,
      format: 'ELIMINATION',
    });
    expect(configured.format).toBe('ELIMINATION');
    expect(configured.state).toBe('PENDING');

    const started = await tournaments.start({
      roomId,
      memberId: members[0]!.memberId,
      seed: 'seed-1',
    });
    expect(started.state).toBe('IN_PROGRESS');
    expect(started.bracket.length).toBeGreaterThan(0);

    // A chave fica persistida (RF-23).
    const stored = await prisma.tournament.findUniqueOrThrow({ where: { roomId } });
    expect(stored.state).toBe('IN_PROGRESS');
    expect(stored.seed).toBe('seed-1');
    expect((stored.participants as unknown[]).length).toBe(2);
    expect((stored.bracket as { rounds?: unknown[] }).rounds?.length).toBeGreaterThan(0);

    // As partidas da primeira rodada existem e estão prontas.
    const matches = await prisma.match.findMany({ where: { tournamentId: stored.id } });
    expect(matches).toHaveLength(1);
    expect(matches[0]?.state).toBe('READY');
    expect(matches[0]?.bracketMatchId).toBe('R1M1');

    // A sala entra no estado de torneio.
    const room = await prisma.room.findUniqueOrThrow({ where: { id: roomId } });
    expect(room.state).toBe('TOURNAMENT');

    await cleanup(roomId, members);
  }, 120_000);

  it('trava o formato depois do início (RF-22)', async () => {
    const { roomId, members } = await setupRoomWithConfirmedTeams();
    const tournaments = new TournamentService({ prisma });

    await tournaments.configure({ roomId, memberId: members[0]!.memberId, format: 'ELIMINATION' });
    await tournaments.start({ roomId, memberId: members[0]!.memberId });

    await expect(
      tournaments.configure({
        roomId,
        memberId: members[0]!.memberId,
        format: 'ROUND_ROBIN',
      }),
    ).rejects.toThrow(/travado/i);

    await cleanup(roomId, members);
  }, 120_000);

  it('recusa início com equipe não confirmada', async () => {
    const { roomId, members } = await setupRoomWithConfirmedTeams();
    const tournaments = new TournamentService({ prisma });

    await tournaments.configure({ roomId, memberId: members[0]!.memberId, format: 'ROUND_ROBIN' });

    // A equipe do segundo participante volta para rascunho.
    await prisma.team.updateMany({
      where: { roomId, memberId: members[1]!.memberId },
      data: { state: 'DRAFTING' },
    });

    await expect(
      tournaments.start({ roomId, memberId: members[0]!.memberId }),
    ).rejects.toThrow(/não está confirmada/i);

    const stored = await prisma.tournament.findUniqueOrThrow({ where: { roomId } });
    expect(stored.state).toBe('PENDING');
    const matches = await prisma.match.findMany({ where: { tournamentId: stored.id } });
    expect(matches).toHaveLength(0);

    await cleanup(roomId, members);
  }, 120_000);

  it('aplica o resultado uma única vez e atualiza a classificação (RF-24/RF-25)', async () => {
    const { roomId, members } = await setupRoomWithConfirmedTeams();
    const tournaments = new TournamentService({ prisma });

    await tournaments.configure({ roomId, memberId: members[0]!.memberId, format: 'ROUND_ROBIN' });
    await tournaments.start({ roomId, memberId: members[0]!.memberId });

    const stored = await prisma.tournament.findUniqueOrThrow({ where: { roomId } });
    const match = await prisma.match.findFirstOrThrow({
      where: { tournamentId: stored.id },
      orderBy: { createdAt: 'asc' },
    });

    // Resultado final confirmado pelo simulador.
    await prisma.match.update({
      where: { id: match.id },
      data: { state: 'COMPLETED', winnerId: match.p1MemberId },
    });

    const applied = await tournaments.applyResult(match.id);
    expect(applied).not.toBeNull();

    const standings = applied!.snapshot.standings;
    const winner = standings.find((row) => row.memberId === match.p1MemberId);
    const loser = standings.find((row) => row.memberId === match.p2MemberId);
    expect(winner?.points).toBe(3);
    expect(winner?.wins).toBe(1);
    expect(loser?.losses).toBe(1);

    // Aplicar de novo é recusado (idempotência).
    await expect(tournaments.applyResult(match.id)).rejects.toThrow(/já foi aplicado/i);

    const persisted = await prisma.match.findUniqueOrThrow({ where: { id: match.id } });
    expect(persisted.resultAppliedAt).not.toBeNull();

    // A classificação persistida tem os pontos.
    const tournamentRow = await prisma.tournament.findUniqueOrThrow({ where: { roomId } });
    const rows = tournamentRow.standings as unknown as Array<{ memberId: string; points: number }>;
    expect(rows.find((row) => row.memberId === match.p1MemberId)?.points).toBe(3);

    await cleanup(roomId, members);
  }, 120_000);

  it('expõe o torneio pelas rotas HTTP', async () => {
    const { roomId, members } = await setupRoomWithConfirmedTeams();

    const configure = await app.inject({
      method: 'POST',
      url: `/api/rooms/${roomId}/tournament`,
      headers: { cookie: `pd_session=${members[0]!.token}` },
      payload: { format: 'ELIMINATION' },
    });
    expect(configure.statusCode).toBe(200);
    expect(configure.json().data.format).toBe('ELIMINATION');

    const start = await app.inject({
      method: 'POST',
      url: `/api/rooms/${roomId}/tournament/start`,
      headers: { cookie: `pd_session=${members[0]!.token}` },
      payload: {},
    });
    expect(start.statusCode).toBe(200);
    expect(start.json().data.state).toBe('IN_PROGRESS');

    const snapshot = await app.inject({
      method: 'GET',
      url: `/api/rooms/${roomId}/tournament`,
      headers: { cookie: `pd_session=${members[0]!.token}` },
    });
    expect(snapshot.statusCode).toBe(200);
    expect(snapshot.json().data.bracket.length).toBeGreaterThan(0);

    await cleanup(roomId, members);
  }, 120_000);
});
