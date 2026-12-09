import type { LotState, RoomState, TeamState } from './states.js';
import type { TournamentFormat } from './states.js';

/** Set Pokémon no formato aceito pelo adaptador do Showdown. */
export interface PokemonSet {
  species: string;
  /** Apelido do set (limite de 18 caracteres do simulador). */
  name?: string;
  item?: string;
  ability?: string;
  moves: string[];
  nature?: string;
  evs?: Partial<Record<'hp' | 'atk' | 'def' | 'spa' | 'spd' | 'spe', number>>;
  ivs?: Partial<Record<'hp' | 'atk' | 'def' | 'spa' | 'spd' | 'spe', number>>;
  level?: number;
  teraType?: string;
  /** Metadados de apresentação do preset (não usados pelo simulador). */
  role?: string;
  presetId?: string;
  presetVersion?: string;
}

export interface RoomRules {
  name: string;
  maxParticipants: number;
  initialBudget: number;
  teamSize: number;
  minBid: number;
  lotDurationSeconds: number;
  bidExtensionSeconds: number;
  /** Janela final em que um lance aceito estende o prazo (README RF-12). */
  bidExtensionWindowSeconds: number;
  /** Tentativas extras de um lote não vendido (README RF-13). */
  unsoldLotMaxRetries: number;
  formatId: string;
  tournamentFormat: TournamentFormat;
}

export interface RoomMemberView {
  id: string;
  displayName: string;
  isHost: boolean;
  isReady: boolean;
  isConnected: boolean;
  balance: number;
  acquiredCount: number;
  acquiredPokemon: Array<{ pokemonId: string; baseSpecies: string }>;
}

export interface RoomSnapshot {
  roomId: string;
  inviteCode: string;
  state: RoomState;
  rules: RoomRules;
  members: RoomMemberView[];
  auction: AuctionSnapshot | null;
  teams: TeamSnapshotView[];
  tournament: TournamentSnapshot | null;
}

export interface AuctionSnapshot {
  currentLot: AuctionLotView | null;
  lotQueueLength: number;
  recentBids: AuctionBidView[];
}

export interface AuctionLotView {
  id: string;
  position: number;
  state: LotState;
  pokemonId: string;
  pokemonName: string;
  baseSpecies: string;
  endsAt: string | null;
  highestBid: number | null;
  highestBidderId: string | null;
  /** Lance mínimo do lote (RF-09). */
  minBid: number;
  /** Contagem de extensões aplicadas no prazo (RF-12). */
  extensionCount: number;
  /** Tentativas já feitas por um lote não vendido (RF-13). */
  retryCount: number;
}

export interface AuctionBidView {
  id: string;
  lotId: string;
  bidderId: string;
  amount: number;
  sequence: number;
  acceptedAt: string;
}

/** Slot da equipe: espécie adquirida e preset escolhido (RF-19). */
export interface TeamSlotView {
  pokemonId: string;
  baseSpecies: string;
  presetId: string | null;
  presetName: string | null;
}

export interface TeamSnapshotView {
  memberId: string;
  state: TeamState;
  slots: TeamSlotView[];
  validated: boolean;
  errors: string[];
  confirmedAt: string | null;
  /** Versão da equipe: usada como controle de concorrência na confirmação. */
  version: number;
}

/** Elenco do participante: aquisições e presets disponíveis por espécie. */
export interface RosterView {
  memberId: string;
  slots: Array<{
    pokemonId: string;
    baseSpecies: string;
    selectedPresetId: string | null;
    presets: PresetView[];
  }>;
}

export interface TournamentSnapshot {
  format: TournamentFormat;
  state: string;
  championId: string | null;
  bracket: BracketView[];
  standings: StandingView[];
}

export interface BracketView {
  round: number;
  matches: Array<{
    id: string;
    /** Id persistido da partida (`Match.id`); null até a partida ser criada. */
    matchId: string | null;
    player1Id: string | null;
    player2Id: string | null;
    state: string;
    winnerId: string | null;
  }>;
}

export interface StandingView {
  memberId: string;
  points: number;
  wins: number;
  draws: number;
  losses: number;
}

/** Preset como apresentado (RF-17/RF-18). */
export interface PresetView {
  id: string;
  name: string;
  version: string;
  formatId: string;
  isAutomatic: boolean;
  source: string;
  valid: boolean;
  set: PokemonSet;
}

/** Entrada do catálogo consultável (RF-04). */
export interface PokemonCatalogView {
  id: string;
  name: string;
  baseSpecies: string;
  baseName: string | null;
  forme: string | null;
  num: number | null;
  types: string[];
  baseStats: Record<string, number>;
  abilities: string[];
  tier: string | null;
  isNonstandard: boolean;
  battleOnly: boolean;
  cosmeticFormes: boolean;
  hasValidPreset: boolean;
}

/** Detalhe do catálogo com presets (RF-04/RF-18). */
export interface PokemonCatalogDetail extends PokemonCatalogView {
  presets: PresetView[];
}

/** Relatório de cobertura do catálogo (RF-05). */
export interface CatalogCoverage {
  totalCataloged: number;
  totalEligible: number;
  totalWithValidPreset: number;
  pendingCount: number;
  pendingSample: string[];
}
