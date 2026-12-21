import { useCallback, useEffect, useRef, useState } from 'react';
import {
  CLIENT_EVENTS,
  SERVER_EVENTS,
  type RoomSnapshot,
} from '@pokemon-draft/shared';
import {
  Gavel,
  ListChecks,
  Plus,
  SignIn,
  SignOut,
  Trophy,
  WifiHigh,
  WifiSlash,
  X,
} from '@phosphor-icons/react';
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

/** Sprites decorativos Gen 3/4 exibidos no showcase da Home (PokeAPI/sprites). */
const HERO_SHOWCASE: ReadonlyArray<{ num: number; name: string }> = [
  { num: 6, name: 'Charizard' },
  { num: 94, name: 'Gengar' },
  { num: 248, name: 'Tyranitar' },
  { num: 376, name: 'Metagross' },
  { num: 445, name: 'Garchomp' },
  { num: 448, name: 'Lucario' },
];

const HERO_SPRITE_BASE = 'https://raw.githubusercontent.com/PokeAPI/sprites/master/sprites/pokemon';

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
  const [busyAction, setBusyAction] = useState<'create' | 'join' | null>(null);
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
    setBusyAction('create');
    try {
      const created = await createRoom();
      enterRoom(created.room.id, '');
      setMyMemberId('');
    } catch (caught) {
      onError(caught instanceof Error ? caught.message : 'Falha ao criar a sala.');
    } finally {
      setBusyAction(null);
    }
  }

  async function handleJoin(event: React.FormEvent): Promise<void> {
    event.preventDefault();
    setBusyAction('join');
    try {
      const joined = await joinRoom(code);
      enterRoom(joined.room.id, joined.memberId);
    } catch (caught) {
      onError(caught instanceof Error ? caught.message : 'Falha ao entrar na sala.');
    } finally {
      setBusyAction(null);
    }
  }

  function leaveRoom(): void {
    roomIdRef.current = null;
    localStorage.removeItem(STORAGE_ROOM);
    localStorage.removeItem(STORAGE_MEMBER);
    window.location.reload();
  }

  const refresh = useCallback(() => {
    const socket = socketRef.current;
    const roomId = roomIdRef.current;
    if (socket && roomId) void joinCurrentRoom(roomId, socket);
  }, [joinCurrentRoom]);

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

  const busy = busyAction !== null;

  return (
    <div className="app">
      <a href="#main-content" className="skip-link">
        Pular para o conteúdo principal
      </a>

      <header className="app__header">
        <div className="app__brand">
          <div className="app__brand-mark" aria-hidden="true">P</div>
          <span className="app__title" translate="no">
            Pokémon <span>Draft</span>
          </span>
          <span className="app__edition" translate="no">ARENA</span>
        </div>
        <div className="app__status">
          <span className="app__connection" aria-live="polite">
            {connected ? (
              <WifiHigh size={16} weight="fill" aria-hidden="true" />
            ) : (
              <WifiSlash size={16} weight="fill" aria-hidden="true" />
            )}
            <span className={`conn-dot${connected ? ' conn-dot--on' : ''}`} aria-hidden="true" />
            <span>
              {connected
                ? 'Conectado'
                : booted
                  ? 'Desconectado — reconectando…'
                  : 'Conectando…'}
            </span>
          </span>
          {snapshot ? (
            <button type="button" className="btn btn--ghost btn--small" onClick={leaveRoom}>
              <SignOut size={14} weight="bold" aria-hidden="true" />
              Sair da sala
            </button>
          ) : null}
        </div>
      </header>

      <div className="app__content" id="main-content" tabIndex={-1}>
        {!snapshot ? (
          <main className="home">
            <section className="home__hero">
              <div className="home__hero-copy">
                <h1 className="home__hero-title">
                  Pokémon <span>Draft</span> Arena
                </h1>
                <p className="home__hero-subtitle">
                  Crie uma sala privada, dispute seis Pokémon em leilão ao vivo contra amigos e
                  decida o campeão em batalhas Singles 6v6 no Pokémon Showdown.
                </p>

                <div className="home__actions">
                  <button
                    type="button"
                    className="btn btn--primary btn--large"
                    disabled={busy || !booted}
                    onClick={() => void handleCreate()}
                  >
                    <Plus size={18} weight="bold" aria-hidden="true" />
                    {busyAction === 'create' ? 'Criando sala…' : 'Criar sala'}
                  </button>

                  <form className="home__join-form" onSubmit={(event) => void handleJoin(event)}>
                    <label htmlFor="home-room-code" className="visually-hidden">
                      Código de convite da sala
                    </label>
                    <input
                      id="home-room-code"
                      name="roomCode"
                      className="input home__join-input"
                      autoComplete="off"
                      spellCheck={false}
                      value={code}
                      maxLength={16}
                      required
                      placeholder="Ex.: AB12CD…"
                      onChange={(event) => setCode(event.target.value)}
                    />
                    <button
                      type="submit"
                      className="btn btn--secondary btn--large"
                      disabled={busy || !booted}
                    >
                      <SignIn size={18} weight="bold" aria-hidden="true" />
                      {busyAction === 'join' ? 'Entrando…' : 'Entrar'}
                    </button>
                  </form>
                </div>

                {!booted ? (
                  <p className="muted loading home__status-note">Preparando sua sessão de convidado…</p>
                ) : null}
                {roomIdRef.current ? (
                  <p className="muted loading home__status-note">Reconectando à sua sala anterior…</p>
                ) : null}
              </div>

              <div className="home__showcase" aria-hidden="true">
                <div className="home__showcase-grid">
                  {HERO_SHOWCASE.map((mon) => (
                    <div key={mon.num} className="home__showcase-slot">
                      <img
                        src={`${HERO_SPRITE_BASE}/${mon.num}.png`}
                        alt=""
                        width={76}
                        height={76}
                        loading="eager"
                        decoding="async"
                        draggable={false}
                        onError={(event) => {
                          event.currentTarget.style.visibility = 'hidden';
                        }}
                      />
                      <span className="mono">{mon.name}</span>
                    </div>
                  ))}
                </div>
              </div>
            </section>

            <section className="home__steps" aria-labelledby="home-steps-title">
              <h2 id="home-steps-title" className="visually-hidden">Como funciona o draft</h2>
              <article className="home__step">
                <Gavel size={24} weight="duotone" aria-hidden="true" />
                <div>
                  <span className="home__step-number mono">1. Leilão</span>
                  <h3>Dispute cada espécie</h3>
                  <p>Gerencie seu saldo para conquistar seis Pokémon sem ficar sem reserva para fechar a equipe.</p>
                </div>
              </article>
              <article className="home__step">
                <ListChecks size={24} weight="duotone" aria-hidden="true" />
                <div>
                  <span className="home__step-number mono">2. Equipe</span>
                  <h3>Configure seus presets</h3>
                  <p>Escolha conjuntos competitivos ou crie presets manuais validados pelo simulador.</p>
                </div>
              </article>
              <article className="home__step">
                <Trophy size={24} weight="duotone" aria-hidden="true" />
                <div>
                  <span className="home__step-number mono">3. Campeonato</span>
                  <h3>Decida o campeão</h3>
                  <p>Enfrente os amigos em eliminatória ou pontos corridos com integração ao Showdown.</p>
                </div>
              </article>
            </section>
          </main>
        ) : myMemberId === null || myMemberId === '' ? (
          <main className="empty">
            <span className="loading">Entrando na sala…</span>
          </main>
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

      <footer className="app__footer">
        <p>
          Pokémon e seus sprites são propriedade intelectual de seus respectivos titulares
          (Nintendo, Creatures Inc., GAME FREAK Inc. e The Pokémon Company). Os sprites
          exibidos via PokeAPI/sprites não possuem licença comercial.
        </p>
        <span className="mono" translate="no">Pokémon Draft Arena</span>
      </footer>

      {error ? (
        <div className="toast-region" aria-live="polite">
          <div className="toast toast--error" role="alert">
            <span>{error}</span>
            <button
              type="button"
              className="icon-btn"
              onClick={() => setError(null)}
              aria-label="Fechar aviso de erro"
            >
              <X size={14} weight="bold" aria-hidden="true" />
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
