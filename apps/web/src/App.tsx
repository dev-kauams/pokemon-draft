import { useCallback, useEffect, useRef, useState } from 'react';
import {
  CLIENT_EVENTS,
  SERVER_EVENTS,
  type RoomSnapshot,
} from '@pokemon-draft/shared';
import type { Socket } from 'socket.io-client';
import { createRoom, ensureSession, joinRoom } from './api.js';
import { connectRoomSocket, emitWithAck, type EmitWithAck } from './socket.js';
import { Auction } from './components/Auction.js';
import { Lobby } from './components/Lobby.js';
import { TeamBuilder } from './components/TeamBuilder.js';
import { Tournament, TournamentPrep } from './components/Tournament.js';
import './styles/tokens.css';
import './styles/base.css';
import './App.css';

const STORAGE_ROOM = 'pd_roomId';
const STORAGE_MEMBER = 'pd_memberId';

export default function App() {
  const socketRef = useRef<Socket | null>(null);
  const roomIdRef = useRef<string | null>(localStorage.getItem(STORAGE_ROOM));
  const [snapshot, setSnapshot] = useState<RoomSnapshot | null>(null);
  const [myMemberId, setMyMemberId] = useState<string | null>(
    localStorage.getItem(STORAGE_MEMBER),
  );
  const [connected, setConnected] = useState(false);
  const [connectedMap, setConnectedMap] = useState<Record<string, boolean>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [code, setCode] = useState('');
  const [booted, setBooted] = useState(false);

  const onError = useCallback((message: string) => setError(message), []);

  const emit: EmitWithAck = useCallback(<T,>(event: string, payload: unknown) => {
    const socket = socketRef.current;
    if (!socket) return Promise.reject(new Error('Socket não conectado.'));
    return emitWithAck<T>(socket, event, payload);
  }, []);

  const joinCurrentRoom = useCallback(async (roomId: string, socket: Socket) => {
    const ack = await emitWithAck<RoomSnapshot>(socket, CLIENT_EVENTS.ROOM_JOIN, { roomId });
    if (!ack.ok) {
      onError(ack.error.message);
      return;
    }
    setSnapshot(ack.data);
    // Reconexão: o membro salvo pode ser meu; sem ele, o anfitrião é o primeiro.
    const saved = localStorage.getItem(STORAGE_MEMBER);
    const mine =
      (saved && ack.data.members.some((member) => member.id === saved) ? saved : null) ??
      ack.data.members.find((member) => member.isHost)?.id ??
      saved;
    if (mine) {
      localStorage.setItem(STORAGE_MEMBER, mine);
      setMyMemberId(mine);
    }
  }, [onError]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        await ensureSession();
      } catch (caught) {
        if (!cancelled) {
          onError(caught instanceof Error ? caught.message : 'Falha ao iniciar a sessão.');
          setBooted(true);
          return;
        }
      }
      if (cancelled) return;

      const socket = connectRoomSocket();
      socketRef.current = socket;

      socket.on('connect', () => {
        setConnected(true);
        setConnectedMap((current) => {
          const mine = localStorage.getItem(STORAGE_MEMBER);
          return mine ? { ...current, [mine]: true } : current;
        });
        const roomId = roomIdRef.current;
        if (roomId) void joinCurrentRoom(roomId, socket);
      });
      socket.on('disconnect', () => setConnected(false));
      socket.on(SERVER_EVENTS.ROOM_SNAPSHOT, (next: RoomSnapshot) => setSnapshot(next));
      socket.on(
        SERVER_EVENTS.ROOM_MEMBER_UPDATED,
        (payload: { memberId: string; isConnected?: boolean }) => {
          if (typeof payload.isConnected === 'boolean') {
            setConnectedMap((current) => ({ ...current, [payload.memberId]: payload.isConnected! }));
          }
        },
      );
      // Configure/start do torneio e o fim da batalha não emitem snapshot:
      // recarrega via `room:join` (idempotente) para a sala inteira convergir.
      const refresh = () => {
        const roomId = roomIdRef.current;
        if (roomId) void joinCurrentRoom(roomId, socket);
      };
      socket.on(SERVER_EVENTS.TOURNAMENT_UPDATED, refresh);
      socket.on(SERVER_EVENTS.BATTLE_ENDED, refresh);
      socket.on(SERVER_EVENTS.SYSTEM_ERROR, (payload: { code?: string; message?: string }) => {
        if (payload.code === 'REMOVED_FROM_ROOM') {
          localStorage.removeItem(STORAGE_ROOM);
          localStorage.removeItem(STORAGE_MEMBER);
          roomIdRef.current = null;
          window.location.reload();
          return;
        }
        if (payload.message) onError(payload.message);
      });

      if (!cancelled) setBooted(true);
    })();
    return () => {
      cancelled = true;
      socketRef.current?.disconnect();
      socketRef.current = null;
    };
  }, [joinCurrentRoom, onError]);

  function enterRoom(roomId: string, memberId: string): void {
    roomIdRef.current = roomId;
    localStorage.setItem(STORAGE_ROOM, roomId);
    localStorage.setItem(STORAGE_MEMBER, memberId);
    setMyMemberId(memberId);
    const socket = socketRef.current;
    if (socket?.connected) void joinCurrentRoom(roomId, socket);
  }

  async function handleCreate(): Promise<void> {
    setBusy(true);
    try {
      const created = await createRoom();
      enterRoom(created.room.id, '');
      // O membro criador é o anfitrião (primeiro da sala); o snapshot confirma.
      setMyMemberId('');
    } catch (caught) {
      onError(caught instanceof Error ? caught.message : 'Falha ao criar a sala.');
    } finally {
      setBusy(false);
    }
  }

  async function handleJoin(event: React.FormEvent): Promise<void> {
    event.preventDefault();
    setBusy(true);
    try {
      const joined = await joinRoom(code);
      enterRoom(joined.room.id, joined.memberId);
    } catch (caught) {
      onError(caught instanceof Error ? caught.message : 'Falha ao entrar na sala.');
    } finally {
      setBusy(false);
    }
  }

  function leaveRoom(): void {
    roomIdRef.current = null;
    localStorage.removeItem(STORAGE_ROOM);
    localStorage.removeItem(STORAGE_MEMBER);
    // Recarrega para reconstruir o socket sem handlers da sala anterior.
    window.location.reload();
  }

  const refresh = useCallback(() => {
    const socket = socketRef.current;
    const roomId = roomIdRef.current;
    if (socket && roomId) void joinCurrentRoom(roomId, socket);
  }, [joinCurrentRoom]);

  // Removido pelo anfitrião (ou sala recriada): meu membro some do snapshot.
  useEffect(() => {
    if (!snapshot || !myMemberId) return;
    if (snapshot.state === 'CANCELLED') return;
    if (!snapshot.members.some((member) => member.id === myMemberId)) {
      localStorage.removeItem(STORAGE_ROOM);
      localStorage.removeItem(STORAGE_MEMBER);
      roomIdRef.current = null;
      setSnapshot(null);
      setMyMemberId(null);
      onError('Você não participa mais desta sala.');
    }
  }, [snapshot, myMemberId, onError]);

  return (
    <div className="app">
      <header className="app__header">
        <h1 className="app__title">
          Pokémon <span>Draft</span>
        </h1>
        <div className="app__status">
          <span className={`conn-dot${connected ? ' conn-dot--on' : ''}`} aria-hidden="true" />
          <span>{connected ? 'Conectado' : booted ? 'Desconectado — tentando reconectar…' : 'Conectando…'}</span>
          {snapshot ? (
            <button type="button" className="btn btn--ghost" onClick={leaveRoom}>
              Sair da sala
            </button>
          ) : null}
        </div>
      </header>

      {error ? (
        <div className="banner banner--error" role="alert">
          <span>{error}</span>
          <button type="button" className="btn btn--ghost" onClick={() => setError(null)}>
            Fechar
          </button>
        </div>
      ) : null}

      {!snapshot ? (
        <main className="home">
          <p className="home__intro">
            Monte seu time de Pokémon em um leilão contra amigos: adquira seis espécies,
            confirme os conjuntos e decida o campeão no campeonato.
          </p>
          <div className="home__cards">
            <section className="card home__card">
              <h2>Nova sala</h2>
              <p className="muted">Você entra como anfitrião e recebe o código de convite.</p>
              <button
                type="button"
                className="btn btn--primary"
                disabled={busy || !booted}
                onClick={() => void handleCreate()}
              >
                Criar sala
              </button>
            </section>
            <section className="card home__card">
              <h2>Entrar em sala</h2>
              <form className="home__join" onSubmit={(event) => void handleJoin(event)}>
                <label>
                  Código de convite
                  <input
                    className="input"
                    value={code}
                    maxLength={16}
                    required
                    placeholder="Ex.: AB3K9Q"
                    onChange={(event) => setCode(event.target.value)}
                  />
                </label>
                <button type="submit" className="btn btn--primary" disabled={busy || !booted}>
                  Entrar
                </button>
              </form>
            </section>
          </div>
          {!booted ? <p className="muted">Preparando sua sessão de convidado…</p> : null}
          {roomIdRef.current ? (
            <p className="muted">Reconectando à sua sala anterior…</p>
          ) : null}
        </main>
      ) : myMemberId === null || myMemberId === '' ? (
        <main className="empty">Entrando na sala…</main>
      ) : (
        <main>
          {snapshot.state === 'LOBBY' ? (
            <Lobby
              snapshot={snapshot}
              myMemberId={myMemberId}
              connected={connectedMap}
              emit={emit}
              onError={onError}
            />
          ) : null}
          {snapshot.state === 'AUCTION' || snapshot.state === 'PAUSED' ? (
            <Auction snapshot={snapshot} myMemberId={myMemberId} emit={emit} onError={onError} />
          ) : null}
          {snapshot.state === 'TEAM_BUILD' ? (
            <>
              <TeamBuilder
                snapshot={snapshot}
                myMemberId={myMemberId}
                emit={emit}
                onError={onError}
              />
              <TournamentPrep snapshot={snapshot} myMemberId={myMemberId} emit={emit} onError={onError} />
            </>
          ) : null}
          {snapshot.state === 'TOURNAMENT' || snapshot.state === 'COMPLETED' ? (
            socketRef.current ? (
              <Tournament
                snapshot={snapshot}
                myMemberId={myMemberId}
                socket={socketRef.current}
                emit={emit}
                onError={onError}
                onRefresh={refresh}
              />
            ) : null
          ) : null}
          {snapshot.state === 'CANCELLED' ? (
            <div className="empty">Esta sala foi cancelada.</div>
          ) : null}
        </main>
      )}
    </div>
  );
}
