import type { PokemonSet } from '@pokemon-draft/shared';
import { checkMatchReadiness, checkMatchResultTransition } from '@pokemon-draft/domain';
import type { MatchReadinessError } from '@pokemon-draft/domain';
import { BattleSession, isChoiceAllowed, validateTeam } from '@pokemon-draft/showdown-adapter';
import type { BattleSide, ChoiceRequestPayload } from '@pokemon-draft/showdown-adapter';
import type { PrismaClient } from '../lib/prisma.js';
import { createSerialQueue, type SerialQueue } from '../lib/serial.js';
import { Prisma } from '../generated/prisma/client.js';
import { AppError } from '../lib/errors.js';

/**
 * Batalhas no backend (README RF-26 a RF-31).
 *
 * - A batalha começa **apenas** com os snapshots congelados das duas equipes:
 *   o confronto é lido do banco, as equipes são revalidadas (pertencimento,
 *   formato e tamanho) e o `TeamValidator` volta a validar os sets.
 * - O simulador é a autoridade: o backend não implementa regra de batalha,
 *   só encaminha decisões validadas.
 * - Os dados privados de um lado nunca são transmitidos ao adversário
 *   (RF-30): a solicitação privada vai apenas para o socket do participante.
 * - O resultado é persistido **uma única vez** (RF-25/RF-31): a gravação é
 *   compare-and-swap em `state = 'IN_PROGRESS'`, e o log bruto do simulador
 *   fica em `Match.resultJson`.
 */

/** Emissor de eventos da batalha (implementado pelo gateway). */
export interface BattleEmitter {
  /** Evento público: visível aos dois participantes. */
  public(roomId: string, matchId: string, event: string, payload: unknown): void | Promise<void>;
  /** Evento privado: visível apenas ao participante do lado. */
  private(
    roomId: string,
    matchId: string,
    memberId: string,
    event: string,
    payload: unknown,
  ): void | Promise<void>;
}

export interface BattleServiceOptions {
  prisma: PrismaClient;
  emitter: BattleEmitter;
  now?: () => Date;
  /** Tempo máximo de espera por uma decisão do cliente (ms). */
  decisionTimeoutMs?: number;
  /**
   * Chamado depois que o resultado final é persistido.
   * Usado pelo torneio para atualizar a classificação e avançar a chave
   * (RF-24/RF-25).
   */
  onMatchCompleted?: (matchId: string) => void | Promise<void>;
}

export interface StartBattleInput {
  roomId: string;
  p1MemberId: string;
  p2MemberId: string;
  /** Seed do PRNG, para reprodutibilidade (README §10.4). */
  seed?: string[];
}

export interface BattleMatchView {
  matchId: string;
  roomId: string;
  p1MemberId: string;
  p2MemberId: string;
  state: string;
  winnerId: string | null;
  turns: number;
  formatId: string;
}

export interface BattleChoiceInput {
  matchId: string;
  memberId: string;
  choice: string;
  operationId: string;
}

export interface BattleChoiceOutcome {
  accepted: boolean;
  code?: string;
  message?: string;
}

/** Decisão pendente de um lado, aguardando a resposta do cliente. */
interface PendingDecision {
  side: BattleSide;
  memberId: string;
  request: ChoiceRequestPayload;
  resolve: (choice: string) => void;
}

interface ActiveBattle {
  matchId: string;
  roomId: string;
  sides: Record<BattleSide, string>;
  pending: Map<BattleSide, PendingDecision>;
  seenOperations: Set<string>;
  finished: boolean;
}

export class BattleService {
  private readonly prisma: PrismaClient;
  private readonly emitter: BattleEmitter;
  private readonly now: () => Date;
  private readonly decisionTimeoutMs: number;
  /** Notificação de resultado final (torneio). */
  private readonly onMatchCompleted: ((matchId: string) => void | Promise<void>) | undefined;
  private readonly queue: SerialQueue;
  /** Batalhas em andamento, indexadas por id de confronto. */
  private readonly active = new Map<string, ActiveBattle>();

  constructor(options: BattleServiceOptions) {
    this.prisma = options.prisma;
    this.emitter = options.emitter;
    this.now = options.now ?? (() => new Date());
    this.decisionTimeoutMs = options.decisionTimeoutMs ?? 60_000;
    this.onMatchCompleted = options.onMatchCompleted;
    this.queue = createSerialQueue();
  }

