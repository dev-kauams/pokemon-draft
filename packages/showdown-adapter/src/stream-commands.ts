import type { PokemonSet } from '@pokemon-draft/shared';
import type { BattleSide } from './types.js';

/**
 * Construção dos comandos enviados ao `BattleStream`.
 *
 * Protocolo real da versão instalada do Pokémon Showdown (`sim/battle-stream.ts`):
 *   - `>start {json}`  — inicia a batalha; o JSON traz `formatid` e os jogadores;
 *   - `>p1 <decisão>`  — envia a decisão do jogador 1 (movimento/troca);
 *   - `>p2 <decisão>`  — envia a decisão do jogador 2.
 *
 * As equipes são informadas como objetos (o simulador empacota via `Teams.pack`).
 */

export interface StartOptionsPlayer {
  name: string;
  team: PokemonSet[];
  avatar?: string;
}

export interface StartOptions {
  formatid: string;
  p1: StartOptionsPlayer;
  p2: StartOptionsPlayer;
  seed?: string[];
}

export function startCommand(options: StartOptions): string {
  return `>start ${JSON.stringify(options)}`;
}

export function choiceCommand(side: BattleSide, choice: string): string {
  return `>${side} ${choice}`;
}
