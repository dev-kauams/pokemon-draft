import type { PrismaClient } from './prisma.js';
import { Prisma } from '../generated/prisma/client.js';
import { AppError } from './errors.js';
import {
  buildAutomaticPreset,
  listSpecies,
  showdownVersion,
  speciesEligibility,
  validatePresetSet,
} from '@pokemon-draft/showdown-adapter';
import type {
  CatalogCoverage,
  PokemonCatalogDetail,
  PokemonCatalogView,
  PresetView,
} from '@pokemon-draft/shared';

/**
 * Catálogo Pokémon (README §4.2, RF-04/RF-05).
 *
 * O catálogo é indexado a partir do Dex da versão fixada do Showdown — nada é
 * digitado à mão. Um Pokémon só entra no leilão se tiver ao menos um preset
 * validado pelo `TeamValidator`; o relatório de cobertura expõe as pendências
 * em vez de escondê-las.
 */

/** Motivo pelo qual uma espécie/forme não é apresentável no leilão. */
const COSMETIC_FORME_REASON = 'Forma cosmética: não é uma variante jogável própria.';
const BATTLE_ONLY_FORME_REASON = 'Forma temporária de batalha: não é um lote separado.';

export interface ImportCatalogOptions {
  formatId: string;
  /** Limite de espécies processadas por execução (testes). */
  limit?: number;
}

export interface ImportCatalogReport {
  totalCataloged: number;
  eligible: number;
  withValidPreset: number;
  pending: number;
  pendingSample: string[];
}

/** Importa/indexa o catálogo e gera presets automáticos validados. */
export async function importCatalog(
  prisma: PrismaClient,
  options: ImportCatalogOptions,
): Promise<ImportCatalogReport> {
  const { formatId } = options;
  const version = showdownVersion();
  const speciesList = listSpecies();
  const limited = options.limit === undefined ? speciesList : speciesList.slice(0, options.limit);

  let eligible = 0;
  let withValidPreset = 0;
  const pending: string[] = [];

  for (const species of limited) {
    const eligibility = speciesEligibility(formatId, species.id);

    // Formas cosméticas e formas temporárias de batalha continuam catalogadas
    // (RF-04), mas não são apresentáveis no leilão (RF-06).
    const auctionReason = species.cosmeticFormes
      ? COSMETIC_FORME_REASON
      : species.battleOnly
        ? BATTLE_ONLY_FORME_REASON
        : null;
    const isEligible = eligibility.allowed && auctionReason === null;
    const ineligibleReason = auctionReason ?? eligibility.reason;

    await prisma.pokemonCatalog.upsert({
      where: { id: species.id },
      create: {
        id: species.id,
        name: species.name,
        baseSpecies: species.baseSpecies,
        baseName: species.baseName,
        forme: species.forme,
        num: species.num,
        types: species.types,
        baseStats: species.baseStats,
        abilities: species.abilities,
        tier: species.tier,
        isNonstandard: species.isNonstandard,
        battleOnly: species.battleOnly,
        cosmeticFormes: species.cosmeticFormes,
        spriteId: species.spriteId,
        otherFormes: species.otherFormes,
        changesFrom: species.changesFrom,
        showdownVersion: version,
        eligible: isEligible,
        ineligibleReason,
      },
      update: {
        name: species.name,
        baseSpecies: species.baseSpecies,
        baseName: species.baseName,
        forme: species.forme,
        num: species.num,
        types: species.types,
        baseStats: species.baseStats,
        abilities: species.abilities,
        tier: species.tier,
        isNonstandard: species.isNonstandard,
        battleOnly: species.battleOnly,
        cosmeticFormes: species.cosmeticFormes,
        spriteId: species.spriteId,
        otherFormes: species.otherFormes,
        changesFrom: species.changesFrom,
        showdownVersion: version,
        eligible: isEligible,
        ineligibleReason,
      },
    });

    if (!isEligible) continue;
    eligible += 1;

    // Preset automático: só existe se o `TeamValidator` aceitar o set (RF-18).
    const preset = buildAutomaticPreset(formatId, species.id);
    if (!preset) {
      pending.push(species.id);
      continue;
    }

    const set = preset.set;
    await prisma.preset.upsert({
      where: { id: automaticPresetId(formatId, species.id) },
      create: {
        id: automaticPresetId(formatId, species.id),
        name: `${species.name} (automático)`,
        formatId,
        version: '1',
        species: asJson(set),
        pokemonId: species.id,
        item: set.item ?? '',
        ability: set.ability ?? '',
        moves: asJson(set.moves),
        nature: set.nature ?? '',
        evs: asJson(set.evs ?? {}),
        ivs: asJson(set.ivs ?? {}),
        level: set.level ?? 100,
        isAutomatic: true,
        source: 'import',
        validatedAt: new Date(),
      },
      update: {
        name: `${species.name} (automático)`,
        species: asJson(set),
        item: set.item ?? '',
        ability: set.ability ?? '',
        moves: asJson(set.moves),
        nature: set.nature ?? '',
        evs: asJson(set.evs ?? {}),
        ivs: asJson(set.ivs ?? {}),
        level: set.level ?? 100,
        validatedAt: new Date(),
      },
    });
    withValidPreset += 1;
  }

  return {
    totalCataloged: limited.length,
    eligible,
    withValidPreset,
    pending: pending.length,
    pendingSample: pending.slice(0, 20),
  };
}

