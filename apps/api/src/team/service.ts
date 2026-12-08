import type { PokemonSet, PresetView, TeamSlotView, TeamSnapshotView } from '@pokemon-draft/shared';
import { TEAM_SIZE } from '@pokemon-draft/shared';
import { checkPresetSelection, validateTeamComposition } from '@pokemon-draft/domain';
import type { TeamCompositionError } from '@pokemon-draft/domain';
import { formatMetadata, validateTeam } from '@pokemon-draft/showdown-adapter';
import type { PrismaClient } from '../lib/prisma.js';
import { getPrisma } from '../lib/prisma.js';
import { createSerialQueue, type SerialQueue } from '../lib/serial.js';
import { Prisma } from '../generated/prisma/client.js';
import { AppError } from '../lib/errors.js';

/**
 * Montagem e congelamento de equipes (README RF-19/RF-20/RF-21).
 *
 * - O slot nasce da aquisição (lote vendido): o participante só escolhe preset
 *   para Pokémon que realmente adquiriu.
 * - A seleção é livre até a confirmação; depois, a equipe é imutável.
 * - A validação tem duas camadas: regras puras de domínio (seis Pokémon,
 *   pertencimento, espécie-base única, preset escolhido) e o `TeamValidator`
 *   do formato, que é a autoridade final sobre legalidade dos sets.
 */

export interface TeamServiceOptions {
  prisma?: PrismaClient;
  now?: () => Date;
}

export interface SelectPresetInput {
  roomId: string;
  memberId: string;
  pokemonId: string;
  presetId: string;
}

export interface SelectPresetResult {
  memberId: string;
  pokemonId: string;
  presetId: string;
  team: TeamSnapshotView;
}

export interface TeamValidationOutcome {
  memberId: string;
  valid: boolean;
  state: TeamSnapshotView['state'];
  errors: string[];
  details: TeamCompositionError[];
}

export interface ConfirmTeamInput {
  roomId: string;
  memberId: string;
  /** Versão da equipe conhecida pelo cliente (controle de concorrência). */
  teamVersion: number;
}

export interface ConfirmedTeam {
  memberId: string;
  version: number;
  confirmedAt: string;
  formatId: string;
  showdownVersion: string;
  /** Snapshot imutável dos seis sets. */
  sets: PokemonSet[];
  /** Versão de cada preset usado no snapshot (RF-21). */
  presetVersions: Record<string, string>;
  team: TeamSnapshotView;
}

export class TeamService {
  private readonly prisma: PrismaClient;
  private readonly now: () => Date;
  /**
   * Fila de execução do serviço.
   *
   * O adapter-pg reutiliza a prepared statement sem nome na mesma conexão:
   * duas queries concorrentes no mesmo cliente Prisma misturam os parâmetros.
   * O serviço serializa as operações para não cruzar leituras e escritas.
   */
  private readonly queue: SerialQueue;

  constructor(options: TeamServiceOptions = {}) {
    this.prisma = options.prisma ?? getPrisma();
    this.now = options.now ?? (() => new Date());
    this.queue = createSerialQueue();
  }

  /** Serializa as operações do serviço (ver comentário de `queue`). */
  private serialize<T>(operation: () => Promise<T>): Promise<T> {
    return this.queue.run(operation);
  }

  /** Elenco do participante: aquisições e presets disponíveis por espécie. */
  async getRoster(roomId: string, memberId: string): Promise<
    Array<{
      pokemonId: string;
      baseSpecies: string;
      selectedPresetId: string | null;
      presets: PresetView[];
    }>
  > {
    return this.serialize(() => this.getRosterInternal(roomId, memberId));
  }

  private async getRosterInternal(roomId: string, memberId: string): Promise<
    Array<{
      pokemonId: string;
      baseSpecies: string;
      selectedPresetId: string | null;
      presets: PresetView[];
    }>
  > {
    const acquired = await this.acquiredLots(roomId, memberId);
    if (acquired.length === 0) return [];

    const presets = await this.prisma.preset.findMany({
      where: { pokemonId: { in: acquired.map((lot) => lot.pokemonId) } },
      orderBy: [{ pokemonId: 'asc' }, { name: 'asc' }],
    });

    const slots = await this.prisma.teamSlot.findMany({
      where: { team: { roomId, memberId } },
      select: { pokemonId: true, presetId: true },
    });
    const selected = new Map(slots.map((slot) => [slot.pokemonId, slot.presetId]));

    return acquired.map((lot) => ({
      pokemonId: lot.pokemonId,
      baseSpecies: lot.baseSpecies,
      selectedPresetId: selected.get(lot.pokemonId) ?? null,
      presets: presets
        .filter((preset) => preset.pokemonId === lot.pokemonId)
        .map((preset) => toPresetView(preset)),
    }));
  }

