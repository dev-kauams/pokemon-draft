import type { PokemonSet } from '@pokemon-draft/shared';
import { showdown } from './showdown.js';
import { assertFormatAvailable } from './format.js';
import { validatePresetSet } from './validator.js';
import type { TeamValidationResult } from './types.js';

/**
 * Ferramentas de catálogo sobre a versão fixada do Dex (RF-04/RF-05).
 *
 * Toda a informação vem do Showdown instalado: nada é digitado à mão.
 */

export interface SpeciesEligibility {
  allowed: boolean;
  reason: string | null;
}

/**
 * Verifica se a espécie é permitida pelo formato configurado.
 * A banlist do `RuleTable` do formato é a autoridade (RF-05).
 */
export function speciesEligibility(formatId: string, speciesId: string): SpeciesEligibility {
  assertFormatAvailable(formatId);
  const validator = new (showdown().TeamValidator)(formatId);
  const species = validator.dex.species.get(speciesId);

  if (!species.exists) {
    return { allowed: false, reason: 'Espécie não existe no Dex instalado.' };
  }
  if (validator.ruleTable.isBannedSpecies(species)) {
    return { allowed: false, reason: 'Espécie banida no formato configurado.' };
  }
  // `natDexTier` é o tier no National Dex. Espécies fora do National Dex
  // (ex.: formas "Past" como Pikachu-Cosplay) recebem tier "Illegal" e o
  // validador recusa o set com "does not exist in the National Dex".
  if (species.natDexTier === 'Illegal' || species.natDexTier === undefined) {
    return { allowed: false, reason: 'Espécie não existe no National Dex do formato.' };
  }
  return { allowed: true, reason: null };
}

/**
 * Movimentos que a espécie pode aprender no formato (pool do learnset).
 * `isNatDex = true` porque o formato configurado é National Dex.
 */
export function speciesMovePool(formatId: string, speciesId: string): string[] {
  assertFormatAvailable(formatId);
  const validator = new (showdown().TeamValidator)(formatId);
  const pool = validator.dex.species.getMovePool(speciesId, true);
  return [...pool];
}

/** Habilidades declaradas no Dex para a espécie, em ordem de slot. */
export function speciesAbilities(formatId: string, speciesId: string): string[] {
  assertFormatAvailable(formatId);
  const validator = new (showdown().TeamValidator)(formatId);
  const species = validator.dex.species.get(speciesId);
  const slots = species.abilities ?? {};
  return ['0', '1', 'H']
    .map((slot) => slots[slot])
    .filter((ability): ability is string => Boolean(ability));
}

/**
 * Itens exigidos pela forma (ex.: pedra de Mega Evolução, plate do Arceus).
 * O Dex expõe `requiredItem` (item único) e `requiredItems` (lista de opções).
 */
export function speciesRequiredItems(formatId: string, speciesId: string): string[] {
  assertFormatAvailable(formatId);
  const validator = new (showdown().TeamValidator)(formatId);
  const species = validator.dex.species.get(speciesId);
  const items = [
    ...(species.requiredItems ?? []),
    ...(species.requiredItem ? [species.requiredItem] : []),
  ];
  return [...new Set(items)];
}

export interface AutomaticPreset {
  set: PokemonSet;
  validation: TeamValidationResult;
}

/** Nº máximo de movimentos por preset (RF-17: quatro ou a quantidade do formato). */
const MAX_MOVES = 4;
/** Combinações de habilidade/item/quantidade de movimentos testadas por espécie. */
const MAX_COMBINATIONS = 24;

/**
 * Monta um preset automático para a espécie e o valida com o `TeamValidator`.
 *
 * Regras aplicadas (RF-18):
 * - movimentos vêm do pool de learnset do formato, não são aleatórios;
 * - o preset só existe se o validador aceitar o set;
 * - o preset gerado automaticamente é marcado como tal na persistência.
 *
 * Retorna `null` quando nenhuma combinação é legal — a espécie fica como
 * pendência no relatório de cobertura (RF-05), nunca como "legal" por decree.
 */
