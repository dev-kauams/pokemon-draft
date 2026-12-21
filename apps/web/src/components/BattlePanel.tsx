import { useEffect, useRef, useState } from 'react';
import { CLIENT_EVENTS, SERVER_EVENTS } from '@pokemon-draft/shared';
import {
  ArrowsLeftRight,
  CaretDown,
  CaretUp,
  Eye,
  Sword,
  Trophy,
  X,
} from '@phosphor-icons/react';
import type { EmitWithAck } from '../socket.js';
import type { Socket } from 'socket.io-client';
import {
  conditionOf,
  optionsFromRequest,
  speciesId,
  speciesLabel,
  statusOf,
  type BattleStatusCode,
  type ChoiceRequest,
  type SidePokemon,
} from '../battleOptions.js';
import { PokemonSprite } from './PokemonSprite.js';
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

const STATUS_LABEL: Record<Exclude<BattleStatusCode, null>, string> = {
  par: 'PAR',
  brn: 'BRN',
  psn: 'PSN',
  tox: 'TOX',
  slp: 'SLP',
  frz: 'FRZ',
};

const STATUS_CLASS: Record<Exclude<BattleStatusCode, null>, string> = {
  par: 'badge--warning',
  brn: 'badge--danger',
  psn: 'badge--info',
  tox: 'badge--danger',
  slp: 'badge',
  frz: 'badge--info',
};

function hpToneClass(hpPercent: number | null): string {
  if (hpPercent === null) return '';
  if (hpPercent <= 25) return ' battle__hp-bar--low';
  if (hpPercent <= 50) return ' battle__hp-bar--mid';
  return '';
}

