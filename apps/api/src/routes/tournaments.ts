import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { resolveSession, SESSION_COOKIE_NAME } from '../lib/session.js';
import { createPrismaClient, getPrisma } from '../lib/prisma.js';
import { serialQueueFor } from '../lib/serial.js';
import { AppError } from '../lib/errors.js';
import { TournamentService } from '../tournament/service.js';
import type { AppEnv } from '../config.js';

/**
 * Rotas do torneio (README RF-22 a RF-25).
 *
 * - `POST /api/rooms/:roomId/tournament` escolhe o formato (antes do início).
 * - `POST /api/rooms/:roomId/tournament/start` gera a chave a partir do estado
 *   do banco e cria as partidas da primeira rodada.
 * - `GET /api/rooms/:roomId/tournament` devolve o estado, a chave e a
 *   classificação.
 *
 * A classificação é atualizada quando a batalha termina: o `BattleService`
 * chama o `TournamentService` depois de persistir o resultado final.
 */

const configureSchema = z.object({
  format: z.enum(['ELIMINATION', 'ROUND_ROBIN']),
});

export interface TournamentRouteOptions {
  env: AppEnv;
  /** Serviço de torneios injetado (compartilhado com o gateway). */
  tournaments?: TournamentService;
}

export async function registerTournamentRoutes(
  app: FastifyInstance,
  options: TournamentRouteOptions,
): Promise<void> {
  const { env } = options;
  const prisma = getPrisma({ schema: env.DATABASE_SCHEMA });
  const db = serialQueueFor(prisma);

  // Cliente exclusivo do serviço: as escritas do torneio não disputam
  // prepared statement com as leituras das rotas.
  const tournamentPrisma = options.tournaments ? null : createPrismaClient({ schema: env.DATABASE_SCHEMA });
  const tournaments =
    options.tournaments ?? new TournamentService({ prisma: tournamentPrisma! });

  app.post('/api/rooms/:roomId/tournament', async (request: FastifyRequest, _reply: FastifyReply) => {
    const params = z
      .object({ roomId: z.string().trim().min(1) })
      .parse(request.params ?? {});
    const body = configureSchema.parse(request.body ?? {});

    const memberId = await requireRoomMember(request, env, db, prisma, params.roomId);

    const snapshot = await tournaments.configure({
      roomId: params.roomId,
      memberId,
      format: body.format,
    });

    return { ok: true, data: snapshot };
  });

  app.post('/api/rooms/:roomId/tournament/start', async (request: FastifyRequest, _reply: FastifyReply) => {
    const params = z
      .object({ roomId: z.string().trim().min(1) })
      .parse(request.params ?? {});
    const body = z.object({ seed: z.string().optional() }).parse(request.body ?? {});

    const memberId = await requireRoomMember(request, env, db, prisma, params.roomId);

    const snapshot = await tournaments.start({
      roomId: params.roomId,
      memberId,
      ...(body.seed === undefined ? {} : { seed: body.seed }),
    });

    return { ok: true, data: snapshot };
  });

  app.get('/api/rooms/:roomId/tournament', async (request: FastifyRequest, _reply: FastifyReply) => {
    const params = z
      .object({ roomId: z.string().trim().min(1) })
      .parse(request.params ?? {});

    await requireRoomMember(request, env, db, prisma, params.roomId);

    const snapshot = await tournaments.getSnapshot(params.roomId);
    return { ok: true, data: snapshot };
  });

  app.addHook('onClose', async () => {
    await tournamentPrisma?.$disconnect();
  });
}

async function requireRoomMember(
  request: FastifyRequest,
  env: AppEnv,
  db: ReturnType<typeof serialQueueFor>,
  prisma: ReturnType<typeof getPrisma>,
  roomId: string,
) {
  const token = request.cookies[SESSION_COOKIE_NAME];
  if (!token) {
    throw new AppError(
      'UNAUTHORIZED',
      'Sessão de convidado ausente: crie uma sessão em POST /api/session.',
    );
  }

  return db.run(async () => {
    const session = await resolveSession(token, { secret: env.SESSION_SECRET, prisma });
    if (!session) {
      throw new AppError('UNAUTHORIZED', 'Sessão de convidado inválida ou expirada.');
    }
    const member = await prisma.member.findFirst({ where: { roomId, userId: session.id } });
    if (!member) {
      throw new AppError('FORBIDDEN', 'Você não participa desta sala.');
    }
    return member.id;
  });
}