/** Id determinístico do preset automático — a importação é idempotente. */
export function automaticPresetId(formatId: string, speciesId: string): string {
  return `auto:${formatId}:${speciesId}:v1`;
}

export interface SearchCatalogOptions {
  search?: string;
  limit: number;
  offset: number;
  eligibleOnly?: boolean;
}

export interface SearchCatalogResult {
  items: PokemonCatalogView[];
  total: number;
}

/** Pesquisa no catálogo persistido (RF-04). */
export async function searchCatalog(
  prisma: PrismaClient,
  options: SearchCatalogOptions,
): Promise<SearchCatalogResult> {
  const search = options.search?.trim().toLowerCase();
  const where = {
    ...(options.eligibleOnly ? { eligible: true } : {}),
    ...(search
      ? {
          OR: [
            { name: { contains: search, mode: 'insensitive' as const } },
            { id: { contains: search, mode: 'insensitive' as const } },
            { baseSpecies: { contains: search, mode: 'insensitive' as const } },
          ],
        }
      : {}),
  };

  // Queries sequenciais: o adapter-pg reusa a prepared statement sem nome na
  // mesma conexão, e queries concorrentes no mesmo cliente podem misturar
  // parâmetros (`bind message supplies N parameters`).
  const rows = await prisma.pokemonCatalog.findMany({
    where,
    orderBy: [{ num: 'asc' }, { id: 'asc' }],
    skip: options.offset,
    take: options.limit,
  });
  const total = await prisma.pokemonCatalog.count({ where });
  const presets = await prisma.preset.findMany({
    where: { validatedAt: { not: null } },
    select: { pokemonId: true },
  });

  const withPreset = new Set(
    presets.map((preset) => preset.pokemonId).filter((id): id is string => id !== null),
  );

  return {
    items: rows.map((row) => toCatalogView(row, withPreset.has(row.id))),
    total,
  };
}

/** Detalhe de uma espécie/forme com seus presets (RF-04/RF-18). */
export async function getCatalogEntry(
  prisma: PrismaClient,
  pokemonId: string,
): Promise<PokemonCatalogDetail | null> {
  const row = await prisma.pokemonCatalog.findUnique({ where: { id: pokemonId } });
  if (!row) return null;

  const presets = await prisma.preset.findMany({
    where: { pokemonId },
    orderBy: [{ version: 'asc' }, { name: 'asc' }],
  });

  return {
    ...toCatalogView(row, presets.some((preset) => preset.validatedAt !== null)),
    presets: presets.map(toPresetView),
  };
}

export interface CreateManualPresetInput {
  pokemonId: string;
  formatId: string;
  name?: string;
  set: {
    species?: string;
    item?: string;
    ability?: string;
    moves: string[];
    nature?: string;
    evs?: Record<string, number>;
    ivs?: Record<string, number>;
    level?: number;
    teraType?: string;
  };
}

/**
 * Preset manual alternativo (RF-18): criado pelo usuário, validado pelo
 * `TeamValidator` como set único e versionado por espécie/formato.
 * Só entra no roster se validado (`validatedAt` preenchido).
 */
