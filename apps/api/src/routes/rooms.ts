import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { createRoom, joinRoom } from '../lib/rooms.js';
import { resolveSession, SESSION_COOKIE_NAME } from '../lib/session.js';
import { getPrisma } from '../lib/prisma.js';
import { AppError } from '../lib/errors.js';
import type { AppEnv } from '../config.js';

/**
 * Rotas de sala (README §10.2, RF-01/RF-02).
 *
 * - Criar e entrar em sala exigem sessão de convidado válida.
 * - Entrar em sala tem rate limit próprio (tentativa de adivinhação de código).
 * - O código de convite nunca é sequentializado nem derivado de contador.
 */

const createRoomSchema = z.object({}).strict();

const joinRoomSchema = z.object({
  code: z.string().trim().min(4).max(16),
});

export interface RoomRouteOptions {
  env: AppEnv;
}

export async function registerRoomRoutes(
  app: FastifyInstance,
  options: RoomRouteOptions,
): Promise<void> {
  const { env } = options;
  const prisma = getPrisma({ schema: env.DATABASE_SCHEMA });

  app.post('/api/rooms', { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (
    request: FastifyRequest,
    reply: FastifyReply,
  ) => {
    createRoomSchema.parse(request.body ?? {});

    const session = await requireSession(request, env, prisma);
    const room = await createRoom({ secret: env.INVITE_CODE_SECRET, prisma });

    await joinRoom(room.code, { sessionId: session.id, prisma });

    return { ok: true, data: { room } };
  });

  app.post('/api/rooms/join', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (
    request: FastifyRequest,
    reply: FastifyReply,
  ) => {
    const body = joinRoomSchema.parse(request.body ?? {});
    const session = await requireSession(request, env, prisma);

    const result = await joinRoom(body.code, { sessionId: session.id, prisma });

    return {
      ok: true,
      data: {
        room: result.room,
        memberId: result.memberId,
        balance: result.balance,
      },
    };
  });
}

async function requireSession(
  request: FastifyRequest,
  env: AppEnv,
  prisma: ReturnType<typeof getPrisma>,
) {
  const token = request.cookies[SESSION_COOKIE_NAME];
  if (!token) {
    throw new AppError(
      'UNAUTHORIZED',
      'Sessão de convidado ausente: crie uma sessão em POST /api/session.',
    );
  }

  const session = await resolveSession(token, { secret: env.SESSION_SECRET, prisma });
  if (!session) {
    throw new AppError('UNAUTHORIZED', 'Sessão de convidado inválida ou expirada.');
  }

  return session;
}
