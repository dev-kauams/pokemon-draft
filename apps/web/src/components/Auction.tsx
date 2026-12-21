import { useEffect, useState } from 'react';
import {
  CLIENT_EVENTS,
  type PokemonCatalogDetail,
  type RoomSnapshot,
} from '@pokemon-draft/shared';
import {
  Clock,
  Coins,
  Crown,
  Gavel,
  Pause,
  Play,
  TrendUp,
  Users,
} from '@phosphor-icons/react';
import { getCachedPokemonDetail } from '../pokemonCatalog.js';
import type { EmitWithAck } from '../socket.js';
import { PokemonSprite } from './PokemonSprite.js';
import { PokemonTypes } from './PokemonTypes.js';
import './Auction.css';

interface AuctionProps {
  snapshot: RoomSnapshot;
  myMemberId: string;
  emit: EmitWithAck;
  onError: (message: string) => void;
}

const STAT_META: ReadonlyArray<{ key: string; label: string }> = [
  { key: 'hp', label: 'HP' },
  { key: 'atk', label: 'ATK' },
  { key: 'def', label: 'DEF' },
  { key: 'spa', label: 'SPA' },
  { key: 'spd', label: 'SPD' },
  { key: 'spe', label: 'SPE' },
];

const MAX_STAT_SCALE = 180;

function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => setNow(Date.now()), 200);
    return () => clearInterval(timer);
  }, [active]);
  return now;
}

function formatTimestamp(iso: string): string {
  const date = new Date(iso);
  return new Intl.DateTimeFormat('pt-BR', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).format(date);
}

function formatDexNumber(num: number | null | undefined): string | null {
  if (!num || num <= 0) return null;
  return `#${String(num).padStart(4, '0')}`;
}