export async function createManualPreset(
  prisma: PrismaClient,
  input: CreateManualPresetInput,
): Promise<PresetView> {
  const entry = await prisma.pokemonCatalog.findUnique({ where: { id: input.pokemonId } });
  if (!entry) {
    throw new AppError('NOT_FOUND', 'Espécie não encontrada no catálogo.', 404);
  }

  // Defaults do preset automático: o TeamValidator recusa set sem habilidade
  // e com exatamente 0 EVs. Sem valor informado, vale a primeira habilidade
  // do Dex e o spread neutro 85/85/85/85/85/85.
  const catalogAbilities = Array.isArray(entry.abilities)
    ? entry.abilities.filter((a): a is string => typeof a === 'string')
    : [];
  const defaultAbility = input.set.ability?.trim() ? input.set.ability : catalogAbilities[0];
  const set = {
    species: input.set.species?.trim() ? input.set.species : entry.name,
    ...(input.set.item !== undefined ? { item: input.set.item } : {}),
    ...(defaultAbility !== undefined ? { ability: defaultAbility } : {}),
    moves: input.set.moves,
    ...(input.set.nature !== undefined ? { nature: input.set.nature } : {}),
    evs: input.set.evs ?? { hp: 85, atk: 85, def: 85, spa: 85, spd: 85, spe: 85 },
    ...(input.set.ivs !== undefined ? { ivs: input.set.ivs } : {}),
    ...(input.set.level !== undefined ? { level: input.set.level } : {}),
    ...(input.set.teraType !== undefined ? { teraType: input.set.teraType } : {}),
  };

  // `validateTeam` exige exatamente 6 sets (regra de equipe); preset é set único.
  const validation = validatePresetSet(set, input.formatId);
  if (!validation.valid) {
    throw new AppError('INVALID_REQUEST', 'O preset não é válido para o formato.', 400, {
      issues: validation.issues,
    });
  }

  const existing = await prisma.preset.count({
    where: { pokemonId: input.pokemonId, formatId: input.formatId },
  });
  const version = String(existing + 1);

  const row = await prisma.preset.create({
    data: {
      name: input.name?.trim() ? input.name : `${entry.name} (manual v${version})`,
      formatId: input.formatId,
      version,
      species: asJson(set),
      pokemonId: input.pokemonId,
      item: set.item ?? '',
      ability: set.ability ?? '',
      moves: asJson(set.moves),
      nature: set.nature ?? '',
      evs: asJson(set.evs ?? {}),
      ivs: asJson(set.ivs ?? {}),
      level: set.level ?? 100,
      ...(set.teraType !== undefined ? { teraType: set.teraType } : {}),
      isAutomatic: false,
      source: 'manual',
      validatedAt: new Date(),
    },
  });

  return toPresetView(row);
}

/** Relatório de cobertura do catálogo (RF-05). */
export async function catalogCoverage(prisma: PrismaClient): Promise<CatalogCoverage> {
  // Queries sequenciais (ver `searchCatalog`): evita a corrida de prepared
  // statement quando várias requisições usam o mesmo cliente.
  const totalCataloged = await prisma.pokemonCatalog.count();
  const totalEligible = await prisma.pokemonCatalog.count({ where: { eligible: true } });
  const presets = await prisma.preset.findMany({
    where: { validatedAt: { not: null } },
    select: { pokemonId: true },
  });
  const eligibleRows = await prisma.pokemonCatalog.findMany({
    where: { eligible: true },
    select: { id: true },
  });

  const withPreset = new Set(
    presets.map((preset) => preset.pokemonId).filter((id): id is string => id !== null),
  );
  const pending = eligibleRows.map((row) => row.id).filter((id) => !withPreset.has(id));

  return {
    totalCataloged,
    totalEligible,
    totalWithValidPreset: withPreset.size,
    pendingCount: pending.length,
    pendingSample: pending.slice(0, 20),
  };
}

type CatalogRow = {
  id: string;
  name: string;
  baseSpecies: string;
  baseName: string | null;
  forme: string | null;
  num: number | null;
  types: unknown;
  baseStats: unknown;
  abilities: unknown;
  tier: string | null;
  isNonstandard: boolean;
  battleOnly: boolean;
  cosmeticFormes: boolean;
};

function toCatalogView(row: CatalogRow, hasValidPreset: boolean): PokemonCatalogView {
  return {
    id: row.id,
    name: row.name,
    baseSpecies: row.baseSpecies,
    baseName: row.baseName,
    forme: row.forme,
    num: row.num,
    types: Array.isArray(row.types) ? (row.types as string[]) : [],
    baseStats: isRecord(row.baseStats) ? (row.baseStats as Record<string, number>) : {},
    abilities: Array.isArray(row.abilities) ? (row.abilities as string[]) : [],
    tier: row.tier,
    isNonstandard: row.isNonstandard,
    battleOnly: row.battleOnly,
    cosmeticFormes: row.cosmeticFormes,
    hasValidPreset,
  };
}

type PresetRow = {
  id: string;
  name: string;
  version: string;
  formatId: string;
  isAutomatic: boolean;
  source: string;
  validatedAt: Date | null;
  species: unknown;
  item: string;
  ability: string;
  moves: unknown;
  nature: string;
  evs: unknown;
  ivs: unknown;
  level: number;
  teraType: string | null;
};

function toPresetView(row: PresetRow): PresetView {
  const species = isRecord(row.species) ? row.species : {};
  return {
    id: row.id,
    name: row.name,
    version: row.version,
    formatId: row.formatId,
    isAutomatic: row.isAutomatic,
    source: row.source,
    valid: row.validatedAt !== null,
    set: {
      species: String(species['species'] ?? ''),
      item: row.item,
      ability: row.ability,
      moves: Array.isArray(row.moves) ? (row.moves as string[]) : [],
      nature: row.nature,
      evs: isRecord(row.evs) ? (row.evs as never) : undefined,
      ivs: isRecord(row.ivs) ? (row.ivs as never) : undefined,
      level: row.level,
      ...(row.teraType !== null ? { teraType: row.teraType } : {}),
    },
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Converte um valor do domínio para JSON aceito pelo Prisma. */
function asJson(value: unknown): Prisma.InputJsonValue {
  return value as Prisma.InputJsonValue;
}
