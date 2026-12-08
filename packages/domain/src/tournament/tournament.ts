/**
 * Regras puras do torneio (README RF-22 a RF-25).
 *
 * O serviço (`apps/api/src/tournament/service.ts`) cuida da persistência; aqui
 * ficam apenas as decisões: quem pode entrar, como a chave é montada, quando
 * o resultado pode ser aplicado e como o campeão é definido.
 */

import {
  generateEliminationBracket,
  type Bracket,
  type BracketMatch,
} from './bracket.js';
import {
  applyMatchResult,
  emptyStanding,
  rankStandings,
  type MatchResult,
  type Standing,
} from './standings.js';

export type TournamentFormat = 'ELIMINATION' | 'ROUND_ROBIN';

export type TournamentState = 'PENDING' | 'IN_PROGRESS' | 'COMPLETED' | 'CANCELLED';

/** Participante confirmado, com a equipe congelada. */
export interface TournamentParticipant {
  memberId: string;
  /** Estado da equipe do participante. */
  teamState: string;
}

/** Erro de regra de torneio, com código estável. */
export interface TournamentRuleError {
  code:
    | 'TOURNAMENT_NOT_FOUND'
    | 'TOURNAMENT_ALREADY_CONFIGURED'
    | 'TOURNAMENT_ALREADY_STARTED'
    | 'TOURNAMENT_FORMAT_LOCKED'
    | 'TOURNAMENT_NOT_ENOUGH_PARTICIPANTS'
    | 'TOURNAMENT_TEAM_NOT_FROZEN'
    | 'TOURNAMENT_MEMBER_NOT_IN_ROOM'
    | 'MATCH_NOT_IN_TOURNAMENT'
    | 'MATCH_NOT_FINISHED'
    | 'MATCH_RESULT_ALREADY_APPLIED'
    | 'TOURNAMENT_ALREADY_COMPLETED';
  message: string;
}

export interface TournamentRuleResult {
  ok: boolean;
  errors: TournamentRuleError[];
}

/**
 * Configuração do torneio (RF-22): o formato é escolhido antes do início e
 * fica travado depois que a primeira partida começa.
 */
export function checkTournamentConfiguration(input: {
  format: TournamentFormat;
  currentState: TournamentState;
  /** true quando já existe uma partida do torneio. */
  hasMatches: boolean;
}): TournamentRuleResult {
  const errors: TournamentRuleError[] = [];

  if (input.currentState === 'COMPLETED' || input.currentState === 'CANCELLED') {
    errors.push({
      code: 'TOURNAMENT_ALREADY_COMPLETED',
      message: 'O torneio já foi encerrado.',
    });
    return { ok: false, errors };
  }

  // Depois do início, o formato é imutável (RF-22).
  if (input.currentState === 'IN_PROGRESS' || input.hasMatches) {
    errors.push({
      code: 'TOURNAMENT_FORMAT_LOCKED',
      message: 'O formato do torneio fica travado após o início.',
    });
    return { ok: false, errors };
  }

  return { ok: true, errors };
}

/**
 * Início do torneio (RF-21/RF-22): todos os participantes precisam ter a
 * equipe confirmada e ao menos dois participantes são necessários.
 */
export function checkTournamentStart(input: {
  participants: readonly TournamentParticipant[];
  currentState: TournamentState;
}): TournamentRuleResult {
  const errors: TournamentRuleError[] = [];

  if (input.currentState === 'IN_PROGRESS') {
    errors.push({
      code: 'TOURNAMENT_ALREADY_STARTED',
      message: 'O torneio já foi iniciado.',
    });
    return { ok: false, errors };
  }
  if (input.currentState === 'COMPLETED' || input.currentState === 'CANCELLED') {
    errors.push({
      code: 'TOURNAMENT_ALREADY_COMPLETED',
      message: 'O torneio já foi encerrado.',
    });
    return { ok: false, errors };
  }

  if (input.participants.length < 2) {
    errors.push({
      code: 'TOURNAMENT_NOT_ENOUGH_PARTICIPANTS',
      message: 'O torneio exige ao menos dois participantes.',
    });
  }

  for (const participant of input.participants) {
    if (participant.teamState !== 'CONFIRMED' && participant.teamState !== 'FROZEN') {
      errors.push({
        code: 'TOURNAMENT_TEAM_NOT_FROZEN',
        message: `A equipe do participante ${participant.memberId} não está confirmada.`,
      });
    }
  }

  return { ok: errors.length === 0, errors };
}

/** Partida do torneio pronta para ser disputada. */
export interface ScheduledMatch {
  /** Identificador estável dentro do torneio (ex.: "R1M1" ou "RR1M1"). */
  id: string;
  player1Id: string;
  player2Id: string;
  /** Rodada (1-based) — na eliminação direta, a rodada da chave. */
  round: number;
}

