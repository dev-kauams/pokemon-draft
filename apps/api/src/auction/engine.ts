import type { PrismaClient } from '../lib/prisma.js';
import { createSerialQueue, type SerialQueue } from '../lib/serial.js';
import {
  decideUnsoldLot,
  selectQueueCandidates,
  shouldExtendDeadline,
  extendDeadline,
  validateBid,
  checkAcquireAllowed,
  type BidValidationError,
} from '@pokemon-draft/domain';
import {
  LOT_QUEUE_SIZE_MULTIPLIER,
  MIN_PARTICIPANTS,
  type RoomRules,
} from '@pokemon-draft/shared';

/**
 * Motor do leilão (README RF-07 a RF-13).
 *
 * O servidor é a autoridade: fila persistida, um lote ativo por sala, ordem
 * serializável dos lances, prazo persistido (`endsAt`) e liquidação atômica.
 *
 * Concorrencia:
 * - Lances de um mesmo lote são gravados com compare-and-swap no lote
 *   (`currentBid`/`state` como versão). Uma atualização de zero linhas significa
 *   que outro lance caiu antes → a transação é refeita e revalidada.
 * - A transação roda em nível `Serializable`; o índice único
 *   `(lotId, sequence)` impede duas ordens iguais.
 * - A liquidação usa o mesmo CAS sobre `state = 'ACTIVE'`: só um encerrador
 *   liquida o lote, mesmo com várias instâncias do servidor.
 */

export class AuctionError extends Error {
  readonly code: string;
  readonly details?: unknown;

  constructor(code: string, message: string, details?: unknown) {
    super(message);
    this.name = 'AuctionError';
    this.code = code;
    this.details = details;
  }
}

export interface AuctionEmitter {
  /** Evento de-domínio enviado a todos os participantes da sala. */
  emit(roomId: string, event: string, payload: unknown): void | Promise<void>;
}

export interface AuctionEngineOptions {
  prisma: PrismaClient;
  emitter?: AuctionEmitter;
  now?: () => Date;
}

export interface AuctionRules {
  minBid: number;
  lotDurationSeconds: number;
  bidExtensionSeconds: number;
  bidExtensionWindowSeconds: number;
  unsoldLotMaxRetries: number;
  teamSize: number;
  maxParticipants: number;
}

export interface PlacedBid {
  bidId: string;
  lotId: string;
  memberId: string;
  amount: number;
  sequence: number;
  acceptedAt: string;
  /** Novo prazo do lote após a extensão (RF-12). */
  endsAt: string;
  extensionCount: number;
  /** `true` quando o comando repetido devolveu o lance já aceito. */
  idempotentReplay: boolean;
}

/** Lote ativado, transmitido em `auction:lot-started`. */
export interface ActivatedLot {
  lotId: string;
  pokemonId: string;
  pokemonName: string;
  baseSpecies: string;
  position: number;
  minBid: number;
  endsAt: string;
  extensionCount: number;
}

export interface ClosedLot {
  lotId: string;
  state: 'SOLD' | 'UNSOLD';
  winnerId: string | null;
  finalPrice: number | null;
  closedReason: string | null;
  nextLotId: string | null;
  /** Estado da sala depois do encerramento do lote. */
  roomState: string;
  /** `true` quando o leilão foi pausado por falta de lotes (RF-13). */
  paused: boolean;
}

const MAX_TRANSACTION_ATTEMPTS = 5;

/**
 * Conflito entre instâncias do servidor: `P2034` (falha de serialização da
 * transação) e `P2002` (índice único em `operationId`/`sequence`) significam
 * "outro motor caiu antes" — a operação é refeita e revalidada, nunca
 * devolvida ao cliente como erro inesperado.
 */
function isConcurrencyConflict(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const code = (error as { code?: string }).code;
  return code === 'P2034' || code === 'P2002';
}

