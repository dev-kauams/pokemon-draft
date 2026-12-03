/**
 * Constantes de configuração do MVP (README §2.1).
 * O formato do simulador é versionado: nunca repetir a string em vários arquivos.
 */

export const SHOWDOWN_FORMAT_ID = 'gen9nationaldexag';
export const SHOWDOWN_FORMAT_NAME = '[Gen 9] National Dex AG';

export const TEAM_SIZE = 6;
export const MIN_PARTICIPANTS = 2;
export const MAX_PARTICIPANTS = 8;

export const DEFAULT_INITIAL_BUDGET = 100;
export const DEFAULT_MIN_BID = 1;
export const DEFAULT_LOT_DURATION_SECONDS = 20;
export const DEFAULT_BID_EXTENSION_SECONDS = 5;

/** Saldo preservado para as vagas restantes ao calcular o lance máximo (README RF-10). */
export const BUDGET_RESERVE_PER_REMAINING_SLOT = true;

/** Pontuação do torneio de pontos corridos (README RF-24). */
export const ROUND_ROBIN_POINTS = {
  WIN: 3,
  DRAW: 1,
  LOSS: 0,
} as const;
