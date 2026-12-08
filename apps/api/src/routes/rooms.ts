import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { createRoom, joinRoom } from '../lib/rooms.js';
import { resolveSession, SESSION_COOKIE_NAME } from '../lib/session.js';
import { createPrismaClient, getPrisma } from '../lib/prisma.js';
import { serialQueueFor } from '../lib/serial.js';
import { AppError } from '../lib/errors.js';
import { TeamService } from '../team/service.js';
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

const confirmTeamSchema = z.object({
  teamVersion: z.number().int(),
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
  // Cliente exclusivo do serviço de equipes: as escritas da equipe não
  // disputam prepared statement com as leituras das rotas.
  const teamPrisma = createPrismaClient({ schema: env.DATABASE_SCHEMA });
  // Fila única do cliente das rotas: duas requisições simultâneas no mesmo
  // cliente Prisma cruzam resultados (ver lib/serial.ts).
  const db = serialQueueFor(prisma);

  app.post('/api/rooms', { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (
    request: FastifyRequest,
    reply: FastifyReply,
  ) => {
    createRoomSchema.parse(request.body ?? {});

    const room = await db.run(async () => {
      const session = await requireSession(request, env, prisma);
      const room = await createRoom({ secret: env.INVITE_CODE_SECRET, prisma });
      await joinRoom(room.code, { sessionId: session.id, prisma });
      return room;
    });

    return { ok: true, data: { room } };
  });

  app.post('/api/rooms/join', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (
    request: FastifyRequest,
    reply: FastifyReply,
  ) => {
    const body = joinRoomSchema.parse(request.body ?? {});
    const result = await db.run(async () => {
      const session = await requireSession(request, env, prisma);
      return joinRoom(body.code, { sessionId: session.id, prisma });
    });

    return {
      ok: true,
      data: {
        room: result.room,
        memberId: result.memberId,
        balance: result.balance,
      },
    };
  });

  // Elenco do participante: aquisições e presets disponíveis por espécie
  // (README RF-19). O elenco é do próprio membro.
  app.get('/api/rooms/:roomId/roster', async (request: FastifyRequest, _reply: FastifyReply) => {
    const params = z
      .object({ roomId: z.string().trim().min(1) })
      .parse(request.params ?? {});

    const teams = new TeamService({ prisma: teamPrisma });
    const member = await db.run(async () => {
      const session = await requireSession(request, env, prisma);
      return requireRoomMember(prisma, params.roomId, session.id);
    });

    const slots = await teams.getRoster(params.roomId, member.id);
    return { ok: true, data: { memberId: member.id, slots } };
  });

  // Confirmação da equipe pela via HTTP; o Socket.IO (`team:confirm`) é o
  // caminho preferencial (README §7.3).
  app.post('/api/rooms/:roomId/teams/confirm', async (
    request: FastifyRequest,
    _reply: FastifyReply,
  ) => {
    const params = z
      .object({ roomId: z.string().trim().min(1) })
      .parse(request.params ?? {});
    const body = confirmTeamSchema.parse(request.body ?? {});

    const teams = new TeamService({ prisma: teamPrisma });
    const member = await db.run(async () => {
      const session = await requireSession(request, env, prisma);
      return requireRoomMember(prisma, params.roomId, session.id);
    });

    const confirmed = await teams.confirmTeam({
      roomId: params.roomId,
      memberId: member.id,
      teamVersion: body.teamVersion,
    });

    return { ok: true, data: confirmed };
  });

  app.addHook('onClose', async () => {
    await teamPrisma.$disconnect();
  });
}

async function requireRoomMember(
  prisma: ReturnType<typeof getPrisma>,
  roomId: string,
  sessionId: string,
) {
  const member = await prisma.member.findFirst({ where: { roomId, userId: sessionId } });
  if (!member) {
    throw new AppError('FORBIDDEN', 'Você não participa desta sala.');
  }
  return member;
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
