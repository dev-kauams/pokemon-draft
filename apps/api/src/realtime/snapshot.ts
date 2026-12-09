import type {
  AuctionSnapshot,
  LotState,
  RoomMemberView,
  RoomRules,
  RoomSnapshot,
  StandingView,
  TeamSnapshotView,
  TeamState,
  TournamentSnapshot,
} from '@pokemon-draft/shared';
import type { BracketMatch } from '@pokemon-draft/domain';
import {
  DEFAULT_BID_EXTENSION_SECONDS,
  DEFAULT_BID_EXTENSION_WINDOW_SECONDS,
  DEFAULT_INITIAL_BUDGET,
  DEFAULT_LOT_DURATION_SECONDS,
  DEFAULT_MIN_BID,
  DEFAULT_UNSOLD_LOT_MAX_RETRIES,
  MAX_PARTICIPANTS,
  TEAM_SIZE,
} from '@pokemon-draft/shared';
import { getPrisma } from '../lib/prisma.js';
import type { PrismaClient } from '../lib/prisma.js';

/**
 * Monta o snapshot autoritativo da sala a partir do banco (README §7).
 *
 * O snapshot é a única fonte de verdade enviada ao cliente; nada de estado de
 * processo. Cada membro aparece com os dados derivados das acquisitions
 * (times/lotes) do próprio banco.
 */

export interface SnapshotOptions {
  prisma?: PrismaClient;
  /** Ids de membrosconsiderados conectados (geralmente as sockets ativas). */
  connectedMemberIds?: ReadonlySet<string>;
}

export async function buildRoomSnapshot(
  roomId: string,
  options: SnapshotOptions = {},
): Promise<RoomSnapshot | null> {
  const prisma = options.prisma ?? getPrisma();

  const room = await prisma.room.findUnique({
    where: { id: roomId },
    include: {
      members: { orderBy: { joinedAt: 'asc' } },
      lots: { orderBy: { position: 'asc' } },
    },
  });
  if (!room) return null;

  // Aquisições: lotes vendidos, com a espécie-base normalizada (RF-06).
  const soldLots = room.lots.filter((lot) => lot.state === 'SOLD');
  const acquiredByMember = new Map<string, Array<{ pokemonId: string; baseSpecies: string }>>();
  for (const lot of soldLots) {
    if (!lot.winnerId) continue;
    const list = acquiredByMember.get(lot.winnerId) ?? [];
    list.push({ pokemonId: lot.pokemonId, baseSpecies: lot.baseSpecies });
    acquiredByMember.set(lot.winnerId, list);
  }

  // Histórico recente de lances (RF-15): todos os lotes, ordem de aceitação.
  const recentBidRows = await prisma.bid.findMany({
    where: { lot: { roomId } },
    orderBy: [{ acceptedAt: 'asc' }, { id: 'asc' }],
  });

  const connected = options.connectedMemberIds ?? new Set<string>();

  const members: RoomMemberView[] = room.members.map((member, index) => {
    const acquired = acquiredByMember.get(member.id) ?? [];
    return {
      id: member.id,
      displayName: `Jogador ${index + 1}`,
      isHost: index === 0,
      isReady: member.ready,
      isConnected: connected.has(member.id),
      balance: member.balance,
      acquiredCount: acquired.length,
      acquiredPokemon: acquired,
    };
  });

  const activeLot = room.lots.find((lot) => lot.state === 'ACTIVE') ?? null;
  const queuedLots = room.lots.filter((lot) => lot.state === 'QUEUED');
  const recentBids = recentBidRows
    .slice(-20)
    .map((bid) => ({
      id: bid.id,
      lotId: bid.lotId,
      bidderId: bid.memberId,
      amount: bid.amount,
      sequence: bid.sequence,
      acceptedAt: bid.acceptedAt.toISOString(),
    }));

  const auction: AuctionSnapshot = {
    currentLot: activeLot
      ? {
          id: activeLot.id,
          position: activeLot.position + 1,
          state: activeLot.state as LotState,
          pokemonId: activeLot.pokemonId,
          pokemonName: activeLot.species,
          baseSpecies: activeLot.baseSpecies,
          endsAt: activeLot.endsAt ? activeLot.endsAt.toISOString() : null,
          highestBid: activeLot.currentBid > 0 ? activeLot.currentBid : null,
          highestBidderId: activeLot.currentBidderId,
          minBid: activeLot.minBid,
          extensionCount: activeLot.extensionCount,
          retryCount: activeLot.retryCount,
        }
      : null,
    lotQueueLength: queuedLots.length,
    recentBids,
  };

  const teamRows = await prisma.team.findMany({
    where: { roomId },
    include: { slots: { include: { preset: true } } },
  });
  const teamViews: TeamSnapshotView[] = teamRows.map((team) => ({
    memberId: team.memberId,
    state: team.state as TeamState,
    slots: team.slots.map((slot) => ({
      pokemonId: slot.pokemonId,
      baseSpecies: slot.baseSpecies,
      presetId: slot.presetId,
      presetName: slot.preset?.name ?? null,
    })),
    validated: team.state === 'VALID' || team.state === 'CONFIRMED' || team.state === 'FROZEN',
    errors: Array.isArray(team.errors)
      ? team.errors.filter((entry): entry is string => typeof entry === 'string')
      : [],
    confirmedAt: team.confirmedAt ? team.confirmedAt.toISOString() : null,
    version: team.version,
  }));

  // Torneio persistido: chave e classificação (README RF-22 a RF-25).
  const tournamentRow = await prisma.tournament.findUnique({
    where: { roomId: room.id },
    include: { matches: { orderBy: [{ round: 'asc' }, { createdAt: 'asc' }] } },
  });

  const tournament: TournamentSnapshot | null = tournamentRow
    ? {
        format: tournamentRow.format as TournamentSnapshot['format'],
        state: tournamentRow.state,
        championId: tournamentRow.championId,
        bracket: readBracket(tournamentRow.bracket).rounds.map((round, index) => ({
          round: index + 1,
          matches: round.map((match) => {
            const persisted = tournamentRow.matches.find(
              (entry) => entry.bracketMatchId === match.id,
            );
            return {
              id: match.id,
              matchId: persisted?.id ?? null,
              player1Id: match.player1Id,
              player2Id: match.player2Id,
              state: persisted?.state ?? 'PENDING',
              winnerId: persisted?.winnerId ?? null,
            };
          }),
        })),
        standings: readStandings(tournamentRow.standings),
      }
    : null;

  return {
    roomId: room.id,
    inviteCode: room.code,
    state: room.state as RoomSnapshot['state'],
    rules: buildRoomRules(room.rules),
    members,
    auction,
    teams: teamViews,
    tournament,
  };
}

