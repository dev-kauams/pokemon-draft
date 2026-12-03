import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildServer } from '../server.js';
import { closePrisma, getPrisma } from '../lib/prisma.js';
import { importCatalog } from '../lib/catalog.js';
import type { AppEnv } from '../config.js';

/**
 * Teste de integração do catálogo (Fase 2 — RF-04/RF-05/RF-18).
 *
 * Importa uma fatia do Dex real contra um PostgreSQL real e exercita as rotas
 * de consulta. Sem `DATABASE_URL`, os testes são ignorados.
 */

const databaseUrl = process.env.DATABASE_URL;
const databaseSchema = process.env.DATABASE_SCHEMA;
const describeDb = databaseUrl ? describe : describe.skip;

const ENV: AppEnv = {
  NODE_ENV: 'test',
  PORT: 3000,
  WEB_ORIGIN: 'http://localhost:5173',
  LOG_LEVEL: 'error',
  SHOWDOWN_FORMAT_ID: 'gen9nationaldexag',
  SHOWDOWN_PACKAGE_VERSION: undefined,
  DATABASE_URL: databaseUrl,
  DATABASE_SCHEMA: databaseSchema ?? 'public',
  SESSION_SECRET: 's'.repeat(32),
  INVITE_CODE_SECRET: 'i'.repeat(32),
};

/** Quantidade de espécies importadas no teste (fatia inicial da Dex). */
const IMPORT_LIMIT = 50;

describeDb('Catálogo e presets (Fase 2)', () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildServer(ENV);
    await app.ready();

    const prisma = getPrisma({ schema: ENV.DATABASE_SCHEMA });
    // Começa de um catálogo limpo para o teste ser determinístico.
    await prisma.preset.deleteMany({});
    await prisma.pokemonCatalog.deleteMany({});

    const report = await importCatalog(prisma, {
      formatId: ENV.SHOWDOWN_FORMAT_ID,
      limit: IMPORT_LIMIT,
    });
    expect(report.totalCataloged).toBe(IMPORT_LIMIT);
  }, 120_000);

  afterAll(async () => {
    await app.close();
    await closePrisma();
  });

  it('indexa as espécies do Dex com os campos do RF-04', async () => {
    const response = await app.inject({ method: 'GET', url: '/api/pokemon?q=bulbasaur' });

    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(body.ok).toBe(true);

    const item = body.data.items.find((entry: { id: string }) => entry.id === 'bulbasaur');
    expect(item).toBeDefined();
    expect(item.name).toBe('Bulbasaur');
    expect(item.num).toBe(1);
    expect(item.types).toEqual(['Grass', 'Poison']);
    expect(item.baseSpecies).toBe('Bulbasaur');
    expect(item.abilities).toContain('Overgrow');
    expect(item.baseStats.hp).toBe(45);
    expect(item.hasValidPreset).toBe(true);
  });

  it('devolve o detalhe da espécie com os presets validados', async () => {
    const response = await app.inject({ method: 'GET', url: '/api/pokemon/bulbasaur' });

    expect(response.statusCode).toBe(200);
    const data = response.json().data;
    expect(data.id).toBe('bulbasaur');
    expect(data.presets.length).toBeGreaterThan(0);

    const preset = data.presets[0];
    expect(preset.isAutomatic).toBe(true);
    expect(preset.source).toBe('import');
    expect(preset.valid).toBe(true);
    expect(preset.formatId).toBe('gen9nationaldexag');
    expect(preset.set.moves.length).toBeGreaterThan(0);
    expect(preset.set.ability).toBeTruthy();
  });

  it('responde 404 para espécie inexistente no catálogo', async () => {
    const response = await app.inject({ method: 'GET', url: '/api/pokemon/naoexiste' });

    expect(response.statusCode).toBe(404);
    expect(response.json().error.code).toBe('NOT_FOUND');
  });

  it('expõe o relatório de cobertura do catálogo (RF-05)', async () => {
    const response = await app.inject({ method: 'GET', url: '/api/pokemon/coverage' });

    expect(response.statusCode).toBe(200);
    const coverage = response.json().data;
    expect(coverage.totalCataloged).toBe(IMPORT_LIMIT);
    expect(coverage.totalEligible).toBeGreaterThan(0);
    expect(coverage.totalWithValidPreset).toBe(coverage.totalEligible);
    expect(coverage.pendingCount).toBe(0);
    expect(coverage.pendingSample).toEqual([]);
  });

  it('filtra apenas espécies elegíveis quando pedido', async () => {
    const response = await app.inject({ method: 'GET', url: '/api/pokemon?eligible=true&limit=200' });

    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(body.data.items.length).toBeGreaterThan(0);
    for (const item of body.data.items) {
      expect(item.hasValidPreset).toBe(true);
    }
  });

  it('rejeita parâmetros de pesquisa inválidos', async () => {
    const response = await app.inject({ method: 'GET', url: '/api/pokemon?limit=5000' });

    expect(response.statusCode).toBe(400);
    expect(response.json().error.code).toBe('INVALID_REQUEST');
  });
});
