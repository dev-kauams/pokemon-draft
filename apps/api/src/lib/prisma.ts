import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../generated/prisma/client.js';

/**
 * Cliente Prisma único do processo (README §10.2: transações para carteira,
 * lances, aquisição e conclusão de partida).
 *
 * Prisma 7 exige um adapter explícito para conexão direta (README do pacote:
 * `new PrismaClient({ adapter })`). O cliente é criado de forma preguiçosa para
 * que importar este módulo não exija `DATABASE_URL` — a ausência da variável
 * só falha quando alguém realmente tenta falar com o banco.
 */

let client: PrismaClient | null = null;

export interface PrismaOptions {
  connectionString?: string;
  /** Schema Postgres (o padrão do Postgres é `public`). */
  schema?: string;
}

export function getPrisma(options: PrismaOptions = {}): PrismaClient {
  if (client) return client;

  const connectionString = options.connectionString ?? process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error(
      'DATABASE_URL não configurada: o banco de dados é obrigatório para esta operação.',
    );
  }

  const adapterOptions = options.schema ? { schema: options.schema } : undefined;
  client = new PrismaClient({ adapter: new PrismaPg({ connectionString }, adapterOptions) });
  return client;
}

export async function closePrisma(): Promise<void> {
  if (!client) return;
  await client.$disconnect();
  client = null;
}

/**
 * Cria um cliente **independente** do singleton do processo.
 *
 * Usado pelo runtime do leilão: o ticker consulta o banco em intervalos
 * curtos e, com um cliente próprio, não disputa conexão (e prepared
 * statement) com as queries do caminho de requisição.
 */
export function createPrismaClient(options: PrismaOptions = {}): PrismaClient {
  const connectionString = options.connectionString ?? process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error(
      'DATABASE_URL não configurada: o banco de dados é obrigatório para esta operação.',
    );
  }
  const adapterOptions = options.schema ? { schema: options.schema } : undefined;
  return new PrismaClient({ adapter: new PrismaPg({ connectionString }, adapterOptions) });
}

export type { PrismaClient };