export class AuctionEngine {
  private readonly prisma: PrismaClient;
  private readonly emitter: AuctionEmitter | undefined;
  private readonly now: () => Date;
  /**
   * Cadeia de execução do motor.
   *
   * O adapter-pg reutiliza a prepared statement sem nome na mesma conexão:
   * duas queries concorrentes no mesmo cliente Prisma misturam os parâmetros
   * (`bind message supplies N parameters` / linhas trocadas). O motor é o
   * único dono do seu cliente, então serializar as operações resolve.
   */
  /** Fila de execução do motor (ver `lib/serial.ts`). */
  private readonly queue: SerialQueue;

  constructor(options: AuctionEngineOptions) {
    this.prisma = options.prisma;
    this.emitter = options.emitter;
    this.now = options.now ?? (() => new Date());
    this.queue = createSerialQueue();
  }

  /** Serializa as operações do motor (ver comentário de `queue`). */
  private serialize<T>(operation: () => Promise<T>): Promise<T> {
    return this.queue.run(operation);
  }

  /**
   * Prepara e inicia o leilão de uma sala (RF-07).
   *
   * A fila é única por sala e a ordem é persistida. Só há **um** lote por
   * espécie-base: a exclusividade de sala (RF-06) fica garantida pela própria
   * construção da fila.
   */
  async startAuction(roomId: string, rules: AuctionRules): Promise<{ lotId: string | null }> {
    return this.serialize(() => this.startAuctionInternal(roomId, rules));
  }

  private async startAuctionInternal(
    roomId: string,
    rules: AuctionRules,
  ): Promise<{ lotId: string | null }> {
    const room = await this.prisma.room.findUnique({ where: { id: roomId } });
    if (!room) throw new AuctionError('ROOM_NOT_FOUND', 'Sala não encontrada.');
    if (room.state !== 'LOBBY' && room.state !== 'PAUSED') {
      throw new AuctionError('ROOM_NOT_IN_LOBBY', 'A sala não está no lobby.');
    }

    const members = await this.prisma.member.findMany({ where: { roomId } });
    if (members.length < MIN_PARTICIPANTS) {
      throw new AuctionError(
        'NOT_ENOUGH_PARTICIPANTS',
        `O leilão exige ao menos ${MIN_PARTICIPANTS} participantes.`,
      );
    }
    const notReady = members.filter((member) => !member.ready);
    if (notReady.length > 0) {
      throw new AuctionError('MEMBERS_NOT_READY', 'Todos os participantes devem estar prontos.');
    }

    const existing = await this.prisma.lot.count({ where: { roomId } });
    if (existing === 0) {
      await this.buildQueue(roomId, rules);
    }

    await this.prisma.room.update({ where: { id: roomId }, data: { state: 'AUCTION' } });

    const active = await this.prisma.lot.findFirst({
      where: { roomId, state: 'ACTIVE' },
    });
    if (active) return { lotId: active.id };

    const started = await this.activateNextLot(roomId, rules);
    await this.emitter?.emit(roomId, 'auction:state-updated', { state: 'AUCTION' });
    if (started) {
      await this.emitter?.emit(roomId, 'auction:lot-started', started);
    }
    return { lotId: started?.lotId ?? null };
  }

  /** Cria a fila de lotes a partir do catálogo elegível (RF-07, RF-05). */
  private async buildQueue(roomId: string, rules: AuctionRules): Promise<void> {
    const catalog = await this.prisma.pokemonCatalog.findMany({
      where: {
        eligible: true,
        presets: { some: { validatedAt: { not: null } } },
      },
      select: { id: true, baseSpecies: true, num: true, name: true },
      orderBy: [{ num: 'asc' }, { id: 'asc' }],
    });

    const limit = Math.max(
      rules.teamSize * rules.maxParticipants * LOT_QUEUE_SIZE_MULTIPLIER,
      rules.teamSize * MIN_PARTICIPANTS,
    );

    const selected = selectQueueCandidates(
      catalog.map((entry) => ({
        pokemonId: entry.id,
        baseSpecies: entry.baseSpecies,
        num: entry.num,
      })),
      limit,
    );

    const byId = new Map(catalog.map((entry) => [entry.id, entry]));
    await this.prisma.lot.createMany({
      data: selected.map((candidate, index) => {
        const entry = byId.get(candidate.pokemonId);
        return {
          roomId,
          species: entry?.name ?? candidate.pokemonId,
          pokemonId: candidate.pokemonId,
          baseSpecies: candidate.baseSpecies,
          position: index,
          minBid: rules.minBid,
          state: 'QUEUED',
        };
      }),
    });
  }

