import { isFainted, type ChoiceRequestPayload } from './protocol.js';

/**
 * Escolha automática de decisões.
 *
 * Usada pela prova técnica (README §21) e pelos testes de integração para
 * conduzir uma batalha sem intervenção humana. Não é uma estratégia: apenas
 * produce uma escolha sempre válida entre as opções da solicitação atual.
 */
export function autoChoose(request: ChoiceRequestPayload): string {
  if (request.wait === true) {
    return 'pass';
  }

  if (request.teamPreview === true) {
    const size = request.side?.pokemon?.length ?? 1;
    return `team ${Array.from({ length: size }, (_, i) => i + 1).join('')}`;
  }

  if (request.forceSwitch !== undefined) {
    const pokemon = request.side?.pokemon ?? [];
    for (let i = 0; i < pokemon.length; i += 1) {
      const entry = pokemon[i];
      if (!entry || entry.active || isFainted(entry)) continue;
      return `switch ${i + 1}`;
    }
    return 'pass';
  }

  const moves = request.active?.[0]?.moves;
  if (Array.isArray(moves)) {
    for (let i = 0; i < moves.length; i += 1) {
      if (moves[i]?.disabled !== true) return `move ${i + 1}`;
    }
  }

  return 'default';
}
