import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { io as ioClient, type Socket as ClientSocket } from 'socket.io-client';
import { createServer } from 'node:http';
import { CLIENT_EVENTS, SERVER_EVENTS } from '@pokemon-draft/shared';
import type { AckResult, RoomSnapshot } from '@pokemon-draft/shared';
import { createGateway } from '../realtime/gateway.js';
import { createSession, destroySession } from '../lib/session.js';
import { createRoom, joinRoom } from '../lib/rooms.js';
import { closePrisma, getPrisma } from '../lib/prisma.js';
import type { PrismaClient } from '../lib/prisma.js';
import type { AppEnv } from '../config.js';

/**
 * Teste de integração do gateway Socket.IO (Fase 1).
 *
 * Sobe um servidor HTTP real com o gateway e conecta um cliente real.
 * Sem `DATABASE_URL`, os testes são ignorados.
 */

const databaseUrl = process.env.DATABASE_URL;
const databaseSchema = process.env.DATABASE_SCHEMA;
const describeDb = databaseUrl ? describe : describe.skip;

const ENV: AppEnv = {
  NODE_ENV: 'test',
  PORT: 0,
  WEB_ORIGIN: 'http://localhost:5173',
  LOG_LEVEL: 'error',
  SHOWDOWN_FORMAT_ID: 'gen9nationaldexag',
  SHOWDOWN_PACKAGE_VERSION: undefined,
  DATABASE_URL: databaseUrl,
  DATABASE_SCHEMA: databaseSchema ?? 'public',
  SESSION_SECRET: 's'.repeat(32),
  INVITE_CODE_SECRET: 'i'.repeat(32),
};

describeDb('Gateway Socket.IO (Fase 1)', () => {
  let prisma: PrismaClient;
  let httpServer: ReturnType<typeof createServer>;
  let gateway: ReturnType<typeof createGateway>;
  let port: number;

  beforeAll(async () => {
    prisma = getPrisma({ connectionString: databaseUrl, schema: databaseSchema });

    httpServer = createServer();
    await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
    const address = httpServer.address();
    port = typeof address === 'object' && address ? address.port : 0;

    gateway = createGateway(httpServer, { env: ENV, prisma });
  });

  afterAll(async () => {
    await gateway.close();
    await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    await closePrisma();
  });

  function connect(token: string): ClientSocket {
    return ioClient(`http://127.0.0.1:${port}/room`, {
      path: '/socket.io',
      transports: ['websocket'],
      extraHeaders: { cookie: `pd_session=${token}` },
      forceNew: true,
    });
  }

  function emitWithAck<T>(socket: ClientSocket, event: string, payload: unknown): Promise<AckResult<T>> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`timeout em ${event}`)), 10_000);
      socket.emit(event, payload, (result: AckResult<T>) => {
        clearTimeout(timer);
        resolve(result);
      });
    });
  }

  it('recusa conexão sem cookie de sessão', async () => {
    const socket = ioClient(`http://127.0.0.1:${port}/room`, {
      path: '/socket.io',
      transports: ['websocket'],
      forceNew: true,
    });

    const error = await new Promise<Error>((resolve) => {
      socket.on('connect_error', resolve);
    });

    expect(error.message).toMatch(/Sessão de convidado/i);
    socket.close();
  });

  it('entra na sala e recebe o snapshot autoritativo', async () => {
    const { token, session } = await createSession({ secret: ENV.SESSION_SECRET, prisma });
    const room = await createRoom({ secret: ENV.INVITE_CODE_SECRET, prisma });
    await joinRoom(room.code, { sessionId: session.id, prisma });

    const socket = connect(token);
    await new Promise<void>((resolve, reject) => {
      socket.on('connect', () => resolve());
      socket.on('connect_error', reject);
    });

    const snapshot = await emitWithAck<RoomSnapshot>(socket, CLIENT_EVENTS.ROOM_JOIN, {
      roomId: room.id,
    });

    expect(snapshot.ok).toBe(true);
    if (!snapshot.ok) return;
    expect(snapshot.data.roomId).toBe(room.id);
    expect(snapshot.data.inviteCode).toBe(room.code);
    expect(snapshot.data.members).toHaveLength(1);
    expect(snapshot.data.members[0]?.balance).toBe(100);

    socket.close();
    await destroySession(token, { secret: ENV.SESSION_SECRET, prisma });
  });

  it('recusa entrar em sala da qual a sessão não participa', async () => {
    const { token } = await createSession({ secret: ENV.SESSION_SECRET, prisma });
    const room = await createRoom({ secret: ENV.INVITE_CODE_SECRET, prisma });

    const socket = connect(token);
    await new Promise<void>((resolve, reject) => {
      socket.on('connect', () => resolve());
      socket.on('connect_error', reject);
    });

    const result = await emitWithAck(socket, CLIENT_EVENTS.ROOM_JOIN, { roomId: room.id });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('FORBIDDEN');

    socket.close();
    await destroySession(token, { secret: ENV.SESSION_SECRET, prisma });
  });

  it('marca o membro como pronto e propaga para a sala', async () => {
    const { token, session } = await createSession({ secret: ENV.SESSION_SECRET, prisma });
    const room = await createRoom({ secret: ENV.INVITE_CODE_SECRET, prisma });
    await joinRoom(room.code, { sessionId: session.id, prisma });

    const socket = connect(token);
    await new Promise<void>((resolve, reject) => {
      socket.on('connect', () => resolve());
      socket.on('connect_error', reject);
    });

    await emitWithAck(socket, CLIENT_EVENTS.ROOM_JOIN, { roomId: room.id });

    const updated = new Promise<{ memberId: string; isReady: boolean }>((resolve) => {
      socket.on(SERVER_EVENTS.ROOM_MEMBER_UPDATED, (payload) => resolve(payload));
    });

    const ack = await emitWithAck<{ ready: boolean }>(socket, CLIENT_EVENTS.ROOM_READY, {
      ready: true,
    });

    expect(ack.ok).toBe(true);
    const event = await updated;
    expect(event.isReady).toBe(true);

    const member = await prisma.member.findFirstOrThrow({ where: { roomId: room.id } });
    expect(member.ready).toBe(true);

    socket.close();
    await destroySession(token, { secret: ENV.SESSION_SECRET, prisma });
  });

  it('rejeita payload inválido em room:ready', async () => {
    const { token, session } = await createSession({ secret: ENV.SESSION_SECRET, prisma });
    const room = await createRoom({ secret: ENV.INVITE_CODE_SECRET, prisma });
    await joinRoom(room.code, { sessionId: session.id, prisma });

    const socket = connect(token);
    await new Promise<void>((resolve, reject) => {
      socket.on('connect', () => resolve());
      socket.on('connect_error', reject);
    });
    await emitWithAck(socket, CLIENT_EVENTS.ROOM_JOIN, { roomId: room.id });

    const result = await emitWithAck(socket, CLIENT_EVENTS.ROOM_READY, { ready: 'sim' });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('INVALID_REQUEST');

    socket.close();
    await destroySession(token, { secret: ENV.SESSION_SECRET, prisma });
  });
});
