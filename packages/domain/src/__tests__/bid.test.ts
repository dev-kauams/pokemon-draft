import { describe, expect, it } from 'vitest';
import { computeMaxBid, validateBid } from '../auction/bid.js';

const base = {
  balance: 40,
  slotsNeeded: 5,
  minBid: 1,
  currentHighestBid: null,
  currentHighestBidderId: null,
  bidderId: 'p1',
};

describe('computeMaxBid (RF-10)', () => {
  it('preserva o mínimo para as vagas restantes', () => {
    // README RF-10: saldo 40, 5 vagas, lance mínimo 1 => máximo 36.
    expect(computeMaxBid(40, 5, 1)).toBe(36);
  });

  it('permite usar todo o saldo quando resta apenas uma vaga', () => {
    expect(computeMaxBid(40, 1, 1)).toBe(40);
  });

  it('retorna 0 quando não há vagas', () => {
    expect(computeMaxBid(40, 0, 1)).toBe(0);
  });
});

describe('validateBid (RF-09)', () => {
  it('aceita o lance mínimo quando não há oferta', () => {
    const result = validateBid({ ...base, amount: 1 });
    expect(result.ok).toBe(true);
  });

  it('rejeita lance abaixo do mínimo', () => {
    const result = validateBid({ ...base, amount: 0 });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('BELOW_MINIMUM');
  });

  it('rejeita lance que não supera o maior lance atual', () => {
    const result = validateBid({
      ...base,
      currentHighestBid: 10,
      currentHighestBidderId: 'p2',
      amount: 10,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('NOT_ABOVE_HIGHEST');
  });

  it('aceita lance que supera o maior lance atual', () => {
    const result = validateBid({
      ...base,
      currentHighestBid: 10,
      currentHighestBidderId: 'p2',
      amount: 11,
    });
    expect(result.ok).toBe(true);
  });

  it('rejeita auto-lance do maior ofertante (RF-11)', () => {
    const result = validateBid({
      ...base,
      currentHighestBid: 10,
      currentHighestBidderId: 'p1',
      amount: 20,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('SELF_OUTBID');
  });

  it('rejeita lance acima do limite máximo preservando saldo', () => {
    const result = validateBid({ ...base, amount: 37 });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe('EXCEEDS_MAX_BID');
      expect(result.maxBid).toBe(36);
    }
  });

  it('rejeita lance acima do saldo', () => {
    const result = validateBid({ ...base, balance: 5, slotsNeeded: 1, amount: 10 });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('INSUFFICIENT_BALANCE');
  });

  it('rejeita valor não inteiro', () => {
    const result = validateBid({ ...base, amount: 1.5 });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('NOT_INTEGER');
  });

  it('rejeita lance quando o participante não tem vagas', () => {
    const result = validateBid({ ...base, slotsNeeded: 0, amount: 5 });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('NO_SLOTS');
  });
});
