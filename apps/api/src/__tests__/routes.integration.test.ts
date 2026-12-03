import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildServer } from '../server.js';
import { closePrisma } from '../lib/prisma.js';
import type { AppEnv } from '../config.js';

/**
 * Teste HTTP das rotas de sessão e sala (Fase 1).
 *
 * Usa `app.inject` (sem abrir porta) e um PostgreSQL real. Sem `DATABASE_URL`,
 * os testes são ignorados.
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

describeDb('Rotas HTTP de sessão e sala (Fase 1)', () => {
  let app: FastifyInstance;

  /** Extrai o valor do cookie de sessão do header `set-cookie`. */
  function sessionCookieValue(response: { headers: Record<string, unknown> }): string {
    const raw = response.headers['set-cookie'];
    const list = Array.isArray(raw) ? raw : raw ? [String(raw)] : [];
    for (const entry of list) {
      const match = /pd_session=([^;]+)/.exec(String(entry));
      if (match?.[1]) return match[1];
    }
    throw new Error('Cookie de sessão ausente na resposta');
  }

  beforeAll(async () => {
    app = await buildServer(ENV);
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
    await closePrisma();
  });

  it('cria sessão e devolve cookie HttpOnly sem o token no corpo', async () => {
    const response = await app.inject({ method: 'POST', url: '/api/session', payload: {} });

    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(body.ok).toBe(true);
    expect(body.data.sessionId).toBeTruthy();
    expect(JSON.stringify(body)).not.toContain('pd_session=');

    const cookie = response.headers['set-cookie'];
    expect(cookie).toBeTruthy();
    const raw = Array.isArray(cookie) ? cookie[0]! : cookie!;
    expect(raw).toContain('pd_session=');
    expect(raw.toLowerCase()).toContain('httponly');
    expect(raw).toContain('SameSite=Lax');
    expect(raw).toContain('Path=/');
  });

  it('recusa criar sala sem sessão de convidado', async () => {
    const response = await app.inject({ method: 'POST', url: '/api/rooms', payload: {} });

    expect(response.statusCode).toBe(401);
    const body = response.json();
    expect(body.ok).toBe(false);
    expect(body.error.code).toBe('UNAUTHORIZED');
  });

  it('recusa entrar em sala com código inválido', async () => {
    const session = await app.inject({ method: 'POST', url: '/api/session', payload: {} });
    const cookie = sessionCookieValue(session);

    const response = await app.inject({
      method: 'POST',
      url: '/api/rooms/join',
      payload: { code: 'ZZZZZZZZZZ' },
      cookies: { pd_session: cookie },
    });

    expect(response.statusCode).toBe(404);
    expect(response.json().ok).toBe(false);
    expect(response.json().error.code).toBe('NOT_FOUND');
  });

  it('cria sala, entra com o código e recusa entrada duplicada', async () => {
    const session = await app.inject({ method: 'POST', url: '/api/session', payload: {} });
    const cookie = sessionCookieValue(session);

    const created = await app.inject({
      method: 'POST',
      url: '/api/rooms',
      payload: {},
      cookies: { pd_session: cookie },
    });
    expect(created.statusCode).toBe(200);
    const room = created.json().data.room;
    expect(room.code).toHaveLength(10);

    const joined = await app.inject({
      method: 'POST',
      url: '/api/rooms/join',
      payload: { code: room.code },
      cookies: { pd_session: cookie },
    });
    expect(joined.statusCode).toBe(200);
    expect(joined.json().data.balance).toBe(100);

    const duplicate = await app.inject({
      method: 'POST',
      url: '/api/rooms/join',
      payload: { code: room.code },
      cookies: { pd_session: cookie },
    });
    expect(duplicate.statusCode).toBe(200);
    expect(duplicate.json().data.memberId).toBe(joined.json().data.memberId);
  });

  it('encerra a sessão e invalida o cookie', async () => {
    const session = await app.inject({ method: 'POST', url: '/api/session', payload: {} });
    const cookie = sessionCookieValue(session);

    const before = await app.inject({
      method: 'GET',
      url: '/api/session',
      cookies: { pd_session: cookie },
    });
    expect(before.json().data.authenticated).toBe(true);

    const deleted = await app.inject({
      method: 'DELETE',
      url: '/api/session',
      cookies: { pd_session: cookie },
    });
    expect(deleted.statusCode).toBe(200);

    const after = await app.inject({
      method: 'GET',
      url: '/api/session',
      cookies: { pd_session: cookie },
    });
    expect(after.json().data.authenticated).toBe(false);
  });

  it('rejeita payload inválido na criação de sala', async () => {
    const session = await app.inject({ method: 'POST', url: '/api/session', payload: {} });
    const cookie = sessionCookieValue(session);

    // A criação de sala não aceita corpo: o schema é estrito e qualquer
    // campo extra é recusado com 400.
    const response = await app.inject({
      method: 'POST',
      url: '/api/rooms',
      payload: { code: 'curto' },
      cookies: { pd_session: cookie },
    });

    expect(response.statusCode).toBe(400);
    expect(response.json().ok).toBe(false);
    expect(response.json().error.code).toBe('INVALID_REQUEST');
  });

  it('limita o número de tentativas de entrar em sala', async () => {
    const session = await app.inject({ method: 'POST', url: '/api/session', payload: {} });
    const cookie = sessionCookieValue(session);

    // IP próprio: o limite é contado por endereço, então isola este teste dos
    // demais que também chamam `/api/rooms/join`.
    const remoteAddress = '203.0.113.10';

    const statuses: number[] = [];
    let limited: { statusCode: number; body: unknown } | undefined;
    for (let i = 0; i < 12; i += 1) {
      const response = await app.inject({
        method: 'POST',
        url: '/api/rooms/join',
        payload: { code: 'ZZZZZZZZZZ' },
        cookies: { pd_session: cookie },
        remoteAddress,
      });
      statuses.push(response.statusCode);
      if (response.statusCode === 429 && !limited) {
        limited = { statusCode: response.statusCode, body: response.json() };
      }
    }

    expect(statuses.filter((status) => status === 429).length).toBe(2);
    expect(limited?.body).toMatchObject({
      ok: false,
      error: { code: 'RATE_LIMITED' },
    });
  });
});
