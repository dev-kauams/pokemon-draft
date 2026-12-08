import type { PokemonSet } from '@pokemon-draft/shared';
import { TEAM_SIZE } from '@pokemon-draft/shared';

/**
 * Regras puras de confronto (README RF-25/RF-26).
 *
 * O confronto só começa com os dois snapshots congelados: a equipe de cada
 * lado precisa estar confirmada, no formato do confronto e completa. Nenhuma
 * regra de batalha é implementada aqui — o simulador é a autoridade; estas
 * regras apenas impedem que uma batalha comece sobre dados inconsistentes.
 */

export interface FrozenTeamInput {
  memberId: string;
  /** Estado da equipe (`CONFIRMED` ou `FROZEN` são os terminais). */
  state: string;
  /** Formato gravado no snapshot congelado. */
  formatId: string;
  /** Sets congelados (snapshot imutável). */
  sets: readonly PokemonSet[];
  /** Versão do Showdown gravada no snapshot. */
  showdownVersion: string;
}

export interface MatchReadinessInput {
  p1: FrozenTeamInput;
  p2: FrozenTeamInput;
  /** Participante do lado 1 no confronto. */
  p1MemberId: string;
  /** Participante do lado 2 no confronto. */
  p2MemberId: string;
  /** Formato exigido pelo confronto (vem da sala). */
  formatId: string;
  teamSize?: number;
}

export type MatchReadinessErrorCode =
  | 'TEAM_NOT_FROZEN'
  | 'TEAM_WRONG_MEMBER'
  | 'TEAM_SIZE_MISMATCH'
  | 'TEAM_FORMAT_MISMATCH'
  | 'SETS_MISSING';

export interface MatchReadinessError {
  code: MatchReadinessErrorCode;
  message: string;
  memberId: string;
}

export interface MatchReadinessResult {
  ready: boolean;
  errors: MatchReadinessError[];
}

const FROZEN_STATES = new Set(['CONFIRMED', 'FROZEN']);

/**
 * Verifica se as duas equipes congeladas podem entrar em campo.
 *
 * `expectedMembers` amarra cada lado ao participante do confronto: uma equipe
 * confirmada de outro participante não pode ser usada (RF-26, item 2).
 */
export function checkMatchReadiness(input: MatchReadinessInput): MatchReadinessResult {
  const teamSize = input.teamSize ?? TEAM_SIZE;
  const errors: MatchReadinessError[] = [];

  const sides: Array<{ team: FrozenTeamInput; expectedMemberId: string }> = [
    { team: input.p1, expectedMemberId: input.p1MemberId },
    { team: input.p2, expectedMemberId: input.p2MemberId },
  ];

  for (const { team, expectedMemberId } of sides) {
    if (team.memberId !== expectedMemberId) {
      errors.push({
        code: 'TEAM_WRONG_MEMBER',
        message: `A equipe de ${team.memberId} não pertence ao participante ${expectedMemberId} do confronto.`,
        memberId: team.memberId,
      });
    }
    if (!FROZEN_STATES.has(team.state)) {
      errors.push({
        code: 'TEAM_NOT_FROZEN',
        message: `A equipe de ${team.memberId} ainda não foi confirmada.`,
        memberId: team.memberId,
      });
    }
    if (team.formatId !== input.formatId) {
      errors.push({
        code: 'TEAM_FORMAT_MISMATCH',
        message: `A equipe de ${team.memberId} foi montada no formato ${team.formatId}, e o confronto exige ${input.formatId}.`,
        memberId: team.memberId,
      });
    }
    if (!Array.isArray(team.sets) || team.sets.length === 0) {
      errors.push({
        code: 'SETS_MISSING',
        message: `A equipe de ${team.memberId} não tem snapshot congelado.`,
        memberId: team.memberId,
      });
    } else if (team.sets.length !== teamSize) {
      errors.push({
        code: 'TEAM_SIZE_MISMATCH',
        message: `A equipe de ${team.memberId} tem ${team.sets.length} sets; o confronto exige ${teamSize}.`,
        memberId: team.memberId,
      });
    }
  }

  if (input.p1MemberId === input.p2MemberId) {
    errors.push({
      code: 'TEAM_WRONG_MEMBER',
      message: 'Os dois lados do confronto pertencem ao mesmo participante.',
      memberId: input.p1MemberId,
    });
  }

  return { ready: errors.length === 0, errors };
}

/**
 * Guarda de idempotência do resultado (RF-25/RF-31).
 *
 * O confronto aceita um resultado final **uma única vez**: um resultado
 * repetido é recusado, e um confronto já concluído não volta a `IN_PROGRESS`.
 */
export interface MatchStateInput {
  state: string;
  winnerId: string | null;
}

export type MatchResultGuardCode = 'MATCH_ALREADY_FINISHED' | 'MATCH_NOT_IN_PROGRESS';

export interface MatchResultGuard {
  allowed: boolean;
  code?: MatchResultGuardCode;
  message?: string;
}

export function checkMatchResultTransition(input: MatchStateInput): MatchResultGuard {
  if (input.state === 'COMPLETED' || input.state === 'CANCELLED') {
    return {
      allowed: false,
      code: 'MATCH_ALREADY_FINISHED',
      message: 'O confronto já recebeu um resultado final.',
    };
  }
  if (input.state !== 'IN_PROGRESS') {
    return {
      allowed: false,
      code: 'MATCH_NOT_IN_PROGRESS',
      message: 'O confronto não está em andamento.',
    };
  }
  return { allowed: true };
}
