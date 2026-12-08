/**
 * Fila de execução serial (adapter-pg + Prisma 7).
 *
 * O `@prisma/adapter-pg` reexecuta a prepared statement sem nome na mesma
 * conexão: duas queries concorrentes no **mesmo** cliente Prisma cruzam
 * parâmetros e resultados (a query recebe a linha de outra tabela). O sintoma
 * típico é `Missing data field (Value): '<campo>'; data: {<linha de outra
 * tabela>}`.
 *
 * A correção é estrutural: um cliente Prisma por ator e, dentro do ator, uma
 * fila que garante que apenas uma query por vez está em voo.
 */

export interface SerialQueue {
  /** Enfileira a operação; a próxima só começa depois que a anterior termina. */
  run<T>(operation: () => Promise<T>): Promise<T>;
}

export function createSerialQueue(): SerialQueue {
  let chain: Promise<unknown> = Promise.resolve();

  return {
    run<T>(operation: () => Promise<T>): Promise<T> {
      // `then(operation, operation)`: uma falha anterior não trava a fila.
      const result = chain.then(operation, operation);
      chain = result.then(
        () => undefined,
        () => undefined,
      );
      return result;
    },
  };
}

/**
 * Fila por cliente Prisma.
 *
 * O cliente singleton é compartilhado por vários módulos (rotas de sessão,
 * pokemon e salas); a fila precisa ser a mesma para todos, senão dois módulos
 * ainda correm queries simultâneas no mesmo cliente.
 */
const queues = new WeakMap<object, SerialQueue>();

export function serialQueueFor(client: object): SerialQueue {
  const existing = queues.get(client);
  if (existing) return existing;
  const queue = createSerialQueue();
  queues.set(client, queue);
  return queue;
}
