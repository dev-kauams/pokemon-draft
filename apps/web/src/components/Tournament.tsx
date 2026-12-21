import { useState } from 'react';
import {
  CLIENT_EVENTS,
  type RoomSnapshot,
  type TournamentFormat,
} from '@pokemon-draft/shared';
import {
  Crown,
  Eye,
  GearSix,
  Play,
  Sword,
  Trophy,
} from '@phosphor-icons/react';
import { startMatch } from '../api.js';
import type { EmitWithAck } from '../socket.js';
import type { Socket } from 'socket.io-client';
import { BattlePanel } from './BattlePanel.js';
import { Results } from './Results.js';
import './Tournament.css';

interface TournamentProps {
  snapshot: RoomSnapshot;
  myMemberId: string;
  socket: Socket;
  emit: EmitWithAck;
  onError: (message: string) => void;
  onRefresh: () => void;
}

const FORMAT_LABEL: Record<TournamentFormat, string> = {
  ELIMINATION: 'Eliminatória',
  ROUND_ROBIN: 'Pontos corridos',
};

const MATCH_STATE_LABEL: Record<string, string> = {
  PENDING: 'Aguardando',
  READY: 'Pronta',
  IN_PROGRESS: 'Em andamento',
  COMPLETED: 'Concluída',
  INTERRUPTED: 'Interrompida',
  CANCELLED: 'Cancelada',
};

const MATCH_STATE_BADGE: Record<string, string> = {
  PENDING: 'badge',
  READY: 'badge badge--accent',
  IN_PROGRESS: 'badge badge--info',
  COMPLETED: 'badge badge--success',
  INTERRUPTED: 'badge badge--danger',
  CANCELLED: 'badge',
};

interface OpenBattle {
  dbMatchId: string;
  p1Id: string;
  p2Id: string;
}

function roundTitle(format: TournamentFormat, roundNumber: number, totalRounds: number, matchCount: number): string {
  if (format === 'ELIMINATION') {
    if (roundNumber === totalRounds && totalRounds > 1) return 'Final';
    if (roundNumber === totalRounds - 1 && matchCount === 2) return 'Semifinal';
  }
  return `Rodada ${roundNumber}`;
}

export function TournamentPrep({
  snapshot,
  myMemberId,
  emit,
  onError,
}: Omit<TournamentProps, 'socket' | 'onRefresh'>) {
  const me = snapshot.members.find((member) => member.id === myMemberId);
  const [format, setFormat] = useState<TournamentFormat>(snapshot.rules.tournamentFormat);
  const [busy, setBusy] = useState(false);
  const tournament = snapshot.tournament;
  const started = tournament !== null && tournament.state !== 'PENDING';
  const confirmedCount = snapshot.teams.filter(
    (team) => team.state === 'CONFIRMED' || team.state === 'FROZEN',
  ).length;
  const canStart =
    me?.isHost === true &&
    tournament !== null &&
    !started &&
    confirmedCount >= 2 &&
    confirmedCount === snapshot.members.length;

  async function configure(): Promise<void> {
    setBusy(true);
    const ack = await emit(CLIENT_EVENTS.TOURNAMENT_CONFIGURE, { format });
    setBusy(false);
    if (!ack.ok) onError(ack.error.message);
  }

  async function start(): Promise<void> {
    setBusy(true);
    const ack = await emit(CLIENT_EVENTS.TOURNAMENT_START, {});
    setBusy(false);
    if (!ack.ok) onError(ack.error.message);
  }

  return (
    <section className="card tournament-prep">
      <div className="tournament-prep__head">
        <h2 className="section-title">
          <Trophy size={18} weight="duotone" aria-hidden="true" />
          Campeonato
        </h2>
        <span className="badge mono">
          {confirmedCount}/{snapshot.members.length} equipes prontas
        </span>
      </div>
      {started ? (
        <p className="muted">
          Formato: {FORMAT_LABEL[tournament.format]} — estado: {tournament.state}
        </p>
      ) : me?.isHost ? (
        <>
          <div className="tournament-prep__controls">
            <label className="field">
              <span className="field__label">Formato</span>
              <select
                className="select"
                name="tournamentFormat"
                value={format}
                disabled={busy || tournament !== null}
                onChange={(event) => setFormat(event.target.value as TournamentFormat)}
              >
                <option value="ELIMINATION">Eliminatória</option>
                <option value="ROUND_ROBIN">Pontos corridos</option>
              </select>
            </label>
            <button
              type="button"
              className="btn"
              disabled={busy || tournament !== null}
              onClick={() => void configure()}
            >
              <GearSix size={16} weight="bold" aria-hidden="true" />
              {tournament ? `Definido: ${FORMAT_LABEL[tournament.format]}` : 'Configurar formato'}
            </button>
            <button
              type="button"
              className="btn btn--primary"
              disabled={busy || !canStart}
              onClick={() => void start()}
            >
              <Play size={16} weight="fill" aria-hidden="true" />
              {busy ? 'Iniciando…' : 'Iniciar campeonato'}
            </button>
          </div>
          <p className="tournament-prep__hint muted">
            O início exige todas as equipes confirmadas.
          </p>
        </>
      ) : (
        <p className="muted">
          {tournament
            ? `Formato definido: ${FORMAT_LABEL[tournament.format]}. Aguardando o anfitrião iniciar.`
            : 'Aguardando o anfitrião configurar o campeonato.'}
        </p>
      )}
    </section>
  );
}

