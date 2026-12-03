/**
 * Estados do domínio compartilhados entre backend e frontend.
 * Fonte: README §9. Transições são validadas no backend; o frontend apenas renderiza.
 */

export const ROOM_STATES = [
  'LOBBY',
  'AUCTION',
  'TEAM_BUILD',
  'TOURNAMENT',
  'COMPLETED',
  'PAUSED',
  'CANCELLED',
] as const;
export type RoomState = (typeof ROOM_STATES)[number];

export const LOT_STATES = ['QUEUED', 'ACTIVE', 'SOLD', 'UNSOLD'] as const;
export type LotState = (typeof LOT_STATES)[number];

export const TEAM_STATES = [
  'INCOMPLETE',
  'DRAFTING',
  'VALIDATING',
  'VALID',
  'INVALID',
  'CONFIRMED',
  'FROZEN',
] as const;
export type TeamState = (typeof TEAM_STATES)[number];

export const MATCH_STATES = [
  'PENDING',
  'READY',
  'IN_PROGRESS',
  'COMPLETED',
  'INTERRUPTED',
  'CANCELLED',
] as const;
export type MatchState = (typeof MATCH_STATES)[number];

export const TOURNAMENT_FORMATS = ['ELIMINATION', 'ROUND_ROBIN'] as const;
export type TournamentFormat = (typeof TOURNAMENT_FORMATS)[number];
