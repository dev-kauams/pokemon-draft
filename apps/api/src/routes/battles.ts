import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { resolveSession, SESSION_COOKIE_NAME } from '../lib/session.js';
import { createPrismaClient, getPrisma } from '../lib/prisma.js';
import { serialQueueFor } from '../lib/serial.js';
import { AppError } from '../lib/errors.js';
import { BattleService } from '../battle/service.js';
import type { AppEnv } from '../config.js';

/**
 * Rotas de batalha (README §7.3, RF-26/RF-31).
 *
 * - `POST /api/rooms/:roomId/matches` inicia o confronto entre dois
 *   participantes com equipes confirmadas. O backend é a autoridade: o
 *   frontend não escolhe o resultado, apenas as decisões do seu turno.
 * - `GET /api/battles/:battleId` devolve o snapshot **público** do confronto:
 *   a solicitação privada do lado nunca sai do Socket.IO do participante
 *   (RF-30).
 */

const startMatchSchema = z.object({
  p1MemberId: z.string().trim().min(1),
  p2MemberId: z.string().trim().min(1),
  seed: z.array(z.string()).optional(),
});

export interface BattleRouteOptions {
  env: AppEnv;
  /** Serviço de batalhas injetado (compartilhado com o gateway). */
  battles?: BattleService;
}

export async function registerBattleRoutes(
  app: FastifyInstance,
  options: BattleRouteOptions,
): Promise<void> {
  const { env } = options;
  const prisma = getPrisma({ schema: env.DATABASE_SCHEMA });
  const db = serialQueueFor(prisma);

  // Cliente exclusivo do serviço de batalhas: as escritas do confronto não
  // disputam prepared statement com as leituras das rotas.
  const battlePrisma = options.battles ? null : createPrismaClient({ schema: env.DATABASE_SCHEMA });
  const battles = options.battles ?? new BattleService({ prisma: battlePrisma!, emitter: noopEmitter() });

  app.post('/api/rooms/:roomId/matches', async (request: FastifyRequest, _reply: FastifyReply) => {
    const params = z
      .object({ roomId: z.string().trim().min(1) })
      .parse(request.params ?? {});
    const body = startMatchSchema.parse(request.body ?? {});

    const member = await requireRoomMember(request, env, db, prisma, params.roomId);

    // Só participantes da sala podem iniciar um confronto.
    const participants = await db.run(() =>
      prisma.member.findMany({
        where: { roomId: params.roomId, id: { in: [body.p1MemberId, body.p2MemberId] } },
        select: { id: true },
      }),
    );
    if (participants.length !== 2) {
      throw new AppError('INVALID_REQUEST', 'Os dois lados do confronto devem participar da sala.');
    }

    const match = await battles.startBattle({
      roomId: params.roomId,
      p1MemberId: body.p1MemberId,
      p2MemberId: body.p2MemberId,
      ...(body.seed ? { seed: body.seed } : {}),
    });

    return { ok: true, data: match, memberId: member.id };
  });

  app.get('/api/battles/:battleId', async (request: FastifyRequest, _reply: FastifyReply) => {
    const params = z
      .object({ battleId: z.string().trim().min(1) })
      .parse(request.params ?? {});

    const match = await db.run(() =>
      prisma.match.findUnique({ where: { id: params.battleId } }),
    );
    if (!match) {
      throw new AppError('NOT_FOUND', 'Batalha não encontrada.');
    }

    // Espectador: apenas dados públicos (RF-30).
    const result = (match.resultJson ?? {}) as {
      winner?: string | null;
      winnerId?: string | null;
      isDraw?: boolean;
      reason?: string | null;
      turns?: number;
      log?: string[];
    };

    return {
      ok: true,
      data: {
        matchId: match.id,
        roomId: match.roomId,
        p1MemberId: match.p1MemberId,
        p2MemberId: match.p2MemberId,
        state: match.state,
        winnerId: match.winnerId,
        turns: match.turns,
        result: {
          winner: result.winner ?? null,
          winnerId: result.winnerId ?? match.winnerId ?? null,
          isDraw: result.isDraw ?? false,
          reason: result.reason ?? null,
          turns: result.turns ?? match.turns,
        },
      },
    };
  });

  app.addHook('onClose', async () => {
    await battlePrisma?.$disconnect();
  });
}

/** Emissor sem canal: as rotas não transmits eventos (o gateway transmite). */
function noopEmitter() {
  return {
    public: () => undefined,
    private: () => undefined,
  };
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
    return member;
  });
}
