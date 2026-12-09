import type { StandingView, TournamentSnapshot } from '@pokemon-draft/shared';
import {
  advanceEliminationRound,
  applyTournamentResult,
  buildSchedule,
  checkMatchResultUsage,
  checkTournamentConfiguration,
  checkTournamentStart,
  initialStandings,
  rankTournamentStandings,
  resolveChampion,
  toMatchResult,
} from '@pokemon-draft/domain';
import type {
  TournamentFormat,
  TournamentMatchOutcome,
  TournamentRuleError,
  TournamentSchedule,
} from '@pokemon-draft/domain';
import type { Bracket, BracketMatch } from '@pokemon-draft/domain';
import { createSerialQueue, type SerialQueue } from '../lib/serial.js';
import { getPrisma } from '../lib/prisma.js';
import type { PrismaClient } from '../lib/prisma.js';
import { Prisma } from '../generated/prisma/client.js';
import { AppError } from '../lib/errors.js';

/**
 * Persistência do torneio (README RF-22 a RF-25).
 *
 * - O formato é escolhido pelo anfitrião **antes** do início e trava depois
 *   que a primeira partida começa (RF-22).
 * - A chave (ou o cronograma de pontos corridos) é gerada a partir do estado
 *   do banco — participantes com equipe confirmada — e **persistida**
 *   (RF-23).
 * - Uma partida só pode ser pontuada/avançar uma vez: a marcação
 *   `Match.resultAppliedAt` é a barreira no banco e a regra de domínio é a
 *   segunda barreira (RF-25).
 * - Nada avança antes do resultado final confirmado pelo simulador (RF-25).
 */

export interface TournamentServiceOptions {
  prisma?: PrismaClient;
  now?: () => Date;
}

export interface ConfigureTournamentInput {
  roomId: string;
  memberId: string;
  format: TournamentFormat;
}

export interface StartTournamentInput {
  roomId: string;
  memberId: string;
  /** Semente da chave; a mesma semente reproduz a mesma chave. */
  seed?: string;
}

/** Chave persistida: rodada, slot e origem de cada partida. */
interface PersistedBracket {
  rounds: Array<
    Array<{
      id: string;
      round: number;
      index: number;
      player1Id: string | null;
      player2Id: string | null;
      source1: string | null;
      source2: string | null;
      bye: boolean;
    }>
  >;
}

interface TournamentMatchRow {
  id: string;
  p1MemberId: string;
  p2MemberId: string;
  state: string;
  winnerId: string | null;
  bracketMatchId: string | null;
  round: number;
  resultAppliedAt: Date | null;
}

export class TournamentService {
  private readonly prisma: PrismaClient;
  private readonly now: () => Date;
  private readonly queue: SerialQueue;

  constructor(options: TournamentServiceOptions = {}) {
    this.prisma = options.prisma ?? getPrisma();
    this.now = options.now ?? (() => new Date());
    this.queue = createSerialQueue();
  }

  private serialize<T>(operation: () => Promise<T>): Promise<T> {
    return this.queue.run(operation);
  }

  /**
   * Escolhe o formato do torneio (RF-22).
   * Recusado quando o torneio já começou ou já tem partidas.
   */
  async configure(input: ConfigureTournamentInput): Promise<TournamentSnapshot> {
    return this.serialize(() => this.configureInternal(input));
  }

  private async configureInternal(input: ConfigureTournamentInput): Promise<TournamentSnapshot> {
    await this.requireRoomMember(input.roomId, input.memberId);

    const existing = await this.prisma.tournament.findUnique({
      where: { roomId: input.roomId },
      include: { _count: { select: { matches: true } } },
    });

    const check = checkTournamentConfiguration({
      format: input.format,
      currentState: (existing?.state ?? 'PENDING') as
        | 'PENDING'
        | 'IN_PROGRESS'
        | 'COMPLETED'
        | 'CANCELLED',
      hasMatches: (existing?._count.matches ?? 0) > 0,
    });
    if (!check.ok) {
      throw ruleError(check.errors[0]!);
    }

    if (existing) {
      await this.prisma.tournament.update({
        where: { id: existing.id },
        data: { format: input.format },
      });
    } else {
      await this.prisma.tournament.create({
        data: { roomId: input.roomId, format: input.format },
      });
    }

    return this.getSnapshotInternal(input.roomId);
  }

