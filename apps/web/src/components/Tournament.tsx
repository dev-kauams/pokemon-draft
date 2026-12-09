import { useState } from 'react';
import {
  CLIENT_EVENTS,
  type RoomSnapshot,
  type TournamentFormat,
} from '@pokemon-draft/shared';
import { startMatch } from '../api.js';
import type { EmitWithAck } from '../socket.js';
import type { Socket } from 'socket.io-client';
import { BattlePanel } from './BattlePanel.js';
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

interface OpenBattle {
  dbMatchId: string;
  p1Id: string;
  p2Id: string;
}

/** Preparação do campeonato: formato + início (anfitrião). Fica na tela de equipes. */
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
      <h2 className="section-title">Campeonato</h2>
      {started ? (
        <p className="muted">
          Formato: {FORMAT_LABEL[tournament.format]} · estado: {tournament.state}
        </p>
      ) : me?.isHost ? (
        <>
          <div className="row-actions">
            <label>
              Formato{' '}
              <select
                className="select"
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
              {tournament ? `Formato: ${FORMAT_LABEL[tournament.format]}` : 'Configurar formato'}
            </button>
            <button
              type="button"
              className="btn btn--primary"
              disabled={busy || !canStart}
              onClick={() => void start()}
            >
              Iniciar campeonato
            </button>
          </div>
          <p className="muted">
            Equipes confirmadas: {confirmedCount}/{snapshot.members.length}. O início exige
            todas as equipes confirmadas.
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

  return (
    <div className="tournament">
      {tournament.championId ? (
        <div className="banner banner--success" role="status">
          <strong>Campeão: {nameOf(tournament.championId)}</strong>
        </div>
      ) : null}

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

      {tournament.bracket.map((round) => (
        <section key={round.round} className="card">
          <h2 className="section-title">
            {tournament.format === 'ELIMINATION'
              ? round.round === tournament.bracket.length &&
                tournament.bracket.length > 1
                ? 'Final'
                : `Rodada ${round.round}`
              : `Rodada ${round.round}`}
          </h2>
          <ul className="tournament__matches">
            {round.matches.map((match) => {
              const startable =
                match.state === 'READY' && match.player1Id !== null && match.player2Id !== null;
              return (
                <li key={match.id} className="tournament__match">
                  <span>{nameOf(match.player1Id)}</span>
                  <span className="muted">vs</span>
                  <span>{nameOf(match.player2Id)}</span>
                  <span className="badge">{MATCH_STATE_LABEL[match.state] ?? match.state}</span>
                  {match.winnerId ? (
                    <strong className="tournament__winner">Venceu: {nameOf(match.winnerId)}</strong>
                  ) : null}
                  {startable ? (
                    <button
                      type="button"
                      className="btn btn--primary"
                      disabled={starting === match.id}
                      onClick={() =>
                        void openBattle(match.player1Id!, match.player2Id!, match.id)
                      }
                    >
                      {match.player1Id === myMemberId || match.player2Id === myMemberId
                        ? 'Jogar batalha'
                        : 'Iniciar e assistir'}
                    </button>
                  ) : match.state === 'IN_PROGRESS' && match.matchId ? (
                    <button
                      type="button"
                      className="btn"
                      onClick={() =>
                        setOpen({
                          dbMatchId: match.matchId!,
                          p1Id: match.player1Id ?? '',
                          p2Id: match.player2Id ?? '',
                        })
                      }
                    >
                      Assistir
                    </button>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </section>
      ))}

      {tournament.standings.length > 0 ? (
        <section className="card">
          <h2 className="section-title">Classificação</h2>
          <table className="tournament__table">
            <thead>
              <tr>
                <th>Jogador</th>
                <th>Pontos</th>
                <th>Vitórias</th>
                <th>Empates</th>
                <th>Derrotas</th>
              </tr>
            </thead>
            <tbody>
              {tournament.standings.map((row) => (
                <tr key={row.memberId} className={row.memberId === myMemberId ? 'is-me' : undefined}>
                  <td>{nameOf(row.memberId)}</td>
                  <td>{row.points}</td>
                  <td>{row.wins}</td>
                  <td>{row.draws}</td>
                  <td>{row.losses}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      ) : null}
    </div>
  );
}
