import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  SESSION_COOKIE_NAME,
  createSession,
  destroySession,
  hashSessionToken,
  purgeExpiredSessions,
  resolveSession,
} from '../lib/session.js';
import { createRoom, joinRoom } from '../lib/rooms.js';
import { getPrisma, closePrisma } from '../lib/prisma.js';
import type { PrismaClient } from '../lib/prisma.js';

/**
 * Testes de integração de sessão e sala contra um PostgreSQL real (Fase 1).
 * Sem `DATABASE_URL`, os testes são ignorados.
 */

const databaseUrl = process.env.DATABASE_URL;
const databaseSchema = process.env.DATABASE_SCHEMA;
const describeDb = databaseUrl ? describe : describe.skip;

const SECRET = 's'.repeat(32);
const INVITE_SECRET = 'i'.repeat(32);

describeDb('Sessão de convidado e salas (Fase 1)', () => {
  let prisma: PrismaClient;

  beforeAll(() => {
    prisma = getPrisma({ connectionString: databaseUrl, schema: databaseSchema });
  });

  afterAll(async () => {
    await closePrisma();
  });

  it('não persiste o token em claro e resolve a sessão pelo hash', async () => {
    const { token, session } = await createSession({ secret: SECRET, prisma });

    expect(token.length).toBeGreaterThanOrEqual(43); // 32 bytes em base64url

    const stored = await prisma.session.findUniqueOrThrow({ where: { id: session.id } });
    expect(stored.tokenHash).not.toBe(token);
    expect(stored.tokenHash).toBe(hashSessionToken(token, SECRET));

    const resolved = await resolveSession(token, { secret: SECRET, prisma });
    expect(resolved?.id).toBe(session.id);

    // Token diferente não resolve.
    const wrong = await resolveSession(`${token}x`, { secret: SECRET, prisma });
    expect(wrong).toBeNull();

    await destroySession(token, { secret: SECRET, prisma });
    expect(await resolveSession(token, { secret: SECRET, prisma })).toBeNull();
  });

  it('rejeita sessão expirada e a remove', async () => {
    const past = new Date(Date.now() - 60_000);
    const { token, session } = await createSession({
      secret: SECRET,
      ttlMs: 1000,
      now: past,
      prisma,
    });

    const resolved = await resolveSession(token, { secret: SECRET, now: new Date(), prisma });
    expect(resolved).toBeNull();
    expect(await prisma.session.count({ where: { id: session.id } })).toBe(0);
  });

  it('remove sessões expiradas em lote', async () => {
    const past = new Date(Date.now() - 60_000);
    await createSession({ secret: SECRET, ttlMs: 1000, now: past, prisma });

    const removed = await purgeExpiredSessions({ now: new Date(), prisma });
    expect(removed).toBeGreaterThanOrEqual(1);
  });

  it('cria sala com código não sequencial e entrada por código', async () => {
    const room = await createRoom({ secret: INVITE_SECRET, prisma });

    expect(room.code).toHaveLength(10);
    expect(room.code).toMatch(/^[A-Z2-9]{10}$/);
    expect(room.state).toBe('LOBBY');
    expect(room.rules.initialBudget).toBe(100);

    const { token, session } = await createSession({ secret: SECRET, prisma });
    const joined = await joinRoom(room.code, { sessionId: session.id, prisma });

    expect(joined.room.id).toBe(room.id);
    expect(joined.balance).toBe(100);
    expect(joined.memberId).toBeTruthy();

    // Entrar de novo com a mesma sessão é idempotente: mesmo membro, sem duplicar.
    const again = await joinRoom(room.code, { sessionId: session.id, prisma });
    expect(again.memberId).toBe(joined.memberId);
    expect(await prisma.member.count({ where: { roomId: room.id, userId: session.id } })).toBe(1);

    await destroySession(token, { secret: SECRET, prisma });
  });

  it('gera códigos distintos para salas distintas', async () => {
    const codes = new Set<string>();
    for (let i = 0; i < 5; i += 1) {
      const room = await createRoom({ secret: INVITE_SECRET, prisma });
      codes.add(room.code);
    }
    expect(codes.size).toBe(5);
  });

  it('rejeita código de sala inexistente', async () => {
    const { token, session } = await createSession({ secret: SECRET, prisma });
    await expect(
      joinRoom('ZZZZZZZZZZ', { sessionId: session.id, prisma }),
    ).rejects.toThrow(/Código de sala inválido/);
    await destroySession(token, { secret: SECRET, prisma });
  });

  it('mantém o cookie de sessão fora do corpo da resposta', async () => {
    const { token } = await createSession({ secret: SECRET, prisma });
    const session = await resolveSession(token, { secret: SECRET, prisma });
    expect(session).not.toBeNull();
    expect(JSON.stringify(session)).not.toContain(token);
    await destroySession(token, { secret: SECRET, prisma });
  });

  it('expõe o nome do cookie de sessão para o cliente HTTP', () => {
    expect(SESSION_COOKIE_NAME).toBe('pd_session');
  });
});