  /**
   * Registra um lance (RF-09 a RF-12).
   *
   * A validação é repetida dentro da transação que confirma o lance — o estado
   * usado aqui é o do banco, nunca o que o navegador mandou.
   */
  async placeBid(input: {
    roomId: string;
    memberId: string;
    lotId: string;
    amount: number;
    operationId: string;
  }): Promise<PlacedBid> {
    return this.serialize(() => this.placeBidInternal(input));
  }

  private async placeBidInternal(input: {
    roomId: string;
    memberId: string;
    lotId: string;
    amount: number;
    operationId: string;
  }): Promise<PlacedBid> {
    const rules = await this.loadRulesInternal(input.roomId);

    for (let attempt = 0; attempt < MAX_TRANSACTION_ATTEMPTS; attempt += 1) {
      // Idempotência (RF-11): o mesmo comando repetido não cria dois lances.
      // Rechecada a cada tentativa: em corrida entre instâncias, o outro
      // motor pode ter gravado o mesmo `operationId` enquanto este tentava.
      const replay = await this.prisma.bid.findUnique({ where: { operationId: input.operationId } });
      if (replay) {
        if (replay.lotId !== input.lotId) {
          throw new AuctionError(
            'OPERATION_ID_REUSED',
            'Este identificador de operação já foi usado em outro lance.',
          );
        }
        const lot = await this.prisma.lot.findUniqueOrThrow({ where: { id: replay.lotId } });
        return {
          bidId: replay.id,
          lotId: replay.lotId,
          memberId: replay.memberId,
          amount: replay.amount,
          sequence: replay.sequence,
          acceptedAt: replay.acceptedAt.toISOString(),
          endsAt: (lot.endsAt ?? this.now()).toISOString(),
          extensionCount: lot.extensionCount,
          idempotentReplay: true,
        };
      }

      const result = await this.placeBidOnce(input, rules);
      if (result.kind === 'accepted' || result.kind === 'replay') return result.bid;
      if (result.kind === 'conflict') continue; // lance concorrente: revalida
      throw result.error;
    }
    throw new AuctionError('CONCURRENT_BID', 'Não foi possível registrar o lance; tente de novo.');
  }

