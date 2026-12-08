import { describe, expect, it } from 'vitest';
import {
  isChoiceAllowed,
  isFainted,
  normalizeSide,
  parseProtocolMessage,
  parseRequest,
  parseSideUpdate,
} from '../protocol.js';

describe('leitura do stream (BattleStream instalado)', () => {
  it('divide um bloco "tipo\\ndados"', () => {
    const parsed = parseProtocolMessage('update\n|t:|1\n|player|p1|A||');
    expect(parsed?.type).toBe('update');
    expect(parsed?.data).toContain('|player|p1|A||');
  });

  it('ignora blocos sem quebra de linha', () => {
    expect(parseProtocolMessage('update')).toBeNull();
  });

  it('interpreta sideupdate de request', () => {
    const update = parseSideUpdate('p1\n|request|{"teamPreview":true}');
    expect(update?.side).toBe('p1');
    expect(update?.event).toBe('request');
    expect(update?.payload).toBe('{"teamPreview":true}');
  });

  it('interpreta sideupdate de erro', () => {
    const update = parseSideUpdate('p2\n|error|[Invalid] choice');
    expect(update?.side).toBe('p2');
    expect(update?.event).toBe('error');
  });

  it('ignora sideupdate sem lado válido', () => {
    expect(parseSideUpdate('x9\n|request|{}')).toBeNull();
  });

  it('interpreta o JSON da solicitação', () => {
    const request = parseRequest('{"active":[{"moves":[{"id":"earthquake"}]}],"side":{"id":"p1"}}');
    expect(request?.active?.[0]?.moves?.[0]?.id).toBe('earthquake');
  });

  it('detecta Pokémon desmaiado pela condição', () => {
    expect(isFainted({ condition: '0 fnt' })).toBe(true);
    expect(isFainted({ condition: '358/358' })).toBe(false);
  });
});

describe('normalizeSide', () => {
  it('aceita p1/p2 e equivalentes numéricos', () => {
    expect(normalizeSide('p1')).toBe('p1');
    expect(normalizeSide('p2')).toBe('p2');
    expect(normalizeSide(1)).toBe('p1');
    expect(normalizeSide(2)).toBe('p2');
    expect(normalizeSide('x')).toBeUndefined();
  });
});

describe('isChoiceAllowed (README RF-28)', () => {
  const request = {
    active: [{ moves: [{ id: 'earthquake' }, { id: 'dragonclaw' }] }],
    side: { id: 'p1', pokemon: [{ ident: 'Garchomp', active: false }, { ident: 'Heatran', active: true }] },
  };

  it('aceita movimento dentro das opções', () => {
    expect(isChoiceAllowed(request, 'move 1')).toBe(true);
    expect(isChoiceAllowed(request, 'move 2')).toBe(true);
  });

  it('rejeita movimento fora das opções', () => {
    expect(isChoiceAllowed(request, 'move 0')).toBe(false);
    expect(isChoiceAllowed(request, 'move 3')).toBe(false);
  });

  it('rejeita comandos livres', () => {
    expect(isChoiceAllowed(request, 'rm -rf')).toBe(false);
  });

  it('exige troca quando o simulador força switch', () => {
    // `forceSwitch` é paralelo aos slots ativos: o alvo de `switch N` é a
    // posição N-1 do roster (`side.pokemon`).
    const forced = { ...request, forceSwitch: [true] };
    expect(isChoiceAllowed(forced, 'switch 1')).toBe(true);
    expect(isChoiceAllowed(forced, 'move 1')).toBe(false);
    // O Pokémon em campo não pode entrar novamente.
    expect(isChoiceAllowed(forced, 'switch 2')).toBe(false);
  });

  it('rejeita troca para Pokémon fora do roster ou desmaiado', () => {
    const forced = {
      ...request,
      forceSwitch: [true],
      side: {
        id: 'p1',
        pokemon: [
          { ident: 'Garchomp', active: false, condition: '0 fnt' },
          { ident: 'Heatran', active: true, condition: '282/282' },
          { ident: 'Abra', active: false, condition: '190/190' },
        ],
      },
    };
    expect(isChoiceAllowed(forced, 'switch 1')).toBe(false);
    expect(isChoiceAllowed(forced, 'switch 3')).toBe(true);
    expect(isChoiceAllowed(forced, 'switch 4')).toBe(false);
  });

  it('rejeita movimento desabilitado', () => {
    const withDisabled = {
      ...request,
      active: [{ moves: [{ id: 'earthquake', disabled: true }, { id: 'dragonclaw' }] }],
    };
    expect(isChoiceAllowed(withDisabled, 'move 1')).toBe(false);
    expect(isChoiceAllowed(withDisabled, 'move 2')).toBe(true);
  });

  it('exige pass quando o simulador aguarda', () => {
    expect(isChoiceAllowed({ wait: true }, 'pass')).toBe(true);
    expect(isChoiceAllowed({ wait: true }, 'move 1')).toBe(false);
  });
});
