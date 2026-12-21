import type { PokemonCatalogDetail } from '@pokemon-draft/shared';
import { getPokemonDetail } from './api.js';

/**
 * Cache compartilhado do catálogo (mesma origem do cache de sprite).
 * Uma única requisição por `pokemonId` para toda a sessão do navegador:
 * o sprite usa `num` e os tipos/indicadores usam o restante do detalhe.
 */
const detailCache = new Map<string, Promise<PokemonCatalogDetail | null>>();

export function getCachedPokemonDetail(
  pokemonId: string,
): Promise<PokemonCatalogDetail | null> {
  const cached = detailCache.get(pokemonId);
  if (cached) return cached;
  const promise = getPokemonDetail(pokemonId);
  detailCache.set(pokemonId, promise);
  return promise;
}
