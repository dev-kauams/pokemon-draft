import type { PokemonCatalogDetail, PokemonSet, PresetView, RosterView } from '@pokemon-draft/shared';

/**
 * Base da API: vazia em dev (proxy do Vite) e na mesma origem em produção;
 * `VITE_API_URL` quando o frontend é hospedado separado (ex.: Vercel).
 */
export const API_BASE = (import.meta.env.VITE_API_URL as string | undefined) ?? '';

/**
 * Cliente HTTP da API (README §11.3: serviços separados da renderização).
 * Envelope único da API: `{ ok, data }` / `{ ok: false, error }`.
 */

interface ApiEnvelope<T> {
  ok: boolean;
  data?: T;
  error?: { code?: string; message?: string };
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${API_BASE}${path}`, {
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    ...init,
  });
  const body = (await response.json().catch(() => null)) as ApiEnvelope<T> | null;
  if (!response.ok || !body || body.ok === false) {
    throw new Error(body?.error?.message ?? `Falha na requisição (HTTP ${response.status}).`);
  }
  return body.data as T;
}

/** Sessão de convidado: reutiliza o cookie existente ou cria uma nova. */
export async function ensureSession(): Promise<void> {
  const current = await request<{ authenticated: boolean }>('/api/session');
  if (!current.authenticated) {
    await request('/api/session', { method: 'POST', body: JSON.stringify({}) });
  }
}

export interface CreatedRoom {
  room: { id: string; code: string };
}

export async function createRoom(): Promise<CreatedRoom> {
  return request<CreatedRoom>('/api/rooms', { method: 'POST', body: JSON.stringify({}) });
}

export interface JoinedRoom {
  room: { id: string; code: string };
  memberId: string;
  balance: number;
}

export async function joinRoom(code: string): Promise<JoinedRoom> {
  return request<JoinedRoom>('/api/rooms/join', {
    method: 'POST',
    body: JSON.stringify({ code: code.trim().toUpperCase() }),
  });
}

export async function getRoster(roomId: string): Promise<RosterView> {
  return request<RosterView>(`/api/rooms/${roomId}/roster`);
}

/** Preset manual alternativo (RF-18), validado pelo simulador no backend. */
export async function createManualPreset(
  pokemonId: string,
  set: PokemonSet,
  name?: string,
): Promise<PresetView> {
  return request<PresetView>(`/api/pokemon/${pokemonId}/presets`, {
    method: 'POST',
    body: JSON.stringify({ ...(name ? { name } : {}), set }),
  });
}

/**
 * Detalhe do catálogo por `pokemonId` (Showdown). Usado para obter o
 * National Dex Number (`num`) e montar a URL do sprite oficial.
 * Retorna null quando a espécie não está no catálogo (404) — o sprite é
 * apenas apresentação; a ausência não bloqueia o fluxo.
 */
export async function getPokemonDetail(pokemonId: string): Promise<PokemonCatalogDetail | null> {
  try {
    return await request<PokemonCatalogDetail>(`/api/pokemon/${pokemonId}`);
  } catch {
    return null;
  }
}

export interface StartedMatch {
  matchId: string;
  state: string;
  winnerId: string | null;
}

/** Inicia (ou reaproveita) o confronto entre dois participantes da sala. */
export async function startMatch(
  roomId: string,
  p1MemberId: string,
  p2MemberId: string,
): Promise<StartedMatch> {
  return request<StartedMatch>(`/api/rooms/${roomId}/matches`, {
    method: 'POST',
    body: JSON.stringify({ p1MemberId, p2MemberId }),
  });
}
