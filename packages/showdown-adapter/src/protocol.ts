import type { BattleSide } from './types.js';

/**
 * Classificação das mensagens do protocolo do Pokémon Showdown (README RF-30).
 *
 * O `BattleStream` instalado expõe mensagens em blocos `tipo\n dados`:
 *   - `update`     — linhas públicas do log da batalha (com `|split|` por canal);
 *   - `sideupdate` — dados privados de um lado (`<side>\n|request|{...}` etc.);
 *   - `end`        — encerramento, com o payload final da batalha.
 *
 * Somente `sideupdate` carrega dados privados, e sempre identifica o lado.
 * Qualquer mensagem sem lado identificável é tratada como pública, exceto
 * `request`/`sideupdate`, que nunca podem ser transmitidas sem escopo.
 */

export type ProtocolMessageType = 'update' | 'sideupdate' | 'end' | string;

export interface ParsedProtocolMessage {
  type: ProtocolMessageType;
  /** Conteúdo bruto após o tipo. */
  data: string;
}

/** Divide um bloco `tipo\n dados` emitido pelo stream. */
export function parseProtocolMessage(chunk: string): ParsedProtocolMessage | null {
  const newline = chunk.indexOf('\n');
  if (newline === -1) return null;

  const type = chunk.slice(0, newline).trim();
  const data = chunk.slice(newline + 1);
  if (!type) return null;

  return { type, data };
}

export interface SideUpdate {
  side: BattleSide;
  /** Tipo do evento privado: `request`, `error` etc. */
  event: string;
  /** Payload cru (JSON string quando o evento é `request`). */
  payload: string;
}

/**
 * Interpreta uma mensagem `sideupdate`.
 * Formato real: `<side>\n|request|{json}` ou `<side>\n|error|texto`.
 */
export function parseSideUpdate(data: string): SideUpdate | null {
  const newline = data.indexOf('\n');
  if (newline === -1) return null;

  const rawSide = data.slice(0, newline).trim();
  const side = normalizeSide(rawSide);
  if (!side) return null;

  const rest = data.slice(newline + 1);
  if (!rest.startsWith('|')) return null;

  const withoutPipe = rest.slice(1);
  const separator = withoutPipe.indexOf('|');
  const event = (separator === -1 ? withoutPipe : withoutPipe.slice(0, separator)).trim();
  const payload = separator === -1 ? '' : withoutPipe.slice(separator + 1);

  return { side, event, payload };
}

/** Normaliza o identificador de lado (`p1`/`p2`). */
export function normalizeSide(value: unknown): BattleSide | undefined {
  if (value === 'p1' || value === 'p2') return value;
  if (typeof value === 'string') {
    const lower = value.toLowerCase();
    if (lower === 'p1' || lower === '1') return 'p1';
    if (lower === 'p2' || lower === '2') return 'p2';
  }
  if (value === 1) return 'p1';
  if (value === 2) return 'p2';
  return undefined;
}

/** Dados de um Pokémon na solicitação (`PokemonSwitchRequestData`). */
export interface RequestPokemon {
  ident?: string;
  details?: string;
  /** HP atual; "0 fnt" indica Pokémon desmaiado. */
  condition?: string;
  /** true quando o Pokémon está em campo. */
  active?: boolean;
}

/**
 * Interface de solicitação de decisão do simulador (`ChoiceRequest`).
 * Somente os campos necessários ao cliente são tipados aqui.
 */
export interface ChoiceRequestPayload {
  active?: Array<{
    moves?: Array<{ id?: string; move?: string; disabled?: boolean }>;
    canSwitchOut?: boolean;
  }>;
  side?: { id?: string; name?: string; pokemon?: RequestPokemon[] };
  /** Array de posições forçadas a entrar; `true` quando qualquer troca é válida. */
  forceSwitch?: Array<string | boolean> | boolean;
  wait?: boolean;
  teamPreview?: boolean;
  noCancel?: boolean;
  [key: string]: unknown;
}

/** Interpreta o JSON de uma solicitação `|request|`. */
export function parseRequest(payload: string): ChoiceRequestPayload | null {
  try {
    const parsed = JSON.parse(payload) as ChoiceRequestPayload;
    return parsed;
  } catch {
    return null;
  }
}

/** Um Pokémon está desmaiado quando a condição termina em "fnt". */
export function isFainted(pokemon: RequestPokemon | undefined): boolean {
  return typeof pokemon?.condition === 'string' && pokemon.condition.endsWith('fnt');
}

/**
 * Verifica se a escolha corresponde às opções da solicitação atual.
 * O cliente não pode inventar índices (README RF-28).
 */
export function isChoiceAllowed(request: ChoiceRequestPayload, choice: string): boolean {
  const normalized = choice.trim();

  if (request.wait === true) {
    return normalized === 'pass';
  }

  if (request.forceSwitch !== undefined) {
    const switchMatch = /^switch (\d+)$/.exec(normalized);
    if (!switchMatch) return false;

    const index = Number(switchMatch[1]);
    const pokemon = request.side?.pokemon;
    if (!Array.isArray(pokemon) || index < 1 || index > pokemon.length) return false;

    // O Pokémon em campo não pode "entrar" de novo.
    if (pokemon[index - 1]?.active) return false;

    if (Array.isArray(request.forceSwitch)) {
      const forced = request.forceSwitch[index - 1];
      // `true` = qualquer Pokémon pode entrar; string = ID do Pokémon forçado.
      return forced === true || typeof forced === 'string';
    }
    return true;
  }

  const moveMatch = /^move (-?\d+)$/.exec(normalized);
  if (moveMatch) {
    const index = Number(moveMatch[1]);
    const firstActive = request.active?.[0];
    const moves = firstActive?.moves;
    if (!Array.isArray(moves)) return false;
    // O simulador usa índices 1-based para escolhas; o índice 0 não existe.
    return index >= 1 && index <= moves.length;
  }

  if (request.teamPreview === true) {
    return /^team /.test(normalized);
  }

  if (/^switch (\d+)$/.test(normalized)) {
    const pokemon = request.side?.pokemon;
    if (!Array.isArray(pokemon) || pokemon.length === 0) return false;
    const index = Number(/^switch (\d+)$/.exec(normalized)?.[1] ?? '0');
    return index >= 1 && index <= pokemon.length && !pokemon[index - 1]?.active;
  }

  return normalized === 'pass' || normalized === 'default';
}
