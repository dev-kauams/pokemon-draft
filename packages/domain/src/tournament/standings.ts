/**
 * Pontuação e desempates de pontos corridos (README RF-24).
 * Regras puras; o serviço persiste os resultados.
 */

import { ROUND_ROBIN_POINTS } from '@pokemon-draft/shared';

export interface MatchResult {
  player1Id: string;
  player2Id: string;
  outcome: 'P1_WIN' | 'P2_WIN' | 'DRAW';
}

export interface Standing {
  memberId: string;
  points: number;
  wins: number;
  draws: number;
  losses: number;
}

export interface StandingRow extends Standing {
  rank: number;
}

export function emptyStanding(memberId: string): Standing {
  return { memberId, points: 0, wins: 0, draws: 0, losses: 0 };
}

/** Aplica um resultado à tabela. Cada confronto só pode ser aplicado uma vez (RF-25). */
export function applyMatchResult(
  standings: ReadonlyMap<string, Standing>,
  result: MatchResult,
): Map<string, Standing> {
  const next = new Map<string, Standing>(standings);

  const ensure = (id: string): Standing => {
    const existing = next.get(id);
    if (existing) return existing;
    const created = emptyStanding(id);
    next.set(id, created);
    return created;
  };

  const p1 = ensure(result.player1Id);
  const p2 = ensure(result.player2Id);

  if (result.outcome === 'DRAW') {
    next.set(p1.memberId, { ...p1, points: p1.points + ROUND_ROBIN_POINTS.DRAW, draws: p1.draws + 1 });
    next.set(p2.memberId, { ...p2, points: p2.points + ROUND_ROBIN_POINTS.DRAW, draws: p2.draws + 1 });
  } else if (result.outcome === 'P1_WIN') {
    next.set(p1.memberId, {
      ...p1,
      points: p1.points + ROUND_ROBIN_POINTS.WIN,
      wins: p1.wins + 1,
    });
    next.set(p2.memberId, { ...p2, losses: p2.losses + 1 });
  } else {
    next.set(p2.memberId, {
      ...p2,
      points: p2.points + ROUND_ROBIN_POINTS.WIN,
      wins: p2.wins + 1,
    });
    next.set(p1.memberId, { ...p1, losses: p1.losses + 1 });
  }

  return next;
}

export interface HeadToHeadInput {
  standings: ReadonlyMap<string, Standing>;
  results: readonly MatchResult[];
}

/**
 * Ordena a tabela. Critérios, nesta ordem (README RF-24):
 * 1. pontos totais; 2. confronto direto (quando aplicável); 3. número de vitórias.
 * Empates persistentes são resolvidos por confronto direto entre os ainda empatados;
 * se o confronto direto não resolver com mais de dois participantes, aplica o próximo critério.
 */
export function rankStandings(input: HeadToHeadInput): StandingRow[] {
  const rows = [...input.standings.values()];

  // Confronto direto entre participantes empatados em pontos: pontuação no
  // mini-campeonato do grupo empatado (vitória 3, empate 1, derrota 0).
  const pointsGroups = new Map<number, string[]>();
  for (const row of rows) {
    const group = pointsGroups.get(row.points) ?? [];
    group.push(row.memberId);
    pointsGroups.set(row.points, group);
  }

  const directPoints = new Map<string, number>();
  for (const [, group] of pointsGroups) {
    if (group.length < 2) continue;
    const score = new Map<string, number>();
    for (const id of group) score.set(id, 0);
    for (const result of input.results) {
      if (!group.includes(result.player1Id) || !group.includes(result.player2Id)) continue;
      if (result.outcome === 'DRAW') {
        score.set(result.player1Id, (score.get(result.player1Id) ?? 0) + ROUND_ROBIN_POINTS.DRAW);
        score.set(result.player2Id, (score.get(result.player2Id) ?? 0) + ROUND_ROBIN_POINTS.DRAW);
        continue;
      }
      const winner = result.outcome === 'P1_WIN' ? result.player1Id : result.player2Id;
      const loser = result.outcome === 'P1_WIN' ? result.player2Id : result.player1Id;
      score.set(winner, (score.get(winner) ?? 0) + ROUND_ROBIN_POINTS.WIN);
      score.set(loser, score.get(loser) ?? 0);
    }
    for (const [id, value] of score) {
      directPoints.set(id, value);
    }
  }

  rows.sort((a, b) => {
    if (b.points !== a.points) return b.points - a.points;
    const aDirect = directPoints.get(a.memberId) ?? 0;
    const bDirect = directPoints.get(b.memberId) ?? 0;
    if (aDirect !== bDirect) return bDirect - aDirect;
    if (b.wins !== a.wins) return b.wins - a.wins;
    return a.memberId.localeCompare(b.memberId);
  });

  return rows.map((row, index) => ({ ...row, rank: index + 1 }));
}
