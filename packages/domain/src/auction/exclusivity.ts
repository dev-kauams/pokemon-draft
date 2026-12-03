/**
 * Política de exclusividade de espécie-base (README RF-06).
 * O identificador de espécie-base vem do Dex, já normalizado no domínio.
 */

export interface RosterExclusivityState {
  /** Espécies-base já reservadas na sala (por qualquer participante). */
  roomReservedBaseSpecies: ReadonlySet<string>;
  /** Espécies-base já acquired por este participante. */
  memberBaseSpecies: ReadonlySet<string>;
}

export type AcquireRejectionCode = 'SPECIES_ALREADY_IN_ROSTER' | 'SPECIES_TAKEN_IN_ROOM';

export type AcquireCheckResult =
  | { ok: true }
  | { ok: false; code: AcquireRejectionCode; message: string };

/**
 * Verifica se um participante pode adquirir a espécie-base informada.
 * - Não pode adquirir outra forma da mesma espécie-base que já possui.
 * - A espécie-base não pode ter sido reservada por outro participante da sala.
 */
export function checkAcquireAllowed(
  state: RosterExclusivityState,
  baseSpecies: string,
): AcquireCheckResult {
  if (state.memberBaseSpecies.has(baseSpecies)) {
    return {
      ok: false,
      code: 'SPECIES_ALREADY_IN_ROSTER',
      message: 'Você já possui um Pokémon desta espécie-base.',
    };
  }
  if (state.roomReservedBaseSpecies.has(baseSpecies)) {
    return {
      ok: false,
      code: 'SPECIES_TAKEN_IN_ROOM',
      message: 'Esta espécie-base já foi adquirida por outro participante.',
    };
  }
  return { ok: true };
}
