import { useEffect, useRef, useState } from 'react';
import { CLIENT_EVENTS, SERVER_EVENTS } from '@pokemon-draft/shared';
import type { EmitWithAck } from '../socket.js';
import type { Socket } from 'socket.io-client';
import './BattlePanel.css';

interface BattlePanelProps {
  matchId: string;
  p1Id: string;
  p2Id: string;
  myMemberId: string;
  nameOf: (id: string) => string;
  socket: Socket;
  emit: EmitWithAck;
  onError: (message: string) => void;
  onEnded: () => void;
  onClose: () => void;
}

interface ChoiceRequest {
  wait?: boolean;
  teamPreview?: boolean;
  forceSwitch?: unknown;
  active?: Array<{ moves?: Array<{ move?: string; disabled?: boolean }> }>;
  side?: {
    pokemon?: Array<{ ident?: string; details?: string; condition?: string; active?: boolean }>;
  };
}

interface ChoiceOption {
  label: string;
  choice: string;
}

interface EndedPayload {
  winnerId: string | null;
  isDraw: boolean;
  reason?: string | null;
  turns?: number;
}

function speciesLabel(pokemon: NonNullable<ChoiceRequest['side']>['pokemon'] extends Array<infer T> | undefined ? T : never, index: number): string {
  if (!pokemon) return `Pokémon ${index + 1}`;
  const fromIdent = pokemon.ident?.split(': ')[1];
  if (fromIdent) return fromIdent;
  const fromDetails = pokemon.details?.split(',')[0];
  return fromDetails ?? `Pokémon ${index + 1}`;
}

/** Opções apresentadas ao jogador, todas derivadas da solicitação do simulador. */
function optionsFromRequest(request: ChoiceRequest): ChoiceOption[] {
  if (request.wait === true) return [{ label: 'Passar a vez', choice: 'pass' }];

  const team = request.side?.pokemon ?? [];
  const benchAlive = team
    .map((pokemon, index) => ({ pokemon, index }))
    .filter(
      ({ pokemon }) =>
        !pokemon.active &&
        !(typeof pokemon.condition === 'string' && pokemon.condition.endsWith('fnt')),
    );

  if (request.teamPreview === true) {
    const order = team.map((_entry, index) => index + 1).join('');
    return [{ label: 'Confirmar ordem atual', choice: `team ${order}` }];
  }

  if (request.forceSwitch !== undefined) {
    return benchAlive.map(({ pokemon, index }) => ({
      label: `Trocar para ${speciesLabel(pokemon, index)}`,
      choice: `switch ${index + 1}`,
    }));
  }

  const moves = request.active?.[0]?.moves ?? [];
  const options: ChoiceOption[] = moves
    .map((move, index) => ({ move, index }))
    .filter(({ move }) => move.disabled !== true)
    .map(({ move, index }) => ({
      label: move.move ?? `Golpe ${index + 1}`,
      choice: `move ${index + 1}`,
    }));
  for (const { pokemon, index } of benchAlive) {
    options.push({
      label: `Trocar para ${speciesLabel(pokemon, index)}`,
      choice: `switch ${index + 1}`,
    });
  }
  return options;
}

export function BattlePanel({
  matchId,
  p1Id,
  p2Id,
  myMemberId,
  nameOf,
  socket,
  emit,
  onError,
  onEnded,
  onClose,
}: BattlePanelProps) {
  const [lines, setLines] = useState<string[]>([]);
  const [request, setRequest] = useState<ChoiceRequest | null>(null);
  const [ended, setEnded] = useState<EndedPayload | null>(null);
  const [sending, setSending] = useState(false);
  const counter = useRef(0);
  const logRef = useRef<HTMLDivElement | null>(null);
  const iPlay = myMemberId === p1Id || myMemberId === p2Id;

  useEffect(() => {
    const onPublic = (payload: { matchId: string; payload?: { line?: string } }) => {
      if (payload.matchId !== matchId) return;
      const line = payload.payload?.line;
      if (typeof line === 'string' && line.length > 0) {
        setLines((current) => [...current.slice(-299), line]);
      }
    };
    const onPrivate = (payload: { matchId: string; type: string; payload: ChoiceRequest }) => {
      if (payload.matchId !== matchId || payload.type !== 'request') return;
      setRequest(payload.payload);
    };
    const onEndedEvent = (payload: { matchId: string } & EndedPayload) => {
      if (payload.matchId !== matchId) return;
      setEnded(payload);
      setRequest(null);
      onEnded();
    };
    socket.on(SERVER_EVENTS.BATTLE_PUBLIC_UPDATE, onPublic);
    socket.on(SERVER_EVENTS.BATTLE_PRIVATE_REQUEST, onPrivate);
    socket.on(SERVER_EVENTS.BATTLE_ENDED, onEndedEvent);
    return () => {
      socket.off(SERVER_EVENTS.BATTLE_PUBLIC_UPDATE, onPublic);
      socket.off(SERVER_EVENTS.BATTLE_PRIVATE_REQUEST, onPrivate);
      socket.off(SERVER_EVENTS.BATTLE_ENDED, onEndedEvent);
    };
  }, [socket, matchId, onEnded]);

  useEffect(() => {
    const el = logRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [lines]);

  async function choose(choice: string): Promise<void> {
    counter.current += 1;
    setSending(true);
    const ack = await emit(CLIENT_EVENTS.BATTLE_CHOOSE, {
      battleId: matchId,
      choice,
      operationId: `${matchId}:${myMemberId}:${counter.current}`,
    });
    setSending(false);
    if (!ack.ok) {
      // Solicitação continua pendente no servidor: mantém os botões para retentar.
      onError(ack.error.message);
      return;
    }
    setRequest(null);
  }

  const options = request ? optionsFromRequest(request) : [];

  return (
    <section className="card battle">
      <div className="battle__header">
        <h2 className="section-title">
          {nameOf(p1Id)} vs {nameOf(p2Id)}
        </h2>
        <button type="button" className="btn btn--ghost" onClick={onClose}>
          Fechar batalha
        </button>
      </div>

      {ended ? (
        <div className="banner banner--success" role="status">
          <strong>
            Fim da batalha: {ended.isDraw ? 'empate' : `${nameOf(ended.winnerId ?? '')} venceu`}
            {typeof ended.turns === 'number' ? ` em ${ended.turns} turnos` : ''}
          </strong>
        </div>
      ) : request && iPlay ? (
        <div className="battle__choices">
          <p className="battle__prompt">Sua vez de decidir:</p>
          {options.length === 0 ? (
            <p className="muted">Nenhuma opção disponível nesta solicitação.</p>
          ) : (
            <div className="row-actions">
              {options.map((option) => (
                <button
                  key={option.choice}
                  type="button"
                  className="btn btn--primary"
                  disabled={sending}
                  onClick={() => void choose(option.choice)}
                >
                  {option.label}
                </button>
              ))}
            </div>
          )}
        </div>
      ) : (
        <p className="muted battle__waiting">
          {iPlay ? 'Aguardando o simulador e o adversário…' : 'Assistindo: somente os dois jogadores decidem.'}
        </p>
      )}

      <div className="battle__log" ref={logRef} aria-label="Log público da batalha">
        {lines.length === 0 ? (
          <p className="muted">O log público aparece aqui assim que a batalha começa.</p>
        ) : (
          lines.map((line, index) => <p key={index}>{line}</p>)
        )}
      </div>
    </section>
  );
}
