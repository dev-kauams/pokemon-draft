import type { PokemonSet } from '@pokemon-draft/shared';

export interface TeamValidationIssue {
  /** Texto exato devolvido pelo TeamValidator. */
  raw: string;
  /** Mensagem compreensível para o usuário (README RF-20). */
  message: string;
}

export interface TeamValidationResult {
  valid: boolean;
  issues: TeamValidationIssue[];
}

export interface FormatCheckResult {
  formatId: string;
  name: string;
  exists: boolean;
  /** Divergência entre o nome esperado e o nome efetivo, quando houver. */
  expectedName: string;
  matchesExpected: boolean;
}

export type BattleSide = 'p1' | 'p2';

export interface BattlePlayer {
  side: BattleSide;
  name: string;
  team: PokemonSet[];
}

/** Mensagem pública do protocolo: visível aos dois participantes. */
export interface BattlePublicEvent {
  kind: 'public';
  type: string;
  payload: Record<string, unknown>;
}

/** Solicitação privada: visível apenas ao jogador do lado correspondente. */
export interface BattlePrivateEvent {
  kind: 'private';
  side: BattleSide;
  type: string;
  payload: Record<string, unknown>;
}

export type BattleEvent = BattlePublicEvent | BattlePrivateEvent;

export interface BattleResult {
  winner: BattleSide | null;
  /** true quando a batalha terminou em empate. */
  isDraw: boolean;
  reason: string | null;
  /** Log bruto do simulador, para auditoria/depuração. */
  log: string[];
}

export interface BattleOptions {
  formatId: string;
  players: [BattlePlayer, BattlePlayer];
  /** Seed do PRNG, para reprodutibilidade (README §10.4). */
  seed?: string[];
}

/**
 * Resultado de uma escolha de decisão enviada pelo cliente.
 * `accepted: false` significa que a decisão não pode ser encaminhada ao simulador.
 */
export interface ChoiceOutcome {
  accepted: boolean;
  code?: string;
  message?: string;
}