  /**
   * Inicia o torneio (RF-21/RF-22/RF-23).
   *
   * Todos os participantes precisam ter a equipe confirmada; a chave é gerada
   * a partir do estado do banco e persistida junto com as partidas.
   */
  async start(input: StartTournamentInput): Promise<TournamentSnapshot> {
    return this.serialize(() => this.startInternal(input));
  }

  private async startInternal(input: StartTournamentInput): Promise<TournamentSnapshot> {
    await this.requireRoomMember(input.roomId, input.memberId);

    const tournament = await this.prisma.tournament.findUnique({
      where: { roomId: input.roomId },
      include: { _count: { select: { matches: true } } },
    });
    if (!tournament) {
      throw new AppError('NOT_FOUND', 'Torneio não configurado.');
    }

    // Participantes: membros da sala com equipe confirmada. A ordem é
    // determinística (ordem de entrada) para a chave ser estável.
    const members = await this.prisma.member.findMany({
      where: { roomId: input.roomId },
      orderBy: { joinedAt: 'asc' },
      select: { id: true, teams: { select: { state: true } } },
    });

    const participants = members.map((entry) => ({
      memberId: entry.id,
      teamState: entry.teams[0]?.state ?? 'INCOMPLETE',
    }));

    const check = checkTournamentStart({
      participants,
      currentState: tournament.state as 'PENDING' | 'IN_PROGRESS' | 'COMPLETED' | 'CANCELLED',
    });
    if (!check.ok) {
      throw ruleError(check.errors[0]!);
    }

    const format = tournament.format as TournamentFormat;
    const participantIds = participants.map((entry) => entry.memberId);
    const schedule = buildSchedule(format, participantIds);
    const firstMatches =
      schedule.format === 'ELIMINATION' ? schedule.firstRound : (schedule.rounds[0] ?? []);

    await this.prisma.$transaction(async (tx) => {
      await tx.tournament.update({
        where: { id: tournament.id },
        data: {
          state: 'IN_PROGRESS',
          participants: participantIds as unknown as Prisma.InputJsonValue,
          bracket: serializeBracket(schedule) as unknown as Prisma.InputJsonValue,
          standings: [...initialStandings(participantIds).values()] as unknown as Prisma.InputJsonValue,
          startedAt: this.now(),
          ...(input.seed === undefined ? {} : { seed: input.seed }),
        },
      });

      for (const match of firstMatches) {
        await tx.match.create({
          data: {
            roomId: input.roomId,
            tournamentId: tournament.id,
            p1MemberId: match.player1Id,
            p2MemberId: match.player2Id,
            state: 'READY',
            bracketMatchId: match.id,
            round: match.round,
          },
        });
      }
    });

    await this.prisma.room.update({
      where: { id: input.roomId },
      data: { state: 'TOURNAMENT' },
    });

    return this.getSnapshotInternal(input.roomId);
  }

  /**
   * Aplica o resultado de uma partida do torneio (RF-24/RF-25).
   *
   * Idempotente: a mesma partida não soma pontos duas vezes — a barreira é
   * `Match.resultAppliedAt` (compare-and-swap no banco).
   */
  async applyResult(matchId: string): Promise<{ roomId: string; snapshot: TournamentSnapshot } | null> {
    return this.serialize(() => this.applyResultInternal(matchId));
  }

