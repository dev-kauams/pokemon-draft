import { createHmac, randomBytes } from 'node:crypto';
import { getPrisma } from './prisma.js';
import type { PrismaClient } from './prisma.js';
import { AppError } from './errors.js';
import {
  DEFAULT_BID_EXTENSION_SECONDS,
  DEFAULT_BID_EXTENSION_WINDOW_SECONDS,
  DEFAULT_INITIAL_BUDGET,
  DEFAULT_LOT_DURATION_SECONDS,
  DEFAULT_MIN_BID,
  DEFAULT_UNSOLD_LOT_MAX_RETRIES,
  MAX_PARTICIPANTS,
  TEAM_SIZE,
} from '@pokemon-draft/shared';

/**
 * Criação e entrada em sala (README §10.2, RF-01/RF-02).
 *
 * O código de convite é aleatório e não sequencial: 10 caracteres de um
 * alfabeto sem ambiguidades (32 símbolos, sem O/0/I/1) → 50 bits de entropia.
 * A unicidade é garantida pelo índice único `Room.code` no banco; em caso de
 * colisão o código é gerado novamente.
 */

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const CODE_LENGTH = 10;
const CODE_MAX_ATTEMPTS = 10;

export interface RoomRules {
  initialBudget: number;
  minBid: number;
  lotDurationSeconds: number;
  teamSize: number;
  maxParticipants: number;
  bidExtensionSeconds: number;
  bidExtensionWindowSeconds: number;
  unsoldLotMaxRetries: number;
}

/** Forma persistida em `Room.rules` (JSON). */
export type StoredRoomRules = Partial<RoomRules> & Record<string, number | undefined>;

export interface RoomInfo {
  id: string;
  code: string;
  state: string;
  rules: RoomRules;
}

export const DEFAULT_ROOM_RULES: RoomRules = {
  initialBudget: DEFAULT_INITIAL_BUDGET,
  minBid: DEFAULT_MIN_BID,
  lotDurationSeconds: DEFAULT_LOT_DURATION_SECONDS,
  teamSize: TEAM_SIZE,
  maxParticipants: MAX_PARTICIPANTS,
  bidExtensionSeconds: DEFAULT_BID_EXTENSION_SECONDS,
  bidExtensionWindowSeconds: DEFAULT_BID_EXTENSION_WINDOW_SECONDS,
  unsoldLotMaxRetries: DEFAULT_UNSOLD_LOT_MAX_RETRIES,
};

/**
 * Gera o código de convite: HMAC-SHA256(INVITE_CODE_SECRET, aleatório) mapeado
 * para um alfabeto sem ambiguidades. A entropia vem dos bytes aleatórios (não
 * do segredo), e o HMAC amarra o código ao servidor — um código vazado de
 * outro ambiente não é adivinhável nem reaproveitável.
 */
function randomInviteCode(secret: string): string {
  const digest = createHmac('sha256', secret).update(randomBytes(32)).digest();
  let code = '';
  for (let i = 0; i < CODE_LENGTH; i += 1) {
    code += CODE_ALPHABET[digest[i]! % CODE_ALPHABET.length];
  }
  return code;
}

export async function createRoom(
  options: { rules?: Partial<RoomRules>; secret?: string; prisma?: PrismaClient } = {},
): Promise<RoomInfo> {
  const prisma = options.prisma ?? getPrisma();
  const rules: RoomRules = { ...DEFAULT_ROOM_RULES, ...options.rules };
  const secret = options.secret ?? process.env.INVITE_CODE_SECRET;
  if (!secret || secret.length < 16) {
    throw new Error(
      'INVITE_CODE_SECRET não configurada (mínimo 16 caracteres): é obrigatória para criar salas.',
    );
  }

  for (let attempt = 0; attempt < CODE_MAX_ATTEMPTS; attempt += 1) {
    const code = randomInviteCode(secret);
    try {
      const room = await prisma.room.create({
        data: { code, state: 'LOBBY', rules: { ...rules } as StoredRoomRules },
      });
      return { id: room.id, code: room.code, state: room.state, rules };
    } catch (error) {
      // Colisão de código (índice único) → tenta outro.
      if (!isUniqueViolation(error)) throw error;
    }
  }

  throw new Error('Não foi possível gerar um código de convite único após várias tentativas.');
}

/** Entra na sala usando o código de convite. */
export async function joinRoom(
  code: string,
  options: { sessionId: string; rules?: Partial<RoomRules>; prisma?: PrismaClient } = {
    sessionId: '',
  },
): Promise<{ room: RoomInfo; memberId: string; balance: number }> {
  const prisma = options.prisma ?? getPrisma();
  const normalized = code.trim().toUpperCase();

  const room = await prisma.room.findUnique({ where: { code: normalized } });
  if (!room) {
    throw new AppError('NOT_FOUND', 'Código de sala inválido.', 404);
  }

  const rules: RoomRules = {
    ...(room.rules as StoredRoomRules),
    ...DEFAULT_ROOM_RULES,
    ...options.rules,
  };

  // Entrar de novo na mesma sala com a mesma sessão é idempotente: devolve o
  // membro existente em vez de duplicar a presença.
  const existing = await prisma.member.findFirst({
    where: { roomId: room.id, userId: options.sessionId },
  });
  if (existing) {
    return {
      room: { id: room.id, code: room.code, state: room.state, rules },
      memberId: existing.id,
      balance: existing.balance,
    };
  }

  const member = await prisma.member.create({
    data: {
      roomId: room.id,
      userId: options.sessionId,
      balance: rules.initialBudget,
    },
  });

  return {
    room: { id: room.id, code: room.code, state: room.state, rules },
    memberId: member.id,
    balance: member.balance,
  };
}

export async function getRoom(
  roomId: string,
  options: { prisma?: PrismaClient } = {},
): Promise<RoomInfo | null> {
  const prisma = options.prisma ?? getPrisma();
  const room = await prisma.room.findUnique({ where: { id: roomId } });
  if (!room) return null;
  return {
    id: room.id,
    code: room.code,
    state: room.state,
    rules: { ...DEFAULT_ROOM_RULES, ...(room.rules as StoredRoomRules) },
  };
}

export function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { code?: string }).code === 'P2002'
  );
}