  /** Escolhe (ou troca) o preset de um slot adquirido (RF-19). */
  async selectPreset(input: SelectPresetInput): Promise<SelectPresetResult> {
    return this.serialize(() => this.selectPresetInternal(input));
  }

  private async selectPresetInternal(input: SelectPresetInput): Promise<SelectPresetResult> {
    const team = await this.ensureTeam(input.roomId, input.memberId);
    if (team.state === 'CONFIRMED' || team.state === 'FROZEN') {
      throw new AppError('CONFLICT', 'A equipe já foi confirmada e não pode ser alterada.', 409);
    }

    const acquired = await this.acquiredLots(input.roomId, input.memberId);
    const acquiredIds = new Set(acquired.map((lot) => lot.pokemonId));

    const preset = await this.prisma.preset.findUnique({ where: { id: input.presetId } });
    const presetPokemonIds = new Set(preset?.pokemonId ? [preset.pokemonId] : []);

    const check = checkPresetSelection({
      acquiredPokemonIds: acquiredIds,
      slotPokemonId: input.pokemonId,
      presetPokemonIds,
      presetValid: preset !== null && preset.validatedAt !== null,
    });
    if (!check.ok) {
      throw new AppError('INVALID_REQUEST', check.message, 400, { code: check.code });
    }

    const lot = acquired.find((entry) => entry.pokemonId === input.pokemonId)!;

    await this.prisma.teamSlot.upsert({
      where: { teamId_pokemonId: { teamId: team.id, pokemonId: input.pokemonId } },
      create: {
        teamId: team.id,
        pokemonId: input.pokemonId,
        baseSpecies: lot.baseSpecies,
        presetId: input.presetId,
      },
      update: { presetId: input.presetId, baseSpecies: lot.baseSpecies },
    });

    // Toda escolha invalida a validação anterior: o estado volta a rascunho.
    await this.prisma.team.update({
      where: { id: team.id },
      data: { state: 'DRAFTING', errors: [], version: { increment: 1 } },
    });

    return {
      memberId: input.memberId,
      pokemonId: input.pokemonId,
      presetId: input.presetId,
      team: await this.buildTeamViewInternal(input.roomId, input.memberId),
    };
  }

  /** Valida a equipe montada (RF-20). */
  async validate(roomId: string, memberId: string): Promise<TeamValidationOutcome> {
    return this.serialize(() => this.validateInternal(roomId, memberId));
  }

  private async validateInternal(roomId: string, memberId: string): Promise<TeamValidationOutcome> {
    const team = await this.ensureTeam(roomId, memberId);
    const composition = await this.composeTeam(roomId, memberId);

    if (!composition.composition.valid) {
      const errors = composition.composition.errors.map((error) => error.message);
      await this.prisma.team.update({
        where: { id: team.id },
        data: { state: 'INVALID', errors },
      });
      return {
        memberId,
        valid: false,
        state: 'INVALID',
        errors,
        details: composition.composition.errors,
      };
    }

    // O `TeamValidator` é a autoridade final sobre legalidade dos sets.
    const formatId = composition.formatId;
    const result = validateTeam(composition.sets, formatId);
    if (!result.valid) {
      const errors = result.issues.map((issue) => issue.message);
      await this.prisma.team.update({
        where: { id: team.id },
        data: { state: 'INVALID', errors },
      });
      return {
        memberId,
        valid: false,
        state: 'INVALID',
        errors,
        details: composition.composition.errors,
      };
    }

    await this.prisma.team.update({
      where: { id: team.id },
      data: { state: 'VALID', errors: [] },
    });
    return { memberId, valid: true, state: 'VALID', errors: [], details: [] };
  }

  /** Valida e congela a equipe (RF-21). */
  async confirmTeam(input: ConfirmTeamInput): Promise<ConfirmedTeam> {
    return this.serialize(() => this.confirmTeamInternal(input));
  }