  private async applyResultInternal(
    matchId: string,
  ): Promise<{ roomId: string; snapshot: TournamentSnapshot } | null> {
    const match = await this.prisma.match.findUnique({ where: { id: matchId } });
    if (!match || !match.tournamentId) return null;

    const tournament = await this.prisma.tournament.findUnique({
      where: { id: match.tournamentId },
      include: { matches: { orderBy: [{ round: 'asc' }, { createdAt: 'asc' }] } },
    });
    if (!tournament) return null;

    const rows = tournament.matches as unknown as TournamentMatchRow[];

    const check = checkMatchResultUsage({
      matchState: match.state,
      hasTournamentId: Boolean(match.tournamentId),
      resultAlreadyApplied: match.resultAppliedAt !== null,
    });
    if (!check.ok) {
      throw ruleError(check.errors[0]!);
    }

    const outcome: TournamentMatchOutcome = {
      matchId: match.id,
      player1Id: match.p1MemberId,
      player2Id: match.p2MemberId,
      winnerId: match.winnerId,
      isDraw: match.winnerId === null,
    };

    const standings = readStandings(tournament.standings);
    const appliedMatchIds = new Set(
      rows.filter((row) => row.resultAppliedAt !== null).map((row) => row.id),
    );
    const previousResults = rows
      .filter((row) => row.resultAppliedAt !== null && row.id !== match.id)
      .map((row) =>
        toMatchResult({
          matchId: row.id,
          player1Id: row.p1MemberId,
          player2Id: row.p2MemberId,
          winnerId: row.winnerId,
          isDraw: row.winnerId === null,
        }),
      );

    const applied = applyTournamentResult({
      standings,
      results: previousResults,
      outcome,
      appliedMatchIds,
    });
    if (!applied.ok) {
      throw ruleError(applied.error!);
    }

    // Compare-and-swap: só a primeira aplicação marca a partida.
    const claimed = await this.prisma.match.updateMany({
      where: { id: match.id, resultAppliedAt: null, state: 'COMPLETED' },
      data: { resultAppliedAt: this.now() },
    });
    if (claimed.count === 0) {
      throw new AppError('CONFLICT', 'O resultado desta partida já foi aplicado.', 409, {
        code: 'MATCH_RESULT_ALREADY_APPLIED',
      });
    }

    const format = tournament.format as TournamentFormat;
    const participants = readParticipants(tournament.participants);
    const nextMatches =
      format === 'ELIMINATION'
        ? this.nextEliminationMatches(tournament.bracket, rows, outcome)
        : this.nextRoundRobinMatches(format, participants, rows, {
            matchId: match.id,
            round: match.round,
          });

    await this.prisma.$transaction(async (tx) => {
      await tx.tournament.update({
        where: { id: tournament.id },
        data: {
          standings: [...applied.standings.values()] as unknown as Prisma.InputJsonValue,
        },
      });

      for (const next of nextMatches) {
        await tx.match.create({
          data: {
            roomId: tournament.roomId,
            tournamentId: tournament.id,
            p1MemberId: next.player1Id,
            p2MemberId: next.player2Id,
            state: 'READY',
            bracketMatchId: next.id,
            round: next.round,
          },
        });
      }
    });

    // Campeão: final da eliminação direta ou primeiro da tabela.
    const results = [...previousResults, applied.result];
    const championId = await this.resolveChampionId(
      tournament.id,
      format,
      applied.standings,
      results,
    );
    if (championId) {
      await this.prisma.tournament.update({
        where: { id: tournament.id },
        data: { state: 'COMPLETED', championId, completedAt: this.now() },
      });
      await this.prisma.room.update({
        where: { id: tournament.roomId },
        data: { state: 'COMPLETED' },
      });
    }

    return {
      roomId: tournament.roomId,
      snapshot: await this.getSnapshotInternal(tournament.roomId),
    };
  }

  /** Snapshot do torneio (estado, chave e classificação). */
  async getSnapshot(roomId: string): Promise<TournamentSnapshot> {
    return this.serialize(() => this.getSnapshotInternal(roomId));
  }

