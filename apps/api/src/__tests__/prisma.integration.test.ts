import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getPrisma, closePrisma } from '../lib/prisma.js';
import type { PrismaClient } from '../lib/prisma.js';

/**
 * Teste de integração contra um PostgreSQL real (Fase 1).
 *
 * Requer `DATABASE_URL` apontando para um banco com as migrations aplicadas.
 * Sem `DATABASE_URL`, o teste é ignorado (não falha) — a suíte unitária
 * continua verde em ambientes sem banco.
 */

const databaseUrl = process.env.DATABASE_URL;
const databaseSchema = process.env.DATABASE_SCHEMA;
const describeDb = databaseUrl ? describe : describe.skip;

describeDb('Prisma — persistência (Fase 1)', () => {
  let prisma: PrismaClient;

  beforeAll(() => {
    prisma = getPrisma({ connectionString: databaseUrl, schema: databaseSchema });
  });

  afterAll(async () => {
    await closePrisma();
  });

  it('cria sala, membro, lote, lance e ledger com o saldo debitado', async () => {
    const room = await prisma.room.create({
      data: { code: `t-${Date.now()}-${Math.random().toString(36).slice(2, 8)}` },
    });

    // Member.userId é o id da sessão de convidado (FK para Session).
    const session = await prisma.session.create({
      data: {
        tokenHash: `hash-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        expiresAt: new Date(Date.now() + 60_000),
      },
    });

    const member = await prisma.member.create({
      data: { roomId: room.id, userId: session.id },
    });

    const lot = await prisma.lot.create({
      data: {
        roomId: room.id,
        species: 'Garchomp',
        pokemonId: 'garchomp',
        baseSpecies: 'garchomp',
      },
    });

    const bid = await prisma.bid.create({
      data: {
        lotId: lot.id,
        memberId: member.id,
        amount: 10,
        operationId: `op-${lot.id}`,
        sequence: 1,
      },
    });

    await prisma.ledgerEntry.create({
      data: { memberId: member.id, amount: -10, type: 'DEBIT', ref: lot.id },
    });

    await prisma.member.update({ where: { id: member.id }, data: { balance: 90 } });

    const loaded = await prisma.member.findUniqueOrThrow({
      where: { id: member.id },
      include: { bids: true, ledger: true },
    });

    expect(loaded.balance).toBe(90);
    expect(loaded.bids).toHaveLength(1);
    expect(loaded.bids[0]?.amount).toBe(10);
    expect(loaded.ledger[0]?.amount).toBe(-10);

    // operationId único garante idempotência de lance (RF-09).
    await expect(
      prisma.bid.create({
        data: { lotId: lot.id, memberId: member.id, amount: 11, operationId: bid.operationId },
      }),
    ).rejects.toThrow();

    // Remoção da sala remove membros, lotes e lances em cascata.
    await prisma.room.delete({ where: { id: room.id } });
    expect(await prisma.member.count({ where: { id: member.id } })).toBe(0);
    expect(await prisma.lot.count({ where: { id: lot.id } })).toBe(0);
  });

  it('persiste snapshot de equipe com versão de formato e do Showdown', async () => {
    const room = await prisma.room.create({
      data: { code: `t-${Date.now()}-${Math.random().toString(36).slice(2, 8)}` },
    });
    const session = await prisma.session.create({
      data: {
        tokenHash: `hash-team-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        expiresAt: new Date(Date.now() + 60_000),
      },
    });
    const member = await prisma.member.create({
      data: { roomId: room.id, userId: session.id },
    });

    const team = await prisma.team.create({
      data: {
        roomId: room.id,
        memberId: member.id,
        showdownVersion: '0.11.11',
        sets: [{ name: 'Garchomp', species: 'Garchomp', moves: ['Earthquake'] }],
        state: 'VALID',
      },
    });

    expect(team.formatId).toBe('gen9nationaldexag');
    expect(team.version).toBe(1);

    const loaded = await prisma.team.findUniqueOrThrow({ where: { id: team.id } });
    expect(Array.isArray(loaded.sets)).toBe(true);
  });
});
