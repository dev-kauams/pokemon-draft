import { describe, expect, it } from 'vitest';
import {
  decideUnsoldLot,
  extendDeadline,
  remainingMs,
  selectQueueCandidates,
  shouldExtendDeadline,
} from '../auction/queue.js';

/**
 * Regras puras de fila de lotes e de janela de extensão (README RF-07, RF-12,
 * RF-13). Sem I/O.
 */

describe('fila de lotes', () => {
  it('mantém no máximo um lote por espécie-base (RF-06)', () => {
    const selected = selectQueueCandidates(
      [
        { pokemonId: 'charizard', baseSpecies: 'charizard', num: 6 },
        { pokemonId: 'charizard-mega-x', baseSpecies: 'charizard', num: 6 },
        { pokemonId: 'blastoise', baseSpecies: 'blastoise', num: 7 },
      ],
      10,
    );

    expect(selected.map((entry) => entry.pokemonId)).toEqual(['charizard', 'blastoise']);
  });

  it('prefere a forma canônica quando ela existe', () => {
    const selected = selectQueueCandidates(
      [
        { pokemonId: 'charizard-mega-x', baseSpecies: 'charizard', num: 6 },
        { pokemonId: 'charizard', baseSpecies: 'charizard', num: 6 },
      ],
      10,
    );

    expect(selected.map((entry) => entry.pokemonId)).toEqual(['charizard']);
  });

  it('ordena por número do Dex e respeita o limite', () => {
    const selected = selectQueueCandidates(
      [
        { pokemonId: 'pikachu', baseSpecies: 'pikachu', num: 25 },
        { pokemonId: 'bulbasaur', baseSpecies: 'bulbasaur', num: 1 },
        { pokemonId: 'charmander', baseSpecies: 'charmander', num: 4 },
      ],
      2,
    );

    expect(selected.map((entry) => entry.pokemonId)).toEqual(['bulbasaur', 'charmander']);
  });

  it('devolve lista vazia para limite não positivo', () => {
    expect(selectQueueCandidates([{ pokemonId: 'pikachu', baseSpecies: 'pikachu', num: 25 }], 0)).toEqual([]);
  });
});

describe('janela de extensão (RF-12)', () => {
  const endsAt = new Date('2026-12-07T12:00:20.000Z');

  it('estende quando o lance cai dentro da janela final', () => {
    const now = new Date('2026-12-07T12:00:16.000Z');
    expect(shouldExtendDeadline(endsAt, now, 5)).toBe(true);
  });

  it('não estende fora da janela final', () => {
    const now = new Date('2026-12-07T12:00:10.000Z');
    expect(shouldExtendDeadline(endsAt, now, 5)).toBe(false);
  });

  it('soma a extensão ao prazo atual', () => {
    const extended = extendDeadline(endsAt, 5);
    expect(extended.toISOString()).toBe('2026-12-07T12:00:25.000Z');
    expect(remainingMs(extended, endsAt)).toBe(5000);
  });

  it('restante é zero quando o prazo passou', () => {
    expect(remainingMs(endsAt, new Date('2026-12-07T12:01:00.000Z'))).toBeLessThan(0);
  });
});

describe('lote não vendido (RF-13)', () => {
  it('requeuja até o limite de tentativas', () => {
    expect(decideUnsoldLot(0, 2)).toBe('REQUEUE');
    expect(decideUnsoldLot(1, 2)).toBe('REQUEUE');
    expect(decideUnsoldLot(2, 2)).toBe('DROP');
  });

  it('descarta imediatamente quando não há retentativas', () => {
    expect(decideUnsoldLot(0, 0)).toBe('DROP');
  });
});