  private async placeBidOnce(
    input: { roomId: string; memberId: string; lotId: string; amount: number; operationId: string },
    rules: AuctionRules,
  ): Promise<
    | { kind: 'accepted'; bid: PlacedBid }
    | { kind: 'replay'; bid: PlacedBid }
    | { kind: 'conflict' }
    | { kind: 'rejected'; error: AuctionError }
  > {
    const now = this.now();

    try {
      const outcome = await this.prisma.$transaction(
        async (tx) => {
          // Idempotência dentro da transação (RF-11): em corrida entre
          // instâncias, o `operationId` pode ter sido gravado depois da
          // checagem externa — sem isto, o replay cairia nas validações
          // abaixo (ex.: SELF_OUTBID contra o próprio lance já aceito).
          const replay = await tx.bid.findUnique({ where: { operationId: input.operationId } });
          if (replay) {
            if (replay.lotId !== input.lotId) {
              throw new AuctionError(
                'OPERATION_ID_REUSED',
                'Este identificador de operação já foi usado em outro lance.',
              );
            }
            const replayLot = await tx.lot.findUniqueOrThrow({ where: { id: replay.lotId } });
            return {
              kind: 'replay' as const,
              bid: {
                bidId: replay.id,
                lotId: replay.lotId,
                memberId: replay.memberId,
                amount: replay.amount,
                sequence: replay.sequence,
                acceptedAt: replay.acceptedAt.toISOString(),
                endsAt: (replayLot.endsAt ?? now).toISOString(),
                extensionCount: replayLot.extensionCount,
                idempotentReplay: true,
              },
            };
          }

          const lot = await tx.lot.findUnique({
            where: { id: input.lotId },
            include: { bids: { orderBy: { sequence: 'desc' }, take: 1 } },
          });
          if (!lot || lot.roomId !== input.roomId) {
            throw new AuctionError('LOT_NOT_FOUND', 'Lote não encontrado nesta sala.');
          }
          const room = await tx.room.findUnique({ where: { id: input.roomId } });
          if (!room || room.state !== 'AUCTION') {
            throw new AuctionError('ROOM_NOT_IN_AUCTION', 'A sala não está em leilão.');
          }
          if (lot.state !== 'ACTIVE') {
            throw new AuctionError('LOT_NOT_ACTIVE', 'Este lote não está aberto.');
          }
          if (!lot.endsAt || now.getTime() >= lot.endsAt.getTime()) {
            throw new AuctionError('LOT_CLOSED', 'O prazo deste lote já terminou.');
          }

          const member = await tx.member.findFirst({
            where: { id: input.memberId, roomId: input.roomId },
          });
          if (!member) {
            throw new AuctionError('FORBIDDEN', 'Você não participa desta sala.');
          }

          const acquiredCount = await tx.lot.count({
            where: { roomId: input.roomId, state: 'SOLD', winnerId: member.id },
          });
          const slotsNeeded = rules.teamSize - acquiredCount;

          // Exclusividade de espécie-base (RF-06): a espécie-base não pode ter
          // sido reservada por outro participante da sala, nem pelo próprio.
          const soldSameBase = await tx.lot.findMany({
            where: {
              roomId: input.roomId,
              state: 'SOLD',
              baseSpecies: lot.baseSpecies,
              id: { not: lot.id },
            },
            select: { winnerId: true },
          });
          const memberRoster = await tx.lot.findMany({
            where: {
              roomId: input.roomId,
              state: 'SOLD',
              winnerId: member.id,
            },
            select: { baseSpecies: true },
          });
          const exclusivity = checkAcquireAllowed(
            {
              roomReservedBaseSpecies: new Set<string>(),
              memberBaseSpecies: new Set(memberRoster.map((entry) => entry.baseSpecies)),
            },
            lot.baseSpecies,
          );
          if (!exclusivity.ok) {
            throw new AuctionError(exclusivity.code, exclusivity.message);
          }
          if (soldSameBase.length > 0) {
            throw new AuctionError(
              'SPECIES_TAKEN_IN_ROOM',
              'Esta espécie-base já foi reservada na sala.',
            );
          }

          const currentHighestBid = lot.currentBid > 0 ? lot.currentBid : null;
          const validation = validateBid({
            balance: member.balance,
            slotsNeeded,
            minBid: lot.minBid,
            currentHighestBid,
            currentHighestBidderId: lot.currentBidderId,
            bidderId: member.id,
            amount: input.amount,
          });
          if (!validation.ok) {
            throw new AuctionError(validation.error.code, validation.error.message, {
              maxBid: validation.maxBid,
            });
          }

          // Compare-and-swap: se outro lance caiu entre a leitura e a escrita,
          // a atualização afeta zero linhas e a transação é refeita.
          const updated = await tx.lot.updateMany({
            where: {
              id: lot.id,
              state: 'ACTIVE',
              currentBid: lot.currentBid,
              currentBidderId: lot.currentBidderId,
            },
            data: { currentBid: input.amount, currentBidderId: member.id },
          });
          if (updated.count !== 1) {
            return { kind: 'conflict' as const };
          }

          const sequence = (lot.bids[0]?.sequence ?? 0) + 1;
          const bid = await tx.bid.create({
            data: {
              lotId: lot.id,
              memberId: member.id,
              amount: input.amount,
              operationId: input.operationId,
              sequence,
              acceptedAt: now,
            },
          });

          // Extensão no período final (RF-12).
          let endsAt = lot.endsAt;
          let extensionCount = lot.extensionCount;
          if (
            endsAt &&
            shouldExtendDeadline(
              endsAt,
              now,
              rules.bidExtensionWindowSeconds,
            )
          ) {
            endsAt = extendDeadline(endsAt, rules.bidExtensionSeconds);
            extensionCount += 1;
            await tx.lot.update({
              where: { id: lot.id },
              data: { endsAt, extensionCount },
            });
          }

          return {
            kind: 'accepted' as const,
            bid: {
              bidId: bid.id,
              lotId: bid.lotId,
              memberId: bid.memberId,
              amount: bid.amount,
              sequence: bid.sequence,
              acceptedAt: bid.acceptedAt.toISOString(),
              endsAt: endsAt.toISOString(),
              extensionCount,
              idempotentReplay: false,
            },
          };
        },
        {
          isolationLevel: 'Serializable',
          // O padrão do Prisma (5 s) estoura quando a serialização disputa
          // com outras transações; a fila de lotes continua íntegra porque
          // o ticker reexecuta o fechamento na rodada seguinte.
          timeout: 15000,
          maxWait: 10000,
        },
      );

      if (outcome.kind === 'accepted') {
        await this.emitter?.emit(input.roomId, 'auction:bid-accepted', outcome.bid);
        if (outcome.bid.extensionCount > 0) {
          await this.emitter?.emit(input.roomId, 'auction:timer-updated', {
            lotId: outcome.bid.lotId,
            endsAt: outcome.bid.endsAt,
            extensionCount: outcome.bid.extensionCount,
          });
        }
      }
      return outcome;
    } catch (error) {
      if (error instanceof AuctionError) {
        return { kind: 'rejected', error };
      }
      // Outra instância confirmou um lance concorrente (serialização ou
      // índice único): a transação inteira foi desfeita, então basta
      // revalidar na próxima tentativa.
      if (isConcurrencyConflict(error)) {
        return { kind: 'conflict' };
      }
      throw error;
    }
  }

