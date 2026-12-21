import { useEffect, useState } from 'react';
import { getCachedPokemonDetail } from '../pokemonCatalog.js';

/** Tipos oficiais da espécie via catálogo do Showdown (sem tabela manual no front). */
export function PokemonTypes({ pokemonId }: { pokemonId: string | null | undefined }) {
  const [types, setTypes] = useState<string[]>([]);

  useEffect(() => {
    setTypes([]);
    if (!pokemonId) return;
    let cancelled = false;
    void getCachedPokemonDetail(pokemonId).then((detail) => {
      if (!cancelled) setTypes(detail?.types ?? []);
    });
    return () => {
      cancelled = true;
    };
  }, [pokemonId]);

  if (types.length === 0) return null;

  return (
    <>
      {types.map((type) => (
        <span
          key={type}
          className="type-badge"
          style={{ '--type-color': `var(--type-${type.toLowerCase()})` } as React.CSSProperties}
        >
          {type}
        </span>
      ))}
    </>
  );
}
