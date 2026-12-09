import { useEffect, useRef, useState } from 'react';
import { CLIENT_EVENTS, SERVER_EVENTS } from '@pokemon-draft/shared';
import type { EmitWithAck } from '../socket.js';
import type { Socket } from 'socket.io-client';
import {
  optionsFromRequest,
  speciesLabel,
  type ChoiceRequest,
} from '../battleOptions.js';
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

interface EndedPayload {
  winnerId: string | null;
  isDraw: boolean;
  reason?: string | null;
  turns?: number;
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
  const [previewOrder, setPreviewOrder] = useState<number[]>([]);
  const counter = useRef(0);
  const logRef = useRef<HTMLDivElement | null>(null);
  const iPlay = myMemberId === p1Id || myMemberId === p2Id;

  useEffect(() => {
    const onPublic = (payload: {
      matchId: string;
      type: string;
      payload?: { line?: string; memberId?: string };
    }) => {
      if (payload.matchId !== matchId) return;
      if (payload.type === 'decision-timeout') {
        const who = payload.payload?.memberId ? nameOf(payload.payload.memberId) : 'um jogador';
        setLines((current) => [
          ...current.slice(-299),
          `Decisão automática aplicada para ${who} (tempo esgotado).`,
        ]);
        return;
      }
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
  }, [socket, matchId, onEnded, nameOf]);

  useEffect(() => {
    const el = logRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [lines]);

  useEffect(() => {
    if (request?.teamPreview) {
      const count = request.side?.pokemon?.length ?? 0;
      setPreviewOrder(Array.from({ length: count }, (_entry, index) => index));
    }
  }, [request]);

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

  function moveInPreview(index: number, delta: number): void {
    setPreviewOrder((current) => {
      const next = [...current];
      const target = index + delta;
      if (target < 0 || target >= next.length) return current;
      const tmp = next[index]!;
      next[index] = next[target]!;
      next[target] = tmp;
      return next;
    });
  }

  const options = request ? optionsFromRequest(request) : [];
  const previewTeam = request?.teamPreview ? (request.side?.pokemon ?? []) : [];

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
          {request.teamPreview ? (
            <>
              <ol className="battle__preview">
                {previewOrder.map((pokemonIndex, position) => (
                  <li key={pokemonIndex}>
                    <span>{speciesLabel(previewTeam[pokemonIndex], pokemonIndex)}</span>
                    <button
                      type="button"
                      className="btn btn--ghost"
                      disabled={sending || position === 0}
                      onClick={() => moveInPreview(position, -1)}
                    >
                      Subir
                    </button>
                    <button
                      type="button"
                      className="btn btn--ghost"
                      disabled={sending || position === previewOrder.length - 1}
                      onClick={() => moveInPreview(position, 1)}
                    >
                      Descer
                    </button>
                  </li>
                ))}
              </ol>
              <button
                type="button"
                className="btn btn--primary"
                disabled={sending || previewOrder.length === 0}
                onClick={() =>
                  void choose(`team ${previewOrder.map((index) => index + 1).join('')}`)
                }
              >
                Confirmar ordem
              </button>
            </>
          ) : options.length === 0 ? (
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