  /**
   * Encerra e liquida um lote (RF-13).
   *
   * Idempotente: só um encerrador vence o CAS sobre `state = 'ACTIVE'`.
   */
  async closeLot(roomId: string, lotId: string, rules?: AuctionRules): Promise<ClosedLot | null> {
    return this.serialize(() => this.closeLotInternal(roomId, lotId, rules));
  }

  private async closeLotInternal(
    roomId: string,
    lotId: string,
    rules?: AuctionRules,
  ): Promise<ClosedLot | null> {
    const effectiveRules = rules ?? (await this.loadRulesInternal(roomId));
    const now = this.now();

    const outcome = await this.prisma.$transaction(
      async (tx) => {
        const lot = await tx.lot.findUnique({ where: { id: lotId } });
        if (!lot || lot.roomId !== roomId) return null;
        if (lot.state !== 'ACTIVE') return null;

        // Sem oferta o lote pode virar UNSOLD ou ser requeujado (RF-13).
        const hasBid = lot.currentBidderId !== null;

        // O vencedor é resolvido ANTES da gravação: `winnerId` tem integridade
        // referencial, e um participante removido não pode ser vinculado.
        const winner = hasBid
          ? await tx.member.findUnique({ where: { id: lot.currentBidderId! } })
          : null;
        if (hasBid && !winner) {
          const closed = await tx.lot.updateMany({
            where: { id: lot.id, state: 'ACTIVE' },
            data: { state: 'UNSOLD', closedAt: now, closedReason: 'WINNER_NOT_FOUND' },
          });
          if (closed.count !== 1) return null;
          return { kind: 'unsold' as const, lotId: lot.id, retryCount: 0, decision: 'DROP' as const };
        }

        const closed = await tx.lot.updateMany({
          where: { id: lot.id, state: 'ACTIVE' },
          data: {
            state: hasBid ? 'SOLD' : 'UNSOLD',
            closedAt: now,
            winnerId: hasBid ? winner!.id : null,
            finalPrice: hasBid ? lot.currentBid : null,
          },
        });
        if (closed.count !== 1) return null;

        if (!hasBid) {
          // Sem oferta: o lote volta ao fim da fila, com número de tentativas
          // limitado (RF-13) — é o que impede o loop infinito.
          const retryCount = lot.retryCount + 1;
          const decision = decideUnsoldLot(retryCount, effectiveRules.unsoldLotMaxRetries);
          if (decision === 'REQUEUE') {
            const last = await tx.lot.findFirst({
              where: { roomId },
              orderBy: { position: 'desc' },
              select: { position: true },
            });
            await tx.lot.update({
              where: { id: lot.id },
              data: {
                state: 'QUEUED',
                retryCount,
                closedAt: now,
                closedReason: 'NO_BIDS',
                endsAt: null,
                startsAt: null,
                position: (last?.position ?? -1) + 1,
              },
            });
          }
          return { kind: 'unsold' as const, lotId: lot.id, retryCount, decision };
        }

        // Com oferta: débito único, razão e vínculo do Pokémon (RF-13).
        const debited = await tx.member.updateMany({
          where: { id: winner!.id, balance: { gte: lot.currentBid } },
          data: { balance: { decrement: lot.currentBid } },
        });
        if (debited.count !== 1) {
          await tx.lot.update({
            where: { id: lot.id },
            data: { state: 'UNSOLD', closedReason: 'INSUFFICIENT_BALANCE' },
          });
          return { kind: 'unsold' as const, lotId: lot.id, retryCount: 0, decision: 'DROP' as const };
        }

        await tx.ledgerEntry.create({
          data: {
            memberId: winner!.id,
            amount: -lot.currentBid,
            type: 'DEBIT',
            ref: lot.id,
          },
        });

        return { kind: 'sold' as const, lotId: lot.id, winnerId: winner!.id, price: lot.currentBid };
      },
      {
        isolationLevel: 'Serializable',
        // Ver comentário em `placeBid`: o fechamento precisa de janela maior
        // que o padrão para concluir débito + ledger sob contenção.
        timeout: 15000,
        maxWait: 10000,
      },
    ).catch((error: unknown) => {
      // Corrida com outro encerrador: a transação foi desfeita e o lote
      // continua ACTIVE; o ticker tenta de novo na rodada seguinte.
      if (isConcurrencyConflict(error)) return null;
      throw error;
    });

    if (!outcome) return null;

    const next = await this.advanceQueue(roomId, effectiveRules, now);

    const closed: ClosedLot = {
      lotId: outcome.lotId,
      state: outcome.kind === 'sold' ? 'SOLD' : 'UNSOLD',
      winnerId: outcome.kind === 'sold' ? outcome.winnerId : null,
      finalPrice: outcome.kind === 'sold' ? outcome.price : null,
      closedReason: outcome.kind === 'sold' ? null : 'NO_BIDS',
      nextLotId: next.activeLotId,
      roomState: next.roomState,
      paused: next.paused,
    };

    await this.emitter?.emit(roomId, 'auction:lot-ended', closed);
    if (next.activeLotId) {
      await this.emitter?.emit(roomId, 'auction:lot-started', next.activeLot);
    }
    if (next.roomStateChanged) {
      await this.emitter?.emit(roomId, 'auction:state-updated', { state: next.roomState });
    }
    return closed;
  }

