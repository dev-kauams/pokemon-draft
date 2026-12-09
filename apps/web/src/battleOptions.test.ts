import { describe, expect, it } from 'vitest';
import { optionsFromRequest } from './battleOptions.js';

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
