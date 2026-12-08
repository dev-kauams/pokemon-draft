import type { PrismaClient } from '../lib/prisma.js';
import { AuctionEngine, type AuctionEmitter } from './engine.js';

/**
 * Runtime do leilão (Fase 3).
 *
 * Mantém o motor do leilão vivo e roda o **cronômetro autoritativo**: um ticker
 * periodico fecha os lotes cujo `endsAt` passou. O navegador só projeta o
 * tempo restante — nunca decide o fim de um lote (README RF-12).
 *
 * O ticker é do processo, mas o fechamento é idempotente no banco (CAS sobre
 * `state = 'ACTIVE'`): várias instâncias do servidor podem rodar o mesmo
 * ticker sem liquidar o lote duas vezes.
 */

export interface AuctionBroadcaster {
  emit(roomId: string, event: string, payload: unknown): void | Promise<void>;
}

export interface AuctionRuntimeOptions {
  prisma: PrismaClient;
  /** Intervalo do ticker em ms (padrão: 1000 ms). */
  tickIntervalMs?: number;
  now?: () => Date;
}

export interface AuctionRuntime {
  engine: AuctionEngine;
  /** Substitui o emissor padrão (usado pelo gateway para transmitir eventos). */
  setBroadcaster(broadcaster: AuctionBroadcaster): void;
  start(): void;
  stop(): void;
  /** Fecha manualmente os lotes expirados (usado em testes e no encerramento). */
  tick(): Promise<void>;
}

export function createAuctionRuntime(options: AuctionRuntimeOptions): AuctionRuntime {
  let broadcaster: AuctionBroadcaster | undefined;

  const emitter: AuctionEmitter = {
    emit: async (roomId, event, payload) => {
      await broadcaster?.emit(roomId, event, payload);
    },
  };

  const engine = new AuctionEngine({
    prisma: options.prisma,
    emitter,
    ...(options.now ? { now: options.now } : {}),
  });

  const intervalMs = options.tickIntervalMs ?? 1000;
  let timer: NodeJS.Timeout | undefined;
  let ticking = false;

  const tick = async (): Promise<void> => {
    // Sem sobreposição: o ticker é lento e o fechamento é idempotente.
    if (ticking) return;
    ticking = true;
    try {
      await engine.closeExpiredLots();
    } catch (error) {
      // Erro do ticker não pode derrubar o servidor; o próximo ciclo tenta de novo.
      console.error('falha no ticker do leilão', error);
    } finally {
      ticking = false;
    }
  };

  return {
    engine,
    setBroadcaster(next: AuctionBroadcaster) {
      broadcaster = next;
    },
    start() {
      if (timer) return;
      timer = setInterval(() => {
        void tick();
      }, intervalMs);
      // O ticker não segura o processo aberto.
      timer.unref?.();
    },
    stop() {
      if (!timer) return;
      clearInterval(timer);
      timer = undefined;
    },
    tick,
  };
}
