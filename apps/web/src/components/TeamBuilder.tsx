import { useEffect, useState } from 'react';
import {
  CLIENT_EVENTS,
  type RosterView,
  type RoomSnapshot,
  type TeamState,
} from '@pokemon-draft/shared';
import {
  Check,
  CheckCircle,
  Lock,
  Plus,
  ShieldCheck,
  SlidersHorizontal,
  Sparkle,
  Users,
  WarningCircle,
} from '@phosphor-icons/react';
import { createManualPreset, getRoster } from '../api.js';
import type { EmitWithAck } from '../socket.js';
import { PokemonSprite } from './PokemonSprite.js';
import { PokemonTypes } from './PokemonTypes.js';
import './TeamBuilder.css';

interface TeamBuilderProps {
  snapshot: RoomSnapshot;
  myMemberId: string;
  emit: EmitWithAck;
  onError: (message: string) => void;
}

const TEAM_STATE_LABEL: Record<TeamState, string> = {
  INCOMPLETE: 'Incompleta',
  DRAFTING: 'Montando',
  VALIDATING: 'Validando',
  VALID: 'Válida',
  INVALID: 'Inválida',
  CONFIRMED: 'Confirmada',
  FROZEN: 'Congelada',
};

const TEAM_STATE_BADGE: Record<TeamState, string> = {
  INCOMPLETE: 'badge',
  DRAFTING: 'badge badge--accent',
  VALIDATING: 'badge badge--info',
  VALID: 'badge badge--success',
  INVALID: 'badge badge--danger',
  CONFIRMED: 'badge badge--success',
  FROZEN: 'badge badge--info',
};