  private async confirmTeamInternal(input: ConfirmTeamInput): Promise<ConfirmedTeam> {
    const team = await this.ensureTeam(input.roomId, input.memberId);
    if (team.state === 'CONFIRMED' || team.state === 'FROZEN') {
      throw new AppError('CONFLICT', 'A equipe já foi confirmada.', 409);
    }
    if (team.version !== input.teamVersion) {
      throw new AppError(
        'CONFLICT',
        'A equipe mudou desde a última leitura; recarregue antes de confirmar.',
        409,
        { expected: team.version, received: input.teamVersion },
      );
    }

    // Versão sem trava: a confirmação já segura a fila do serviço.
    const outcome = await this.validateInternal(input.roomId, input.memberId);
    if (!outcome.valid) {
      throw new AppError('INVALID_REQUEST', 'A equipe não é válida para confirmação.', 400, {
        errors: outcome.errors,
      });
    }

    const composition = await this.composeTeam(input.roomId, input.memberId);
    const metadata = formatMetadata(composition.formatId);

    // Snapshot imutável: os sets e as versões dos presets usados.
    const sets: PokemonSet[] = composition.slots.map((slot) => ({
      ...slot.set,
      presetId: slot.presetId,
      presetVersion: slot.presetVersion,
    }));
    const presetVersions: Record<string, string> = {};
    for (const slot of composition.slots) {
      presetVersions[slot.presetId] = slot.presetVersion;
    }

    const confirmedAt = this.now();
    const updated = await this.prisma.team.update({
      where: { id: team.id },
      data: {
        sets: sets as unknown as Prisma.InputJsonValue,
        formatId: composition.formatId,
        showdownVersion: metadata.showdownVersion,
        state: 'CONFIRMED',
        errors: [],
        confirmedAt,
        version: { increment: 1 },
      },
    });

    return {
      memberId: input.memberId,
      version: updated.version,
      confirmedAt: confirmedAt.toISOString(),
      formatId: composition.formatId,
      showdownVersion: metadata.showdownVersion,
      sets,
      presetVersions,
      team: await this.buildTeamViewInternal(input.roomId, input.memberId),
    };
  }

  /** Snapshot da equipe para o snapshot da sala. */
  async buildTeamView(roomId: string, memberId: string): Promise<TeamSnapshotView> {
    return this.serialize(() => this.buildTeamViewInternal(roomId, memberId));
  }

  private async buildTeamViewInternal(roomId: string, memberId: string): Promise<TeamSnapshotView> {
    const team = await this.prisma.team.findUnique({
      where: { roomId_memberId: { roomId, memberId } },
      include: { slots: { include: { preset: true } } },
    });

    if (!team) {
      return {
        memberId,
        state: 'INCOMPLETE',
        slots: [],
        validated: false,
        errors: [],
        confirmedAt: null,
        version: 0,
      };
    }

    const slots: TeamSlotView[] = team.slots.map((slot) => ({
      pokemonId: slot.pokemonId,
      baseSpecies: slot.baseSpecies,
      presetId: slot.presetId,
      presetName: slot.preset?.name ?? null,
    }));

    return {
      memberId,
      state: team.state as TeamSnapshotView['state'],
      slots,
      validated: team.state === 'VALID' || team.state === 'CONFIRMED' || team.state === 'FROZEN',
      errors: readStringArray(team.errors),
      confirmedAt: team.confirmedAt ? team.confirmedAt.toISOString() : null,
      version: team.version,
    };
  }

  /** Cria a equipe do participante se ainda não existir e semeia os slots. */
  private async ensureTeam(roomId: string, memberId: string) {
    // `findUnique` antes do `create`: a versão do Showdown só é consultada
    // quando a equipe ainda não existe.
    const existing = await this.prisma.team.findUnique({
      where: { roomId_memberId: { roomId, memberId } },
    });
    const team =
      existing ??
      (await this.prisma.team.create({
        data: {
          roomId,
          memberId,
          formatId: 'gen9nationaldexag',
          showdownVersion: formatMetadata('gen9nationaldexag').showdownVersion,
          sets: [],
          state: 'INCOMPLETE',
        },
      }));

    // Semeia os slots a partir das aquisições (lotes vendidos). Slots já
    // escolhidos são preservados (`skipDuplicates`).
    const acquired = await this.acquiredLots(roomId, memberId);
    if (acquired.length > 0) {
      await this.prisma.teamSlot.createMany({
        data: acquired.map((lot) => ({
          teamId: team.id,
          pokemonId: lot.pokemonId,
          baseSpecies: lot.baseSpecies,
        })),
        skipDuplicates: true,
      });
    }

    return team;
  }

