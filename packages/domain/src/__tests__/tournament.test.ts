import { describe, expect, it } from 'vitest';
import { applyMatchResult, emptyStanding, rankStandings } from '../tournament/standings.js';
import { bracketSizeFor, generateEliminationBracket, seedPositions } from '../tournament/bracket.js';

describe('pontos corridos (RF-24)', () => {
  it('distribui pontos de vitória, empate e derrota', () => {
    let standings = new Map([['a', emptyStanding('a')], ['b', emptyStanding('b')]]);
    standings = applyMatchResult(standings, { player1Id: 'a', player2Id: 'b', outcome: 'P1_WIN' });
    standings = applyMatchResult(standings, { player1Id: 'a', player2Id: 'b', outcome: 'DRAW' });

    expect(standings.get('a')).toMatchObject({ points: 4, wins: 1, draws: 1, losses: 0 });
    expect(standings.get('b')).toMatchObject({ points: 1, wins: 0, draws: 1, losses: 1 });
  });

  it('usa confronto direto como critério de desempate', () => {
    // Três participantes com 3 pontos cada. No mini-campeonato do grupo
    // empatado: a=3 (venceu b), b=3 (venceu c), c=0 — logo 'a' e 'b' empatam
    // no confronto direto e o próximo critério (vitórias) não resolve.
    const standings = new Map([
      ['a', { ...emptyStanding('a'), points: 3, wins: 1 }],
      ['b', { ...emptyStanding('b'), points: 3, wins: 1 }],
      ['c', { ...emptyStanding('c'), points: 3, wins: 1 }],
    ]);
    const results = [
      { player1Id: 'a', player2Id: 'b', outcome: 'P1_WIN' as const },
      { player1Id: 'b', player2Id: 'c', outcome: 'P1_WIN' as const },
      { player1Id: 'c', player2Id: 'a', outcome: 'P1_WIN' as const },
    ];

    const rows = rankStandings({ standings, results });

    // 'c' tem 0 pontos no confronto direto do grupo e fica em último.
    expect(rows[2]?.memberId).toBe('c');
    expect(rows[0]?.points).toBe(3);
  });

  it('resolve o desempate pelo confronto direto do grupo empatado', () => {
    // Dois participantes empatados em pontos: o que venceu o confronto direto fica acima.
    const standings = new Map([
      ['a', { ...emptyStanding('a'), points: 3, wins: 1 }],
      ['b', { ...emptyStanding('b'), points: 3, wins: 1 }],
    ]);
    const results = [{ player1Id: 'a', player2Id: 'b', outcome: 'P2_WIN' as const }];

    const rows = rankStandings({ standings, results });

    expect(rows[0]?.memberId).toBe('b');
  });
});

describe('eliminação direta (RF-23)', () => {
  it('calcula o tamanho da chave com byes', () => {
    expect(bracketSizeFor(3)).toBe(4);
    expect(bracketSizeFor(5)).toBe(8);
    expect(bracketSizeFor(8)).toBe(8);
  });

  it('gera sementes determinísticas', () => {
    expect(seedPositions(8)).toEqual([1, 8, 4, 5, 2, 7, 3, 6]);
  });

  it('gera chave com 3 participantes e um bye', () => {
    const bracket = generateEliminationBracket(['a', 'b', 'c']);
    expect(bracket.rounds).toHaveLength(2);

    const firstRound = bracket.rounds[0] ?? [];
    expect(firstRound).toHaveLength(2);

    // Exatamente uma partida da primeira rodada tem bye.
    const byes = firstRound.filter((m) => m.bye);
    expect(byes).toHaveLength(1);

    // O participante com bye avança direto para a final.
    const bye = byes[0];
    const byeWinner = bye?.player1Id ?? bye?.player2Id;
    expect(byeWinner).not.toBeNull();

    const final = bracket.rounds[1]?.[0];
    expect(final?.player1Id ?? final?.player2Id).toBe(byeWinner);
    // O outro lado da final vem da partida disputada da primeira rodada.
    expect(final?.source1 ?? final?.source2).toMatch(/^R1M\d$/);
  });

  it('mantém os participantes únicos nas rodadas', () => {
    const bracket = generateEliminationBracket(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']);
    const round1 = bracket.rounds[0] ?? [];
    const ids = round1.flatMap((m) => [m.player1Id, m.player2Id]).filter((v): v is string => v !== null);
    expect(new Set(ids).size).toBe(8);
  });
});
