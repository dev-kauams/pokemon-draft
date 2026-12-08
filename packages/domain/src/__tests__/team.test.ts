import { describe, expect, it } from 'vitest';
import { checkPresetSelection, validateTeamComposition } from '../team/team.js';

/**
 * Regras puras de composição de equipe (README RF-19/RF-20). Sem I/O.
 */

const SIX = ['a', 'b', 'c', 'd', 'e', 'f'];

function slots(count = 6, baseSpeciesPrefix = 'base') {
  return SIX.slice(0, count).map((pokemonId, index) => ({
    pokemonId,
    baseSpecies: `${baseSpeciesPrefix}-${index}`,
    presetId: `preset-${index}`,
  }));
}

describe('composição da equipe (RF-20)', () => {
  it('aceita uma equipe completa com preset em cada slot', () => {
    const result = validateTeamComposition({
      slots: slots(),
      acquiredPokemonIds: new Set(SIX),
    });

    expect(result.valid).toBe(true);
    expect(result.errors).toEqual([]);
  });

  it('exige exatamente seis Pokémon', () => {
    const result = validateTeamComposition({
      slots: slots(5),
      acquiredPokemonIds: new Set(SIX),
    });

    expect(result.valid).toBe(false);
    expect(result.errors[0]?.code).toBe('TEAM_SIZE_MISMATCH');
  });

  it('recusa Pokémon que o participante não adquiriu', () => {
    const result = validateTeamComposition({
      slots: slots(),
      acquiredPokemonIds: new Set(['a', 'b', 'c', 'd', 'e']),
    });

    expect(result.valid).toBe(false);
    const error = result.errors.find((entry) => entry.code === 'SLOT_NOT_ACQUIRED');
    expect(error?.pokemonId).toBe('f');
  });

  it('exige preset escolhido em cada slot', () => {
    const incomplete = slots().map((slot, index) =>
      index === 2 ? { ...slot, presetId: null } : slot,
    );

    const result = validateTeamComposition({
      slots: incomplete,
      acquiredPokemonIds: new Set(SIX),
    });

    expect(result.valid).toBe(false);
    const error = result.errors.find((entry) => entry.code === 'MISSING_PRESET');
    expect(error?.pokemonId).toBe('c');
  });

  it('recusa espécie-base duplicada na mesma equipe', () => {
    const duplicated = slots().map((slot, index) =>
      index === 3 ? { ...slot, baseSpecies: 'base-0' } : slot,
    );

    const result = validateTeamComposition({
      slots: duplicated,
      acquiredPokemonIds: new Set(SIX),
    });

    expect(result.valid).toBe(false);
    const error = result.errors.find((entry) => entry.code === 'DUPLICATE_BASE_SPECIES');
    expect(error?.pokemonId).toBe('d');
  });
});

describe('seleção de preset (RF-19)', () => {
  it('aceita preset válido da espécie adquirida', () => {
    const result = checkPresetSelection({
      acquiredPokemonIds: new Set(['pikachu']),
      slotPokemonId: 'pikachu',
      presetPokemonIds: new Set(['pikachu']),
      presetValid: true,
    });

    expect(result).toEqual({ ok: true });
  });

  it('recusa preset de espécie não adquirida', () => {
    const result = checkPresetSelection({
      acquiredPokemonIds: new Set(['pikachu']),
      slotPokemonId: 'charizard',
      presetPokemonIds: new Set(['charizard']),
      presetValid: true,
    });

    expect(result.ok).toBe(false);
    expect(result.ok === false && result.code).toBe('POKEMON_NOT_ACQUIRED');
  });

  it('recusa preset de outra espécie', () => {
    const result = checkPresetSelection({
      acquiredPokemonIds: new Set(['pikachu']),
      slotPokemonId: 'pikachu',
      presetPokemonIds: new Set(['raichu']),
      presetValid: true,
    });

    expect(result.ok).toBe(false);
    expect(result.ok === false && result.code).toBe('PRESET_WRONG_SPECIES');
  });

  it('recusa preset inexistente', () => {
    const result = checkPresetSelection({
      acquiredPokemonIds: new Set(['pikachu']),
      slotPokemonId: 'pikachu',
      presetPokemonIds: new Set(),
      presetValid: true,
    });

    expect(result.ok).toBe(false);
    expect(result.ok === false && result.code).toBe('PRESET_NOT_FOUND');
  });

  it('recusa preset não validado', () => {
    const result = checkPresetSelection({
      acquiredPokemonIds: new Set(['pikachu']),
      slotPokemonId: 'pikachu',
      presetPokemonIds: new Set(['pikachu']),
      presetValid: false,
    });

    expect(result.ok).toBe(false);
    expect(result.ok === false && result.code).toBe('PRESET_NOT_VALID');
  });
});