  /** Encerra todos os lotes cujo prazo passou (cronômetro autoritativo). */
  async closeExpiredLots(): Promise<ClosedLot[]> {
    return this.serialize(() => this.closeExpiredLotsInternal());
  }

  private async closeExpiredLotsInternal(): Promise<ClosedLot[]> {
    const now = this.now();
    // Só salas em leilão têm lote ativo: o filtro evita varrer o banco
    // inteiro a cada ciclo do ticker.
    const expired = await this.prisma.lot.findMany({
      where: { state: 'ACTIVE', endsAt: { lte: now }, room: { state: 'AUCTION' } },
      select: { id: true, roomId: true },
      take: 50,
    });

    const closed: ClosedLot[] = [];
    for (const lot of expired) {
      // Versão sem trava: o ciclo já segurou a fila do motor.
      const result = await this.closeLotInternal(lot.roomId, lot.id);
      if (result) closed.push(result);
    }
    return closed;
  }

  /**
   * Ativa o próximo lote da fila ou encerra o leilão (RF-13/RF-14).
   */
  private async advanceQueue(
    roomId: string,
    rules: AuctionRules,
    now: Date,
  ): Promise<{
    activeLotId: string | null;
    activeLot: ActivatedLot | null;
    roomState: string;
    roomStateChanged: boolean;
    paused: boolean;
  }> {
    const next = await this.activateNextLot(roomId, rules, now);
    if (next) {
      const room = await this.prisma.room.findUnique({ where: { id: roomId } });
      return {
        activeLotId: next.lotId,
        activeLot: next,
        roomState: room?.state ?? 'AUCTION',
        roomStateChanged: false,
        paused: false,
      };
    }

    // Fila esgotada: se todos completaram as vagas, o leilão termina
    // (RF-14); caso contrário, o leilão é pausado e o anfitrião é avisado
    // (RF-13).
    const members = await this.prisma.member.findMany({ where: { roomId } });
    const acquired = await this.prisma.lot.groupBy({
      by: ['winnerId'],
      where: { roomId, state: 'SOLD', winnerId: { not: null } },
      _count: { _all: true },
    });
    const countByWinner = new Map(acquired.map((row) => [row.winnerId as string, row._count._all]));

    const everyoneComplete =
      members.length > 0 && members.every((member) => (countByWinner.get(member.id) ?? 0) >= rules.teamSize);

    const roomState = everyoneComplete ? 'TEAM_BUILD' : 'PAUSED';
    const previous = await this.prisma.room.findUnique({ where: { id: roomId } });
    await this.prisma.room.update({ where: { id: roomId }, data: { state: roomState } });

    return {
      activeLotId: null,
      activeLot: null,
      roomState,
      roomStateChanged: previous?.state !== roomState,
      paused: !everyoneComplete,
    };
  }

