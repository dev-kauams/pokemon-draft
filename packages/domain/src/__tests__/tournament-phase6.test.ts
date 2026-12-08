import { describe, expect, it } from 'vitest';
import {
  advanceEliminationRound,
  applyTournamentResult,
  buildEliminationSchedule,
  buildRoundRobinSchedule,
  checkMatchResultUsage,
  checkTournamentConfiguration,
  checkTournamentStart,
  initialStandings,
  resolveChampion,
} from '../tournament/tournament.js';

describe('configuração do torneio (RF-22)', () => {
  it('aceita o formato antes do início', () => {
    const result = checkTournamentConfiguration({
      format: 'ELIMINATION',
      currentState: 'PENDING',
      hasMatches: false,
    });
    expect(result.ok).toBe(true);
  });

  it('trava o formato depois do início', () => {
    const started = checkTournamentConfiguration({
      format: 'ROUND_ROBIN',
      currentState: 'IN_PROGRESS',
      hasMatches: true,
    });
    expect(started.ok).toBe(false);
    expect(started.errors[0]?.code).toBe('TOURNAMENT_FORMAT_LOCKED');

    // Mesmo com o estado ainda pendente, a existência de partida trava.
    const withMatch = checkTournamentConfiguration({
      format: 'ROUND_ROBIN',
      currentState: 'PENDING',
      hasMatches: true,
    });
    expect(withMatch.errors[0]?.code).toBe('TOURNAMENT_FORMAT_LOCKED');
  });
});

describe('início do torneio (RF-21/RF-22)', () => {
  it('exige pelo menos dois participantes com equipe confirmada', () => {
    const result = checkTournamentStart({
      participants: [
        { memberId: 'a', teamState: 'CONFIRMED' },
        { memberId: 'b', teamState: 'DRAFTING' },
      ],
      currentState: 'PENDING',
    });
    expect(result.ok).toBe(false);
    const codes = result.errors.map((error) => error.code);
    expect(codes).toContain('TOURNAMENT_TEAM_NOT_FROZEN');
  });

  it('recusa início repetido', () => {
    const result = checkTournamentStart({
      participants: [
        { memberId: 'a', teamState: 'CONFIRMED' },
        { memberId: 'b', teamState: 'CONFIRMED' },
      ],
      currentState: 'IN_PROGRESS',
    });
    expect(result.errors[0]?.code).toBe('TOURNAMENT_ALREADY_STARTED');
  });
});

describe('cronograma de pontos corridos (RF-24)', () => {
  it('gera cada confronto uma única vez', () => {
    const schedule = buildRoundRobinSchedule(['a', 'b', 'c', 'd']);
    const pairs = schedule.rounds
      .flat()
      .map((match) => [match.player1Id, match.player2Id].sort().join('-'));

    expect(schedule.rounds).toHaveLength(3);
    expect(pairs).toHaveLength(6);
    expect(new Set(pairs).size).toBe(6);
  });

  it('gera bye interno sem partida com quantify ímpar', () => {
    const schedule = buildRoundRobinSchedule(['a', 'b', 'c']);
    const pairs = schedule.rounds.flat();

    expect(schedule.rounds).toHaveLength(3);
    // Com três participantes: três rodadas, uma partida por rodada.
    expect(pairs).toHaveLength(3);
    const unique = new Set(pairs.map((match) => [match.player1Id, match.player2Id].sort().join('-')));
    expect(unique.size).toBe(3);
  });
});

describe('chave eliminatória (RF-23)', () => {
  it('avança a rodada seguinte com os vencedores', () => {
    const schedule = buildEliminationSchedule(['a', 'b', 'c', 'd']);
    const winners = new Map([
      ['R1M1', 'a'],
      ['R1M2', 'd'],
    ]);

    const next = advanceEliminationRound({ bracket: schedule.bracket, winners });
    expect(next).toHaveLength(1);
    expect(next[0]).toMatchObject({ id: 'R2M1', player1Id: 'a', player2Id: 'd' });
  });

  it('trata bye como avanço automático', () => {
    const schedule = buildEliminationSchedule(['a', 'b', 'c']);
    const winners = new Map([['R1M2', 'c']]);

    const next = advanceEliminationRound({ bracket: schedule.bracket, winners });
    expect(next).toHaveLength(1);
    // 'a' recebeu o bye e ocupa o outro slot da final.
    expect(next[0]).toMatchObject({ id: 'R2M1', player1Id: 'a', player2Id: 'c' });
  });

  it('não avança enquanto falta um vencedor', () => {
    const schedule = buildEliminationSchedule(['a', 'b', 'c', 'd']);
    const next = advanceEliminationRound({
      bracket: schedule.bracket,
      winners: new Map([['R1M1', 'a']]),
    });
    expect(next).toHaveLength(0);
  });
});

describe('aplicação do resultado (RF-24/RF-25)', () => {
  it('soma pontos uma única vez', () => {
    const standings = initialStandings(['a', 'b']);
    const outcome = {
      matchId: 'm1',
      player1Id: 'a',
      player2Id: 'b',
      winnerId: 'a',
      isDraw: false,
    };

    const first = applyTournamentResult({
      standings,
      results: [],
      outcome,
      appliedMatchIds: new Set(),
    });
    expect(first.ok).toBe(true);
    expect(first.standings.get('a')?.points).toBe(3);
    expect(first.standings.get('b')?.losses).toBe(1);

    const second = applyTournamentResult({
      standings: first.standings,
      results: [first.result],
      outcome,
      appliedMatchIds: first.appliedMatchIds,
    });
    expect(second.ok).toBe(false);
    expect(second.error?.code).toBe('MATCH_RESULT_ALREADY_APPLIED');
    expect(second.standings.get('a')?.points).toBe(3);
  });

  it('recusa partida não finalizada', () => {
    const result = checkMatchResultUsage({
      matchState: 'IN_PROGRESS',
      hasTournamentId: true,
      resultAlreadyApplied: false,
    });
    expect(result.ok).toBe(false);
    expect(result.errors[0]?.code).toBe('MATCH_NOT_FINISHED');
  });

  it('recusa partida fora do torneio', () => {
    const result = checkMatchResultUsage({
      matchState: 'COMPLETED',
      hasTournamentId: false,
      resultAlreadyApplied: false,
    });
    expect(result.errors[0]?.code).toBe('MATCH_NOT_IN_TOURNAMENT');
  });
});

describe('campeão (RF-23/RF-24)', () => {
  it('usa o vencedor da final na eliminação direta', () => {
    expect(resolveChampion({ format: 'ELIMINATION', finalWinnerId: 'a' })).toBe('a');
  });

  it('usa a tabela nos pontos corridos', () => {
    const standings = initialStandings(['a', 'b']);
    standings.set('a', { memberId: 'a', points: 3, wins: 1, draws: 0, losses: 0 });
    standings.set('b', { memberId: 'b', points: 0, wins: 0, draws: 0, losses: 1 });

    expect(resolveChampion({ format: 'ROUND_ROBIN', standings })).toBe('a');
  });
});
