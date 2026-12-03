import { describe, expect, it } from 'vitest';
import { SHOWDOWN_FORMAT_ID } from '@pokemon-draft/shared';
import {
  buildAutomaticPreset,
  speciesAbilities,
  speciesEligibility,
  speciesMovePool,
  speciesRequiredItems,
} from '../catalog.js';
import { listSpecies } from '../dex.js';
import { validatePresetSet } from '../validator.js';

describe('Catálogo do Dex (README RF-04)', () => {
  it('lista espécies e formas do National Dex instalado', () => {
    const species = listSpecies();

    expect(species.length).toBeGreaterThan(1000);
    expect(species.some((entry) => entry.id === 'bulbasaur')).toBe(true);
    expect(species.some((entry) => entry.id === 'urshifurapidstrike')).toBe(true);

    const bulbasaur = species.find((entry) => entry.id === 'bulbasaur');
    expect(bulbasaur?.num).toBe(1);
    expect(bulbasaur?.types).toEqual(['Grass', 'Poison']);
    expect(bulbasaur?.baseSpecies).toBe('Bulbasaur');
    expect(bulbasaur?.abilities).toContain('Overgrow');
  });

  it('normaliza a espécie-base das formas', () => {
    const species = listSpecies();
    const rapidStrike = species.find((entry) => entry.id === 'urshifurapidstrike');

    expect(rapidStrike).toBeDefined();
    expect(rapidStrike?.baseSpecies).toBe('Urshifu');
    expect(rapidStrike?.forme).toBe('Rapid-Strike');
    expect(rapidStrike?.baseName).toBe('Urshifu');
  });

  it('classifica a elegibilidade de espécies no formato', () => {
    const allowed = speciesEligibility(SHOWDOWN_FORMAT_ID, 'bulbasaur');
    expect(allowed.allowed).toBe(true);
    expect(allowed.reason).toBeNull();

    // Fora do National Dex do formato (forma "Past" sem tier NatDex).
    const outside = speciesEligibility(SHOWDOWN_FORMAT_ID, 'pikachucosplay');
    expect(outside.allowed).toBe(false);
    expect(outside.reason).toContain('National Dex');
  });

  it('expõe o pool de movimentos e as habilidades do Dex', () => {
    const pool = speciesMovePool(SHOWDOWN_FORMAT_ID, 'bulbasaur');
    expect(pool).toContain('tackle');

    const abilities = speciesAbilities(SHOWDOWN_FORMAT_ID, 'bulbasaur');
    expect(abilities[0]).toBe('Overgrow');
  });

  it('exige o item obrigatório da forma (Arceus precisa de plate)', () => {
    const items = speciesRequiredItems(SHOWDOWN_FORMAT_ID, 'arceusbug');
    expect(items).toContain('Insect Plate');
  });
});

describe('Preset automático (README RF-18/RF-05)', () => {
  it('gera preset validado pelo TeamValidator', () => {
    const preset = buildAutomaticPreset(SHOWDOWN_FORMAT_ID, 'bulbasaur');

    expect(preset).not.toBeNull();
    expect(preset?.validation.valid).toBe(true);
    expect(preset?.set.moves.length).toBeGreaterThan(0);
    expect(preset?.set.ability).toBeTruthy();
  });

  it('o preset gerado continua válido ao ser revalidado', () => {
    const preset = buildAutomaticPreset(SHOWDOWN_FORMAT_ID, 'garchomp');
    expect(preset).not.toBeNull();

    const revalidated = validatePresetSet(preset!.set, SHOWDOWN_FORMAT_ID);
    expect(revalidated.valid).toBe(true);
    expect(revalidated.issues).toEqual([]);
  });

  it('usa o item exigido pela forma (Arceus-Bug com Insect Plate)', () => {
    const preset = buildAutomaticPreset(SHOWDOWN_FORMAT_ID, 'arceusbug');

    expect(preset).not.toBeNull();
    expect(preset?.set.item).toBe('Insect Plate');
    expect(preset?.validation.valid).toBe(true);
  });

  it('inclui o movimento exigido pela forma (Keldeo Resolute)', () => {
    const preset = buildAutomaticPreset(SHOWDOWN_FORMAT_ID, 'keldeoresolute');

    expect(preset).not.toBeNull();
    expect(preset?.set.moves).toContain('secretsword');
  });

  it('não gera preset para espécie inexistente no formato', () => {
    expect(buildAutomaticPreset(SHOWDOWN_FORMAT_ID, 'pikachucosplay')).toBeNull();
  });

  it('recusa set sem movimento ou sem EVs', () => {
    const noMoves = validatePresetSet(
      { species: 'bulbasaur', moves: [], evs: { hp: 1 } },
      SHOWDOWN_FORMAT_ID,
    );
    expect(noMoves.valid).toBe(false);

    const noEvs = validatePresetSet(
      { species: 'bulbasaur', moves: ['tackle'] },
      SHOWDOWN_FORMAT_ID,
    );
    expect(noEvs.valid).toBe(false);
  });
});
