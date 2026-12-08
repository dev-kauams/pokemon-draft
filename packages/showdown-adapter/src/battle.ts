import { assertFormatAvailable } from './format.js';
import { showdown, type BattleStreamInstance } from './showdown.js';
import {
  isChoiceAllowed,
  parseProtocolMessage,
  parseRequest,
  parseSideUpdate,
  type ChoiceRequestPayload,
} from './protocol.js';
import { choiceCommand, startCommand } from './stream-commands.js';
import type {
  BattleEvent,
  BattleOptions,
  BattlePlayer,
  BattleResult,
  BattleSide,
  ChoiceOutcome,
} from './types.js';

export interface BattleSessionOptions extends BattleOptions {
  /**
   * Chamado quando o simulador solicita uma decisão.
   * Deve devolver o comando de escolha (ex.: "move 1", "switch 2") para o lado pedido.
   */
  onRequest: (side: BattleSide, request: ChoiceRequestPayload) => string | Promise<string>;
  /** Recebe cada evento normalizado (público ou privado). */
  onEvent?: (event: BattleEvent) => void;
}

/** Resultado do encerramentoreported pelo simulador (`|win|` / `|tie|`). */
interface EndPayload {
  winner?: string;
  turns?: number;
  seed?: string[];
  score?: [number, number];
  p1?: string;
  p2?: string;
}

/**
 * Sessão de batalha sobre o `BattleStream` do Pokémon Showdown.
 *
 * Responsabilidades (README §6.3, RF-26 a RF-31):
 * - iniciar a batalha no formato configurado;
 * - encaminhar apenas decisões validadas ao simulador;
 * - separar mensagens públicas de solicitações privadas;
 * - detectar o encerramento e expor o resultado uma única vez.
 */
export class BattleSession {
  private readonly stream: BattleStreamInstance;
  private readonly options: BattleSessionOptions;
  private readonly log: string[] = [];
  private readonly pendingRequests = new Map<BattleSide, ChoiceRequestPayload>();
  private readonly seenOperations = new Set<string>();
  private result: BattleResult | null = null;
  private started = false;

  constructor(options: BattleSessionOptions) {
    this.options = options;
    // Falha explícita se o formato não existir na versão instalada (README §2.2).
    assertFormatAvailable(options.formatId);
    this.stream = new (showdown().BattleStream)();
  }

  /** Envia uma decisão de um jogador. Rejeita comandos duplicados ou desatualizados. */
  submitChoice(side: BattleSide, choice: string, operationId: string): ChoiceOutcome {
    if (this.seenOperations.has(operationId)) {
      return { accepted: false, code: 'DUPLICATE_OPERATION', message: 'Operação já processada.' };
    }

    const pending = this.pendingRequests.get(side);
    if (!pending) {
      return {
        accepted: false,
        code: 'NO_PENDING_REQUEST',
        message: 'Não há solicitação pendente para este jogador.',
      };
    }

    if (!isChoiceAllowed(pending, choice)) {
      return {
        accepted: false,
        code: 'INVALID_CHOICE',
        message: 'A escolha não corresponde às opções solicitadas pelo simulador.',
      };
    }

    this.seenOperations.add(operationId);
    this.pendingRequests.delete(side);
    this.writeCommand(side, choice);

    return { accepted: true };
  }

  /**
   * Inicia a batalha e consome o stream até o encerramento.
   * Resolve com o resultado final (vencedor ou empate).
   */
  async run(): Promise<BattleResult> {
    if (this.started) {
      throw new Error('A sessão de batalha já foi iniciada.');
    }
    this.started = true;

    const [p1, p2] = this.options.players;
    if (!p1 || !p2) throw new Error('A batalha exige exatamente dois jogadores.');

    this.write(
      startCommand({
        formatid: this.options.formatId,
        p1: { name: p1.name, team: p1.team },
        p2: { name: p2.name, team: p2.team },
        ...(this.options.seed ? { seed: this.options.seed } : {}),
      }),
    );

    for await (const chunk of this.stream) {
      const text = String(chunk);
      this.log.push(text);
      await this.handleMessage(text);
      if (this.result) break;
    }

    if (!this.result) {
      this.result = { winner: null, isDraw: false, reason: 'STREAM_ENDED', log: [...this.log] };
    }

    return this.result;
  }

