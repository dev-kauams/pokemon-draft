/**
 * Contratos de eventos Socket.IO (README §7).
 * Nomes seguem a proposta inicial do documento; a semântica é-normativa.
 */

export const CLIENT_EVENTS = {
  ROOM_JOIN: 'room:join',
  ROOM_READY: 'room:ready',
  ROOM_REMOVE_MEMBER: 'room:remove-member',
  ROOM_CLOSE: 'room:close',
  AUCTION_START: 'auction:start',
  AUCTION_BID: 'auction:bid',
  AUCTION_PASS: 'auction:pass',
  TEAM_SELECT_PRESET: 'team:select-preset',
  TEAM_CONFIRM: 'team:confirm',
  TOURNAMENT_CONFIGURE: 'tournament:configure',
  TOURNAMENT_START: 'tournament:start',
  BATTLE_CHOOSE: 'battle:choose',
} as const;

export const SERVER_EVENTS = {
  ROOM_SNAPSHOT: 'room:snapshot',
  ROOM_MEMBER_UPDATED: 'room:member-updated',
  AUCTION_LOT_STARTED: 'auction:lot-started',
  AUCTION_BID_ACCEPTED: 'auction:bid-accepted',
  AUCTION_TIMER_UPDATED: 'auction:timer-updated',
  AUCTION_LOT_ENDED: 'auction:lot-ended',
  AUCTION_STATE_UPDATED: 'auction:state-updated',
  TEAM_UPDATED: 'team:updated',
  TEAM_VALIDATION_RESULT: 'team:validation-result',
  TEAM_CONFIRMED: 'team:confirmed',
  TOURNAMENT_UPDATED: 'tournament:updated',
  BATTLE_PUBLIC_UPDATE: 'battle:public-update',
  BATTLE_PRIVATE_REQUEST: 'battle:private-request',
  BATTLE_CHOICE_ACCEPTED: 'battle:choice-accepted',
  BATTLE_ENDED: 'battle:ended',
  SYSTEM_ERROR: 'system:error',
} as const;

export type ClientEventName = (typeof CLIENT_EVENTS)[keyof typeof CLIENT_EVENTS];
export type ServerEventName = (typeof SERVER_EVENTS)[keyof typeof SERVER_EVENTS];

/** Resultado padrão de acknowledgement: aceito/rejeitado com código estruturado. */
export type AckResult<T = undefined> =
  | { ok: true; data: T }
  | { ok: false; error: { code: string; message: string; details?: unknown } };

export interface BidCommand {
  lotId: string;
  amount: number;
  operationId: string;
}

export interface SelectPresetCommand {
  pokemonId: string;
  presetId: string;
}

export interface BattleChooseCommand {
  battleId: string;
  /** Comando no formato de escolha do simulador (ex.: "move 1", "switch 2"). */
  choice: string;
  operationId: string;
}
