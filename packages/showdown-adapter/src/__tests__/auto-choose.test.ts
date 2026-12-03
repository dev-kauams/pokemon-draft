import { describe, expect, it } from 'vitest';
import { autoChoose } from '../auto-choose.js';

describe('autoChoose (escolha sempre válida)', () => {
  it('escolhe a ordem de entrada no team preview', () => {
    const request = { teamPreview: true, side: { pokemon: [{}, {}, {}] } };
    expect(autoChoose(request)).toBe('team 123');
  });

  it('responde pass quando o simulador aguarda', () => {
    expect(autoChoose({ wait: true })).toBe('pass');
  });

  it('troca para o primeiro Pokémon disponível', () => {
    const request = {
      forceSwitch: [true],
      side: {
        pokemon: [
          { ident: 'Garchomp', condition: '0 fnt', active: false },
          { ident: 'Heatran', condition: '350/350', active: true },
          { ident: 'Landorus-Therian', condition: '350/350', active: false },
        ],
      },
    };
    expect(autoChoose(request)).toBe('switch 3');
  });

  it('escolhe o primeiro movimento habilitado', () => {
    const request = {
      active: [{ moves: [{ id: 'earthquake', disabled: true }, { id: 'dragonclaw' }] }],
    };
    expect(autoChoose(request)).toBe('move 2');
  });

  it('cai para default quando não há opções', () => {
    expect(autoChoose({})).toBe('default');
  });
});
