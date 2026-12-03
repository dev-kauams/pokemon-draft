import { createRequire } from 'node:module';

/**
 * Carregamento do pacote `pokemon-showdown`.
 *
 * O pacote instalado é CommonJS (sem `type: module` no package.json) e seu
 * bundle usa reexportação dinâmica, o que impede o Node de detectar exports
 * nomeados em ESM. Carregamos via `createRequire` e tipamos com os tipos
 * declarados pelo próprio pacote (`dist/sim/index.d.ts`).
 *
 * Esta é a única fronteira do projeto que carrega o simulador.
 */

const require = createRequire(import.meta.url);

type ShowdownModule = typeof import('pokemon-showdown');

export type BattleStreamInstance = InstanceType<ShowdownModule['BattleStream']>;

let cached: ShowdownModule | undefined;

export function showdown(): ShowdownModule {
  if (!cached) {
    cached = require('pokemon-showdown') as ShowdownModule;
  }
  return cached;
}

export function showdownVersion(): string {
  try {
    const pkg = require('pokemon-showdown/package.json') as { version?: string };
    return pkg.version ?? 'unknown';
  } catch {
    return 'unknown';
  }
}
