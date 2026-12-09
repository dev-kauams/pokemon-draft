import { useState } from 'react';
import { CLIENT_EVENTS, type RoomSnapshot } from '@pokemon-draft/shared';
import type { EmitWithAck } from '../socket.js';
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

  const rules = snapshot.rules;

  return (
    <div className="lobby">
      <section className="card lobby__invite">
        <h2 className="section-title">Convide os participantes</h2>
        <p className="muted">
          Código da sala:{' '}
          <strong className="lobby__code">{snapshot.inviteCode}</strong>
        </p>
        <button type="button" className="btn" onClick={() => void copyCode()}>
          {copied ? 'Código copiado' : 'Copiar código'}
        </button>
      </section>

      <section className="card">
        <h2 className="section-title">Participantes ({snapshot.members.length}/{rules.maxParticipants})</h2>
        <ul className="lobby__members">
          {snapshot.members.map((member) => {
            const presence = connected[member.id];
            return (
              <li key={member.id} className="lobby__member">
                <span className="lobby__name">
                  {member.displayName}
                  {member.id === myMemberId ? ' (você)' : ''}
                </span>
                {member.isHost ? <span className="badge badge--host">Anfitrião</span> : null}
                {presence === true ? <span className="badge badge--ready">Conectado</span> : null}
                {presence === false ? <span className="badge">Desconectado</span> : null}
                <span className={member.isReady ? 'badge badge--ready' : 'badge'}>
                  {member.isReady ? 'Pronto' : 'Aguardando'}
                </span>
                <span className="muted">
                  {member.acquiredCount}/{rules.teamSize} Pokémon · saldo {member.balance}
                </span>
                {member.acquiredPokemon.length > 0 ? (
                  <span className="lobby__species">
                    {member.acquiredPokemon.map((p) => p.baseSpecies).join(', ')}
                  </span>
                ) : null}
                {isHost && member.id !== myMemberId ? (
                  <button
                    type="button"
                    className="btn btn--ghost"
                    disabled={busy}
                    onClick={() => void removeMember(member.id, member.displayName)}
                  >
                    Remover
                  </button>
                ) : null}
              </li>
            );
          })}
        </ul>

        <div className="row-actions">
          <button
            type="button"
            className="btn btn--primary"
            disabled={busy || !me}
            onClick={() => void toggleReady()}
          >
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
                Iniciar leilão
              </button>
              <button type="button" className="btn" disabled={busy} onClick={() => void closeRoom()}>
                Fechar sala
              </button>
            </>
          ) : null}
        </div>
        {isHost && !allReady ? (
          <p className="muted">
            O leilão começa quando houver ao menos 2 participantes e todos estiverem prontos.
          </p>
        ) : null}
        {!isHost ? (
          <p className="muted">Aguardando o anfitrião iniciar o leilão.</p>
        ) : null}
      </section>

      <section className="card lobby__rules">
        <h2 className="section-title">Regras da sala</h2>
        <dl>
          <dt>Pokémon por equipe</dt>
          <dd>{rules.teamSize}</dd>
          <dt>Orçamento inicial</dt>
          <dd>{rules.initialBudget}</dd>
          <dt>Lance mínimo</dt>
          <dd>{rules.minBid}</dd>
          <dt>Duração de cada lote</dt>
          <dd>{rules.lotDurationSeconds}s (extensão de {rules.bidExtensionSeconds}s no fim)</dd>
          <dt>Lotes não vendidos</dt>
          <dd>voltam à fila até {rules.unsoldLotMaxRetries} tentativas extras</dd>
          <dt>Formato do simulador</dt>
          <dd>{rules.formatId}</dd>
        </dl>
      </section>
    </div>
  );
}
