import { describe, expect, it } from 'vitest';
import { conditionOf, optionsFromRequest, speciesId, statusOf } from './battleOptions.js';

const side = {
  pokemon: [
    { ident: 'p1: Pikachu', details: 'Pikachu, L100', condition: '100/100', active: true },
    { ident: 'p1: Bulbasaur', details: 'Bulbasaur, L100', condition: '100/100' },
    { ident: 'p1: Charmander', details: 'Charmander, L100', condition: '0 fnt' },
  ],
};

describe('optionsFromRequest', () => {
  it('wait vira "pass"', () => {
    expect(optionsFromRequest({ wait: true })).toEqual([{ label: 'Passar a vez', choice: 'pass' }]);
  });

  it('teamPreview confirma a ordem atual', () => {
    expect(optionsFromRequest({ teamPreview: true, side }).pop()?.choice).toBe('team 123');
  });

  it('forceSwitch oferece só o banco vivo', () => {
    expect(optionsFromRequest({ forceSwitch: [true], side })).toEqual([
      { label: 'Trocar para Bulbasaur', choice: 'switch 2' },
    ]);
  });

  it('turno normal: golpes habilitados + troca para o banco vivo', () => {
    const options = optionsFromRequest({
      side,
      active: [{ moves: [{ move: 'Thunderbolt' }, { move: 'Surf', disabled: true }] }],
    });
    expect(options).toEqual([
      { label: 'Thunderbolt', choice: 'move 1' },
      { label: 'Trocar para Bulbasaur', choice: 'switch 2' },
    ]);
  });
});

describe('conditionOf', () => {
  it('extrai HP percentual de condition válida', () => {
    expect(conditionOf({ condition: '75/100' })).toEqual({
      hpPercent: 75,
      label: '75/100',
      fainted: false,
    });
  });

  it('marca como desmaiado quando condition termina em fnt', () => {
    expect(conditionOf({ condition: '0 fnt' })).toEqual({
      hpPercent: 0,
      label: '0 fnt',
      fainted: true,
    });
  });

  it('retorna null para condition ausente', () => {
    expect(conditionOf({})).toEqual({
      hpPercent: null,
      label: 'Condição não informada',
      fainted: false,
    });
  });

  it('retorna null para condition inválida', () => {
    expect(conditionOf({ condition: 'invalid' })).toEqual({
      hpPercent: null,
      label: 'invalid',
      fainted: false,
    });
  });

  it('clampa HP percentual acima de 100', () => {
    expect(conditionOf({ condition: '150/100' })).toEqual({
      hpPercent: 100,
      label: '150/100',
      fainted: false,
    });
  });
});

describe('speciesId', () => {
  it('extrai id da espécie de details estruturado', () => {
    expect(speciesId({ details: 'Pikachu, L100' })).toBe('pikachu');
  });

  it('remove espaços e caracteres especiais', () => {
    expect(speciesId({ details: 'Mr. Mime, L100' })).toBe('mrmime');
  });

  it('retorna null para details ausente', () => {
    expect(speciesId({})).toBe(null);
  });
});

describe('statusOf', () => {
  it('extrai condição de status estruturada', () => {
    expect(statusOf({ condition: '75/100 par' })).toBe('par');
    expect(statusOf({ condition: '42/100 tox' })).toBe('tox');
    expect(statusOf({ condition: '100/100 slp' })).toBe('slp');
  });

  it('retorna null sem status ou desmaiado', () => {
    expect(statusOf({ condition: '100/100' })).toBe(null);
    expect(statusOf({ condition: '0 fnt' })).toBe(null);
    expect(statusOf({})).toBe(null);
  });
});