  /** Lotes vendidos ao participante (as aquisições da sala). */
  private async acquiredLots(roomId: string, memberId: string) {
    return this.prisma.lot.findMany({
      where: { roomId, state: 'SOLD', winnerId: memberId },
      orderBy: { position: 'asc' },
      select: { pokemonId: true, baseSpecies: true },
    });
  }

  /** Monta os sets da equipe a partir dos slots escolhidos. */
  private async composeTeam(roomId: string, memberId: string) {
    const team = await this.ensureTeam(roomId, memberId);
    const room = await this.prisma.room.findUnique({ where: { id: roomId } });
    const stored = (room?.rules ?? {}) as { teamSize?: number; formatId?: string };
    const teamSize = stored.teamSize ?? TEAM_SIZE;
    const formatId = stored.formatId ?? team.formatId;

    const slots = await this.prisma.teamSlot.findMany({
      where: { teamId: team.id },
      orderBy: { pokemonId: 'asc' },
      include: { preset: true },
    });

    const acquired = await this.acquiredLots(roomId, memberId);
    const acquiredIds = new Set(acquired.map((lot) => lot.pokemonId));

    const composition = validateTeamComposition({
      slots: slots.map((slot) => ({
        pokemonId: slot.pokemonId,
        baseSpecies: slot.baseSpecies,
        presetId: slot.presetId,
      })),
      acquiredPokemonIds: acquiredIds,
      teamSize,
    });

    const chosen = slots.filter((slot) => slot.presetId !== null && slot.preset !== null);
    const sets: PokemonSet[] = [];
    const chosenSlots: Array<{ set: PokemonSet; presetId: string; presetVersion: string }> = [];
    for (const slot of chosen) {
      const set = toSet(slot.preset!);
      sets.push(set);
      chosenSlots.push({
        set,
        presetId: slot.preset!.id,
        presetVersion: slot.preset!.version,
      });
    }

    return { composition, sets, slots: chosenSlots, formatId, teamSize };
  }
}

/** Converte a linha do preset no set do domínio (RF-17). */
function toSet(preset: {
  species: unknown;
  item: string;
  ability: string;
  moves: unknown;
  nature: string;
  evs: unknown;
  ivs: unknown;
  level: number;
  teraType: string | null;
  id: string;
  version: string;
}): PokemonSet {
  const species = isRecord(preset.species) ? preset.species : {};
  return {
    species: String(species['species'] ?? ''),
    item: preset.item,
    ability: preset.ability,
    moves: Array.isArray(preset.moves) ? (preset.moves as string[]) : [],
    nature: preset.nature,
    evs: isRecord(preset.evs) ? (preset.evs as PokemonSet['evs']) : undefined,
    ivs: isRecord(preset.ivs) ? (preset.ivs as PokemonSet['ivs']) : undefined,
    level: preset.level,
    ...(preset.teraType !== null ? { teraType: preset.teraType } : {}),
    presetId: preset.id,
    presetVersion: preset.version,
  };
}

function toPresetView(preset: {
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
}): PresetView {
  const species = isRecord(preset.species) ? preset.species : {};
  return {
    id: preset.id,
    name: preset.name,
    version: preset.version,
    formatId: preset.formatId,
    isAutomatic: preset.isAutomatic,
    source: preset.source,
    valid: preset.validatedAt !== null,
    set: {
      species: String(species['species'] ?? ''),
      item: preset.item,
      ability: preset.ability,
      moves: Array.isArray(preset.moves) ? (preset.moves as string[]) : [],
      nature: preset.nature,
      evs: isRecord(preset.evs) ? (preset.evs as never) : undefined,
      ivs: isRecord(preset.ivs) ? (preset.ivs as never) : undefined,
      level: preset.level,
      ...(preset.teraType !== null ? { teraType: preset.teraType } : {}),
    },
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readStringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : [];
}