/** Lê a chave persistida do torneio. */
function readBracket(value: unknown): { rounds: BracketMatch[][] } {
  const parsed = (value ?? {}) as { rounds?: BracketMatch[][] };
  return { rounds: Array.isArray(parsed.rounds) ? parsed.rounds : [] };
}

/** Lê a classificação persistida do torneio. */
function readStandings(value: unknown): StandingView[] {
  if (!Array.isArray(value)) return [];
  return value.filter(
    (entry): entry is StandingView =>
      typeof entry === 'object' && entry !== null && typeof (entry as StandingView).memberId === 'string',
  );
}

export function buildRoomRules(stored: unknown): RoomRules {
  const rules = (stored ?? {}) as Partial<RoomRules>;
  return {
    name: rules.name ?? 'Sala de Draft',
    maxParticipants: rules.maxParticipants ?? MAX_PARTICIPANTS,
    initialBudget: rules.initialBudget ?? DEFAULT_INITIAL_BUDGET,
    teamSize: rules.teamSize ?? TEAM_SIZE,
    minBid: rules.minBid ?? DEFAULT_MIN_BID,
    lotDurationSeconds: rules.lotDurationSeconds ?? DEFAULT_LOT_DURATION_SECONDS,
    bidExtensionSeconds: rules.bidExtensionSeconds ?? DEFAULT_BID_EXTENSION_SECONDS,
    bidExtensionWindowSeconds:
      rules.bidExtensionWindowSeconds ?? DEFAULT_BID_EXTENSION_WINDOW_SECONDS,
    unsoldLotMaxRetries: rules.unsoldLotMaxRetries ?? DEFAULT_UNSOLD_LOT_MAX_RETRIES,
    formatId: rules.formatId ?? 'gen9nationaldexag',
    tournamentFormat: rules.tournamentFormat ?? 'ROUND_ROBIN',
  };
}
