import { TEAM_SIZE, type PokemonSet } from '@pokemon-draft/shared';
import { assertFormatAvailable } from './format.js';
import { showdown } from './showdown.js';
import type { TeamValidationIssue, TeamValidationResult } from './types.js';

/**
 * Set no formato do simulador (`sim/teams.ts` — `PokemonSet`).
 * Todos os campos têm valor padrão para que a validação seja determinística.
 */
export interface SimulatorPokemonSet {
  name: string;
  species: string;
  item: string;
  ability: string;
  moves: string[];
  nature: string;
  gender: string;
  evs: StatsTable;
  ivs: StatsTable;
  level: number;
  teraType?: string;
  shiny?: boolean;
  happiness?: number;
  pokeball?: string;
  gigantamax?: boolean;
  role?: string;
  presetId?: string;
  presetVersion?: string;
}

interface StatsTable {
  hp: number;
  atk: number;
  def: number;
  spa: number;
  spd: number;
  spe: number;
}

const DEFAULT_EVS: StatsTable = { hp: 0, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 };
const DEFAULT_IVS: StatsTable = { hp: 31, atk: 31, def: 31, spa: 31, spd: 31, spe: 31 };

/**
 * Converte os sets do domínio para o modelo aceito pelo pacote instalado.
 * O modelo interno é tipado pelo projeto; a conversão acontece só na fronteira.
 */
export function toSimulatorSets(sets: readonly PokemonSet[]): SimulatorPokemonSet[] {
  return sets.map((set) => ({
    // O apelido do set é limitado a 18 caracteres pelo simulador; sem `name`
    // explícito usamos o id da espécie.
    name: set.name ?? set.species,
    species: set.species,
    item: set.item ?? '',
    ability: set.ability ?? '',
    moves: [...set.moves],
    nature: set.nature ?? '',
    gender: '',
    evs: { ...DEFAULT_EVS, ...(set.evs ?? {}) },
    ivs: { ...DEFAULT_IVS, ...(set.ivs ?? {}) },
    level: set.level ?? 100,
    ...(set.teraType !== undefined ? { teraType: set.teraType } : {}),
    ...(set.role !== undefined ? { role: set.role } : {}),
    ...(set.presetId !== undefined ? { presetId: set.presetId } : {}),
    ...(set.presetVersion !== undefined ? { presetVersion: set.presetVersion } : {}),
  }));
}

/** Traduz os problemas técnicos do validador para uma mensagem compreensível. */
function explainIssue(raw: string): string {
  if (raw.includes('is not a legal move')) {
    return 'Um dos movimentos não é legal para esta espécie neste formato.';
  }
  if (raw.includes('is not a legal ability')) {
    return 'Uma das habilidades não é legal para esta espécie neste formato.';
  }
  if (raw.includes('is not a legal item')) {
    return 'Um dos itens não é legal neste formato.';
  }
  if (raw.includes('must have at least') || raw.includes('must have exactly')) {
    return 'A equipe precisa ter exatamente seis Pokémon.';
  }
  if (raw.includes('is not legal') || raw.includes('Illegal')) {
    return raw;
  }
  return raw;
}

/**
 * Valida uma equipe com o TeamValidator do formato configurado.
 * O TeamValidator é a autoridade final sobre legalidade (README §4.3, RF-20).
 */
export function validateTeam(sets: readonly PokemonSet[], formatId: string): TeamValidationResult {
  assertFormatAvailable(formatId);

  const issues: TeamValidationIssue[] = [];

  // Regra de produto (RF-20): a equipe precisa conter exatamente seis Pokémon.
  // O TeamValidator do formato não impõe esse tamanho.
  if (sets.length !== TEAM_SIZE) {
    issues.push({
      raw: `Team must have exactly ${TEAM_SIZE} Pokémon, got ${sets.length}.`,
      message: `A equipe precisa ter exatamente ${TEAM_SIZE} Pokémon (recebido: ${sets.length}).`,
    });
  }

  const validator = new (showdown().TeamValidator)(formatId);
  const problems = validator.validateTeam(toSimulatorSets(sets) as never);

  if (problems) {
    for (const raw of problems) {
      issues.push({ raw, message: explainIssue(raw) });
    }
  }

  return { valid: issues.length === 0, issues };
}

/** Empacota a equipe no formato de texto aceito pelo BattleStream. */
export function packTeam(sets: readonly PokemonSet[]): string {
  return showdown().Teams.pack(toSimulatorSets(sets) as never);
}

/**
 * Valida um único set (preset) com o TeamValidator do formato configurado.
 * Usado para validar presets de catálogo antes de persistí-los (RF-05, RF-18).
 * Não aplica a regra de produto "exatamente 6" — é de escopo de equipe.
 */
export function validatePresetSet(set: PokemonSet, formatId: string): TeamValidationResult {
  assertFormatAvailable(formatId);

  const validator = new (showdown().TeamValidator)(formatId);
  const simulatorSet = toSimulatorSets([set])[0];

  let problems: string[] = [];
  try {
    problems = validator.validateSet(simulatorSet as never, {}) ?? [];
  } catch (error) {
    problems = [error instanceof Error ? error.message : String(error)];
  }

  const issues = problems.map((raw) => ({ raw, message: explainIssue(raw) }));
  return { valid: issues.length === 0, issues };
}
