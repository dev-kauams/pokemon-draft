import { useEffect, useState } from 'react';
import { getPokemonDetail } from '../api.js';
import './PokemonSprite.css';

/**
 * Sprite oficial do Pokémon a partir do National Dex Number (`num`) do
 * catálogo. Fonte: repositório PokeAPI/sprites (sprites de frente dos jogos).
 * O `num` vem do catálogo (Dex do Showdown) — nenhuma tabela manual no frontend.
 *
 * A imagem é renderizada com `image-rendering: pixelated` (CSS), mantém a
 * aparência pixel do GBA. Se não houver `num` ou a imagem falhar, renderiza
 * um placeholder com "?" (nunca bloqueia o conteúdo textual).
 */
const SPRITE_BASE = 'https://raw.githubusercontent.com/PokeAPI/sprites/master/sprites/pokemon';

const spriteUrlCache = new Map<string, Promise<string | null>>();

function resolveSpriteUrl(pokemonId: string): Promise<string | null> {
  const cached = spriteUrlCache.get(pokemonId);
  if (cached) return cached;
  const promise = (async (): Promise<string | null> => {
    const detail = await getPokemonDetail(pokemonId);
    const num = detail?.num ?? null;
    if (!num || num <= 0) return null;
    return `${SPRITE_BASE}/${num}.png`;
  })();
  spriteUrlCache.set(pokemonId, promise);
  return promise;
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
      onError={() => setFailed(true)}
    />
  );
}
