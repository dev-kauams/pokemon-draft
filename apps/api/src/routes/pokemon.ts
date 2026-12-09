import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { catalogCoverage, createManualPreset, getCatalogEntry, searchCatalog } from '../lib/catalog.js';
import { getPrisma } from '../lib/prisma.js';
import { resolveSession, SESSION_COOKIE_NAME } from '../lib/session.js';
import { serialQueueFor } from '../lib/serial.js';
import { AppError } from '../lib/errors.js';
import type { AppEnv } from '../config.js';

/**
 * Rotas de catálogo (README §7.3, RF-04/RF-05).
 *
 * - `GET /api/pokemon` pesquisa o catálogo indexado do Dex fixado.
 * - `GET /api/pokemon/coverage` expõe o relatório de cobertura (inclui pendências).
 * - `GET /api/pokemon/:pokemonId` devolve o detalhe e os presets da espécie.
 *
 * As rotas são de leitura e não exigem sessão; o limitador global (120/min)
 * se aplica.
 */

const searchQuerySchema = z.object({
  q: z.string().trim().min(1).max(64).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
  eligible: z
    .enum(['true', 'false'])
    .optional()
    .transform((value) => value === 'true'),
});

const statBlock = z
  .object({
    hp: z.number().int().min(0).max(252).optional(),
    atk: z.number().int().min(0).max(252).optional(),
    def: z.number().int().min(0).max(252).optional(),
    spa: z.number().int().min(0).max(252).optional(),
    spd: z.number().int().min(0).max(252).optional(),
    spe: z.number().int().min(0).max(252).optional(),
  })
  .strict();

const createPresetSchema = z
  .object({
    name: z.string().trim().min(1).max(64).optional(),
    set: z
      .object({
        species: z.string().trim().min(1).max(64).optional(),
        item: z.string().trim().max(64).optional(),
        ability: z.string().trim().max(64).optional(),
        moves: z.array(z.string().trim().min(1).max(64)).min(1).max(4),
        nature: z.string().trim().max(32).optional(),
        evs: statBlock.optional(),
        ivs: statBlock.optional(),
        level: z.number().int().min(1).max(100).optional(),
        teraType: z.string().trim().max(32).optional(),
      })
      .strict(),
  })
  .strict();

export interface PokemonRouteOptions {
  env: AppEnv;
}

export async function registerPokemonRoutes(
  app: FastifyInstance,
  options: PokemonRouteOptions,
): Promise<void> {
  const { env } = options;
  const prisma = getPrisma({ schema: env.DATABASE_SCHEMA });
  // Fila do cliente: leituras simultâneas não podem voar no mesmo cliente
  // Prisma (ver lib/serial.ts).
  const db = serialQueueFor(prisma);

  app.get('/api/pokemon/coverage', async (_request: FastifyRequest, _reply: FastifyReply) => {
    const coverage = await db.run(() => catalogCoverage(prisma));
    return { ok: true, data: coverage };
  });

  app.get('/api/pokemon', async (request: FastifyRequest, _reply: FastifyReply) => {
    const query = searchQuerySchema.parse(request.query ?? {});
    const result = await db.run(() =>
      searchCatalog(prisma, {
        search: query.q,
        limit: query.limit,
        offset: query.offset,
        eligibleOnly: query.eligible,
      }),
    );
    return {
      ok: true,
      data: {
        items: result.items,
        total: result.total,
        limit: query.limit,
        offset: query.offset,
      },
    };
  });

  app.get('/api/pokemon/:pokemonId', async (request: FastifyRequest, _reply: FastifyReply) => {
    const params = z
      .object({ pokemonId: z.string().trim().min(1).max(64) })
      .parse(request.params ?? {});

    const entry = await db.run(() => getCatalogEntry(prisma, params.pokemonId));
    if (!entry) {
      throw new AppError('NOT_FOUND', 'Espécie não encontrada no catálogo.');
    }
    return { ok: true, data: entry };
  });

  // Preset manual alternativo (RF-18): exige sessão; validado pelo simulador.
  app.post('/api/pokemon/:pokemonId/presets', { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (
    request: FastifyRequest,
    _reply: FastifyReply,
  ) => {
    const params = z
      .object({ pokemonId: z.string().trim().min(1).max(64) })
      .parse(request.params ?? {});
    const body = createPresetSchema.parse(request.body ?? {});

    const token = request.cookies[SESSION_COOKIE_NAME];
    if (!token) {
      throw new AppError('UNAUTHORIZED', 'Sessão de convidado ausente.');
    }
    const session = await db.run(() =>
      resolveSession(token, { secret: env.SESSION_SECRET, prisma }),
    );
    if (!session) {
      throw new AppError('UNAUTHORIZED', 'Sessão de convidado inválida ou expirada.');
    }

    const preset = await db.run(() =>
      createManualPreset(prisma, {
        pokemonId: params.pokemonId,
        formatId: env.SHOWDOWN_FORMAT_ID,
        ...(body.name !== undefined ? { name: body.name } : {}),
        set: body.set,
      }),
    );
    return { ok: true, data: preset };
  });
}
