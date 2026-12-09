import { useEffect, useState } from 'react';
import {
  CLIENT_EVENTS,
  type PresetView,
  type RosterView,
  type RoomSnapshot,
  type TeamState,
} from '@pokemon-draft/shared';
import { createManualPreset, getRoster } from '../api.js';
import type { EmitWithAck } from '../socket.js';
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

function presetSummary(preset: PresetView): string {
  const parts = [preset.set.moves.join(', ')];
  if (preset.set.item) parts.push(`item: ${preset.set.item}`);
  if (preset.set.ability) parts.push(`habilidade: ${preset.set.ability}`);
  if (preset.set.nature) parts.push(`natureza: ${preset.set.nature}`);
  return parts.join(' · ');
}

/** Preset manual alternativo (RF-18): validado pelo simulador no backend. */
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
    <form className="team-builder__manual" onSubmit={(event) => void submit(event)}>
      <label>
        Nome do preset
        <input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="Opcional" />
      </label>
      <label>
        Golpes (separados por vírgula)
        <input className="input" value={moves} required onChange={(e) => setMoves(e.target.value)} placeholder="Ex.: Thunderbolt, Volt Switch" />
      </label>
      <label>
        Item
        <input className="input" value={item} onChange={(e) => setItem(e.target.value)} />
      </label>
      <label>
        Habilidade
        <input className="input" value={ability} onChange={(e) => setAbility(e.target.value)} />
      </label>
      <label>
        Natureza
        <input className="input" value={nature} onChange={(e) => setNature(e.target.value)} placeholder="Ex.: Timid" />
      </label>
      <button type="submit" className="btn" disabled={busy}>
        {busy ? 'Validando…' : 'Criar e usar preset manual'}
      </button>
    </form>
  );
}

export function TeamBuilder({ snapshot, myMemberId, emit, onError }: TeamBuilderProps) {
  const [roster, setRoster] = useState<RosterView | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const myTeam = snapshot.teams.find((team) => team.memberId === myMemberId);
  const frozen = myTeam?.state === 'CONFIRMED' || myTeam?.state === 'FROZEN';
  const nameOf = (id: string) =>
    snapshot.members.find((member) => member.id === id)?.displayName ?? '—';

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
    // Carrega uma vez ao entrar na tela; mudanças depois vêm pelo snapshot.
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

  const allSelected =
    roster !== null &&
    roster.slots.length > 0 &&
    roster.slots.every((slot) => slot.selectedPresetId !== null);

  return (
    <div className="team-builder">
      <section className="card">
        <h2 className="section-title">Seu time</h2>
        <p className="muted">
          Estado: <strong>{myTeam ? TEAM_STATE_LABEL[myTeam.state] : '—'}</strong>
          {myTeam?.validated ? ' · validada pelo formato' : ''}
          {myTeam && myTeam.errors.length > 0 ? (
            <>
              {' · '}erros: {myTeam.errors.join('; ')}
            </>
          ) : null}
        </p>

        {loading && roster === null ? (
          <p className="muted">Carregando elenco e presets…</p>
        ) : roster === null || roster.slots.length === 0 ? (
          <div className="empty">Nenhum Pokémon adquirido para montar o time.</div>
        ) : frozen ? (
          <ul className="team-builder__frozen">
            {(myTeam?.slots ?? []).map((slot) => (
              <li key={slot.pokemonId}>
                <strong>{slot.baseSpecies}</strong>
                <span className="muted"> — preset: {slot.presetName ?? '—'}</span>
              </li>
            ))}
          </ul>
        ) : (
          <>
            <ul className="team-builder__slots">
              {roster.slots.map((slot) => {
                const selected = slot.presets.find((p) => p.id === slot.selectedPresetId);
                return (
                  <li key={slot.pokemonId} className="team-builder__slot">
                    <label>
                      <span className="team-builder__species">{slot.baseSpecies}</span>
                      <select
                        className="select team-builder__select"
                        value={slot.selectedPresetId ?? ''}
                        disabled={busy}
                        onChange={(event) => void selectPreset(slot.pokemonId, event.target.value)}
                      >
                        <option value="" disabled>
                          Escolha um preset
                        </option>
                        {slot.presets.map((preset) => (
                          <option key={preset.id} value={preset.id}>
                            {preset.name}
                          </option>
                        ))}
                      </select>
                    </label>
                    {selected ? (
                      <span className="muted team-builder__summary">{presetSummary(selected)}</span>
                    ) : (
                      <span className="muted team-builder__summary">Nenhum preset escolhido.</span>
                    )}
                    <details>
                      <summary className="muted">Criar preset manual</summary>
                      <ManualPresetForm
                        pokemonId={slot.pokemonId}
                        speciesName={slot.presets[0]?.set.species ?? slot.baseSpecies}
                        onError={onError}
                        onCreated={(presetId) => {
                          void loadRoster().then(() => selectPreset(slot.pokemonId, presetId));
                        }}
                      />
                    </details>
                  </li>
                );
              })}
            </ul>
            <div className="row-actions">
              <button
                type="button"
                className="btn btn--primary"
                disabled={busy || !allSelected || !myTeam}
                onClick={() => void confirmTeam()}
              >
                Confirmar equipe
              </button>
              {!allSelected ? (
                <span className="muted">Escolha um preset para cada Pokémon.</span>
              ) : null}
            </div>
          </>
        )}
      </section>

      <section className="card">
        <h2 className="section-title">Equipes dos participantes</h2>
        <ul className="team-builder__others">
          {snapshot.members.map((member) => {
            const team = snapshot.teams.find((entry) => entry.memberId === member.id);
            return (
              <li key={member.id}>
                {member.displayName}
                {member.id === myMemberId ? ' (você)' : ''}:{' '}
                <strong>{team ? TEAM_STATE_LABEL[team.state] : 'Sem equipe'}</strong>
              </li>
            );
          })}
        </ul>
        <p className="muted">
          {nameOf(myMemberId)}: as equipes confirmadas são congeladas e não podem mais mudar.
        </p>
      </section>
    </div>
  );
}
