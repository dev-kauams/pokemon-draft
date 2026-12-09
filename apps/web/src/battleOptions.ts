/**
 * Opções de decisão derivadas da solicitação privada do simulador.
 * Lógica pura (sem DOM/socket) para poder ser testada isoladamente.
 */

export interface ChoiceRequest {
  wait?: boolean;
  teamPreview?: boolean;
  forceSwitch?: unknown;
  active?: Array<{ moves?: Array<{ move?: string; disabled?: boolean }> }>;
  side?: {
    pokemon?: Array<{ ident?: string; details?: string; condition?: string; active?: boolean }>;
  };
}

export interface ChoiceOption {
  label: string;
  choice: string;
}

type SidePokemon = NonNullable<NonNullable<ChoiceRequest['side']>['pokemon']>[number];

export function speciesLabel(pokemon: SidePokemon | undefined, index: number): string {
  if (!pokemon) return `Pokémon ${index + 1}`;
  const fromIdent = pokemon.ident?.split(': ')[1];
  if (fromIdent) return fromIdent;
  const fromDetails = pokemon.details?.split(',')[0];
  return fromDetails ?? `Pokémon ${index + 1}`;
}

/** Opções apresentadas ao jogador, todas derivadas da solicitação do simulador. */
export function optionsFromRequest(request: ChoiceRequest): ChoiceOption[] {
  if (request.wait === true) return [{ label: 'Passar a vez', choice: 'pass' }];

  const team = request.side?.pokemon ?? [];
  const benchAlive = team
    .map((pokemon, index) => ({ pokemon, index }))
    .filter(
      ({ pokemon }) =>
        !pokemon.active &&
        !(typeof pokemon.condition === 'string' && pokemon.condition.endsWith('fnt')),
    );

  if (request.teamPreview === true) {
    const order = team.map((_entry, index) => index + 1).join('');
    return [{ label: 'Confirmar ordem atual', choice: `team ${order}` }];
  }

  if (request.forceSwitch !== undefined) {
    return benchAlive.map(({ pokemon, index }) => ({
      label: `Trocar para ${speciesLabel(pokemon, index)}`,
      choice: `switch ${index + 1}`,
    }));
  }

  const moves = request.active?.[0]?.moves ?? [];
  const options: ChoiceOption[] = moves
    .map((move, index) => ({ move, index }))
    .filter(({ move }) => move.disabled !== true)
    .map(({ move, index }) => ({
      label: move.move ?? `Golpe ${index + 1}`,
      choice: `move ${index + 1}`,
    }));
  for (const { pokemon, index } of benchAlive) {
    options.push({
      label: `Trocar para ${speciesLabel(pokemon, index)}`,
      choice: `switch ${index + 1}`,
    });
  }
  return options;
}