export interface EliminationSchedule {
  format: 'ELIMINATION';
  bracket: Bracket;
  /** Partidas da primeira rodada, com os dois participantes definidos. */
  firstRound: ScheduledMatch[];
}

export interface RoundRobinSchedule {
  format: 'ROUND_ROBIN';
  /** Todas as rodadas; cada participante enfrenta os outros uma vez. */
  rounds: ScheduledMatch[][];
}

export type TournamentSchedule = EliminationSchedule | RoundRobinSchedule;

/**
 * Monta a rodada inicial da eliminação direta (RF-23).
 *
 * A chave completa é determinística; só a primeira rodada tem os dois
 * participantes definidos — as demais dependem dos resultados.
 */
export function buildEliminationSchedule(participantIds: readonly string[]): EliminationSchedule {
  const bracket = generateEliminationBracket(participantIds);
  const firstRound = bracket.rounds[0] ?? [];

  const scheduled: ScheduledMatch[] = [];
  for (const match of firstRound) {
    if (match.bye) continue;
    if (!match.player1Id || !match.player2Id) continue;
    scheduled.push({
      id: match.id,
      player1Id: match.player1Id,
      player2Id: match.player2Id,
      round: match.round,
    });
  }

  return { format: 'ELIMINATION', bracket, firstRound: scheduled };
}

/**
 * Rodadas de pontos corridos (RF-24): todos contra todos, uma vez cada.
 * Determinística: a ordem dos participantes decide a ordem das rodadas.
 *
 * Método do círculo: um participante fica fixo e os demais giram. Com número
 * ímpar de participantes há um bye interno, que não vira partida.
 */
export function buildRoundRobinSchedule(participantIds: readonly string[]): RoundRobinSchedule {
  const ids = [...participantIds];
  const count = ids.length;
  if (count < 2) {
    return { format: 'ROUND_ROBIN', rounds: [] };
  }

  const hasBye = count % 2 === 1;
  const arr: Array<string | null> = hasBye ? [...ids, null] : [...ids];
  const slots = arr.length;

  const rounds: ScheduledMatch[][] = [];
  for (let roundIndex = 0; roundIndex < slots - 1; roundIndex += 1) {
    const round: ScheduledMatch[] = [];

    for (let i = 0; i < slots / 2; i += 1) {
      const player1Id = arr[i];
      const player2Id = arr[slots - 1 - i];
      if (!player1Id || !player2Id) continue;
      round.push({
        id: `RR${roundIndex + 1}M${round.length + 1}`,
        player1Id,
        player2Id,
        round: roundIndex + 1,
      });
    }

    if (round.length > 0) rounds.push(round);

    // Rotação: o primeiro fica fixo, o último vai para a segunda posição.
    const last = arr.pop();
    if (last !== undefined) arr.splice(1, 0, last);
  }

  return { format: 'ROUND_ROBIN', rounds };
}

/** Escolhe o formato do torneio e monta o cronograma correspondente. */
export function buildSchedule(
  format: TournamentFormat,
  participantIds: readonly string[],
): TournamentSchedule {
  return format === 'ELIMINATION'
    ? buildEliminationSchedule(participantIds)
    : buildRoundRobinSchedule(participantIds);
}

/**
 * Resolve o participante de um slot da chave: o vencedor da partida de
 * origem ou, quando a origem era um bye, o participante que recebeu o bye.
 */
function resolveSlot(
  bracket: Bracket,
  sourceId: string | null,
  winners: ReadonlyMap<string, string>,
): string | null {
  if (!sourceId) return null;

  const source = bracket.rounds.flat().find((match) => match.id === sourceId);
  if (!source) return null;
  if (source.bye) return source.player1Id ?? source.player2Id;

  return winners.get(sourceId) ?? null;
}

/**
 * Avança a chave da eliminação direta (RF-23): a rodada seguinte recebe os
 * vencedores da rodada atual. Retorna as partidas da rodada seguinte com os
 * dois participantes definidos (as partidas com bye não são disputadas).
 */
export function advanceEliminationRound(input: {
  bracket: Bracket;
  /** Vencedor por partida da chave (id da partida -> participante). */
  winners: ReadonlyMap<string, string>;
}): ScheduledMatch[] {
  const next: ScheduledMatch[] = [];

  for (const round of input.bracket.rounds) {
    for (const match of round) {
      if (!match.source1 && !match.source2) continue;

      const player1Id = resolveSlot(input.bracket, match.source1, input.winners);
      const player2Id = resolveSlot(input.bracket, match.source2, input.winners);
      if (!player1Id || !player2Id) continue;

      next.push({
        id: match.id,
        player1Id,
        player2Id,
        round: match.round,
      });
    }
  }

  return next;
}