  /**
   * Prepara e inicia o confronto.
   *
   * A batalha roda em segundo plano: o método devolve o id do confronto e o
   * `state = 'IN_PROGRESS'`; o encerramento é persistido quando o simulador
   * define o resultado.
   */
  async startBattle(input: StartBattleInput): Promise<BattleMatchView> {
    return this.queue.run(() => this.startBattleInternal(input));
  }

  private async startBattleInternal(input: StartBattleInput): Promise<BattleMatchView> {
    const room = await this.prisma.room.findUnique({ where: { id: input.roomId } });
    if (!room) {
      throw new AppError('NOT_FOUND', 'Sala não encontrada.');
    }

    const rules = (room.rules ?? {}) as { formatId?: string; teamSize?: number };
    const formatId = rules.formatId ?? 'gen9nationaldexag';

    const teams = await Promise.all([
      this.loadFrozenTeam(input.roomId, input.p1MemberId),
      this.loadFrozenTeam(input.roomId, input.p2MemberId),
    ]);
    const [p1Team, p2Team] = teams;

    const readiness = checkMatchReadiness({
      p1: p1Team,
      p2: p2Team,
      p1MemberId: input.p1MemberId,
      p2MemberId: input.p2MemberId,
      formatId,
      ...(rules.teamSize === undefined ? {} : { teamSize: rules.teamSize }),
    });
    if (!readiness.ready) {
      throw new AppError('INVALID_REQUEST', 'As equipes não estão prontas para a batalha.', 400, {
        errors: readiness.errors,
      });
    }

    // Revalidação dos sets pelo simulador: o snapshot congelado é a entrada
    // do `BattleStream` (RF-26, item 3).
    for (const team of [p1Team, p2Team]) {
      const validation = validateTeam(team.sets, formatId);
      if (!validation.valid) {
        throw new AppError('INVALID_REQUEST', `A equipe de ${team.memberId} não é válida.`, 400, {
          memberId: team.memberId,
          issues: validation.issues,
        });
      }
    }

    // Um confronto vivo para o mesmo par é reaproveitado (idempotência).
    const existing = await this.prisma.match.findFirst({
      where: {
        roomId: input.roomId,
        p1MemberId: input.p1MemberId,
        p2MemberId: input.p2MemberId,
        state: { in: ['READY', 'IN_PROGRESS'] },
      },
      orderBy: { createdAt: 'desc' },
    });

    // Confronto já em andamento neste processo: reaproveitar sem reiniciar o
    // simulador (espectador que abre o painel não pode reiniciar a batalha).
    if (existing && existing.state === 'IN_PROGRESS' && this.active.has(existing.id)) {
      return {
        matchId: existing.id,
        roomId: input.roomId,
        p1MemberId: input.p1MemberId,
        p2MemberId: input.p2MemberId,
        state: existing.state,
        winnerId: existing.winnerId,
        turns: existing.turns,
        formatId,
      };
    }

    let match =
      existing ??
      (await this.prisma.match.create({
        data: {
          roomId: input.roomId,
          p1MemberId: input.p1MemberId,
          p2MemberId: input.p2MemberId,
          state: 'IN_PROGRESS',
        },
      }));

    // Partida de torneio nasce READY: ao reaproveitá-la, ela precisa entrar
    // em IN_PROGRESS — senão o guard de transição recusa o resultado final
    // e a batalha disputada nunca é persistida nem avança a chave.
    if (match.state === 'READY') {
      await this.prisma.match.updateMany({
        where: { id: match.id, state: 'READY' },
        data: { state: 'IN_PROGRESS' },
      });
      match = { ...match, state: 'IN_PROGRESS' };
    }

    const battle: ActiveBattle = {
      matchId: match.id,
      roomId: input.roomId,
      sides: { p1: input.p1MemberId, p2: input.p2MemberId },
      pending: new Map(),
      seenOperations: new Set(),
      finished: false,
    };
    this.active.set(match.id, battle);

    await this.emitMatchState(battle, 'IN_PROGRESS');

    // A batalha corre em segundo plano: o stream consome o log enquanto o
    // cliente responde às solicitações.
    void this.runBattle(battle, formatId, p1Team.sets, p2Team.sets, input.seed);

    return {
      matchId: match.id,
      roomId: input.roomId,
      p1MemberId: input.p1MemberId,
      p2MemberId: input.p2MemberId,
      state: match.state,
      winnerId: match.winnerId,
      turns: match.turns,
      formatId,
    };
  }

