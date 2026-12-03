import type { PokemonSet } from '@pokemon-draft/shared';

/**
 * Equipes de teste para a prova técnica do simulador (README §21).
 * Sets legais para `[Gen 9] National Dex AG` — a legalidade final é sempre
 * decidida pelo `TeamValidator` da versão instalada.
 *
 * Limite de EVs do formato: 510 por Pokémon.
 */

export const PROOF_TEAM_P1: PokemonSet[] = [
  {
    species: 'Garchomp',
    item: 'Life Orb',
    ability: 'Rough Skin',
    moves: ['Earthquake', 'Dragon Claw', 'Swords Dance', 'Substitute'],
    nature: 'Adamant',
    evs: { hp: 4, atk: 252, def: 2, spe: 252 },
    level: 100,
  },
  {
    species: 'Heatran',
    item: 'Leftovers',
    ability: 'Flash Fire',
    moves: ['Flamethrower', 'Flash Cannon', 'Earthquake', 'Stealth Rock'],
    nature: 'Bold',
    evs: { hp: 252, def: 2, spa: 252, spd: 4 },
    level: 100,
  },
  {
    species: 'Landorus-Therian',
    item: 'Leftovers',
    ability: 'Intimidate',
    moves: ['Earthquake', 'Stealth Rock', 'U-turn', 'Stone Edge'],
    nature: 'Adamant',
    evs: { hp: 4, atk: 252, def: 2, spe: 252 },
    level: 100,
  },
  {
    species: 'Toxapex',
    item: 'Leftovers',
    ability: 'Merciless',
    moves: ['Toxic', 'Recover', 'Toxic Spikes', 'Ice Beam'],
    nature: 'Bold',
    evs: { hp: 252, def: 2, spa: 252, spd: 4 },
    level: 100,
  },
  {
    species: 'Zapdos',
    item: 'Leftovers',
    ability: 'Pressure',
    moves: ['Thunderbolt', 'Heat Wave', 'Roost', 'Substitute'],
    nature: 'Modest',
    evs: { hp: 252, spa: 252, spd: 2, spe: 4 },
    level: 100,
  },
  {
    species: 'Excadrill',
    item: 'Choice Scarf',
    ability: 'Sand Rush',
    moves: ['Earthquake', 'Rapid Spin', 'Iron Head', 'Rock Tomb'],
    nature: 'Jolly',
    evs: { hp: 4, atk: 252, def: 2, spe: 252 },
    level: 100,
  },
];

export const PROOF_TEAM_P2: PokemonSet[] = [
  {
    species: 'Kyogre',
    item: 'Choice Scarf',
    ability: 'Drizzle',
    moves: ['Water Spout', 'Hydro Pump', 'Ice Beam', 'Thunder'],
    nature: 'Timid',
    evs: { hp: 4, spa: 252, spd: 2, spe: 252 },
    level: 100,
  },
  {
    species: 'Rayquaza',
    item: 'Choice Band',
    ability: 'Air Lock',
    moves: ['Dragon Ascent', 'Earthquake', 'Ice Beam', 'Dragon Dance'],
    nature: 'Naive',
    evs: { hp: 4, atk: 252, def: 2, spe: 252 },
    level: 100,
  },
  {
    species: 'Greninja',
    item: 'Focus Sash',
    ability: 'Protean',
    moves: ['Hydro Pump', 'Dark Pulse', 'Ice Beam', 'Spikes'],
    nature: 'Timid',
    evs: { hp: 4, spa: 252, spd: 2, spe: 252 },
    level: 100,
  },
  {
    species: 'Ferrothorn',
    item: 'Leftovers',
    ability: 'Iron Barbs',
    moves: ['Stealth Rock', 'Leech Seed', 'Gyro Ball', 'Curse'],
    nature: 'Bold',
    evs: { hp: 252, def: 2, spa: 252, spd: 4 },
    level: 100,
  },
  {
    species: 'Jirachi',
    item: 'Leftovers',
    ability: 'Serene Grace',
    moves: ['Psychic', 'Future Sight', 'Calm Mind', 'Wish'],
    nature: 'Timid',
    evs: { hp: 4, spa: 252, spd: 2, spe: 252 },
    level: 100,
  },
  {
    species: 'Metagross',
    item: 'Choice Scarf',
    ability: 'Clear Body',
    moves: ['Meteor Mash', 'Earthquake', 'Psychic', 'Stealth Rock'],
    nature: 'Adamant',
    evs: { hp: 4, atk: 252, def: 2, spe: 252 },
    level: 100,
  },
];
