/**
 * Geração de chave de eliminação direta com byes (README RF-23).
 * Determinística: mesma lista de participantes => mesma chave.
 */

export interface BracketMatch {
  round: number;
  index: number;
  /** Identificador estável da partida dentro da chave (ex.: "R1M1"). */
  id: string;
  /**
   * Participante conhecido nesta rodada. Em rodadas posteriores é `null`
   * até que a partida de origem seja concluída.
   */
  player1Id: string | null;
  player2Id: string | null;
  /** Identificador da partida de origem, quando aplicável. */
  source1: string | null;
  source2: string | null;
  /** true quando um dos lados recebeu bye (não disputará a partida). */
  bye: boolean;
}

export interface Bracket {
  rounds: BracketMatch[][];
}

/** Menor potência de dois >= número de participantes. */
export function bracketSizeFor(participantCount: number): number {
  let size = 1;
  while (size < participantCount) size *= 2;
  return size;
}

/**
 * Ordem clássica de sementes: 1, size, size/2+1, size/2, ...
 * Participantes nas extremidades se enfrentam apenas na final.
 */
export function seedPositions(size: number): number[] {
  let seeds = [1];
  while (seeds.length < size) {
    const n = seeds.length;
    const next: number[] = [];
    for (const seed of seeds) {
      next.push(seed, 2 * n + 1 - seed);
    }
    seeds = next;
  }
  return seeds;
}

/** Referência de origem de um slot: participante conhecido ou partida anterior. */
interface Slot {
  player: string | null;
  source: string | null;
}

/**
 * Gera a chave completa (todas as rodadas). Byes são representados por `null`
 * no lado correspondente e o participante com bye avança diretamente.
 */
export function generateEliminationBracket(participantIds: readonly string[]): Bracket {
  if (participantIds.length < 2) {
    throw new Error('Eliminação direta exige ao menos 2 participantes.');
  }

  const size = bracketSizeFor(participantIds.length);
  const positions = seedPositions(size);

  const slots: Slot[] = new Array(size).fill(null).map(() => ({ player: null, source: null }));
  positions.forEach((seed, slotIndex) => {
    const participant = participantIds[seed - 1];
    if (participant !== undefined) slots[slotIndex] = { player: participant, source: null };
  });

  const rounds: BracketMatch[][] = [];
  let current: Slot[] = slots;
  let round = 1;

  while (current.length > 1) {
    const matches: BracketMatch[] = [];
    const next: Slot[] = [];

    for (let i = 0; i < current.length; i += 2) {
      const index = matches.length;
      const id = `R${round}M${index + 1}`;
      const left = current[i] as Slot;
      const right = current[i + 1] as Slot;

      const player1Id = left.player;
      const player2Id = right.player;
      const bye = (player1Id === null) !== (player2Id === null);

      matches.push({
        round,
        index,
        id,
        player1Id,
        player2Id,
        source1: left.source,
        source2: right.source,
        bye,
      });

      if (bye) {
        // O participante com bye avança sem disputar.
        next.push({ player: player1Id ?? player2Id, source: id });
      } else {
        next.push({ player: null, source: id });
      }
    }

    rounds.push(matches);
    current = next;
    round += 1;
  }

  return { rounds };
}
