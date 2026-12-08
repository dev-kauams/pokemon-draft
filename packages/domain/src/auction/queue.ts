/**
 * Regras puras de fila de lotes e de janela de extensão (README RF-07, RF-12, RF-13).
 * Sem I/O: o backend reexecuta estas funções dentro da transação.
 */

export interface QueueCandidate {
  /** Id do catálogo (espécie/forma). */
  pokemonId: string;
  /** Espécie-base normalizada (README RF-06). */
  baseSpecies: string;
  /** National Dex Number (ordem estável da fila). */
  num: number | null;
}

/**
 * Escolhe os lotes que compõem a fila da sala.
 *
 * A fila é única por sala e a ordem é persistida. Como a espécie-base não pode
 * ser adquirida por dois participantes da mesma sala (RF-06), a fila contém no
 * máximo um lote por espécie-base: a exclusividade passa a ser garantida pela
 * própria construção da fila, e não apenas na liquidação.
 */
export function selectQueueCandidates(
  candidates: readonly QueueCandidate[],
  limit: number,
): QueueCandidate[] {
  if (limit <= 0) return [];

  const byBaseSpecies = new Map<string, QueueCandidate>();
  for (const candidate of candidates) {
    const current = byBaseSpecies.get(candidate.baseSpecies);
    if (!current) {
      byBaseSpecies.set(candidate.baseSpecies, candidate);
      continue;
    }
    // Mesma espécie-base: mantém a forma "canônica" (id igual à base) quando
    // existir; senão, a de menor número do Dex. Desempate estável por id.
    const currentIsCanonical = current.pokemonId === current.baseSpecies;
    const candidateIsCanonical = candidate.pokemonId === candidate.baseSpecies;
    if (candidateIsCanonical && !currentIsCanonical) {
      byBaseSpecies.set(candidate.baseSpecies, candidate);
      continue;
    }
    if (currentIsCanonical === candidateIsCanonical) {
      const currentNum = current.num ?? Number.MAX_SAFE_INTEGER;
      const candidateNum = candidate.num ?? Number.MAX_SAFE_INTEGER;
      if (candidateNum < currentNum || (candidateNum === currentNum && candidate.pokemonId < current.pokemonId)) {
        byBaseSpecies.set(candidate.baseSpecies, candidate);
      }
    }
  }

  return [...byBaseSpecies.values()]
    .sort((a, b) => {
      const numA = a.num ?? Number.MAX_SAFE_INTEGER;
      const numB = b.num ?? Number.MAX_SAFE_INTEGER;
      if (numA !== numB) return numA - numB;
      return a.pokemonId < b.pokemonId ? -1 : a.pokemonId > b.pokemonId ? 1 : 0;
    })
    .slice(0, limit);
}

/** Tempo restante (ms) do lote; zero ou negativo quando o prazo passou. */
export function remainingMs(endsAt: Date, now: Date): number {
  return endsAt.getTime() - now.getTime();
}

/**
 * RF-12: um lance aceito dentro da janela final estende o prazo.
 * A extensão soma `extensionSeconds` ao prazo **atual** (não substitui).
 */
export function shouldExtendDeadline(
  endsAt: Date,
  now: Date,
  windowSeconds: number,
): boolean {
  return remainingMs(endsAt, now) <= windowSeconds * 1000;
}

export function extendDeadline(endsAt: Date, extensionSeconds: number): Date {
  return new Date(endsAt.getTime() + extensionSeconds * 1000);
}

export type UnsoldDecision = 'REQUEUE' | 'DROP';

/**
 * RF-13: um lote não vendido pode voltar ao fim da fila, mas o número de
 * tentativas é limitado — é isso que impede o loop infinito.
 */
export function decideUnsoldLot(retryCount: number, maxRetries: number): UnsoldDecision {
  return retryCount < maxRetries ? 'REQUEUE' : 'DROP';
}
