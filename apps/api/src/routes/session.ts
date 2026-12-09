import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  SESSION_COOKIE_NAME,
  SESSION_TTL_MS,
  createSession,
  destroySession,
  resolveSession,
} from '../lib/session.js';
import { getPrisma } from '../lib/prisma.js';
import { serialQueueFor } from '../lib/serial.js';
import type { AppEnv } from '../config.js';

/**
 * Rotas de sessão de convidado (README §10.2).
 *
 * - O token de sessão só viaja em cookie `HttpOnly`; nunca em JSON de resposta
 *   nem em log.
 * - `Secure` é aplicado quando `NODE_ENV=production`.
 * - `SameSite=Lax` evita envio em navegação cross-site.
 */

const sessionBodySchema = z.object({}).strict();

export interface SessionRouteOptions {
  env: AppEnv;
}

export function sessionCookieOptions(env: AppEnv): {
  httpOnly: boolean;
  secure: boolean;
  sameSite: 'lax' | 'none' | 'strict';
  path: string;
  maxAge: number;
} {
  const sameSite = env.SESSION_COOKIE_SAME_SITE ?? 'lax';
  return {
    httpOnly: true,
    // SameSite=None sem Secure é rejeitado pelo navegador: força Secure.
    secure: env.NODE_ENV === 'production' || sameSite === 'none',
    sameSite,
    path: '/',
    maxAge: Math.floor(SESSION_TTL_MS / 1000),
  };
}

export async function registerSessionRoutes(
  app: FastifyInstance,
  options: SessionRouteOptions,
): Promise<void> {
  const { env } = options;
  const prisma = getPrisma({ schema: env.DATABASE_SCHEMA });
  // Fila do cliente: requisições simultâneas não podem voar no mesmo
  // cliente Prisma (ver lib/serial.ts).
  const db = serialQueueFor(prisma);

  app.post('/api/session', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (
    request: FastifyRequest,
    reply: FastifyReply,
  ) => {
    sessionBodySchema.parse(request.body ?? {});

    const { token, session } = await db.run(() =>
      createSession({
        secret: env.SESSION_SECRET,
        prisma,
      }),
    );

    reply.setCookie(SESSION_COOKIE_NAME, token, sessionCookieOptions(env));
    // O token não volta no corpo: só no cookie HttpOnly.
    return { ok: true, data: { sessionId: session.id, expiresAt: session.expiresAt } };
  });

  app.delete('/api/session', async (request, reply) => {
    const token = request.cookies[SESSION_COOKIE_NAME];
    if (token) {
      await db.run(() => destroySession(token, { secret: env.SESSION_SECRET, prisma }));
    }
    reply.clearCookie(SESSION_COOKIE_NAME, { path: '/' });
    return { ok: true, data: { ended: true } };
  });

  app.get('/api/session', async (request) => {
    const token = request.cookies[SESSION_COOKIE_NAME];
    if (!token) return { ok: true, data: { authenticated: false } };

    const session = await db.run(() =>
      resolveSession(token, { secret: env.SESSION_SECRET, prisma }),
    );
    if (!session) return { ok: true, data: { authenticated: false } };

    return { ok: true, data: { authenticated: true, sessionId: session.id, expiresAt: session.expiresAt } };
  });
}
