import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { catalogCoverage, getCatalogEntry, searchCatalog } from '../lib/catalog.js';
import { getPrisma } from '../lib/prisma.js';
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
}