  private async getSnapshotInternal(roomId: string): Promise<TournamentSnapshot> {
    const tournament = await this.prisma.tournament.findUnique({
      where: { roomId },
      include: { matches: { orderBy: [{ round: 'asc' }, { createdAt: 'asc' }] } },
    });
    if (!tournament) {
      return { format: 'ROUND_ROBIN', state: 'PENDING', championId: null, bracket: [], standings: [] };
    }

    const rows = tournament.matches as unknown as TournamentMatchRow[];
    const bracket = readBracket(tournament.bracket);
    const standings = readStandings(tournament.standings);
    const results = rows
      .filter((row) => row.resultAppliedAt !== null)
      .map((row) =>
        toMatchResult({
          matchId: row.id,
          player1Id: row.p1MemberId,
          player2Id: row.p2MemberId,
          winnerId: row.winnerId,
          isDraw: row.winnerId === null,
        }),
      );

    const ranked = rankTournamentStandings({ standings, results });

    return {
      format: tournament.format as TournamentFormat,
      state: tournament.state,
      championId: tournament.championId,
      bracket: bracket.rounds.map((round, index) => ({
        round: index + 1,
        matches: round.map((match) => {
          const persisted = rows.find((row) => row.bracketMatchId === match.id);
          return {
            id: match.id,
            matchId: persisted?.id ?? null,
            player1Id: match.player1Id,
            player2Id: match.player2Id,
            state: persisted?.state ?? 'PENDING',
            winnerId: persisted?.winnerId ?? null,
          };
        }),
      })),
      standings: ranked.map<StandingView>((row) => ({
        memberId: row.memberId,
        points: row.points,
        wins: row.wins,
        draws: row.draws,
        losses: row.losses,
      })),
    };
  }

  /** Participante do campeão: exige que ele esteja na sala. */
  private async requireRoomMember(roomId: string, memberId: string): Promise<void> {
    const room = await this.prisma.room.findUnique({ where: { id: roomId } });
    if (!room) {
      throw new AppError('NOT_FOUND', 'Sala não encontrada.');
    }
    const member = await this.prisma.member.findFirst({
      where: { id: memberId, roomId },
      select: { id: true },
    });
    if (!member) {
      throw new AppError('FORBIDDEN', 'Você não participa desta sala.');
    }
  }

  /**
   * Partidas da eliminação direta que ficaram prontas após um resultado.
   * A chave persistida é estática; os slots são resolvidos pelos vencedores.
   */
  private nextEliminationMatches(
    bracketJson: unknown,
    rows: readonly TournamentMatchRow[],
    outcome: TournamentMatchOutcome,
  ): Array<{ id: string; player1Id: string; player2Id: string; round: number }> {
    const bracket = readBracket(bracketJson);

    const winners = new Map<string, string>();
    for (const row of rows) {
      if (row.resultAppliedAt !== null && row.bracketMatchId && row.winnerId) {
        winners.set(row.bracketMatchId, row.winnerId);
      }
    }
    if (outcome.winnerId) {
      const applied = rows.find((row) => row.id === outcome.matchId);
      if (applied?.bracketMatchId) winners.set(applied.bracketMatchId, outcome.winnerId);
    }

    const created = new Set(
      rows.map((row) => row.bracketMatchId).filter((value): value is string => Boolean(value)),
    );

    return advanceEliminationRound({ bracket, winners }).filter(
      (match) => !created.has(match.id),
    );
  }

  /**
   * Próxima rodada de pontos corridos: só quando a rodada atual acabou.
   * O cronograma é regerado a partir dos participantes persistidos, então a
   * ordem das rodadas é sempre a mesma.
   */
  private nextRoundRobinMatches(
    format: TournamentFormat,
    participants: readonly string[],
    rows: readonly TournamentMatchRow[],
    applied: { matchId: string; round: number },
  ): Array<{ id: string; player1Id: string; player2Id: string; round: number }> {
    // A rodada atual ainda tem partidas pendentes (a partida aplicada entra
    // como pendente porque as linhas foram lidas antes do compare-and-swap).
    const pending = rows.some(
      (row) => row.round === applied.round && row.resultAppliedAt === null && row.id !== applied.matchId,
    );
    if (pending) return [];

    const schedule = buildSchedule(format, participants);
    const round = schedule.format === 'ROUND_ROBIN' ? schedule.rounds[applied.round] : undefined;
    if (!round) return [];

    const created = new Set(
      rows.map((row) => row.bracketMatchId).filter((value): value is string => Boolean(value)),
    );

    return round.filter((match) => !created.has(match.id));
  }