  /** Encaminha uma decisão do cliente ao simulador (RF-28). */
  async submitChoice(input: BattleChoiceInput): Promise<BattleChoiceOutcome> {
    const battle = this.active.get(input.matchId);
    if (!battle) {
      return { accepted: false, code: 'BATTLE_NOT_FOUND', message: 'Batalha não encontrada ou encerrada.' };
    }

    if (battle.seenOperations.has(input.operationId)) {
      return { accepted: false, code: 'DUPLICATE_OPERATION', message: 'Operação já processada.' };
    }

    const side = this.sideOf(battle, input.memberId);
    if (!side) {
      return { accepted: false, code: 'FORBIDDEN', message: 'Você não participa desta batalha.' };
    }

    const pending = battle.pending.get(side);
    if (!pending) {
      return {
        accepted: false,
        code: 'NO_PENDING_REQUEST',
        message: 'Não há solicitação pendente para este jogador.',
      };
    }

    // A escolha só é aceita se corresponder às opções da solicitação atual
    // (RF-28): o cliente não inventa índices.
    if (!isChoiceAllowed(pending.request, input.choice)) {
      return {
        accepted: false,
        code: 'INVALID_CHOICE',
        message: 'A escolha não corresponde às opções solicitadas pelo simulador.',
      };
    }

    battle.seenOperations.add(input.operationId);
    pending.resolve(input.choice);

    return { accepted: true };
  }

  /** Estado atual do confronto persistido. */
  async getMatch(matchId: string): Promise<BattleMatchView | null> {
    const match = await this.prisma.match.findUnique({ where: { id: matchId } });
    if (!match) return null;

    return {
      matchId: match.id,
      roomId: match.roomId ?? '',
      p1MemberId: match.p1MemberId,
      p2MemberId: match.p2MemberId,
      state: match.state,
      winnerId: match.winnerId,
      turns: match.turns,
      formatId: 'gen9nationaldexag',
    };
  }

  /** Encerra a batalha em andamento (usuário saiu, sala cancelada). */
  async cancelBattle(matchId: string): Promise<void> {
    const battle = this.active.get(matchId);
    if (battle) {
      battle.finished = true;
      this.active.delete(matchId);
    }

    const updated = await this.prisma.match.updateMany({
      where: { id: matchId, state: { in: ['READY', 'IN_PROGRESS'] } },
      data: { state: 'CANCELLED' },
    });
    if (updated.count > 0 && battle) {
      await this.emitMatchState(battle, 'CANCELLED');
    }
  }

  /** Equipe congelada do participante (snapshot imutável). */
  private async loadFrozenTeam(roomId: string, memberId: string) {
    const team = await this.prisma.team.findUnique({
      where: { roomId_memberId: { roomId, memberId } },
    });

    return {
      memberId,
      state: team?.state ?? 'INCOMPLETE',
      formatId: team?.formatId ?? '',
      sets: (team?.sets ?? []) as unknown as PokemonSet[],
      showdownVersion: team?.showdownVersion ?? '',
    };
  }

  /** Lado (p1/p2) do participante; `null` quando ele não participa. */
  private sideOf(battle: ActiveBattle, memberId: string): BattleSide | null {
    if (battle.sides.p1 === memberId) return 'p1';
    if (battle.sides.p2 === memberId) return 'p2';
    return null;
  }

  /** Executa o `BattleSession` e persiste o resultado uma única vez. */
  private async runBattle(
    battle: ActiveBattle,
    formatId: string,
    p1Sets: PokemonSet[],
    p2Sets: PokemonSet[],
    seed: string[] | undefined,
  ): Promise<void> {
    const session = new BattleSession({
      formatId,
      players: [
        { side: 'p1', name: battle.sides.p1, team: p1Sets },
        { side: 'p2', name: battle.sides.p2, team: p2Sets },
      ],
      ...(seed ? { seed } : {}),
      onRequest: async (side, request) => this.awaitDecision(battle, side, request),
      onEvent: (event) => {
        if (event.kind === 'public') {
          void this.emitter.public(battle.roomId, battle.matchId, event.type, event.payload);
          return;
        }
        // A solicitação de decisão já foi enviada ao lado em `awaitDecision`;
        // o evento do adaptador chegaria depois da resposta e seria obsoleto.
        if (event.type === 'request') return;
        // Privado: apenas o socket do participante do lado.
        const memberId = battle.sides[event.side];
        void this.emitter.private(battle.roomId, battle.matchId, memberId, event.type, event.payload);
      },
    });

    try {
      const result = await session.run();
      await this.persistResult(battle, result, formatId);
    } catch (error) {
      battle.finished = true;
      this.active.delete(battle.matchId);
      await this.prisma.match.updateMany({
        where: { id: battle.matchId, state: { in: ['READY', 'IN_PROGRESS'] } },
        data: { state: 'INTERRUPTED' },
      });
      await this.emitMatchState(battle, 'INTERRUPTED');
      throw error;
    } finally {
      await session.close();
    }
  }

