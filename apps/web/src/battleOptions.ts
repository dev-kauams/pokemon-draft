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

export type SidePokemon = NonNullable<NonNullable<ChoiceRequest['side']>['pokemon']>[number];

export interface PokemonCondition {
  hpPercent: number | null;
  label: string;
  fainted: boolean;
}

/** Condição estruturada enviada pelo `request` privado (não pelo log público). */
export function conditionOf(pokemon: SidePokemon): PokemonCondition {
  const condition = pokemon.condition ?? '';
  // Formatos: "75/100", "75/100 par", "0 fnt", "100/100 slp"
  const hpMatch = condition.match(/^(\d+)\/(\d+)/);
  const faintedMatch = condition.match(/^(\d+)\s+fnt$/);
  let hpPercent: number | null = null;
  if (hpMatch) {
    hpPercent = Math.max(0, Math.min(100, (Number(hpMatch[1]) / Number(hpMatch[2])) * 100));
  } else if (faintedMatch) {
    hpPercent = 0;
  }
  return {
    hpPercent,
    label: condition || 'Condição não informada',
    fainted: condition.endsWith('fnt') || hpPercent === 0,
  };
}

export type BattleStatusCode = 'par' | 'brn' | 'psn' | 'tox' | 'slp' | 'frz' | null;

/** Código de status estruturado vindo de `pokemon.condition` (ex.: "75/100 par"). */
export function statusOf(pokemon: SidePokemon): BattleStatusCode {
  const condition = pokemon.condition?.trim().toLowerCase() ?? '';
  const match = condition.match(/\b(par|brn|psn|tox|slp|frz)\b/);
  return match ? (match[1] as BattleStatusCode) : null;
}

/** Id da espécie para o sprite, derivado de `details` estruturado do simulador. */
export function speciesId(pokemon: SidePokemon): string | null {
  const species = pokemon.details?.split(',')[0]?.trim();
  return species ? species.toLowerCase().replace(/[^a-z0-9]+/g, '') : null;
}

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
