import type { RoomSnapshot } from '@pokemon-draft/shared';
import { Crown, Medal, Trophy } from '@phosphor-icons/react';
import { PokemonSprite } from './PokemonSprite.js';
import './Results.css';

/** Resumo do campeonato concluído. Exibe apenas resultados e equipes do snapshot. */
export function Results({ snapshot, myMemberId }: { snapshot: RoomSnapshot; myMemberId: string }) {
  const tournament = snapshot.tournament;
  const championId = tournament?.championId ?? null;
  const nameOf = (id: string | null | undefined) =>
    id ? (snapshot.members.find((member) => member.id === id)?.displayName ?? '—') : '—';

  if (!tournament || !championId) return null;

  const finalMatch = tournament.bracket
    .at(-1)
    ?.matches.find((match) => match.winnerId === championId);
  const runnerUpId = finalMatch
    ? (finalMatch.player1Id === championId ? finalMatch.player2Id : finalMatch.player1Id)
    : (tournament.standings.find((row) => row.memberId !== championId)?.memberId ?? null);
  const championTeam = snapshot.teams.find((team) => team.memberId === championId);

  return (
    <div className="results">
      <section className="results__hero" aria-labelledby="results-title">
        <div className="results__trophy" aria-hidden="true">
          <Trophy size={38} weight="fill" />
        </div>
        <p className="results__label">Campeão do draft</p>
        <h1 id="results-title" className="results__champion">{nameOf(championId)}</h1>
        {championId === myMemberId ? (
          <span className="badge badge--accent">
            <Crown size={12} weight="fill" aria-hidden="true" />
            Sua vitória
          </span>
        ) : null}
        {championTeam && championTeam.slots.length > 0 ? (
          <ol className="results__champion-team" aria-label={`Equipe campeã de ${nameOf(championId)}`}>
            {championTeam.slots.map((slot) => (
              <li key={slot.pokemonId} className="results__pedestal" title={slot.presetName ?? slot.baseSpecies}>
                <PokemonSprite pokemonId={slot.pokemonId} alt={slot.baseSpecies} size={64} />
                <span>{slot.baseSpecies}</span>
              </li>
            ))}
          </ol>
        ) : null}
        {runnerUpId ? (
          <p className="results__runner-up">
            <Medal size={16} weight="duotone" aria-hidden="true" />
            Finalista: <strong>{nameOf(runnerUpId)}</strong>
          </p>
        ) : null}
      </section>

      {snapshot.teams.some((team) => team.slots.length > 0) ? (
        <section className="card results__teams">
          <div className="section-header">
            <div className="section-header__copy">
              <h2 className="section-header__title">Equipes do campeonato</h2>
              <p className="section-header__description">Os seis Pokémon e presets utilizados por cada participante.</p>
            </div>
          </div>
          <div className="results__teams-grid">
            {snapshot.teams.map((team) => {
              const isChamp = team.memberId === championId;
              const isRunnerUp = team.memberId === runnerUpId;
              return (
                <article
                  key={team.memberId}
                  className={`results__team${isChamp ? ' results__team--champion' : ''}`}
                >
                  <div className="results__team-head">
                    <h3>
                      {nameOf(team.memberId)}
                      {team.memberId === myMemberId ? ' (você)' : ''}
                    </h3>
                    {isChamp ? (
                      <span className="badge badge--accent">
                        <Crown size={11} weight="fill" aria-hidden="true" />
                        Campeão
                      </span>
                    ) : isRunnerUp ? (
                      <span className="badge badge--info">Finalista</span>
                    ) : null}
                  </div>
                  <ol>
                    {team.slots.map((slot) => (
                      <li key={slot.pokemonId}>
                        <span className="results__mini-frame">
                          <PokemonSprite pokemonId={slot.pokemonId} alt={slot.baseSpecies} size={36} />
                        </span>
                        <div>
                          <strong>{slot.baseSpecies}</strong>
                          <span>{slot.presetName ?? 'Preset não informado'}</span>
                        </div>
                      </li>
                    ))}
                  </ol>
                </article>
              );
            })}
          </div>
        </section>
      ) : null}
    </div>
  );
}