  /** Encerramento explícito da sessão. */
  async close(): Promise<void> {
    try {
      this.stream.destroy();
    } catch {
      // O stream pode já estar encerrado.
    }
  }

  private writeCommand(side: BattleSide, choice: string): void {
    this.write(choiceCommand(side, choice));
  }

  private write(line: string): void {
    this.stream.write(`${line}\n`);
  }

  private async handleMessage(text: string): Promise<void> {
    const message = parseProtocolMessage(text);
    if (!message) return;

    if (message.type === 'update') {
      this.handleUpdate(message.data);
      return;
    }

    if (message.type === 'sideupdate') {
      await this.handleSideUpdate(message.data);
      return;
    }

    if (message.type === 'end') {
      this.handleEnd(message.data);
      return;
    }
  }

  /** Linhas públicas do log da batalha. */
  private handleUpdate(data: string): void {
    for (const line of data.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed) continue;

      // Linhas com `|split|` são por canal; a versão pública é a segunda parte.
      if (trimmed.startsWith('|split|')) {
        const parts = trimmed.split('\n');
        const shared = parts[parts.length - 1];
        if (shared && shared.trim()) {
          this.emitPublic('update', shared.trim());
        }
        continue;
      }

      this.emitPublic('update', trimmed);

      if (trimmed.startsWith('|win|')) {
        const winnerName = trimmed.slice('|win|'.length).trim();
        this.result = {
          winner: this.resolveWinner(winnerName),
          isDraw: false,
          reason: winnerName,
          log: [...this.log],
        };
      } else if (trimmed === '|tie') {
        this.result = { winner: null, isDraw: true, reason: 'tie', log: [...this.log] };
      }
    }
  }

  /** Dados privados de um lado: solicitações de decisão e erros. */
  private async handleSideUpdate(data: string): Promise<void> {
    const update = parseSideUpdate(data);
    if (!update) return;

    if (update.event === 'request') {
      const request = parseRequest(update.payload);
      if (!request) return;

      // Um lado em espera (`wait`) não tem nada a decidir: o simulador não
      // espera resposta e rejeita qualquer comando ("It's not your turn").
      if (request.wait === true) {
        this.emit({ kind: 'private', side: update.side, type: 'request', payload: request });
        return;
      }

      this.pendingRequests.set(update.side, request);
      const choice = await this.options.onRequest(update.side, request);
      this.pendingRequests.delete(update.side);
      this.writeCommand(update.side, choice);

      this.emit({ kind: 'private', side: update.side, type: 'request', payload: request });
      return;
    }

    this.emit({
      kind: 'private',
      side: update.side,
      type: update.event,
      payload: { message: update.payload },
    });
  }

  /** Encerramento da batalha com o payload final do simulador. */
  private handleEnd(data: string): void {
    let payload: EndPayload = {};
    try {
      payload = JSON.parse(data) as EndPayload;
    } catch {
      payload = {};
    }

    const winner = this.resolveWinner(payload.winner ?? '');
    this.result = {
      winner,
      isDraw: !winner,
      reason: winner ? payload.winner ?? null : 'tie',
      log: [...this.log],
    };
  }

  /**
   * O simulador informa o vencedor pelo nome do jogador, não pelo lado.
   * A conversão para `p1`/`p2` usa os nomes registrados na sessão.
   */
  private resolveWinner(winnerName: string): BattleSide | null {
    if (!winnerName) return null;

    const [p1, p2] = this.options.players;
    if (p1 && winnerName === p1.name) return 'p1';
    if (p2 && winnerName === p2.name) return 'p2';
    return null;
  }

  private emitPublic(type: string, line: string): void {
    this.emit({ kind: 'public', type, payload: { line } });
  }

  private emit(event: BattleEvent): void {
    this.options.onEvent?.(event);
  }
}