/**
 * Resultado de uma partida do torneio, para aplicar à classificação.
 * A mesma partida não pode ser aplicada duas vezes (RF-25).
 */
export interface TournamentMatchOutcome {
  matchId: string;
  player1Id: string;
  player2Id: string;
  winnerId: string | null;
  isDraw: boolean;
}

/** Converte o resultado persistido no formato de pontuação. */
export function toMatchResult(outcome: TournamentMatchOutcome): MatchResult {
  if (outcome.isDraw) {
    return { player1Id: outcome.player1Id, player2Id: outcome.player2Id, outcome: 'DRAW' };
  }
  return {
    player1Id: outcome.player1Id,
    player2Id: outcome.player2Id,
    outcome: outcome.winnerId === outcome.player1Id ? 'P1_WIN' : 'P2_WIN',
  };
}

/**
 * Aplica um resultado à classificação (RF-24/RF-25).
 * `appliedMatchIds` garante idempotência: resultado repetido é recusado.
 */
export function applyTournamentResult(input: {
  standings: ReadonlyMap<string, Standing>;
  results: readonly MatchResult[];
  outcome: TournamentMatchOutcome;
  appliedMatchIds: ReadonlySet<string>;
}): {
  ok: boolean;
  error?: TournamentRuleError;
  standings: Map<string, Standing>;
  appliedMatchIds: Set<string>;
  result: MatchResult;
} {
  if (input.appliedMatchIds.has(input.outcome.matchId)) {
    return {
      ok: false,
      error: {
        code: 'MATCH_RESULT_ALREADY_APPLIED',
        message: 'O resultado desta partida já foi aplicado à classificação.',
      },
      standings: new Map(input.standings),
      appliedMatchIds: new Set(input.appliedMatchIds),
      result: toMatchResult(input.outcome),
    };
  }

  const result = toMatchResult(input.outcome);
  const standings = applyMatchResult(input.standings, result);
  const appliedMatchIds = new Set(input.appliedMatchIds);
  appliedMatchIds.add(input.outcome.matchId);

  return { ok: true, standings, appliedMatchIds, result };
}

/** Tabela ordenada com os critérios de desempate do RF-24. */
export function rankTournamentStandings(input: {
  standings: ReadonlyMap<string, Standing>;
  results: readonly MatchResult[];
}): ReturnType<typeof rankStandings> {
  return rankStandings(input);
}

/** Estado inicial da classificação para os participantes. */
export function initialStandings(participantIds: readonly string[]): Map<string, Standing> {
  const map = new Map<string, Standing>();
  for (const id of participantIds) map.set(id, emptyStanding(id));
  return map;
}

/**
 * Campeão do torneio (RF-23/RF-24):
 * - eliminação direta: o vencedor da final;
 * - pontos corridos: o primeiro da tabela; empate de pontos é resolvido
 *   pelos critérios de desempate (a tabela já vem ordenada).
 */
export function resolveChampion(input: {
  format: TournamentFormat;
  /** Campeão da final (eliminação direta). */
  finalWinnerId?: string | null;
  standings?: ReadonlyMap<string, Standing>;
  results?: readonly MatchResult[];
}): string | null {
  if (input.format === 'ELIMINATION') {
    return input.finalWinnerId ?? null;
  }

  const standings = input.standings ?? new Map<string, Standing>();
  const results = input.results ?? [];
  const rows = rankStandings({ standings, results });
  return rows[0]?.memberId ?? null;
}

/** Verifica se a partida pode ser usada para avançar/somar (RF-25). */
export function checkMatchResultUsage(input: {
  matchState: string;
  hasTournamentId: boolean;
  resultAlreadyApplied: boolean;
}): TournamentRuleResult {
  const errors: TournamentRuleError[] = [];

  if (!input.hasTournamentId) {
    errors.push({
      code: 'MATCH_NOT_IN_TOURNAMENT',
      message: 'A partida não pertence a um torneio.',
    });
    return { ok: false, errors };
  }

  if (input.matchState !== 'COMPLETED') {
    errors.push({
      code: 'MATCH_NOT_FINISHED',
      message: 'A partida ainda não foi finalizada pelo simulador.',
    });
  }

  if (input.resultAlreadyApplied) {
    errors.push({
      code: 'MATCH_RESULT_ALREADY_APPLIED',
      message: 'O resultado desta partida já foi aplicado à classificação.',
    });
  }

  return { ok: errors.length === 0, errors };
}

/** Partida de eliminação direta pronta, com os participantes já definidos. */
export function bracketMatchToScheduled(match: BracketMatch): ScheduledMatch | null {
  if (!match.player1Id || !match.player2Id) return null;
  return {
    id: match.id,
    player1Id: match.player1Id,
    player2Id: match.player2Id,
    round: match.round,
  };
}