export function Tournament({
  snapshot,
  myMemberId,
  socket,
  emit,
  onError,
  onRefresh,
}: TournamentProps) {
  const tournament = snapshot.tournament;
  const [open, setOpen] = useState<OpenBattle | null>(null);
  const [starting, setStarting] = useState<string | null>(null);
  const nameOf = (id: string | null) =>
    id === null
      ? 'A definir'
      : (snapshot.members.find((member) => member.id === id)?.displayName ?? '—');

  async function openBattle(p1Id: string, p2Id: string, bracketId: string): Promise<void> {
    setStarting(bracketId);
    try {
      const match = await startMatch(snapshot.roomId, p1Id, p2Id);
      setOpen({ dbMatchId: match.matchId, p1Id, p2Id });
    } catch (error) {
      onError(error instanceof Error ? error.message : 'Falha ao iniciar a batalha.');
    } finally {
      setStarting(null);
    }
  }

  if (!tournament) {
    return (
      <div className="empty">O campeonato ainda não foi configurado nesta sala.</div>
    );
  }

  const isElimination = tournament.format === 'ELIMINATION';

  return (
    <div className="tournament">
      {!tournament.championId ? (
        <header className="tournament__header">
          <div>
            <h1 className="tournament__title">Campeonato</h1>
            <p className="muted">
              Formato {FORMAT_LABEL[tournament.format]} — acompanhe os confrontos e dispute as partidas.
            </p>
          </div>
          <span className="badge badge--accent">
            <Trophy size={12} weight="fill" aria-hidden="true" />
            {FORMAT_LABEL[tournament.format]}
          </span>
        </header>
      ) : (
        <Results snapshot={snapshot} myMemberId={myMemberId} />
      )}

      {open ? (
        <BattlePanel
          key={open.dbMatchId}
          matchId={open.dbMatchId}
          p1Id={open.p1Id}
          p2Id={open.p2Id}
          myMemberId={myMemberId}
          nameOf={(id) => nameOf(id)}
          socket={socket}
          emit={emit}
          onError={onError}
          onEnded={onRefresh}
          onClose={() => setOpen(null)}
        />
      ) : null}

      <section aria-label="Chaveamento do campeonato">
        <div className={`tournament__bracket${isElimination ? ' tournament__bracket--elimination' : ' tournament__bracket--rr'}`}>
          {tournament.bracket.map((round) => (
            <section key={round.round} className="tournament__round">
              <h2 className="tournament__round-title">
                {roundTitle(tournament.format, round.round, tournament.bracket.length, round.matches.length)}
              </h2>
              <ul className="tournament__matches">
                {round.matches.map((match) => {
                  const startable =
                    match.state === 'READY' && match.player1Id !== null && match.player2Id !== null;
                  const isMyMatch = match.player1Id === myMemberId || match.player2Id === myMemberId;
                  const p1Won = match.winnerId !== null && match.winnerId === match.player1Id;
                  const p2Won = match.winnerId !== null && match.winnerId === match.player2Id;
                  return (
                    <li
                      key={match.id}
                      className={`tournament__match tournament__match--${match.state.toLowerCase()}${isMyMatch ? ' tournament__match--mine' : ''}`}
                    >
                      <div className="tournament__match-head">
                        <span className={MATCH_STATE_BADGE[match.state] ?? 'badge'}>
                          {MATCH_STATE_LABEL[match.state] ?? match.state}
                        </span>
                        {isMyMatch ? <span className="badge badge--accent">Sua partida</span> : null}
                      </div>

                      <div className="tournament__slots">
                        <div className={`tournament__slot${p1Won ? ' is-winner' : ''}${match.winnerId && !p1Won ? ' is-eliminated' : ''}`}>
                          <span className="tournament__player">{nameOf(match.player1Id)}</span>
                          {p1Won ? <Crown size={14} weight="fill" aria-label="Vencedor" /> : null}
                        </div>
                        <div className={`tournament__slot${p2Won ? ' is-winner' : ''}${match.winnerId && !p2Won ? ' is-eliminated' : ''}`}>
                          <span className="tournament__player">{nameOf(match.player2Id)}</span>
                          {p2Won ? <Crown size={14} weight="fill" aria-label="Vencedor" /> : null}
                        </div>
                      </div>

                      {startable ? (
                        <button
                          type="button"
                          className="btn btn--primary btn--small"
                          disabled={starting === match.id}
                          onClick={() =>
                            void openBattle(match.player1Id!, match.player2Id!, match.id)
                          }
                        >
                          <Sword size={14} weight="bold" aria-hidden="true" />
                          {starting === match.id
                            ? 'Abrindo…'
                            : isMyMatch
                              ? 'Jogar batalha'
                              : 'Iniciar e assistir'}
                        </button>
                      ) : match.state === 'IN_PROGRESS' && match.matchId ? (
                        <button
                          type="button"
                          className="btn btn--secondary btn--small"
                          onClick={() =>
                            setOpen({
                              dbMatchId: match.matchId!,
                              p1Id: match.player1Id ?? '',
                              p2Id: match.player2Id ?? '',
                            })
                          }
                        >
                          <Eye size={14} weight="bold" aria-hidden="true" />
                          Assistir
                        </button>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            </section>
          ))}
        </div>
      </section>

      {tournament.standings.length > 0 ? (
        <section className="card">
          <h2 className="section-title">Classificação</h2>
          <div className="tournament__table-scroll" tabIndex={0} role="region" aria-label="Classificação do campeonato">
            <table className="tournament__table">
              <thead>
                <tr>
                  <th>#</th>
                  <th>Jogador</th>
                  <th>Pontos</th>
                  <th>Vitórias</th>
                  <th>Empates</th>
                  <th>Derrotas</th>
                </tr>
              </thead>
              <tbody>
                {tournament.standings.map((row, idx) => (
                  <tr key={row.memberId} className={row.memberId === myMemberId ? 'is-me' : undefined}>
                    <td className="mono">{idx + 1}</td>
                    <td>{nameOf(row.memberId)}</td>
                    <td className="mono">{row.points}</td>
                    <td className="mono">{row.wins}</td>
                    <td className="mono">{row.draws}</td>
                    <td className="mono">{row.losses}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}
    </div>
  );
}
