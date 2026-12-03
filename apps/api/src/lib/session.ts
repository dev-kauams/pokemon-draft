import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { getPrisma } from './prisma.js';
import type { PrismaClient } from './prisma.js';
import { AppError } from './errors.js';

/**
 * Sessão de convidado (README §10.2).
 *
 * - O token é opaco e aleatório (256 bits) — nunca sequencial.
 * - O token em claro **nunca** é persistido: o banco guarda apenas
 *   `HMAC-SHA256(SESSION_SECRET, token)`.
 * - A comparação do hash usa `timingSafeEqual` para evitar vazamento por tempo.
 * - Sessões expiradas são rejeitadas e removidas.
 */

export const SESSION_TTL_MS = 1000 * 60 * 60 * 24 * 7; // 7 dias
export const SESSION_COOKIE_NAME = 'pd_session';

export interface SessionInfo {
  id: string;
  expiresAt: Date;
}

export interface SessionTokens {
  /** Token em claro — entregue ao cliente uma única vez. */
  token: string;
  session: SessionInfo;
}

export function hashSessionToken(token: string, secret: string): string {
  return createHmac('sha256', secret).update(token).digest('hex');
}

function requireSecret(secret: string | undefined): string {
  if (!secret || secret.length < 16) {
    throw new AppError(
      'INTERNAL_ERROR',
      'SESSION_SECRET não configurada (mínimo 16 caracteres): é obrigatória para emitir sessões.',
    );
  }
  return secret;
}

/** Cria uma sessão e devolve o token em claro (apenas ao cliente). */
export async function createSession(
  options: { secret: string | undefined; ttlMs?: number; now?: Date; prisma?: PrismaClient } = {
    secret: undefined,
  },
): Promise<SessionTokens> {
  const secret = requireSecret(options.secret);
  const prisma = options.prisma ?? getPrisma();
  const now = options.now ?? new Date();
  const expiresAt = new Date(now.getTime() + (options.ttlMs ?? SESSION_TTL_MS));

  const token = randomBytes(32).toString('base64url');
  const tokenHash = hashSessionToken(token, secret);

  const session = await prisma.session.create({
    data: { tokenHash, expiresAt, lastSeenAt: now },
  });

  return { token, session: { id: session.id, expiresAt: session.expiresAt } };
}

/**
 * Resolve uma sessão a partir do token em claro.
 * Retorna `null` quando o token é inválido ou a sessão expirou.
 */
export async function resolveSession(
  token: string,
  options: { secret: string | undefined; now?: Date; prisma?: PrismaClient } = { secret: undefined },
): Promise<SessionInfo | null> {
  const secret = requireSecret(options.secret);
  const prisma = options.prisma ?? getPrisma();
  const now = options.now ?? new Date();

  const tokenHash = hashSessionToken(token, secret);
  const session = await prisma.session.findUnique({ where: { tokenHash } });
  if (!session) return null;

  if (session.expiresAt.getTime() <= now.getTime()) {
    await prisma.session.delete({ where: { id: session.id } }).catch(() => undefined);
    return null;
  }

  if (now.getTime() - session.lastSeenAt.getTime() > 60_000) {
    await prisma.session
      .update({ where: { id: session.id }, data: { lastSeenAt: now } })
      .catch(() => undefined);
  }

  return { id: session.id, expiresAt: session.expiresAt };
}

/** Encerra a sessão (logout). */
export async function destroySession(
  token: string,
  options: { secret: string | undefined; prisma?: PrismaClient } = { secret: undefined },
): Promise<void> {
  const secret = requireSecret(options.secret);
  const prisma = options.prisma ?? getPrisma();
  const tokenHash = hashSessionToken(token, secret);
  await prisma.session.deleteMany({ where: { tokenHash } });
}

/**
 * Remove sessões expiradas (chamado por rotina de manutenção).
 *
 * Sessões que ainda têm membros vinculados **não** são removidas: o cascade
 * apagaria a presença do jogador na sala. Sessões órfãs e expiradas saem.
 */
export async function purgeExpiredSessions(
  options: { now?: Date; prisma?: PrismaClient } = {},
): Promise<number> {
  const prisma = options.prisma ?? getPrisma();
  const now = options.now ?? new Date();
  const result = await prisma.session.deleteMany({
    where: { expiresAt: { lte: now }, members: { none: {} } },
  });
  return result.count;
}

/** Comparação em tempo constante de dois hashes hexadecimais. */
export function safeHashEquals(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'hex');
  const bufB = Buffer.from(b, 'hex');
  if (bufA.length !== bufB.length || bufA.length === 0) return false;
  return timingSafeEqual(bufA, bufB);
}