function BattleSide({
  playerName,
  isMe,
  team,
  opponent,
}: {
  playerName: string;
  isMe: boolean;
  /** Time estruturado disponível apenas no request privado do próprio jogador. */
  team: SidePokemon[];
  opponent: boolean;
}) {
  const active = team.find((pokemon) => pokemon.active) ?? null;
  const activeCondition = active ? conditionOf(active) : null;
  const activeStatus = active ? statusOf(active) : null;
  const aliveCount = team.filter((pokemon) => !conditionOf(pokemon).fainted).length;

  return (
    <div className={`battle__side${opponent ? ' battle__side--opponent' : ' battle__side--player'}`}>
      <div className="battle__hud">
        <div className="battle__side-heading">
          <span className="avatar battle__avatar" aria-hidden="true">
            {playerName.trim()[0]?.toUpperCase() ?? '?'}
          </span>
          <div className="battle__trainer-meta">
            <strong>{playerName}</strong>
            <div className="battle__trainer-tags">
              {isMe ? <span className="badge badge--accent">Você</span> : null}
              {team.length > 0 ? (
                <span className="battle__alive mono">{aliveCount}/{team.length} vivos</span>
              ) : null}
            </div>
          </div>
        </div>

        {active ? (
          <div className="battle__active-card">
            <div className="battle__active-title">
              <strong>{speciesLabel(active, 0)}</strong>
              {activeStatus ? (
                <span className={`badge mono ${STATUS_CLASS[activeStatus]}`}>
                  {STATUS_LABEL[activeStatus]}
                </span>
              ) : null}
            </div>
            <div className="battle__hp-label">
              <span>HP</span>
              <span className="mono">{activeCondition?.label}</span>
            </div>
            <div
              className="battle__hp-track"
              role="progressbar"
              aria-label={`HP de ${speciesLabel(active, 0)}`}
              aria-valuenow={activeCondition?.hpPercent ?? undefined}
              aria-valuemin={0}
              aria-valuemax={100}
            >
              <span
                className={`battle__hp-bar${hpToneClass(activeCondition?.hpPercent ?? null)}`}
                style={{ width: `${activeCondition?.hpPercent ?? 0}%` }}
              />
            </div>
          </div>
        ) : (
          <div className="battle__side-empty">
            {opponent
              ? 'O request privado não expõe o time adversário. Os eventos públicos ficam no histórico.'
              : 'Aguardando os dados estruturados do simulador.'}
          </div>
        )}
      </div>

      <div className="battle__field-slot">
        {active ? (
          <div className="battle__sprite-stage">
            <PokemonSprite
              pokemonId={speciesId(active)}
              alt={speciesLabel(active, 0)}
              size={116}
              className="battle__active-sprite"
            />
            <span className="battle__platform" aria-hidden="true" />
          </div>
        ) : null}
      </div>

      {team.length > 0 ? (
        <ol className="battle__team" aria-label={`Equipe de ${playerName}`}>
          {team.map((pokemon, index) => {
            const condition = conditionOf(pokemon);
            const status = statusOf(pokemon);
            return (
              <li
                key={pokemon.ident ?? index}
                className={`${pokemon.active ? 'is-active' : ''}${condition.fainted ? ' is-fainted' : ''}`}
                title={`${speciesLabel(pokemon, index)} — ${condition.label}`}
              >
                <PokemonSprite
                  pokemonId={speciesId(pokemon)}
                  alt={speciesLabel(pokemon, index)}
                  size={34}
                />
                {status ? (
                  <span className="battle__mini-status mono">{STATUS_LABEL[status]}</span>
                ) : null}
                <span className="visually-hidden">{condition.label}</span>
              </li>
            );
          })}
        </ol>
      ) : null}
    </div>
  );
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
  const moveOptions = options.filter((opt) => opt.choice.startsWith('move '));
  const switchOptions = options.filter((opt) => opt.choice.startsWith('switch '));
  const otherOptions = options.filter(
    (opt) => !opt.choice.startsWith('move ') && !opt.choice.startsWith('switch '),
  );
  const previewTeam = request?.teamPreview ? (request.side?.pokemon ?? []) : [];
  const ownTeam = iPlay ? (request?.side?.pokemon ?? []) : [];
  const opponentId = myMemberId === p1Id ? p2Id : p1Id;
  const opponentName = iPlay ? nameOf(opponentId) : nameOf(p2Id);
  const bottomName = iPlay ? nameOf(myMemberId) : nameOf(p1Id);

  return (
    <section className="card battle" aria-label={`Batalha entre ${nameOf(p1Id)} e ${nameOf(p2Id)}`}>
      <div className="battle__header">
        <div className="battle__title-row">
          <h2 className="section-title">
            {nameOf(p1Id)} <span className="battle__vs-inline">vs</span> {nameOf(p2Id)}
          </h2>
          {!iPlay ? (
            <span className="badge badge--info">
              <Eye size={12} weight="bold" aria-hidden="true" />
              Espectador
            </span>
          ) : null}
        </div>
        <button type="button" className="btn btn--ghost btn--small" onClick={onClose}>
          <X size={14} weight="bold" aria-hidden="true" />
          Fechar batalha
        </button>
      </div>

      {ended ? (
        <div className="banner banner--success" role="status">
          <strong>
            <Trophy size={16} weight="fill" aria-hidden="true" />{' '}
            Fim da batalha: {ended.isDraw ? 'empate' : `${nameOf(ended.winnerId ?? '')} venceu`}
            {typeof ended.turns === 'number' ? ` em ${ended.turns} turnos` : ''}
          </strong>
        </div>
      ) : null}

      <div className="battle__arena">
        <BattleSide playerName={opponentName} isMe={false} team={[]} opponent />
        <div className="battle__divider" aria-hidden="true">
          <span className="battle__versus">VS</span>
        </div>
        <BattleSide playerName={bottomName} isMe={iPlay} team={ownTeam} opponent={false} />
      </div>

      {!ended && request && iPlay ? (
        <div className="battle__choices" aria-live="polite">
          <p className="battle__prompt">
            {request.teamPreview ? 'Ordene seu time (o 1º entra em campo)' : 'Sua vez de decidir'}
          </p>
          {request.teamPreview ? (
            <>
              <ol className="battle__preview">
                {previewOrder.map((pokemonIndex, position) => {
                  const mon = previewTeam[pokemonIndex];
                  return (
                    <li key={pokemonIndex}>
                      <span className="battle__preview-position mono">{position + 1}</span>
                      <PokemonSprite
                        pokemonId={mon ? speciesId(mon) : null}
                        alt={speciesLabel(mon, pokemonIndex)}
                        size={36}
                      />
                      <span className="battle__preview-name">{speciesLabel(mon, pokemonIndex)}</span>
                      <div className="battle__preview-actions">
                        <button
                          type="button"
                          className="icon-btn"
                          disabled={sending || position === 0}
                          onClick={() => moveInPreview(position, -1)}
                          aria-label={`Subir ${speciesLabel(mon, pokemonIndex)}`}
                        >
                          <CaretUp size={16} weight="bold" aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          className="icon-btn"
                          disabled={sending || position === previewOrder.length - 1}
                          onClick={() => moveInPreview(position, 1)}
                          aria-label={`Descer ${speciesLabel(mon, pokemonIndex)}`}
                        >
                          <CaretDown size={16} weight="bold" aria-hidden="true" />
                        </button>
                      </div>
                    </li>
                  );
                })}
              </ol>
              <button
                type="button"
                className="btn btn--primary btn--large"
                disabled={sending || previewOrder.length === 0}
                onClick={() =>
                  void choose(`team ${previewOrder.map((index) => index + 1).join('')}`)
                }
              >
                {sending ? 'Confirmando…' : 'Confirmar ordem'}
              </button>
            </>
          ) : options.length === 0 ? (
            <p className="muted">Nenhuma opção disponível nesta solicitação.</p>
          ) : (
            <div className="battle__deck">
              {moveOptions.length > 0 ? (
                <div className="battle__group">
                  <span className="battle__group-label">
                    <Sword size={14} weight="bold" aria-hidden="true" />
                    Golpes
                  </span>
                  <div className="battle__options">
                    {moveOptions.map((option) => (
                      <button
                        key={option.choice}
                        type="button"
                        className="btn btn--primary battle__move-btn"
                        disabled={sending}
                        onClick={() => void choose(option.choice)}
                      >
                        {option.label}
                      </button>
                    ))}
                  </div>
                </div>
              ) : null}

              {switchOptions.length > 0 ? (
                <div className="battle__group">
                  <span className="battle__group-label">
                    <ArrowsLeftRight size={14} weight="bold" aria-hidden="true" />
                    Trocar Pokémon
                  </span>
                  <div className="battle__switch-row">
                    {switchOptions.map((option) => {
                      const idx = Number.parseInt(option.choice.replace('switch ', ''), 10) - 1;
                      const mon = ownTeam[idx];
                      return (
                        <button
                          key={option.choice}
                          type="button"
                          className="btn battle__switch-btn"
                          disabled={sending}
                          onClick={() => void choose(option.choice)}
                        >
                          {mon ? (
                            <PokemonSprite
                              pokemonId={speciesId(mon)}
                              alt=""
                              size={28}
                            />
                          ) : null}
                          <span>{mon ? speciesLabel(mon, idx) : option.label}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              ) : null}

              {otherOptions.length > 0 ? (
                <div className="battle__options">
                  {otherOptions.map((option) => (
                    <button
                      key={option.choice}
                      type="button"
                      className="btn"
                      disabled={sending}
                      onClick={() => void choose(option.choice)}
                    >
                      {option.label}
                    </button>
                  ))}
                </div>
              ) : null}
            </div>
          )}
        </div>
      ) : !ended ? (
        <p className="muted battle__waiting" role="status">
          {iPlay ? 'Aguardando o simulador e o adversário…' : 'Assistindo: somente os dois jogadores decidem.'}
        </p>
      ) : null}

      <details className="battle__history" open>
        <summary>
          <span>Histórico da batalha</span>
          <span className="badge mono">{lines.length} eventos</span>
        </summary>
        <div className="battle__log" ref={logRef} aria-label="Log público da batalha">
          {lines.length === 0 ? (
            <p className="muted">O log público aparece aqui assim que a batalha começa.</p>
          ) : (
            lines.map((line, index) => <p key={`${index}-${line}`}>{line}</p>)
          )}
        </div>
      </details>
    </section>
  );
}