export function buildAutomaticPreset(
  formatId: string,
  speciesId: string,
): AutomaticPreset | null {
  assertFormatAvailable(formatId);

  const validator = new (showdown().TeamValidator)(formatId);
  const species = validator.dex.species.get(speciesId);
  if (!species.exists) return null;

  const pool = speciesMovePool(formatId, speciesId).filter((move) => {
    const data = validator.dex.moves.get(move);
    return data.exists;
  });
  if (pool.length === 0) return null;

  // Movimentos por poder de base (desempate estável por id): determinístico.
  const ranked = [...pool].sort((a, b) => {
    const powerA = validator.dex.moves.get(a).basePower;
    const powerB = validator.dex.moves.get(b).basePower;
    if (powerA !== powerB) return powerB - powerA;
    return a.localeCompare(b);
  });

  const abilities = speciesAbilities(formatId, speciesId);

  // Ordem de tentativa das habilidades: slot "0" (padrão), depois "1" e "H".
  const abilityCandidates = [...new Set(abilities.filter(Boolean))];

  // Itens: primeiro o exigido pela forma (ex.: plate do Arceus), depois sem item.
  const requiredItems = speciesRequiredItems(formatId, speciesId);
  const itemCandidates = [...new Set([...requiredItems.slice(0, 2), ''])];

  let attempts = 0;
  for (const ability of abilityCandidates) {
    for (const item of itemCandidates) {
      for (const moveCount of [MAX_MOVES, 3, 2, 1]) {
        if (attempts >= MAX_COMBINATIONS) break;
        const moves = ranked.slice(0, moveCount);
        if (moves.length === 0) continue;
        attempts += 1;

        const set = buildSet(speciesId, species.baseSpecies, ability, item, moves);
        const validation = validatePresetSet(set, formatId);
        if (validation.valid) {
          return { set, validation };
        }

        // Algumas formas exigem um movimento específico (ex.: Resolute Keldeo
        // precisa de Secret Sword). O validador informa o movimento exigido.
        const requiredMove = findRequiredMove(validation.issues.map((issue) => issue.raw));
        if (!requiredMove || !pool.includes(requiredMove)) continue;

        const withRequired = [requiredMove, ...moves.filter((move) => move !== requiredMove)];
        const retrySet = buildSet(
          speciesId,
          species.baseSpecies,
          ability,
          item,
          withRequired.slice(0, moveCount),
        );
        const retryValidation = validatePresetSet(retrySet, formatId);
        if (retryValidation.valid) {
          return { set: retrySet, validation: retryValidation };
        }
      }
    }
  }
  return null;
}

/** Extrai o movimento exigido pelo validador ("needs to know the move X"). */
function findRequiredMove(rawIssues: string[]): string | null {
  for (const raw of rawIssues) {
    const match = /needs to know the move ([A-Za-z0-9' ]+?) to be in its/.exec(raw);
    if (match?.[1]) return match[1].toLowerCase().replace(/[^a-z0-9]/g, '');
  }
  return null;
}

/** Set genérico (sem pretensão de otimização) com spread neutro de EVs. */
function buildSet(
  speciesId: string,
  name: string,
  ability: string,
  item: string,
  moves: string[],
): PokemonSet {
  // O validador recusa um set com 0 EVs ("did you forget to EV it?"). O spread
  // neutro 85/85/85/85/85/85 usa exatamente o teto de 510 EVs e não afirma
  // nenhuma função competitiva.
  return {
    species: speciesId,
    // Apelido curto: o simulador recusa apelidos com mais de 18 caracteres.
    name,
    item,
    ability,
    moves,
    nature: 'Serious',
    evs: { hp: 85, atk: 85, def: 85, spa: 85, spd: 85, spe: 85 },
    ivs: { hp: 31, atk: 31, def: 31, spa: 31, spd: 31, spe: 31 },
    level: 100,
    role: 'automatic',
  };
}