  /**
   * Campeão do torneio; `null` enquanto o torneio não termina.
   *
   * Eliminação direta: o vencedor da última rodada da chave.
   * Pontos corridos: o primeiro da tabela (desempate já aplicado).
   */
  private async resolveChampionId(
    tournamentId: string,
    format: TournamentFormat,
    standings: Map<string, { memberId: string; points: number; wins: number; draws: number; losses: number }>,
    results: Parameters<typeof resolveChampion>[0]['results'],
  ): Promise<string | null> {
    if (format === 'ELIMINATION') {
      const final = await this.prisma.match.findFirst({
        where: { tournamentId, winnerId: { not: null } },
        orderBy: [{ round: 'desc' }, { createdAt: 'asc' }],
        select: { winnerId: true, round: true },
      });
      if (!final?.winnerId) return null;

      // A final é a partida de maior rodada; o campeão só existe quando
      // todas as partidas do torneio acabaram.
      const pending = await this.prisma.match.count({
        where: { tournamentId, state: { not: 'COMPLETED' } },
      });
      if (pending > 0) return null;

      return resolveChampion({ format, finalWinnerId: final.winnerId, standings, results });
    }

    // Pontos corridos: o torneio termina quando todas as rodadas acabaram.
    const pending = await this.prisma.match.count({
      where: { tournamentId, state: { not: 'COMPLETED' } },
    });
    if (pending > 0) return null;

    return resolveChampion({ format, standings, results });
  }
}

/** Serializa a chave gerada para o JSON persistido. */
function serializeBracket(schedule: TournamentSchedule): PersistedBracket {
  if (schedule.format === 'ELIMINATION') {
    return {
      rounds: schedule.bracket.rounds.map((round) =>
        round.map((match) => ({
          id: match.id,
          round: match.round,
          index: match.index,
          player1Id: match.player1Id,
          player2Id: match.player2Id,
          source1: match.source1,
          source2: match.source2,
          bye: match.bye,
        })),
      ),
    };
  }

  // Pontos corridos: as rodadas viram a "chave" persistida.
  return {
    rounds: schedule.rounds.map((round) =>
      round.map((match, index) => ({
        id: match.id,
        round: match.round,
        index,
        player1Id: match.player1Id,
        player2Id: match.player2Id,
        source1: null,
        source2: null,
        bye: false,
      })),
    ),
  };
}

/** Lê a chave persistida. */
function readBracket(value: unknown): { rounds: BracketMatch[][] } {
  const parsed = (value ?? {}) as Partial<PersistedBracket>;
  const rounds = Array.isArray(parsed.rounds) ? parsed.rounds : [];
  return {
    rounds: rounds.map((round) =>
      round.map((match) => ({
        id: match.id,
        round: match.round,
        index: match.index,
        player1Id: match.player1Id ?? null,
        player2Id: match.player2Id ?? null,
        source1: match.source1 ?? null,
        source2: match.source2 ?? null,
        bye: match.bye === true,
      })),
    ),
  };
}

/** Lê a classificação persistida. */
function readStandings(value: unknown): Map<string, StandingView> {
  const rows = Array.isArray(value) ? (value as StandingView[]) : [];
  const map = new Map<string, StandingView>();
  for (const row of rows) {
    map.set(row.memberId, {
      memberId: row.memberId,
      points: row.points,
      wins: row.wins,
      draws: row.draws,
      losses: row.losses,
    });
  }
  return map;
}

/** Lê a lista de participantes persistida. */
function readParticipants(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((entry): entry is string => typeof entry === 'string');
}

/** Converte um erro de regra em `AppError` com o código estável. */
function ruleError(error: TournamentRuleError): AppError {
  const status = error.code === 'MATCH_RESULT_ALREADY_APPLIED' ? 409 : 400;
  return new AppError('INVALID_REQUEST', error.message, status, {
    code: error.code,
  });
}