function ManualPresetForm({
  pokemonId,
  speciesName,
  onCreated,
  onError,
}: {
  pokemonId: string;
  speciesName: string;
  onCreated: (presetId: string) => void;
  onError: (message: string) => void;
}) {
  const [name, setName] = useState('');
  const [moves, setMoves] = useState('');
  const [item, setItem] = useState('');
  const [ability, setAbility] = useState('');
  const [nature, setNature] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(event: React.FormEvent): Promise<void> {
    event.preventDefault();
    const moveList = moves.split(',').map((m) => m.trim()).filter(Boolean);
    if (moveList.length === 0) {
      onError('Informe ao menos um golpe para o preset manual.');
      return;
    }
    setBusy(true);
    try {
      const preset = await createManualPreset(
        pokemonId,
        {
          species: speciesName,
          moves: moveList,
          ...(item.trim() ? { item: item.trim() } : {}),
          ...(ability.trim() ? { ability: ability.trim() } : {}),
          ...(nature.trim() ? { nature: nature.trim() } : {}),
        },
        name.trim() ? name.trim() : undefined,
      );
      onCreated(preset.id);
    } catch (caught) {
      onError(caught instanceof Error ? caught.message : 'Falha ao criar o preset manual.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="team-builder__manual-form" onSubmit={(event) => void submit(event)}>
      <label className="team-builder__manual-field">
        <span className="team-builder__manual-label">Nome do preset</span>
        <input
          className="input team-builder__manual-input"
          name={`preset-name-${pokemonId}`}
          autoComplete="off"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Opcional…"
        />
      </label>
      <label className="team-builder__manual-field">
        <span className="team-builder__manual-label">Golpes (separados por vírgula)</span>
        <input
          className="input team-builder__manual-input"
          name={`preset-moves-${pokemonId}`}
          autoComplete="off"
          value={moves}
          required
          onChange={(e) => setMoves(e.target.value)}
          placeholder="Ex.: Thunderbolt, Volt Switch…"
        />
      </label>
      <div className="team-builder__manual-row">
        <label className="team-builder__manual-field">
          <span className="team-builder__manual-label">Item</span>
          <input
            className="input team-builder__manual-input"
            name={`preset-item-${pokemonId}`}
            autoComplete="off"
            value={item}
            onChange={(e) => setItem(e.target.value)}
            placeholder="Ex.: Leftovers…"
          />
        </label>
        <label className="team-builder__manual-field">
          <span className="team-builder__manual-label">Habilidade</span>
          <input
            className="input team-builder__manual-input"
            name={`preset-ability-${pokemonId}`}
            autoComplete="off"
            value={ability}
            onChange={(e) => setAbility(e.target.value)}
            placeholder="Ex.: Intimidate…"
          />
        </label>
      </div>
      <label className="team-builder__manual-field">
        <span className="team-builder__manual-label">Natureza</span>
        <input
          className="input team-builder__manual-input"
          name={`preset-nature-${pokemonId}`}
          autoComplete="off"
          value={nature}
          onChange={(e) => setNature(e.target.value)}
          placeholder="Ex.: Timid…"
        />
      </label>
      <button type="submit" className="btn btn--secondary team-builder__manual-submit" disabled={busy}>
        {busy ? 'Validando…' : 'Criar e usar preset manual'}
      </button>
    </form>
  );
}

function MoveGrid({ moves }: { moves: string[] }) {
  if (moves.length === 0) return null;
  return (
    <ul className="team-builder__moves" aria-label="Golpes configurados">
      {moves.map((move) => (
        <li key={move} className="team-builder__move-chip mono">
          {move}
        </li>
      ))}
    </ul>
  );
}

export function TeamBuilder({ snapshot, myMemberId, emit, onError }: TeamBuilderProps) {
  const [roster, setRoster] = useState<RosterView | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const myTeam = snapshot.teams.find((team) => team.memberId === myMemberId);
  const frozen = myTeam?.state === 'CONFIRMED' || myTeam?.state === 'FROZEN';

  async function loadRoster(): Promise<void> {
    setLoading(true);
    try {
      setRoster(await getRoster(snapshot.roomId));
    } catch (error) {
      onError(error instanceof Error ? error.message : 'Falha ao carregar o elenco.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadRoster();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [snapshot.roomId]);

  async function selectPreset(pokemonId: string, presetId: string): Promise<void> {
    setBusy(true);
    const ack = await emit(CLIENT_EVENTS.TEAM_SELECT_PRESET, { pokemonId, presetId });
    setBusy(false);
    if (!ack.ok) {
      onError(ack.error.message);
      await loadRoster();
    } else {
      setRoster((current) =>
        current
          ? {
              ...current,
              slots: current.slots.map((slot) =>
                slot.pokemonId === pokemonId ? { ...slot, selectedPresetId: presetId } : slot,
              ),
            }
          : current,
      );
    }
  }

  async function confirmTeam(): Promise<void> {
    if (!myTeam) {
      onError('Sua equipe ainda não foi registrada.');
      return;
    }
    setBusy(true);
    const ack = await emit(CLIENT_EVENTS.TEAM_CONFIRM, { teamVersion: myTeam.version });
    setBusy(false);
    if (!ack.ok) onError(ack.error.message);
  }

  const teamSize = snapshot.rules.teamSize;
  const slots = roster?.slots ?? [];
  const configuredCount = frozen
    ? (myTeam?.slots.length ?? 0)
    : slots.filter((s) => s.selectedPresetId !== null).length;
  const missingCount = Math.max(0, teamSize - configuredCount);
  const configuredPct = Math.min(100, Math.round((configuredCount / Math.max(1, teamSize)) * 100));
  const allSelected = slots.length > 0 && slots.every((slot) => slot.selectedPresetId !== null);
  const confirmedCount = snapshot.teams.filter(
    (team) => team.state === 'CONFIRMED' || team.state === 'FROZEN',
  ).length;
  const confirmedPct = Math.min(
    100,
    Math.round((confirmedCount / Math.max(1, snapshot.members.length)) * 100),
  );

  return (
    <div className="team-builder">
      <div className="team-builder__main">
        <section className="card team-builder__board">
          <div className="team-builder__header">
            <div>
              <h1 className="team-builder__title">Seu time</h1>
              <p className="team-builder__subtitle muted">
                Configure um preset para cada um dos seis Pokémon adquiridos no leilão.
              </p>
            </div>
            <div className="team-builder__status">
              {myTeam ? (
                <span className={TEAM_STATE_BADGE[myTeam.state]}>
                  {frozen ? <Lock size={12} weight="bold" aria-hidden="true" /> : null}
                  {TEAM_STATE_LABEL[myTeam.state]}
                </span>
              ) : null}
              {myTeam?.validated ? (
                <span className="badge badge--success">
                  <ShieldCheck size={12} weight="bold" aria-hidden="true" />
                  Validada
                </span>
              ) : null}
            </div>
          </div>

          {loading && roster === null ? (
            <div className="team-builder__loading">
              <div className="loading">Carregando elenco e presets…</div>
              <div className="team-builder__slots-grid" aria-hidden="true">
                {Array.from({ length: teamSize }, (_, i) => (
                  <div key={i} className="team-builder__slot team-builder__slot--skeleton">
                    <span className="skeleton team-builder__skeleton-head" />
                    <span className="skeleton team-builder__skeleton-body" />
                    <span className="skeleton team-builder__skeleton-foot" />
                  </div>
                ))}
              </div>
            </div>
          ) : roster === null ? (
            <div className="empty">Nenhum Pokémon adquirido para montar o time.</div>
          ) : frozen ? (
            <div className="team-builder__frozen-view">
              <div className="banner banner--success" role="status">
                <span>
                  <CheckCircle size={16} weight="fill" aria-hidden="true" />{' '}
                  Sua equipe está confirmada e congelada para o campeonato.
                </span>
              </div>
              <div className="team-builder__slots-grid">
                {(myTeam?.slots ?? []).map((slot, index) => {
                  const rosterSlot = slots.find((s) => s.pokemonId === slot.pokemonId);
                  const selected = rosterSlot?.presets.find(
                    (p) => p.id === rosterSlot.selectedPresetId || p.name === slot.presetName,
                  );
                  return (
                    <article key={slot.pokemonId} className="team-builder__slot team-builder__slot--configured">
                      <div className="team-builder__slot-header">
                        <span className="team-builder__slot-position mono">Slot {index + 1}</span>
                        <span className="team-builder__slot-status team-builder__slot-status--configured" title="Confirmado">
                          <Check size={14} weight="bold" aria-hidden="true" />
                        </span>
                      </div>
                      <div className="team-builder__slot-body">
                        <div className="team-builder__slot-sprite">
                          <PokemonSprite pokemonId={slot.pokemonId} alt={slot.baseSpecies} size={68} />
                        </div>
                        <div className="team-builder__slot-info">
                          <h2 className="team-builder__slot-species">{slot.baseSpecies}</h2>
                          <div className="team-builder__slot-types">
                            <PokemonTypes pokemonId={slot.pokemonId} />
                          </div>
                        </div>
                      </div>
                      <div className="team-builder__preset">
                        <p className="team-builder__preset-name">{slot.presetName ?? 'Preset confirmado'}</p>
                        {selected ? (
                          <>
                            <div className="team-builder__meta-chips">
                              {selected.set.item ? (
                                <span className="team-builder__meta-chip">
                                  <strong>Item:</strong> {selected.set.item}
                                </span>
                              ) : null}
                              {selected.set.ability ? (
                                <span className="team-builder__meta-chip">
                                  <strong>Hab.:</strong> {selected.set.ability}
                                </span>
                              ) : null}
                              {selected.set.nature ? (
                                <span className="team-builder__meta-chip">
                                  <strong>Nat.:</strong> {selected.set.nature}
                                </span>
                              ) : null}
                            </div>
                            <MoveGrid moves={selected.set.moves} />
                          </>
                        ) : null}
                      </div>
                    </article>
                  );
                })}
              </div>
            </div>
          ) : (
            <>
              <div className="team-builder__slots-grid">
                {Array.from({ length: teamSize }, (_, i) => {
                  const slot = slots[i];
                  if (slot) {
                    const selected = slot.presets.find((p) => p.id === slot.selectedPresetId);
                    const isConfigured = selected !== undefined;
                    return (
                      <article
                        key={slot.pokemonId}
                        className={`team-builder__slot${isConfigured ? ' team-builder__slot--configured' : ' team-builder__slot--incomplete'}`}
                      >
                        <div className="team-builder__slot-header">
                          <span className="team-builder__slot-position mono">Slot {i + 1}</span>
                          <span
                            className={`team-builder__slot-status${isConfigured ? ' team-builder__slot-status--configured' : ' team-builder__slot-status--incomplete'}`}
                            title={isConfigured ? 'Configurado' : 'Pendente de preset'}
                          >
                            {isConfigured ? (
                              <Check size={14} weight="bold" aria-hidden="true" />
                            ) : (
                              <WarningCircle size={14} weight="bold" aria-hidden="true" />
                            )}
                          </span>
                        </div>

                        <div className="team-builder__slot-body">
                          <div className="team-builder__slot-sprite">
                            <PokemonSprite pokemonId={slot.pokemonId} alt={slot.baseSpecies} size={68} />
                          </div>
                          <div className="team-builder__slot-info">
                            <h2 className="team-builder__slot-species">{slot.baseSpecies}</h2>
                            <div className="team-builder__slot-types">
                              <PokemonTypes pokemonId={slot.pokemonId} />
                            </div>
                          </div>
                        </div>

                        <div className="team-builder__preset-select">
                          <label className="field">
                            <span className="field__label">
                              Preset ({slot.presets.length})
                            </span>
                            <select
                              className="select"
                              name={`preset-${slot.pokemonId}`}
                              value={slot.selectedPresetId ?? ''}
                              disabled={busy}
                              onChange={(event) => void selectPreset(slot.pokemonId, event.target.value)}
                            >
                              <option value="" disabled>
                                Escolha um preset…
                              </option>
                              {slot.presets.map((preset) => (
                                <option key={preset.id} value={preset.id}>
                                  {preset.name}
                                </option>
                              ))}
                            </select>
                          </label>
                        </div>

                        <div className="team-builder__preset">
                          {selected ? (
                            <>
                              <div className="team-builder__meta-chips">
                                {selected.set.item ? (
                                  <span className="team-builder__meta-chip">
                                    <strong>Item:</strong> {selected.set.item}
                                  </span>
                                ) : null}
                                {selected.set.ability ? (
                                  <span className="team-builder__meta-chip">
                                    <strong>Hab.:</strong> {selected.set.ability}
                                  </span>
                                ) : null}
                                {selected.set.nature ? (
                                  <span className="team-builder__meta-chip">
                                    <strong>Nat.:</strong> {selected.set.nature}
                                  </span>
                                ) : null}
                              </div>
                              <MoveGrid moves={selected.set.moves} />
                            </>
                          ) : (
                            <p className="team-builder__preset-empty muted">
                              Nenhum preset selecionado.
                            </p>
                          )}
                        </div>

                        <details className="team-builder__manual">
                          <summary className="team-builder__manual-toggle">
                            <SlidersHorizontal size={14} weight="bold" aria-hidden="true" />
                            Criar preset manual
                          </summary>
                          <ManualPresetForm
                            pokemonId={slot.pokemonId}
                            speciesName={slot.presets[0]?.set.species ?? slot.baseSpecies}
                            onError={onError}
                            onCreated={(presetId) => {
                              void loadRoster().then(() => selectPreset(slot.pokemonId, presetId));
                            }}
                          />
                        </details>
                      </article>
                    );
                  }
                  return (
                    <article key={`empty-${i}`} className="team-builder__slot team-builder__slot--empty">
                      <div className="team-builder__slot-header">
                        <span className="team-builder__slot-position mono">Slot {i + 1}</span>
                        <span className="team-builder__slot-status team-builder__slot-status--empty">
                          <Plus size={14} weight="bold" aria-hidden="true" />
                        </span>
                      </div>
                      <div className="team-builder__empty-body">
                        <div className="team-builder__slot-sprite team-builder__slot-sprite--empty" aria-hidden="true">
                          <span className="team-builder__empty-glyph">?</span>
                        </div>
                        <p className="muted">Vaga livre — aguardando aquisição no leilão.</p>
                      </div>
                    </article>
                  );
                })}
              </div>

              <div className="team-builder__actions">
                <button
                  type="button"
                  className="btn btn--primary btn--large"
                  disabled={busy || !allSelected || !myTeam}
                  onClick={() => void confirmTeam()}
                >
                  <Sparkle size={18} weight="fill" aria-hidden="true" />
                  {busy ? 'Confirmando…' : 'Confirmar equipe'}
                </button>
                {!allSelected ? (
                  <span className="muted">Selecione um preset para cada Pokémon antes de confirmar.</span>
                ) : null}
              </div>
            </>
          )}
        </section>
      </div>

      <aside className="team-builder__sidebar" aria-label="Resumo e participantes">
        <section className="card team-builder__summary">
          <h2 className="team-builder__summary-title">Resumo da equipe</h2>
          <div className="team-builder__summary-block">
            <div className="team-builder__summary-stat">
              <span className="team-builder__summary-label">Configurados</span>
              <span className="team-builder__summary-value team-builder__summary-value--good mono">
                {configuredCount}/{teamSize}
              </span>
            </div>
            <div className="progress" aria-label="Progresso de configuração da equipe">
              <span
                className={`progress__bar${configuredCount === teamSize ? ' progress__bar--complete' : ' progress__bar--accent'}`}
                style={{ width: `${configuredPct}%` }}
              />
            </div>
          </div>

          <div className="team-builder__summary-block">
            <div className="team-builder__summary-stat">
              <span className="team-builder__summary-label">Pendentes</span>
              <span
                className={`team-builder__summary-value mono${missingCount > 0 ? ' team-builder__summary-value--warn' : ' team-builder__summary-value--good'}`}
              >
                {missingCount}
              </span>
            </div>
          </div>

          <div className="team-builder__summary-block">
            <div className="team-builder__summary-stat">
              <span className="team-builder__summary-label">Equipes confirmadas</span>
              <span className="team-builder__summary-value mono">
                {confirmedCount}/{snapshot.members.length}
              </span>
            </div>
            <div className="progress" aria-label="Equipes confirmadas na sala">
              <span
                className={`progress__bar${confirmedCount === snapshot.members.length ? ' progress__bar--complete' : ''}`}
                style={{ width: `${confirmedPct}%` }}
              />
            </div>
          </div>

          {myTeam && myTeam.errors.length > 0 ? (
            <div className="team-builder__errors" role="alert" aria-live="polite">
              <p className="team-builder__errors-title">Pendências de validação</p>
              <ul className="team-builder__errors-list">
                {myTeam.errors.map((error, index) => (
                  <li key={index}>{error}</li>
                ))}
              </ul>
            </div>
          ) : null}
        </section>

        <section className="card team-builder__others">
          <h2 className="team-builder__others-title">
            <Users size={16} weight="duotone" aria-hidden="true" />
            Participantes
          </h2>
          <ul className="team-builder__others-list">
            {snapshot.members.map((member) => {
              const team = snapshot.teams.find((entry) => entry.memberId === member.id);
              const isMe = member.id === myMemberId;
              const isConfirmed = team?.state === 'CONFIRMED' || team?.state === 'FROZEN';
              return (
                <li key={member.id} className="team-builder__others-item">
                  <span className="team-builder__others-name">
                    {member.displayName}
                    {isMe ? ' (você)' : ''}
                  </span>
                  <span className={team ? TEAM_STATE_BADGE[team.state] : 'badge'}>
                    {isConfirmed ? <Check size={11} weight="bold" aria-hidden="true" /> : null}
                    {team ? TEAM_STATE_LABEL[team.state] : 'Sem equipe'}
                  </span>
                </li>
              );
            })}
          </ul>
        </section>
      </aside>
    </div>
  );
}
