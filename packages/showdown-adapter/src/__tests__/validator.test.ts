import { describe, expect, it } from 'vitest';
import { SHOWDOWN_FORMAT_ID } from '@pokemon-draft/shared';
import { validateTeam } from '../validator.js';
import { PROOF_TEAM_P1, PROOF_TEAM_P2 } from '../scripts/proof-teams.js';

describe('TeamValidator (README RF-20)', () => {
  it('aceita as equipes de teste da prova técnica', () => {
    const p1 = validateTeam(PROOF_TEAM_P1, SHOWDOWN_FORMAT_ID);
    const p2 = validateTeam(PROOF_TEAM_P2, SHOWDOWN_FORMAT_ID);

    expect(p1.issues.map((i) => i.raw)).toEqual([]);
    expect(p2.issues.map((i) => i.raw)).toEqual([]);
    expect(p1.valid).toBe(true);
    expect(p2.valid).toBe(true);
    // Primeira validação carrega o formato: sob `pnpm -r test` paralelo estoura os 5 s padrão.
  }, 30_000);

  it('rejeita movimento ilegal', () => {
    const invalid = [
      {
        species: 'Garchomp',
        item: 'Life Orb',
        ability: 'Rough Skin',
        moves: ['Thunderbolt', 'Earthquake', 'Swords Dance', 'Substitute'],
        nature: 'Adamant',
      },
    ];
    const result = validateTeam(invalid, SHOWDOWN_FORMAT_ID);
    expect(result.valid).toBe(false);
    expect(result.issues.length).toBeGreaterThan(0);
  });

  it('rejeita equipe incompleta', () => {
    const result = validateTeam(PROOF_TEAM_P1.slice(0, 3), SHOWDOWN_FORMAT_ID);
    expect(result.valid).toBe(false);
  });
});
