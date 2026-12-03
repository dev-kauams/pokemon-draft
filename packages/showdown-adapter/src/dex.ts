import { showdown } from './showdown.js';

/**
 * Acesso ao Dex da versão fixada do Showdown.
 * `showdown().Dex` é a instância única do Dex (singleton), como confirmado
 * na fonte instalada (`dist/sim/index.js`).
 */
export type DexInstance = typeof import('pokemon-showdown').Dex;

export function dex(): DexInstance {
  return showdown().Dex;
}

/** Campos de uma espécie/forme usados pelo catálogo (RF-04). */
export interface DexSpeciesInfo {
  id: string;
  name: string;
  baseSpecies: string;
  baseName: string | null;
  forme: string | null;
  num: number | null;
  types: string[];
  abilities: string[];
  baseStats: Record<string, number>;
  tier: string | null;
  isNonstandard: boolean;
  battleOnly: boolean;
  cosmeticFormes: boolean;
  /** Identificador do sprite no Showdown — apenas a referência, sem asset. */
  spriteId: string | null;
  otherFormes: string[];
  changesFrom: string | null;
  exists: boolean;
}

/** Lista todas as espécies/formas reconhecidas pelo Dex fixado. */
export function listSpecies(): DexSpeciesInfo[] {
  return dex()
    .species.all()
    .filter((species) => species.exists)
    .map((species) => ({
      id: species.id,
      name: species.name,
      baseSpecies: species.baseSpecies,
      baseName: species.baseSpecies ? dex().species.get(species.baseSpecies).name : null,
      forme: species.forme ?? null,
      num: species.num ?? null,
      types: [...(species.types ?? [])],
      abilities: Object.values(species.abilities ?? {}),
      baseStats: { ...(species.baseStats ?? {}) },
      tier: species.tier ?? null,
      isNonstandard: Boolean(species.isNonstandard),
      battleOnly: Boolean(species.battleOnly),
      cosmeticFormes: Boolean(species.isCosmeticForme),
      spriteId: species.spriteid ?? null,
      otherFormes: [...(species.otherFormes ?? [])],
      changesFrom: species.changesFrom ?? null,
      exists: true,
    }));
}
