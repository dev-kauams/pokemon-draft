import { describe, expect, it } from 'vitest';
import { checkAcquireAllowed } from '../auction/exclusivity.js';

describe('checkAcquireAllowed (RF-06)', () => {
  it('permite adquirir espécie-base inédita', () => {
    const result = checkAcquireAllowed(
      { roomReservedBaseSpecies: new Set(), memberBaseSpecies: new Set() },
      'landorus',
    );
    expect(result.ok).toBe(true);
  });

  it('rejeita outra forma da mesma espécie-base já no elenco', () => {
    const result = checkAcquireAllowed(
      { roomReservedBaseSpecies: new Set(['landorus']), memberBaseSpecies: new Set(['landorus']) },
      'landorus',
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('SPECIES_ALREADY_IN_ROSTER');
  });

  it('rejeita espécie-base já reservada por outro participante', () => {
    const result = checkAcquireAllowed(
      { roomReservedBaseSpecies: new Set(['landorus']), memberBaseSpecies: new Set() },
      'landorus',
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('SPECIES_TAKEN_IN_ROOM');
  });
});
