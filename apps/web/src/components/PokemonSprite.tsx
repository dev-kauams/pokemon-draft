import { useEffect, useState } from 'react';
import { getCachedPokemonDetail } from '../pokemonCatalog.js';
import './PokemonSprite.css';

/**
 * Sprite oficial pelo National Dex Number (`num`) do catálogo do Showdown.
 * Fonte: PokeAPI/sprites (sprites de frente dos jogos), sob direitos dos
 * respectivos titulares — disponibilidade pública não é licença comercial.
 * Sem `num`, ou se a imagem falhar, o placeholder não bloqueia o conteúdo.
 */
const SPRITE_BASE = 'https://raw.githubusercontent.com/PokeAPI/sprites/master/sprites/pokemon';

function resolveSpriteUrl(pokemonId: string): Promise<string | null> {
  return getCachedPokemonDetail(pokemonId).then((detail) => {
    const num = detail?.num ?? null;
    return num && num > 0 ? `${SPRITE_BASE}/${num}.png` : null;
  });
}

interface PokemonSpriteProps {
  /** Id do Showdown (ex.: "pikachu"). null/undefined renderiza o placeholder. */
  pokemonId: string | null | undefined;
  /** Nome de exibição usado como texto alternativo da imagem. */
  alt: string;
  /** Tamanho em pixels (largura e altura). */
  size?: number;
  className?: string;
}

export function PokemonSprite({ pokemonId, alt, size = 48, className }: PokemonSpriteProps) {
  const [src, setSrc] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setSrc(null);
    setFailed(false);
    if (!pokemonId) return;
    let cancelled = false;
    void resolveSpriteUrl(pokemonId).then((url) => {
      if (!cancelled) setSrc(url);
    });
    return () => {
      cancelled = true;
    };
  }, [pokemonId]);

  const classes = ['sprite', className].filter(Boolean).join(' ');

  if (!src || failed) {
    return (
      <span
        className={`${classes} sprite--missing`}
        style={{ width: size, height: size }}
        aria-hidden="true"
        title={alt}
      >
        ?
      </span>
    );
  }

  return (
    <img
      className={classes}
      src={src}
      alt={alt}
      width={size}
      height={size}
      style={{ width: size, height: size }}
      draggable={false}
      loading="lazy"
      onError={() => setFailed(true)}
    />
  );
}
