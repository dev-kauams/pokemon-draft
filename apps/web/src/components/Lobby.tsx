import { useState } from 'react';
import { CLIENT_EVENTS, type RoomSnapshot } from '@pokemon-draft/shared';
import {
  Check,
  CheckCircle,
  Clock,
  Copy,
  Crown,
  Play,
  SlidersHorizontal,
  Trash,
  Users,
  XCircle,
} from '@phosphor-icons/react';
import type { EmitWithAck } from '../socket.js';
import { PokemonSprite } from './PokemonSprite.js';
import './Lobby.css';

interface LobbyProps {
  snapshot: RoomSnapshot;
  myMemberId: string;
  /** Presença conhecida via `room:member-updated` (o snapshot não a traz). */
  connected: Record<string, boolean>;
  emit: EmitWithAck;
  onError: (message: string) => void;
}

export function Lobby({ snapshot, myMemberId, connected, emit, onError }: LobbyProps) {
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const me = snapshot.members.find((member) => member.id === myMemberId);
  const allReady = snapshot.members.length >= 2 && snapshot.members.every((m) => m.isReady);
  const isHost = me?.isHost === true;
  const readyCount = snapshot.members.filter((m) => m.isReady).length;
  const rules = snapshot.rules;

  async function toggleReady(): Promise<void> {
    setBusy(true);
    const ack = await emit(CLIENT_EVENTS.ROOM_READY, { ready: !(me?.isReady ?? false) });
    setBusy(false);
    if (!ack.ok) onError(ack.error.message);
  }

  async function startAuction(): Promise<void> {
    setBusy(true);
    const ack = await emit(CLIENT_EVENTS.AUCTION_START, {});
    setBusy(false);
    if (!ack.ok) onError(ack.error.message);
  }

  async function removeMember(memberId: string, name: string): Promise<void> {
    if (!window.confirm(`Remover ${name} da sala?`)) return;
    setBusy(true);
    const ack = await emit(CLIENT_EVENTS.ROOM_REMOVE_MEMBER, { memberId });
    setBusy(false);
    if (!ack.ok) onError(ack.error.message);
  }

  async function closeRoom(): Promise<void> {
    if (!window.confirm('Fechar esta sala? Os participantes serão retirados.')) return;
    setBusy(true);
    const ack = await emit(CLIENT_EVENTS.ROOM_CLOSE, {});
    setBusy(false);
    if (!ack.ok) onError(ack.error.message);
  }

  async function copyCode(): Promise<void> {
    try {
      await navigator.clipboard.writeText(snapshot.inviteCode);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      onError('Não foi possível copiar o código automaticamente.');
    }
  }

  return (
    <div className="lobby">
      <section className="card lobby__invite" aria-labelledby="lobby-invite-title">
        <div className="lobby__invite-copy">
          <div className="lobby__invite-header">
            <h1 id="lobby-invite-title" className="lobby__invite-title">Sala de espera</h1>
            <span className="badge badge--accent mono">
              {snapshot.members.length}/{rules.maxParticipants} jogadores
            </span>
          </div>
          <p className="muted">Compartilhe o código de convite para reunir os participantes.</p>
        </div>
        <div className="lobby__code-display">
          <span className="lobby__code mono" translate="no">{snapshot.inviteCode}</span>
          <button
            type="button"
            className={`btn ${copied ? 'btn--secondary' : 'btn--primary'}`}
            onClick={() => void copyCode()}
          >
            {copied ? (
              <Check size={16} weight="bold" aria-hidden="true" />
            ) : (
              <Copy size={16} weight="bold" aria-hidden="true" />
            )}
            <span aria-live="polite">{copied ? 'Copiado' : 'Copiar código'}</span>
          </button>
        </div>
      </section>

      <section className="card lobby__members-section" aria-labelledby="lobby-members-title">
        <div className="lobby__members-header">
          <h2 id="lobby-members-title" className="section-title">
            <Users size={18} weight="duotone" aria-hidden="true" />
            Participantes
          </h2>
          <span className={`badge mono${allReady ? ' badge--success' : ' badge--info'}`}>
            {readyCount}/{snapshot.members.length} prontos
          </span>
        </div>

        <ul className="lobby__members">
          {snapshot.members.map((member) => {
            const presence = connected[member.id] ?? member.isConnected;
            const initial = member.displayName.trim()[0]?.toUpperCase() ?? '?';
            const teamPct = Math.min(
              100,
              Math.round((member.acquiredCount / Math.max(1, rules.teamSize)) * 100),
            );
            const isMe = member.id === myMemberId;
            return (
              <li
                key={member.id}
                className={`lobby__member${isMe ? ' lobby__member--me' : ''}${member.isReady ? ' lobby__member--ready' : ''}`}
              >
                <div className="lobby__member-top">
                  <div className="lobby__member-avatar">
                    <span className="avatar" aria-hidden="true">{initial}</span>
                    <span
                      className={`lobby__presence-dot${presence === true ? ' is-online' : ''}`}
                      title={presence === true ? 'Conectado' : 'Desconectado'}
                    />
                  </div>
                  <div className="lobby__member-info">
                    <span className="lobby__member-name">
                      {member.displayName}
                      {isMe ? <span className="lobby__you-tag">você</span> : null}
                    </span>
                    <span className="lobby__member-conn">
                      {presence === true ? 'Conectado' : 'Desconectado'}
                    </span>
                  </div>
                  {isHost && !isMe ? (
                    <button
                      type="button"
                      className="icon-btn lobby__member-remove"
                      disabled={busy}
                      onClick={() => void removeMember(member.id, member.displayName)}
                      aria-label={`Remover ${member.displayName}`}
                      title={`Remover ${member.displayName}`}
                    >
                      <Trash size={15} weight="bold" aria-hidden="true" />
                    </button>
                  ) : null}
                </div>

                <div className="lobby__member-badges">
                  {member.isHost ? (
                    <span className="badge badge--host">
                      <Crown size={11} weight="fill" aria-hidden="true" />
                      Anfitrião
                    </span>
                  ) : null}
                  <span className={member.isReady ? 'badge badge--ready' : 'badge'}>
                    {member.isReady ? (
                      <CheckCircle size={11} weight="fill" aria-hidden="true" />
                    ) : (
                      <Clock size={11} weight="bold" aria-hidden="true" />
                    )}
                    {member.isReady ? 'Pronto' : 'Aguardando'}
                  </span>
                </div>

                <div className="lobby__member-stats">
                  <div>
                    <span className="lobby__stat-label">Saldo</span>
                    <span className="lobby__stat-value mono">{member.balance}</span>
                  </div>
                  <div>
                    <span className="lobby__stat-label">Equipe</span>
                    <span className="lobby__stat-value mono">
                      {member.acquiredCount}/{rules.teamSize}
                    </span>
                  </div>
                </div>

                <div className="progress" aria-label={`Progresso da equipe de ${member.displayName}`}>
                  <span
                    className={`progress__bar${member.acquiredCount >= rules.teamSize ? ' progress__bar--complete' : ''}`}
                    style={{ width: `${teamPct}%` }}
                  />
                </div>

                {member.acquiredPokemon.length > 0 ? (
                  <div className="lobby__member-species" aria-label={`Pokémon de ${member.displayName}`}>
                    {member.acquiredPokemon.map((p) => (
                      <span key={p.pokemonId} className="lobby__species-chip" title={p.baseSpecies}>
                        <PokemonSprite pokemonId={p.pokemonId} alt={p.baseSpecies} size={26} />
                      </span>
                    ))}
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>

        <div className="lobby__actions">
          <button
            type="button"
            className={`btn ${me?.isReady ? 'btn--secondary' : 'btn--primary'}`}
            disabled={busy || !me}
            onClick={() => void toggleReady()}
          >
            <CheckCircle size={16} weight={me?.isReady ? 'fill' : 'bold'} aria-hidden="true" />
            {me?.isReady ? 'Desmarcar prontidão' : 'Estou pronto'}
          </button>
          {isHost ? (
            <>
              <button
                type="button"
                className="btn btn--primary"
                disabled={busy || !allReady}
                onClick={() => void startAuction()}
              >
                <Play size={16} weight="fill" aria-hidden="true" />
                Iniciar leilão
              </button>
              <button type="button" className="btn btn--danger" disabled={busy} onClick={() => void closeRoom()}>
                <XCircle size={16} weight="bold" aria-hidden="true" />
                Fechar sala
              </button>
            </>
          ) : null}
        </div>
        {isHost && !allReady ? (
          <p className="lobby__hint muted">
            O leilão começa quando houver ao menos 2 participantes e todos estiverem prontos.
          </p>
        ) : null}
        {!isHost ? (
          <p className="lobby__hint muted">Aguardando o anfitrião iniciar o leilão.</p>
        ) : null}
      </section>

      <section className="card lobby__rules" aria-labelledby="lobby-rules-title">
        <h2 id="lobby-rules-title" className="section-title">
          <SlidersHorizontal size={18} weight="duotone" aria-hidden="true" />
          Regras da sala
        </h2>
        <dl className="lobby__rules-list">
          <div className="lobby__rule">
            <dt>Pokémon por equipe</dt>
            <dd className="mono">{rules.teamSize}</dd>
          </div>
          <div className="lobby__rule">
            <dt>Orçamento inicial</dt>
            <dd className="mono">{rules.initialBudget}</dd>
          </div>
          <div className="lobby__rule">
            <dt>Lance mínimo</dt>
            <dd className="mono">{rules.minBid}</dd>
          </div>
          <div className="lobby__rule">
            <dt>Duração do lote</dt>
            <dd className="mono">{rules.lotDurationSeconds}s (+{rules.bidExtensionSeconds}s no fim)</dd>
          </div>
          <div className="lobby__rule">
            <dt>Lotes não vendidos</dt>
            <dd className="mono">{rules.unsoldLotMaxRetries} tentativas extras</dd>
          </div>
          <div className="lobby__rule">
            <dt>Formato</dt>
            <dd className="mono" translate="no">{rules.formatId}</dd>
          </div>
        </dl>
      </section>
    </div>
  );
}
