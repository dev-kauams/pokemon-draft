import { TEAM_SIZE } from '@pokemon-draft/shared';

/**
 * Regras puras de composição de equipe (README RF-19/RF-20).
 *
 * A validação final (legalidade dos sets no formato) é do `TeamValidator`, no
 * adaptador do Showdown. Aqui ficam as regras de produto que o validador não
 * conhece: exatamente seis Pokémon, todos pertencentes ao participante, sem
 * espécie-base duplicada e com preset escolhido em cada slot.
 */

export interface TeamSlotInput {
  /** Espécie adquirida pelo participante. */
  pokemonId: string;
  /** Espécie-base normalizada (RF-06). */
  baseSpecies: string;
  /** Preset escolhido no slot (null = ainda não escolhido). */
  presetId: string | null;
}

export interface TeamCompositionInput {
  /** Slots montados pelo participante (um por acquisitions). */
  slots: readonly TeamSlotInput[];
  /** Espécies que o participante adquiriu (derivadas dos lotes vendidos). */
  acquiredPokemonIds: ReadonlySet<string>;
  /** Tamanho da equipe exigido pela sala (6 no MVP). */
  teamSize?: number;
}

export type TeamErrorCode =
  | 'TEAM_SIZE_MISMATCH'
  | 'SLOT_NOT_ACQUIRED'
  | 'MISSING_PRESET'
  | 'DUPLICATE_BASE_SPECIES';

export interface TeamCompositionError {
  code: TeamErrorCode;
  message: string;
  /** Slot offending, quando aplicável. */
  pokemonId?: string;
}

export interface TeamCompositionResult {
  valid: boolean;
  errors: TeamCompositionError[];
}

/**
 * Verifica a composição da equipe antes da validação no simulador (RF-20).
 */
export function validateTeamComposition(input: TeamCompositionInput): TeamCompositionResult {
  const teamSize = input.teamSize ?? TEAM_SIZE;
  const errors: TeamCompositionError[] = [];

  // A equipe precisa ter exatamente seis Pokémon.
  if (input.slots.length !== teamSize) {
    errors.push({
      code: 'TEAM_SIZE_MISMATCH',
      message: `A equipe precisa ter exatamente ${teamSize} Pokémon (recebido: ${input.slots.length}).`,
    });
  }

  const seenBaseSpecies = new Set<string>();

  for (const slot of input.slots) {
    // Cada Pokémon precisa pertencer ao participante.
    if (!input.acquiredPokemonIds.has(slot.pokemonId)) {
      errors.push({
        code: 'SLOT_NOT_ACQUIRED',
        message: `Você não adquiriu ${slot.pokemonId}.`,
        pokemonId: slot.pokemonId,
      });
    }

    // Cada slot precisa ter um preset escolhido.
    if (slot.presetId === null || slot.presetId === '') {
      errors.push({
        code: 'MISSING_PRESET',
        message: `Escolha um preset para ${slot.pokemonId}.`,
        pokemonId: slot.pokemonId,
      });
    }

    // Não pode haver espécie-base duplicada na mesma equipe (RF-06/RF-20).
    if (seenBaseSpecies.has(slot.baseSpecies)) {
      errors.push({
        code: 'DUPLICATE_BASE_SPECIES',
        message: `A espécie-base ${slot.baseSpecies} está repetida na equipe.`,
        pokemonId: slot.pokemonId,
      });
    }
    seenBaseSpecies.add(slot.baseSpecies);
  }

  return { valid: errors.length === 0, errors };
}

/**
 * Verifica se um preset pode ser escolhido para um slot (RF-19).
 *
 * - o Pokémon precisa ter sido adquirido pelo participante;
 * - o preset precisa existir, ser válido e pertencer à espécie do slot.
 */
export interface PresetSelectionInput {
  /** Espécies adquiridas pelo participante. */
  acquiredPokemonIds: ReadonlySet<string>;
  /** Espécie do slot onde o preset será escolhido. */
  slotPokemonId: string;
  /** Espécies às quais o preset pertence. */
  presetPokemonIds: ReadonlySet<string>;
  /** Preset validado pelo TeamValidator? */
  presetValid: boolean;
}

export type PresetSelectionErrorCode =
  | 'POKEMON_NOT_ACQUIRED'
  | 'PRESET_NOT_FOUND'
  | 'PRESET_WRONG_SPECIES'
  | 'PRESET_NOT_VALID';

export type PresetSelectionResult =
  | { ok: true }
  | { ok: false; code: PresetSelectionErrorCode; message: string };

export function checkPresetSelection(input: PresetSelectionInput): PresetSelectionResult {
  if (!input.acquiredPokemonIds.has(input.slotPokemonId)) {
    return {
      ok: false,
      code: 'POKEMON_NOT_ACQUIRED',
      message: `Você não adquiriu ${input.slotPokemonId}.`,
    };
  }
  if (input.presetPokemonIds.size === 0) {
    return {
      ok: false,
      code: 'PRESET_NOT_FOUND',
      message: 'Preset inexistente.',
    };
  }
  if (!input.presetPokemonIds.has(input.slotPokemonId)) {
    return {
      ok: false,
      code: 'PRESET_WRONG_SPECIES',
      message: 'Este preset não pertence ao Pokémon do slot.',
    };
  }
  if (!input.presetValid) {
    return {
      ok: false,
      code: 'PRESET_NOT_VALID',
      message: 'Este preset não foi validado para o formato da sala.',
    };
  }
  return { ok: true };
}