export function Auction({ snapshot, myMemberId, emit, onError }: AuctionProps) {
  const lot = snapshot.auction?.currentLot ?? null;
  const me = snapshot.members.find((member) => member.id === myMemberId);
  const [amount, setAmount] = useState('');
  const [busy, setBusy] = useState(false);
  const [detail, setDetail] = useState<PokemonCatalogDetail | null>(null);
  const now = useNow(lot !== null && lot.endsAt !== null);

  const suggestedBid = lot
    ? Math.max(lot.minBid, (lot.highestBid ?? 0) + (lot.highestBid === null ? 0 : 1))
    : 0;

  useEffect(() => {
    if (lot) setAmount(String(suggestedBid));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lot?.id]);

  // Mantém sugestão válida quando outro jogador cobre o lance, caso o usuário não tenha digitado acima.
  useEffect(() => {
    if (!lot) return;
    setAmount((current) => {
      const parsed = Number.parseInt(current, 10);
      if (!Number.isFinite(parsed) || parsed < suggestedBid) {
        return String(suggestedBid);
      }
      return current;
    });
  }, [lot, suggestedBid]);

  useEffect(() => {
    setDetail(null);
    if (!lot?.pokemonId) return;
    let cancelled = false;
    void getCachedPokemonDetail(lot.pokemonId).then((loaded) => {
      if (!cancelled) setDetail(loaded);
    });
    return () => {
      cancelled = true;
    };
  }, [lot?.pokemonId]);

  const remainingMs = lot?.endsAt ? Math.max(0, new Date(lot.endsAt).getTime() - now) : null;
  const totalMs = Math.max(1, snapshot.rules.lotDurationSeconds * 1000);
  const timerPercent = remainingMs === null ? 0 : Math.min(100, (remainingMs / totalMs) * 100);
  const isUrgent = remainingMs !== null && remainingMs <= 5000;
  const isWarning = remainingMs !== null && remainingMs > 5000 && remainingMs <= 10000;

  const remainingSlots = me ? snapshot.rules.teamSize - me.acquiredCount : 0;
  const safeMaxBid = me && remainingSlots > 0
    ? me.balance - snapshot.rules.minBid * (remainingSlots - 1)
    : 0;
  const canBid = Boolean(me && remainingSlots > 0 && safeMaxBid >= suggestedBid);
  const iLead = lot !== null && lot.highestBidderId === myMemberId;
  const nameOf = (id: string | null) =>
    id ? snapshot.members.find((member) => member.id === id)?.displayName ?? '—' : '—';
  const bidsForLot = (snapshot.auction?.recentBids ?? [])
    .filter((bid) => lot !== null && bid.lotId === lot.id)
    .slice()
    .reverse();

  const dexLabel = formatDexNumber(detail?.num);
  const statEntries = detail?.baseStats
    ? STAT_META.map((meta) => ({
        ...meta,
        value: detail.baseStats[meta.key],
      })).filter((entry): entry is { key: string; label: string; value: number } =>
        typeof entry.value === 'number' && Number.isFinite(entry.value),
      )
    : [];
  const bst = statEntries.reduce((acc, entry) => acc + entry.value, 0);

  function setQuickBid(nextValue: number): void {
    const clamped = safeMaxBid > 0 ? Math.min(nextValue, safeMaxBid) : nextValue;
    setAmount(String(Math.max(suggestedBid, clamped)));
  }

  async function placeBid(): Promise<void> {
    if (!lot) return;
    const value = Number.parseInt(amount, 10);
    if (!Number.isInteger(value) || value <= 0) {
      onError('Informe um lance inteiro maior que zero.');
      return;
    }
    setBusy(true);
    const ack = await emit(CLIENT_EVENTS.AUCTION_BID, {
      lotId: lot.id,
      amount: value,
      operationId: crypto.randomUUID(),
    });
    setBusy(false);
    if (!ack.ok) onError(ack.error.message);
  }

  async function restart(): Promise<void> {
    setBusy(true);
    const ack = await emit(CLIENT_EVENTS.AUCTION_START, {});
    setBusy(false);
    if (!ack.ok) onError(ack.error.message);
  }

  const timerBarClass = isUrgent
    ? 'progress__bar progress__bar--urgent'
    : isWarning
      ? 'progress__bar progress__bar--warn'
      : 'progress__bar progress__bar--accent';

  return (
    <div className="auction">
      {snapshot.state === 'PAUSED' ? (
        <div className="auction__paused" role="status">
          <div className="auction__paused-content">
            <div className="auction__paused-icon" aria-hidden="true">
              <Pause size={24} weight="bold" />
            </div>
            <h1 className="auction__paused-title">Leilão pausado</h1>
            <p className="auction__paused-text">
              A fila esgotou com vagas em aberto. Não há lote ativo no momento.
            </p>
            {me?.isHost ? (
              <button
                type="button"
                className="btn btn--primary"
                disabled={busy}
                onClick={() => void restart()}
              >
                <Play size={16} weight="fill" aria-hidden="true" />
                {busy ? 'Retomando…' : 'Retomar leilão'}
              </button>
            ) : (
              <span className="muted">Aguardando o anfitrião retomar.</span>
            )}
          </div>
        </div>
      ) : null}

      <div className="auction__main">
        <section
          key={lot?.id ?? 'no-lot'}
          className={`card auction__lot${isUrgent ? ' auction__lot--urgent' : ''}${iLead ? ' auction__lot--leading' : ''}`}
          aria-label="Lote atual do leilão"
        >
          {lot ? (
            <>
              <div className="auction__lot-header">
                <div className="auction__lot-meta">
                  <span className="badge badge--accent mono">
                    <Gavel size={12} weight="bold" aria-hidden="true" />
                    Lote {lot.position}
                  </span>
                  {dexLabel ? <span className="auction__dex mono">{dexLabel}</span> : null}
                  {detail?.tier ? <span className="badge badge--info mono">{detail.tier}</span> : null}
                </div>
                <span className="auction__queue muted mono">
                  {snapshot.auction?.lotQueueLength ?? 0} na fila
                </span>
              </div>

              <div className="auction__stage">
                <div className="auction__sprite-frame">
                  <PokemonSprite
                    pokemonId={lot.pokemonId}
                    alt={lot.pokemonName}
                    size={128}
                    className="auction__sprite"
                  />
                  <span className="auction__pedestal" aria-hidden="true" />
                </div>

                <div className="auction__pokemon-info">
                  {snapshot.state !== 'PAUSED' ? (
                    <h1 className="auction__pokemon-name">{lot.pokemonName}</h1>
                  ) : (
                    <h2 className="auction__pokemon-name">{lot.pokemonName}</h2>
                  )}
                  <p className="auction__pokemon-detail">Espécie-base: {lot.baseSpecies}</p>
                  <div className="auction__pokemon-types">
                    <PokemonTypes pokemonId={lot.pokemonId} />
                  </div>
                  {detail?.abilities && detail.abilities.length > 0 ? (
                    <div className="auction__abilities">
                      <span className="auction__abilities-label">Habilidades</span>
                      <div className="auction__ability-list">
                        {detail.abilities.map((ability) => (
                          <span key={ability} className="auction__ability-chip">
                            {ability}
                          </span>
                        ))}
                      </div>
                    </div>
                  ) : null}
                </div>

                {statEntries.length > 0 ? (
                  <div className="auction__base-stats" aria-label="Atributos base">
                    <div className="auction__base-stats-head">
                      <span>Atributos base</span>
                      <span className="mono">BST {bst}</span>
                    </div>
                    <ul className="auction__stat-bars">
                      {statEntries.map((stat) => {
                        const pct = Math.min(100, Math.round((stat.value / MAX_STAT_SCALE) * 100));
                        const tone =
                          stat.value >= 110
                            ? 'good'
                            : stat.value >= 80
                              ? 'info'
                              : stat.value >= 55
                                ? 'warn'
                                : 'bad';
                        return (
                          <li key={stat.key} className="auction__stat-bar-row">
                            <span className="auction__stat-bar-label mono">{stat.label}</span>
                            <span className="auction__stat-bar-num mono">{stat.value}</span>
                            <span className="auction__stat-bar-track" aria-hidden="true">
                              <span
                                className={`auction__stat-bar-fill auction__stat-bar-fill--${tone}`}
                                style={{ width: `${pct}%` }}
                              />
                            </span>
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                ) : null}
              </div>

              <div className="auction__timer-block">
                <div className="auction__timer-head">
                  <span className={`auction__timer-label${isUrgent ? ' is-urgent' : ''}`}>
                    <Clock size={14} weight="bold" aria-hidden="true" />
                    Tempo restante
                  </span>
                  <span
                    className={`auction__timer-value mono${isUrgent ? ' is-urgent' : ''}`}
                    role="timer"
                    aria-live="off"
                  >
                    {remainingMs === null ? '—' : `${(remainingMs / 1000).toFixed(1)}s`}
                  </span>
                </div>
                <div
                  className="progress auction__timer-progress"
                  role="progressbar"
                  aria-label="Progresso do tempo restante do lote"
                  aria-valuenow={Math.round(timerPercent)}
                  aria-valuemin={0}
                  aria-valuemax={100}
                >
                  <span className={timerBarClass} style={{ width: `${timerPercent}%` }} />
                </div>
              </div>

              <div className="auction__metrics">
                <div className="auction__metric auction__metric--highlight">
                  <span className="auction__metric-label">Maior lance</span>
                  <span
                    key={`${lot.highestBid ?? 'none'}-${lot.highestBidderId ?? 'none'}`}
                    className="auction__metric-value auction__metric-value--accent mono"
                    aria-live="polite"
                  >
                    {lot.highestBid ?? '—'}
                  </span>
                </div>
                <div className="auction__metric">
                  <span className="auction__metric-label">Líder atual</span>
                  <span className="auction__metric-value auction__metric-value--info">
                    {lot.highestBidderId ? (
                      <>
                        <Crown size={15} weight="fill" aria-hidden="true" />
                        <span>{nameOf(lot.highestBidderId)}</span>
                      </>
                    ) : (
                      'Sem lances'
                    )}
                  </span>
                </div>
                <div className="auction__metric">
                  <span className="auction__metric-label">Lance mínimo</span>
                  <span className="auction__metric-value mono">{lot.minBid}</span>
                </div>
              </div>

              <div className="auction__controls">
                {iLead ? (
                  <div className="auction__lead" role="status" aria-live="polite">
                    <Crown size={18} weight="fill" aria-hidden="true" />
                    <span>Você tem o maior lance neste lote.</span>
                  </div>
                ) : (
                  <form
                    className="auction__bid-form"
                    onSubmit={(event) => {
                      event.preventDefault();
                      void placeBid();
                    }}
                  >
                    <label className="auction__bid-label" htmlFor="auction-bid-input">
                      Seu lance
                      <input
                        id="auction-bid-input"
                        name="bidAmount"
                        className="input auction__bid-input"
                        type="number"
                        inputMode="numeric"
                        min={suggestedBid}
                        step={1}
                        value={amount}
                        disabled={!me || remainingSlots <= 0 || busy}
                        onChange={(event) => setAmount(event.target.value)}
                      />
                    </label>
                    <div className="auction__quick-bids" role="group" aria-label="Atalhos de lance">
                      {[1, 5, 10].map((inc) => {
                        const target = suggestedBid + inc - (inc === 1 ? 1 : 0);
                        const label = inc === 1 ? `${suggestedBid}` : `+${inc}`;
                        const disabled = !canBid || target > safeMaxBid || busy;
                        return (
                          <button
                            key={inc}
                            type="button"
                            className="btn btn--small auction__quick-btn mono"
                            disabled={disabled}
                            onClick={() => setQuickBid(target)}
                            title={inc === 1 ? `Lance mínimo sugerido (${suggestedBid})` : `Definir lance em ${target}`}
                          >
                            {label}
                          </button>
                        );
                      })}
                      <button
                        type="button"
                        className="btn btn--small auction__quick-btn mono"
                        disabled={!canBid || busy}
                        onClick={() => setQuickBid(safeMaxBid)}
                        title={`Máximo seguro (${safeMaxBid})`}
                      >
                        Máx
                      </button>
                    </div>
                    <button
                      type="submit"
                      className="btn btn--primary btn--large auction__bid-submit"
                      disabled={busy || !me || remainingSlots <= 0}
                    >
                      <TrendUp size={18} weight="bold" aria-hidden="true" />
                      {busy ? 'Enviando…' : 'Dar lance'}
                    </button>
                  </form>
                )}

                <div className="auction__wallet mono">
                  {me ? (
                    <>
                      <span>
                        <Coins size={14} weight="duotone" aria-hidden="true" />
                        Saldo: <strong>{me.balance}</strong>
                      </span>
                      <span>
                        Vagas: <strong>{remainingSlots}/{snapshot.rules.teamSize}</strong>
                      </span>
                      <span>
                        Máx. seguro: <strong>{safeMaxBid}</strong>
                      </span>
                    </>
                  ) : (
                    <span>Carregando seus dados…</span>
                  )}
                </div>
              </div>
            </>
          ) : (
            <div className="empty">
              {snapshot.state === 'PAUSED'
                ? 'Nenhum lote ativo no momento.'
                : 'Aguardando o próximo lote…'}
            </div>
          )}
        </section>

        <section className="card auction__history" aria-labelledby="auction-history-title">
          <div className="auction__history-header">
            <h2 id="auction-history-title" className="auction__history-title">Histórico de lances</h2>
            <span className="badge mono">
              {bidsForLot.length} lance{bidsForLot.length !== 1 ? 's' : ''}
            </span>
          </div>
          {bidsForLot.length === 0 ? (
            <p className="auction__history-empty muted">Nenhum lance neste lote ainda.</p>
          ) : (
            <ol className="auction__bids">
              {bidsForLot.map((bid, idx) => {
                const bidder = snapshot.members.find((m) => m.id === bid.bidderId);
                const isMine = bid.bidderId === myMemberId;
                const isTop = idx === 0 && lot !== null && lot.highestBidderId === bid.bidderId;
                return (
                  <li
                    key={bid.id}
                    className={`auction__bid-item${isMine ? ' auction__bid-item--mine' : ''}${isTop ? ' auction__bid-item--leading' : ''}`}
                  >
                    <span className="auction__bid-marker" aria-hidden="true" />
                    <span className="auction__bid-bidder">
                      {bidder?.displayName ?? '—'}
                      {isMine ? <span className="auction__you-tag">você</span> : null}
                      {isTop ? <Crown size={13} weight="fill" aria-hidden="true" /> : null}
                    </span>
                    <span className="auction__bid-amount mono">{bid.amount}</span>
                    <span className="auction__bid-timestamp mono">{formatTimestamp(bid.acceptedAt)}</span>
                  </li>
                );
              })}
            </ol>
          )}
        </section>
      </div>

      <aside className="auction__sidebar" aria-label="Participantes do leilão">
        <section className="card auction__players">
          <div className="auction__players-head">
            <h2 className="section-title">
              <Users size={18} weight="duotone" aria-hidden="true" />
              Participantes
            </h2>
            <span className="badge mono">
              {snapshot.members.length}/{snapshot.rules.maxParticipants}
            </span>
          </div>
          <ul className="auction__player-list">
            {snapshot.members.map((member) => {
              const isMe = member.id === myMemberId;
              const isLeading = lot?.highestBidderId === member.id;
              const initial = member.displayName.trim()[0]?.toUpperCase() ?? '?';
              const teamPct = Math.min(
                100,
                Math.round((member.acquiredCount / Math.max(1, snapshot.rules.teamSize)) * 100),
              );
              const isComplete = member.acquiredCount >= snapshot.rules.teamSize;
              return (
                <li
                  key={member.id}
                  className={`auction__player-item${isMe ? ' auction__player-item--me' : ''}${isLeading ? ' auction__player-item--leading' : ''}`}
                >
                  <div className="auction__player-header">
                    <span className="avatar auction__player-avatar" aria-hidden="true">{initial}</span>
                    <div className="auction__player-id">
                      <span className="auction__player-name">
                        {member.displayName}
                        {isMe ? ' (você)' : ''}
                      </span>
                      <span className="auction__player-conn">
                        <span
                          className={`status-dot${member.isConnected ? ' status-dot--online' : ''}`}
                          aria-hidden="true"
                        />
                        {member.isConnected ? 'Conectado' : 'Offline'}
                      </span>
                    </div>
                    {isLeading ? (
                      <span className="badge badge--accent">
                        <Crown size={11} weight="fill" aria-hidden="true" />
                        Líder
                      </span>
                    ) : null}
                  </div>

                  <div className="auction__player-stats">
                    <div>
                      <span className="auction__player-stats-label">Saldo</span>
                      <span className="auction__player-stats-value mono">{member.balance}</span>
                    </div>
                    <div>
                      <span className="auction__player-stats-label">Equipe</span>
                      <span className="auction__player-stats-value mono">
                        {member.acquiredCount}/{snapshot.rules.teamSize}
                      </span>
                    </div>
                  </div>

                  <div
                    className="progress"
                    aria-label={`Progresso da equipe de ${member.displayName}`}
                  >
                    <span
                      className={`progress__bar${isComplete ? ' progress__bar--complete' : ''}`}
                      style={{ width: `${teamPct}%` }}
                    />
                  </div>

                  {member.acquiredPokemon.length > 0 ? (
                    <div className="auction__player-species" aria-label={`Pokémon de ${member.displayName}`}>
                      {member.acquiredPokemon.map((p) => (
                        <span
                          key={p.pokemonId}
                          className="auction__species-chip"
                          title={p.baseSpecies}
                        >
                          <PokemonSprite
                            pokemonId={p.pokemonId}
                            alt={p.baseSpecies}
                            size={28}
                            className="auction__player-sprite"
                          />
                        </span>
                      ))}
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </section>
      </aside>
    </div>
  );
}
