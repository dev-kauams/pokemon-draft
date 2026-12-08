import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CLIENT_EVENTS, SERVER_EVENTS, type AckResult, type RoomSnapshot } from '@pokemon-draft/shared';
import { createGateway } from '../realtime/gateway.js';
import { createSession, destroySession } from '../lib/session.js';
import { createRoom, joinRoom } from '../lib/rooms.js';
import { closePrisma, getPrisma } from '../lib/prisma.js';
import { AuctionEngine, AuctionError } from '../auction/engine.js';
import type { PrismaClient } from '../lib/prisma.js';
import type { AppEnv } from '../config.js';
import type { Socket as ClientSocket } from 'socket.io-client';

/**
 * Teste de integração do leilão funcional (Fase 3).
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

interface MemberSession {
  token: string;
  sessionId: string;
  socket: ClientSocket;
}

describeDb('Leilão (Fase 3)', () => {
  let prisma: PrismaClient;
  let httpServer: import('node:http').Server;
  let gateway: ReturnType<typeof createGateway>;
  let port: number;

  beforeAll(async () => {
    prisma = getPrisma({ connectionString: databaseUrl, schema: databaseSchema });
    httpServer = (await import('node:http')).createServer();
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

  async function createSessionMember(): Promise<{ token: string; sessionId: string }> {
    const { token, session } = await createSession({ secret: ENV.SESSION_SECRET, prisma });
    return { token, sessionId: session.id };
  }

  async function connect(token: string): Promise<ClientSocket> {
    const { io } = require('socket.io-client');
    return new Promise((resolve, reject) => {
      const socket = io(`http://127.0.0.1:${port}/room`, {
        path: '/socket.io',
        transports: ['websocket'],
        extraHeaders: { cookie: `pd_session=${token}` },
        forceNew: true,
      });
      socket.on('connect', () => resolve(socket));
      socket.on('connect_error', reject);
    });
  }

  function emitWithAck<T>(
    socket: ClientSocket,
    event: string,
    payload: unknown,
  ): Promise<AckResult<T>> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`timeout em ${event}`)), 10_000);
      socket.emit(event, payload, (result: AckResult<T>) => {
        clearTimeout(timer);
        resolve(result);
      });
    });
  }

  async function setupRoom(count: number): Promise<{ roomId: string; members: MemberSession[] }> {
    const members: MemberSession[] = [];
    for (let i = 0; i < count; i += 1) {
      const { token, sessionId } = await createSessionMember();
      const socket = await connect(token);
      members.push({ token, sessionId, socket });
    }

    const room = await createRoom({ secret: ENV.INVITE_CODE_SECRET, prisma });
    await joinRoom(room.code, { sessionId: members[0]!.sessionId, prisma });
    for (let i = 1; i < members.length; i += 1) {
      await joinRoom(room.code, { sessionId: members[i]!.sessionId, prisma });
    }

    for (const m of members) {
      await prisma.member.update({ where: { userId: m.sessionId }, data: { ready: true } });
    }

    // O gateway exige `room:join` antes de qualquer ação na sala.
    for (const m of members) {
      const ack = await emitWithAck(m.socket, CLIENT_EVENTS.ROOM_JOIN, { roomId: room.id });
      expect(ack.ok).toBe(true);
    }

    return { roomId: room.id, members };
  }

  async function memberIdOf(sessionId: string): Promise<string> {
    const member = await prisma.member.findFirst({ where: { userId: sessionId } });
    expect(member).not.toBeNull();
    return member!.id;
  }

  async function cleanup(members: MemberSession[]): Promise<void> {
    for (const m of members) {
      await destroySession(m.token, { secret: ENV.SESSION_SECRET, prisma });
    }
  }

  const RULES = { minBid: 1, lotDurationSeconds: 1, bidExtensionSeconds: 5, bidExtensionWindowSeconds: 5, unsoldLotMaxRetries: 1, teamSize: 2, maxParticipants: 2 };

  it('inicia leilão, aceita lance, rejeita lance abaixo e repete idempotentemente', async () => {
    const { roomId, members } = await setupRoom(2);
    const host = members[0]!;
    const guest = members[1]!;

    // O listener precisa estar registrado ANTES do comando: o snapshot é
    // emitido durante o tratamento de `auction:start`.
    let resolveSnapshot: ((value: RoomSnapshot) => void) | null = null;
    const snapshotPromise = new Promise<RoomSnapshot>((resolve) => {
      resolveSnapshot = resolve;
    });
    host.socket.on(SERVER_EVENTS.ROOM_SNAPSHOT, (data: unknown) => resolveSnapshot?.(data as RoomSnapshot));

    const startAck = await emitWithAck(host.socket, CLIENT_EVENTS.AUCTION_START, { roomId });
    expect(startAck.ok).toBe(true);

    const snapshot = await Promise.race([
      snapshotPromise,
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 2_000)),
    ]);
    expect(snapshot?.state).toBe('AUCTION');
    const lotId = snapshot?.auction?.currentLot?.id;
    expect(typeof lotId).toBe('string');

    const bidAck = await emitWithAck(host.socket, CLIENT_EVENTS.AUCTION_BID, {
      lotId,
      amount: 5,
      operationId: `op-${lotId}-1`,
    });
    expect(bidAck.ok).toBe(true);

    const replayAck = await emitWithAck(host.socket, CLIENT_EVENTS.AUCTION_BID, {
      lotId,
      amount: 5,
      operationId: `op-${lotId}-1`,
    });
    expect(replayAck.ok).toBe(true);
    expect((replayAck as { ok: true; data: { idempotentReplay: boolean } }).data.idempotentReplay).toBe(true);

    const belowAck = await emitWithAck(guest.socket, CLIENT_EVENTS.AUCTION_BID, {
      lotId,
      amount: 3,
      operationId: `op-${lotId}-2`,
    });
    expect(belowAck.ok).toBe(false);
    expect((belowAck as { ok: false; error: { code: string } }).error.code).toBe('NOT_ABOVE_HIGHEST');

    const higherAck = await emitWithAck(guest.socket, CLIENT_EVENTS.AUCTION_BID, {
      lotId,
      amount: 8,
      operationId: `op-${lotId}-3`,
    });
    expect(higherAck.ok).toBe(true);

    await cleanup(members);
  });

  it('liquidar lote debita saldo, ledger e vincula vencedor', async () => {
    const engine = new AuctionEngine({ prisma });
    const { roomId, members } = await setupRoom(2);
    const host = members[0]!;
    const memberId = await memberIdOf(host.sessionId);

    await engine.startAuction(roomId, RULES);

    const lot = await prisma.lot.findFirst({ where: { roomId, state: 'ACTIVE' } });
    expect(lot).not.toBeNull();

    const bid = await engine.placeBid({
      roomId,
      memberId,
      lotId: lot!.id,
      amount: 4,
      operationId: `op-${lot!.id}-s1`,
    });
    expect(bid.idempotentReplay).toBe(false);

    const closed = await engine.closeLot(roomId, lot!.id, RULES);
    expect(closed?.state).toBe('SOLD');
    expect(closed?.winnerId).toBe(memberId);
    expect(closed?.finalPrice).toBe(4);

    const updatedMember = await prisma.member.findUnique({ where: { id: memberId } });
    expect(updatedMember?.balance).toBe(100 - 4);

    const ledger = await prisma.ledgerEntry.findFirst({ where: { memberId, ref: lot!.id } });
    expect(ledger?.amount).toBe(-4);
    expect(ledger?.type).toBe('DEBIT');

    const next = await prisma.lot.findFirst({ where: { roomId, state: 'ACTIVE' } });
    expect(next).not.toBeNull();
    expect(closed?.nextLotId).toBe(next?.id);

    await cleanup(members);
  });

  it('lote sem lance fica UNSOLD quando maxRetries zerado', async () => {
    const engine = new AuctionEngine({ prisma });
    const { roomId, members } = await setupRoom(2);
    const host = members[0]!;

    const rulesNoRetry = { ...RULES, unsoldLotMaxRetries: 0 };
    await engine.startAuction(roomId, rulesNoRetry);

    const lot = await prisma.lot.findFirst({ where: { roomId, state: 'ACTIVE' } });
    expect(lot).not.toBeNull();

    const closed = await engine.closeLot(roomId, lot!.id, rulesNoRetry);
    expect(closed?.state).toBe('UNSOLD');
    expect(closed?.winnerId).toBeNull();

    const lotAfter = await prisma.lot.findUnique({ where: { id: lot!.id } });
    expect(lotAfter?.state).toBe('UNSOLD');

    await cleanup(members);
  });

  it('rejeita lance fora de prazo (LOT_CLOSED)', async () => {
    const engine = new AuctionEngine({ prisma });
    const { roomId, members } = await setupRoom(2);
    const host = members[0]!;
    const memberId = await memberIdOf(host.sessionId);

    await engine.startAuction(roomId, RULES);

    const lot = await prisma.lot.findFirst({ where: { roomId, state: 'ACTIVE' } });
    expect(lot).not.toBeNull();

    await new Promise((resolve) => setTimeout(resolve, 1_200));

    let rejected: string | null = null;
    try {
      await engine.placeBid({
        roomId,
        memberId,
        lotId: lot!.id,
        amount: 4,
        operationId: `op-expired-${lot!.id}`,
      });
    } catch (error) {
      rejected = (error as AuctionError).code;
    }
    expect(rejected).toBe('LOT_CLOSED');

    await cleanup(members);
  });
});