  /** Ativa o lote `QUEUED` de menor posição da sala. */
  private async activateNextLot(
    roomId: string,
    rules: AuctionRules,
    now: Date = this.now(),
  ): Promise<ActivatedLot | null> {
    const next = await this.prisma.lot.findFirst({
      where: { roomId, state: 'QUEUED' },
      orderBy: { position: 'asc' },
    });
    if (!next) return null;

    const endsAt = new Date(now.getTime() + rules.lotDurationSeconds * 1000);
    const activated = await this.prisma.lot.updateMany({
      where: { id: next.id, state: 'QUEUED' },
      data: { state: 'ACTIVE', startsAt: now, endsAt, closedAt: null, closedReason: null },
    });
    if (activated.count !== 1) return null;

    return {
      lotId: next.id,
      pokemonId: next.pokemonId,
      pokemonName: next.species,
      baseSpecies: next.baseSpecies,
      position: next.position,
      minBid: next.minBid,
      endsAt: endsAt.toISOString(),
      extensionCount: next.extensionCount,
    };
  }

  /** Regras efetivas da sala (defaults do `shared` quando ausentes). */
  async loadRules(roomId: string): Promise<AuctionRules> {
    return this.serialize(() => this.loadRulesInternal(roomId));
  }

  private async loadRulesInternal(roomId: string): Promise<AuctionRules> {
    const room = await this.prisma.room.findUnique({ where: { id: roomId } });
    const stored = (room?.rules ?? {}) as Partial<RoomRules>;
    return {
      minBid: stored.minBid ?? 1,
      lotDurationSeconds: stored.lotDurationSeconds ?? 20,
      bidExtensionSeconds: stored.bidExtensionSeconds ?? 5,
      bidExtensionWindowSeconds: stored.bidExtensionWindowSeconds ?? 5,
      unsoldLotMaxRetries: stored.unsoldLotMaxRetries ?? 2,
      teamSize: stored.teamSize ?? 6,
      maxParticipants: stored.maxParticipants ?? 8,
    };
  }
}

export type { BidValidationError };
