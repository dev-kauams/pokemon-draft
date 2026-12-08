import { describe, expect, it } from 'vitest';
import type { PokemonSet } from '@pokemon-draft/shared';
import { checkMatchReadiness, checkMatchResultTransition } from '../battle/match.js';

function sets(count = 6): PokemonSet[] {
  return Array.from({ length: count }, (_value, index) => ({
    species: `Pokemon${index}`,
    moves: ['tackle'],
  }));
}

function frozenTeam(memberId: string, overrides: Partial<{ state: string; formatId: string; sets: PokemonSet[] }> = {}) {
  return {
    memberId,
    state: overrides.state ?? 'CONFIRMED',
    formatId: overrides.formatId ?? 'gen9nationaldexag',
    sets: overrides.sets ?? sets(),
    showdownVersion: '0.11.11',
  };
}

describe('Confronto (RF-25/RF-26)', () => {
  it('aceita duas equipes congeladas do mesmo formato', () => {
    const result = checkMatchReadiness({
      p1: frozenTeam('m1'),
      p2: frozenTeam('m2'),
      p1MemberId: 'm1',
      p2MemberId: 'm2',
      formatId: 'gen9nationaldexag',
    });

    expect(result.ready).toBe(true);
    expect(result.errors).toEqual([]);
  });

  it('recusa equipe ainda não confirmada', () => {
    const result = checkMatchReadiness({
      p1: frozenTeam('m1', { state: 'DRAFTING' }),
      p2: frozenTeam('m2'),
      p1MemberId: 'm1',
      p2MemberId: 'm2',
      formatId: 'gen9nationaldexag',
    });

    expect(result.ready).toBe(false);
    expect(result.errors.map((error) => error.code)).toContain('TEAM_NOT_FROZEN');
  });

  it('recusa equipe de outro participante', () => {
    const result = checkMatchReadiness({
      p1: frozenTeam('outro'),
      p2: frozenTeam('m2'),
      p1MemberId: 'm1',
      p2MemberId: 'm2',
      formatId: 'gen9nationaldexag',
    });

    expect(result.ready).toBe(false);
    expect(result.errors.map((error) => error.code)).toContain('TEAM_WRONG_MEMBER');
  });

  it('recusa formato diferente do exigido pelo confronto', () => {
    const result = checkMatchReadiness({
      p1: frozenTeam('m1', { formatId: 'gen9oultra' }),
      p2: frozenTeam('m2'),
      p1MemberId: 'm1',
      p2MemberId: 'm2',
      formatId: 'gen9nationaldexag',
    });

    expect(result.ready).toBe(false);
    expect(result.errors.map((error) => error.code)).toContain('TEAM_FORMAT_MISMATCH');
  });

  it('recusa equipe incompleta ou sem snapshot', () => {
    const incomplete = checkMatchReadiness({
      p1: frozenTeam('m1', { sets: sets(5) }),
      p2: frozenTeam('m2'),
      p1MemberId: 'm1',
      p2MemberId: 'm2',
      formatId: 'gen9nationaldexag',
    });
    expect(incomplete.errors.map((error) => error.code)).toContain('TEAM_SIZE_MISMATCH');

    const empty = checkMatchReadiness({
      p1: frozenTeam('m1', { sets: [] }),
      p2: frozenTeam('m2'),
      p1MemberId: 'm1',
      p2MemberId: 'm2',
      formatId: 'gen9nationaldexag',
    });
    expect(empty.errors.map((error) => error.code)).toContain('SETS_MISSING');
  });

  it('recusa confronto com o mesmo participante nos dois lados', () => {
    const result = checkMatchReadiness({
      p1: frozenTeam('m1'),
      p2: frozenTeam('m1'),
      p1MemberId: 'm1',
      p2MemberId: 'm1',
      formatId: 'gen9nationaldexag',
    });

    expect(result.ready).toBe(false);
    expect(result.errors.map((error) => error.code)).toContain('TEAM_WRONG_MEMBER');
  });

  it('aceita o resultado final apenas uma vez', () => {
    expect(checkMatchResultTransition({ state: 'IN_PROGRESS', winnerId: null }).allowed).toBe(true);

    const finished = checkMatchResultTransition({ state: 'COMPLETED', winnerId: 'm1' });
    expect(finished.allowed).toBe(false);
    expect(finished.code).toBe('MATCH_ALREADY_FINISHED');

    const pending = checkMatchResultTransition({ state: 'PENDING', winnerId: null });
    expect(pending.allowed).toBe(false);
    expect(pending.code).toBe('MATCH_NOT_IN_PROGRESS');
  });
});
