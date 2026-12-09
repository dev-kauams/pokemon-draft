import type { AckResult } from '@pokemon-draft/shared';
import { io, type Socket } from 'socket.io-client';
import { API_BASE } from './api.js';

/**
 * Socket da sala (namespace `/room`, cookie de sessão same-origin via proxy
 * do Vite em dev). O ack segue o envelope padrão `AckResult`.
 */

export type EmitWithAck = <T>(event: string, payload: unknown) => Promise<AckResult<T>>;

export function connectRoomSocket(): Socket {
  const url = API_BASE ? `${API_BASE}/room` : '/room';
  return io(url, { withCredentials: true, transports: ['websocket', 'polling'] });
}

export function emitWithAck<T>(
  socket: Socket,
  event: string,
  payload: unknown,
): Promise<AckResult<T>> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Tempo esgotado em ${event}.`)), 15_000);
    socket.emit(event, payload, (result: AckResult<T>) => {
      clearTimeout(timer);
      resolve(result);
    });
  });
}
