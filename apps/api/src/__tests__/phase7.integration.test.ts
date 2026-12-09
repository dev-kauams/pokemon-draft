import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CLIENT_EVENTS, SERVER_EVENTS, type AckResult, type RoomSnapshot } from '@pokemon-draft/shared';
import { io as ioClient, type Socket as ClientSocket } from 'socket.io-client';
import { createServer } from 'node:http';
import { createGateway } from '../realtime/gateway.js';
import { createSession, destroySession } from '../lib/session.js';
import { createRoom, joinRoom } from '../lib/rooms.js';
import { closePrisma, createPrismaClient, getPrisma } from '../lib/prisma.js';
import { AuctionEngine, AuctionError } from '../auction/engine.js';
import type { PrismaClient } from '../lib/prisma.js';
import type { AppEnv } from '../config.js';

/**
 * QA e estabilização (Fase 7): concorrência de lances entre motores/clients
 * distintos (duas instâncias do servidor disputando o mesmo lote no banco) e
 * reconexão/repetição de eventos no gateway.
 *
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

const RULES = {
  minBid: 1,
  lotDurationSeconds: 3600,
  bidExtensionSeconds: 5,
  bidExtensionWindowSeconds: 5,
  unsoldLotMaxRetries: 0,
  teamSize: 6,
  maxParticipants: 2,
};

interface MemberSession {
  token: string;
  sessionId: string;
  memberId: string;
  socket: ClientSocket | null;
}

describeDb('Fase 7 — concorrência, reconexão e replay', () => {
  let prisma: PrismaClient;
  let prismaB: PrismaClient;
  let httpServer: ReturnType<typeof createServer>;
  let gateway: ReturnType<typeof createGateway>;
  let port: number;
  let engineA: AuctionEngine;
  let engineB: AuctionEngine;

  beforeAll(async () => {
    prisma = getPrisma({ connectionString: databaseUrl, schema: databaseSchema });
    prismaB = createPrismaClient({ connectionString: databaseUrl, schema: databaseSchema });
    engineA = new AuctionEngine({ prisma });
    engineB = new AuctionEngine({ prisma: prismaB });

    httpServer = createServer();
    await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
    const address = httpServer.address();
    port = typeof address === 'object' && address ? address.port : 0;
    gateway = createGateway(httpServer, { env: ENV, prisma });
  });

  afterAll(async () => {
    await gateway.close();
    await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    await prismaB.$disconnect();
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

  async function connectReady(token: string): Promise<ClientSocket> {
    const socket = connect(token);
    await new Promise<void>((resolve, reject) => {
      socket.on('connect', () => resolve());
      socket.on('connect_error', reject);
    });
    return socket;
  }

  function emitWithAck<T>(socket: ClientSocket, event: string, payload: unknown): Promise<AckResult<T>> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`timeout em ${event}`)), 15_000);
      socket.emit(event, payload, (result: AckResult<T>) => {
        clearTimeout(timer);
        resolve(result);
      });
    });
  }

  async function setupRoom(count: number, withSockets = true): Promise<{ roomId: string; members: MemberSession[] }> {
    const room = await createRoom({ secret: ENV.INVITE_CODE_SECRET, prisma });
    const members: MemberSession[] = [];
    for (let i = 0; i < count; i += 1) {
      const { token, session } = await createSession({ secret: ENV.SESSION_SECRET, prisma });
      await joinRoom(room.code, { sessionId: session.id, prisma });
      const member = await prisma.member.findFirstOrThrow({ where: { userId: session.id } });
      const socket = withSockets ? await connectReady(token) : null;
      members.push({ token, sessionId: session.id, memberId: member.id, socket });
    }
    for (const m of members) {
      await prisma.member.update({ where: { userId: m.sessionId }, data: { ready: true } });
    }
    for (const m of members) {
      if (!m.socket) continue;
      const ack = await emitWithAck(m.socket, CLIENT_EVENTS.ROOM_JOIN, { roomId: room.id });
      expect(ack.ok).toBe(true);
    }
    return { roomId: room.id, members };
  }

  async function cleanup(roomId: string, members: MemberSession[]): Promise<void> {
    for (const m of members) {
      m.socket?.disconnect();
      await destroySession(m.token, { secret: ENV.SESSION_SECRET, prisma });
    }
    await prisma.room.deleteMany({ where: { id: roomId } });
  }

  async function activeLot(roomId: string) {
    const lot = await prisma.lot.findFirst({ where: { roomId, state: 'ACTIVE' } });
    expect(lot).not.toBeNull();
    return lot!;
  }

  it('lances concorrentes em motores distintos: ordem serializável, sem sequência duplicada', async () => {
    const { roomId, members } = await setupRoom(4, false);
    await engineA.startAuction(roomId, RULES);
    const lot = await activeLot(roomId);
    const engines = [engineA, engineB];

    const amounts = [5, 9, 7, 12];
    const results = await Promise.allSettled(
      amounts.map((amount, i) =>
        engines[i % 2]!.placeBid({
          roomId,
          memberId: members[i]!.memberId,
          lotId: lot.id,
          amount,
          operationId: `conc-${lot.id}-${i}`,
        }),
      ),
    );

    const accepted = results
      .filter((r): r is PromiseFulfilledResult<Awaited<ReturnType<AuctionEngine['placeBid']>>> => r.status === 'fulfilled')
      .map((r) => r.value)
      .sort((a, b) => a.sequence - b.sequence);

    // O maior lance sempre é aceito (com retry/revalidação), e os aceitos
    // crescem estritamente na ordem de aceitação.
    expect(accepted.some((bid) => bid.amount === 12)).toBe(true);
    for (let i = 1; i < accepted.length; i += 1) {
      expect(accepted[i]!.amount).toBeGreaterThan(accepted[i - 1]!.amount);
    }
    expect(accepted.map((bid) => bid.sequence)).toEqual(
      accepted.map((_bid, i) => i + 1),
    );

    // O banco concorda com os acks: uma linha por lance aceito, `currentBid`
    // igual ao último lance da sequência.
    const stored = await prisma.bid.findMany({
      where: { lotId: lot.id },
      orderBy: { sequence: 'asc' },
    });
    expect(stored).toHaveLength(accepted.length);
    expect(stored.map((bid) => bid.amount)).toEqual(accepted.map((bid) => bid.amount));

    const finalLot = await prisma.lot.findUniqueOrThrow({ where: { id: lot.id } });
    expect(finalLot.currentBid).toBe(accepted.at(-1)!.amount);
    expect(finalLot.currentBidderId).toBe(accepted.at(-1)!.memberId);

    await cleanup(roomId, members);
  }, 120_000);

  it('mesmo operationId em paralelo (dois motores): um lance só, replay idempotente', async () => {
    const { roomId, members } = await setupRoom(2, false);
    await engineA.startAuction(roomId, RULES);
    const lot = await activeLot(roomId);
    const input = {
      roomId,
      memberId: members[0]!.memberId,
      lotId: lot.id,
      amount: 6,
      operationId: `dup-${lot.id}`,
    };

    const [a, b] = await Promise.allSettled([engineA.placeBid(input), engineB.placeBid({ ...input })]);

    const why = (r: PromiseSettledResult<unknown>) =>
      r.status === 'rejected'
        ? `${(r.reason as { code?: string })?.code ?? r.reason}`
        : '';
    expect(a.status, why(a)).toBe('fulfilled');
    expect(b.status, why(b)).toBe('fulfilled');
    if (a.status !== 'fulfilled' || b.status !== 'fulfilled') return;
    expect(a.value.bidId).toBe(b.value.bidId);
    expect([a.value.idempotentReplay, b.value.idempotentReplay].sort()).toEqual([false, true]);

    const stored = await prisma.bid.findMany({ where: { operationId: input.operationId } });
    expect(stored).toHaveLength(1);

    await cleanup(roomId, members);
  }, 120_000);

  it('fechamento concorrente do lote: liquidação única (um ledger, um débito)', async () => {
    const { roomId, members } = await setupRoom(2, false);
    await engineA.startAuction(roomId, RULES);
    const lot = await activeLot(roomId);
    const winner = members[0]!;

    await engineA.placeBid({
      roomId,
      memberId: winner.memberId,
      lotId: lot.id,
      amount: 10,
      operationId: `close-${lot.id}`,
    });

    const results = await Promise.allSettled([
      engineA.closeLot(roomId, lot.id, RULES),
      engineB.closeLot(roomId, lot.id, RULES),
    ]);

    const closed = results.flatMap((r) => (r.status === 'fulfilled' && r.value ? [r.value] : []));
    expect(closed).toHaveLength(1);
    expect(closed[0]!.state).toBe('SOLD');
    expect(closed[0]!.winnerId).toBe(winner.memberId);

    const ledger = await prisma.ledgerEntry.findMany({ where: { memberId: winner.memberId, ref: lot.id } });
    expect(ledger).toHaveLength(1);
    expect(ledger[0]?.amount).toBe(-10);

    const member = await prisma.member.findUniqueOrThrow({ where: { id: winner.memberId } });
    expect(member.balance).toBe(90);

    await cleanup(roomId, members);
  }, 120_000);

  it('lance disparado junto do fechamento: resultado consistente, débito único', async () => {
    const { roomId, members } = await setupRoom(2, false);
    await engineA.startAuction(roomId, RULES);
    const lot = await activeLot(roomId);
    await engineA.placeBid({
      roomId,
      memberId: members[0]!.memberId,
      lotId: lot.id,
      amount: 4,
      operationId: `race-base-${lot.id}`,
    });

    const [closeResult, bidResult] = await Promise.allSettled([
      engineA.closeLot(roomId, lot.id, RULES),
      engineB.placeBid({
        roomId,
        memberId: members[1]!.memberId,
        lotId: lot.id,
        amount: 10,
        operationId: `race-${lot.id}`,
      }),
    ]);

    // Se o fechamento perdeu a corrida por conflito de serialização, o lote
    // continua ACTIVE e o ticker o fecharia na rodada seguinte; aqui o teste
    // fecha o que restou para conferir os invariantes finais.
    let finalLot = await prisma.lot.findUniqueOrThrow({ where: { id: lot.id } });
    if (finalLot.state === 'ACTIVE') {
      await engineA.closeLot(roomId, lot.id, RULES);
      finalLot = await prisma.lot.findUniqueOrThrow({ where: { id: lot.id } });
    }

    expect(finalLot.state).toBe('SOLD');
    const ledger = await prisma.ledgerEntry.findMany({ where: { ref: lot.id } });
    expect(ledger).toHaveLength(1);
    expect(ledger[0]?.amount).toBe(-finalLot.finalPrice!);

    const winner = await prisma.member.findUniqueOrThrow({ where: { id: finalLot.winnerId! } });
    expect(winner.balance).toBe(100 - finalLot.finalPrice!);

    if (bidResult.status === 'fulfilled') {
      expect(bidResult.value.amount).toBe(10);
      expect(finalLot.winnerId).toBe(members[1]!.memberId);
      expect(finalLot.finalPrice).toBe(10);
    } else {
      expect(bidResult.reason).toBeInstanceOf(AuctionError);
      expect(finalLot.finalPrice).toBe(4);
    }
    expect(closeResult.status).toBe('fulfilled');

    await cleanup(roomId, members);
  }, 120_000);

  it('reconexão: mesmo token volta, reentra na sala e recebe o snapshot sem duplicar membro', async () => {
    const { roomId, members } = await setupRoom(2);
    const [m1, m2] = members as [MemberSession, MemberSession];

    const disconnected = new Promise<{ memberId: string | null; isConnected?: boolean }>((resolve) => {
      m2.socket!.on(SERVER_EVENTS.ROOM_MEMBER_UPDATED, (payload) => resolve(payload));
    });

    m1.socket!.disconnect();
    await disconnected;

    // O membro continua na sala depois da queda (só o estado de conexão muda).
    const stillThere = await prisma.member.findFirst({ where: { roomId, userId: m1.sessionId } });
    expect(stillThere?.id).toBe(m1.memberId);
    expect(stillThere?.ready).toBe(true);

    const reconnected = await connectReady(m1.token);
    m1.socket = reconnected;

    const ack = await emitWithAck<RoomSnapshot>(reconnected, CLIENT_EVENTS.ROOM_JOIN, { roomId });
    expect(ack.ok).toBe(true);
    if (!ack.ok) return;
    expect(ack.data.members).toHaveLength(2);
    expect(ack.data.members.some((m) => m.id === m1.memberId)).toBe(true);
    expect(ack.data.members.find((m) => m.id === m1.memberId)?.isReady).toBe(true);

    // Repetir join e ready no mesmo socket é idempotente.
    const again = await emitWithAck(reconnected, CLIENT_EVENTS.ROOM_JOIN, { roomId });
    expect(again.ok).toBe(true);

    const ready1 = await emitWithAck(reconnected, CLIENT_EVENTS.ROOM_READY, { ready: true });
    const ready2 = await emitWithAck(reconnected, CLIENT_EVENTS.ROOM_READY, { ready: true });
    expect(ready1.ok).toBe(true);
    expect(ready2.ok).toBe(true);

    await cleanup(roomId, members);
  }, 120_000);
});