  /**
   * Aguarda a decisão do cliente para o lado pedido.
   *
   * A solicitação privada é enviada **apenas** ao participante do lado; o
   * adversário nunca a recebe (RF-30).
   */
  private async awaitDecision(
    battle: ActiveBattle,
    side: BattleSide,
    request: ChoiceRequestPayload,
  ): Promise<string> {
    const memberId = battle.sides[side];

    // A solicitação privada é enviada **apenas** ao participante do lado; o
    // adversário nunca a recebe (RF-30).
    void this.emitter.private(battle.roomId, battle.matchId, memberId, 'request', request);

    return new Promise<string>((resolve) => {
      const timer = setTimeout(() => {
        battle.pending.delete(side);
        // Aviso público (sem conteúdo privado): o cliente mostra que a
        // decisão foi automática em vez de parecer que o jogador escolheu.
        void this.emitter.public(battle.roomId, battle.matchId, 'decision-timeout', {
          matchId: battle.matchId,
          memberId,
          side,
          choice: 'default',
        });
        resolve('default');
      }, this.decisionTimeoutMs);
      timer.unref?.();

      battle.pending.set(side, {
        side,
        memberId,
        request,
        resolve: (value: string) => {
          clearTimeout(timer);
          battle.pending.delete(side);
          resolve(value);
        },
      });
    });
  }

  /** Persiste o resultado final uma única vez (RF-25/RF-31). */
  private async persistResult(
    battle: ActiveBattle,
    result: { winner: BattleSide | null; isDraw: boolean; reason: string | null; log: string[] },
    formatId: string,
  ): Promise<void> {
    battle.finished = true;
    this.active.delete(battle.matchId);

    const current = await this.prisma.match.findUnique({ where: { id: battle.matchId } });
    if (!current) return;

    const guard = checkMatchResultTransition({ state: current.state, winnerId: current.winnerId });
    if (!guard.allowed) {
      // Resultado repetido: o confronto já recebeu o desfecho.
      return;
    }

    const winnerId = result.winner ? battle.sides[result.winner] : null;
    const turns = countTurns(result.log);

    // Compare-and-swap: só a primeira gravação conclude o confronto.
    const updated = await this.prisma.match.updateMany({
      where: { id: battle.matchId, state: current.state },
      data: {
        state: 'COMPLETED',
        winnerId,
        turns,
        resultJson: {
          winner: result.winner,
          winnerId,
          isDraw: result.isDraw,
          reason: result.reason,
          turns,
          formatId,
          log: result.log,
          finishedAt: this.now().toISOString(),
        } as unknown as Prisma.InputJsonValue,
      },
    });

    if (updated.count === 0) return;

    // O torneio só reage ao resultado final confirmado pelo simulador
    // (RF-25): a classificação é atualizada depois do compare-and-swap.
    if (this.onMatchCompleted) {
      try {
        await this.onMatchCompleted(battle.matchId);
      } catch {
        // Falha do torneio não desfaz o resultado da batalha.
      }
    }

    await this.emitter.public(battle.roomId, battle.matchId, 'ended', {
      matchId: battle.matchId,
      winnerId,
      isDraw: result.isDraw,
      reason: result.reason,
      turns,
    });
    await this.emitMatchState(battle, 'COMPLETED');
  }

  /** Publica a mudança de estado do confronto. */
  private async emitMatchState(battle: ActiveBattle, state: string): Promise<void> {
    await this.emitter.public(battle.roomId, battle.matchId, 'state', { matchId: battle.matchId, state });
  }
}

/** Conta os turnos a partir das linhas públicas do log do simulador. */
function countTurns(log: readonly string[]): number {
  let turns = 0;
  for (const line of log) {
    if (line.includes('|turn|')) turns += 1;
  }
  return turns;
}

/** Reexporta o tipo de erro do domínio para os chamadores da API. */
export type { MatchReadinessError };
