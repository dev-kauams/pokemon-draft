import { useEffect, useState } from 'react';
import { CLIENT_EVENTS, type RoomSnapshot } from '@pokemon-draft/shared';
import type { EmitWithAck } from '../socket.js';
import { PokemonSprite } from './PokemonSprite.js';
import './Auction.css';

interface AuctionProps {
  snapshot: RoomSnapshot;
  myMemberId: string;
  emit: EmitWithAck;
  onError: (message: string) => void;
}

function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => setNow(Date.now()), 200);
    return () => clearInterval(timer);
  }, [active]);
  return now;
}

export function Auction({ snapshot, myMemberId, emit, onError }: AuctionProps) {
  const lot = snapshot.auction?.currentLot ?? null;
  const me = snapshot.members.find((member) => member.id === myMemberId);
  const [amount, setAmount] = useState('');
  const [busy, setBusy] = useState(false);
  const now = useNow(lot !== null && lot.endsAt !== null);

  const suggestedBid = lot
    ? Math.max(lot.minBid, (lot.highestBid ?? 0) + (lot.highestBid === null ? 0 : 1))
    : 0;

  useEffect(() => {
    if (lot) setAmount(String(suggestedBid));
    // Só reinicia o campo quando o lote muda; o valor intermediário é do jogador.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lot?.id]);

  const remainingMs = lot?.endsAt ? Math.max(0, new Date(lot.endsAt).getTime() - now) : null;
  const remainingSlots = me ? snapshot.rules.teamSize - me.acquiredCount : 0;
  const safeMaxBid = me && remainingSlots > 0
    ? me.balance - snapshot.rules.minBid * (remainingSlots - 1)
    : 0;
  const iLead = lot !== null && lot.highestBidderId === myMemberId;
  const nameOf = (id: string | null) =>
    snapshot.members.find((member) => member.id === id)?.displayName ?? '—';
  const bidsForLot = (snapshot.auction?.recentBids ?? [])
    .filter((bid) => lot !== null && bid.lotId === lot.id)
    .slice()
    .reverse();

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

  return (
    <div className="auction">
      {snapshot.state === 'PAUSED' ? (
        <div className="banner banner--info" role="status">
          <span>
            Leilão pausado: a fila esgotou com vagas em aberto. Não há lote ativo.
          </span>
          {me?.isHost ? (
            <button type="button" className="btn btn--primary" disabled={busy} onClick={() => void restart()}>
              Retomar leilão
            </button>
          ) : (
            <span className="muted">Aguardando o anfitrião retomar.</span>
          )}
        </div>
      ) : null}

      <section className="card auction__lot">
        {lot ? (
          <>
            <p className="auction__position muted">
              Lote {lot.position} · {snapshot.auction?.lotQueueLength ?? 0} na fila
            </p>
            <div className="auction__heading">
              <PokemonSprite
                pokemonId={lot.pokemonId}
                alt={lot.pokemonName}
                size={72}
                className="auction__sprite"
              />
              <div>
                <h2 className="auction__pokemon">{lot.pokemonName}</h2>
                <p className="muted">Espécie-base: {lot.baseSpecies}</p>
              </div>
            </div>

            <div className="auction__stats">
              <div>
                <span className="muted">Tempo restante</span>
                <strong>{remainingMs === null ? '—' : `${(remainingMs / 1000).toFixed(1)}s`}</strong>
              </div>
              <div>
                <span className="muted">Maior lance</span>
                <strong>{lot.highestBid ?? 'Nenhum lance'}</strong>
              </div>
              <div>
                <span className="muted">Líder</span>
                <strong>{nameOf(lot.highestBidderId)}</strong>
              </div>
              <div>
                <span className="muted">Lance mínimo</span>
                <strong>{lot.minBid}</strong>
              </div>
            </div>

            {iLead ? (
              <p className="auction__lead">Você tem o maior lance neste lote.</p>
            ) : (
              <form
                className="auction__bid"
                onSubmit={(event) => {
                  event.preventDefault();
                  void placeBid();
                }}
              >
                <label>
                  Seu lance
                  <input
                    className="input auction__amount"
                    type="number"
                    min={lot.minBid}
                    step={1}
                    value={amount}
                    disabled={!me || remainingSlots <= 0}
                    onChange={(event) => setAmount(event.target.value)}
                  />
                </label>
                <button
                  type="submit"
                  className="btn btn--primary"
                  disabled={busy || !me || remainingSlots <= 0}
                >
                  Dar lance
                </button>
              </form>
            )}
            <p className="muted">
              {me
                ? `Seu saldo: ${me.balance} · vagas restantes: ${remainingSlots} · lance máximo seguro: ${safeMaxBid}`
                : 'Carregando seus dados…'}
            </p>
          </>
        ) : (
          <div className="empty">
            {snapshot.state === 'PAUSED'
              ? 'Nenhum lote ativo no momento.'
              : 'Aguardando o próximo lote…'}
          </div>
        )}
      </section>

      <section className="card">
        <h2 className="section-title">Participantes</h2>
        <table className="auction__table">
          <thead>
            <tr>
              <th>Jogador</th>
              <th>Saldo</th>
              <th>Adquiridos</th>
              <th>Espécies</th>
            </tr>
          </thead>
          <tbody>
            {snapshot.members.map((member) => (
              <tr key={member.id} className={member.id === myMemberId ? 'is-me' : undefined}>
                <td>
                  {member.displayName}
                  {member.id === myMemberId ? ' (você)' : ''}
                  {lot?.highestBidderId === member.id ? ' · liderando o lote' : ''}
                </td>
                <td>{member.balance}</td>
                <td>
                  {member.acquiredCount}/{snapshot.rules.teamSize}
                </td>
                <td className="muted">
                  {member.acquiredPokemon.length === 0
                    ? '—'
                    : member.acquiredPokemon.flatMap((p, index) => {
                        const item = (
                          <span key={p.pokemonId} className="auction__species-item">
                            <PokemonSprite
                              pokemonId={p.pokemonId}
                              alt={p.baseSpecies}
                              size={22}
                              className="auction__member-sprite"
                            />{' '}
                            {p.baseSpecies}
                          </span>
                        );
                        return index === 0 ? [item] : [', ', item];
                      })}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <section className="card">
        <h2 className="section-title">Lances deste lote</h2>
        {bidsForLot.length === 0 ? (
          <p className="muted">Nenhum lance ainda.</p>
        ) : (
          <ol className="auction__bids">
            {bidsForLot.map((bid) => (
              <li key={bid.id}>
                {nameOf(bid.bidderId)}: <strong>{bid.amount}</strong>
              </li>
            ))}
          </ol>
        )}
      </section>
    </div>
  );
}
