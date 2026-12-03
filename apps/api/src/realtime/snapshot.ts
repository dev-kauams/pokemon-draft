import type {
  AuctionSnapshot,
  LotState,
  RoomMemberView,
  RoomRules,
  RoomSnapshot,
  TeamSnapshotView,
  TeamState,
} from '@pokemon-draft/shared';
import {
  DEFAULT_INITIAL_BUDGET,
  DEFAULT_LOT_DURATION_SECONDS,
  DEFAULT_MIN_BID,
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
      lots: { orderBy: { id: 'asc' } },
    },
  });
  if (!room) return null;

  const memberIds = room.members.map((m) => m.id);

  // Aquisições: lotes vendidos, com a espécie-base normalizada.
  const soldLots = room.lots.filter((lot) => lot.state === 'SOLD');
  const bidsByLot = await prisma.bid.findMany({
    where: { lotId: { in: soldLots.map((lot) => lot.id) } },
    orderBy: { createdAt: 'asc' },
  });

  const acquiredByMember = new Map<string, Array<{ pokemonId: string; baseSpecies: string }>>();
  for (const lot of soldLots) {
    if (!lot.currentBidderId) continue;
    const list = acquiredByMember.get(lot.currentBidderId) ?? [];
    list.push({ pokemonId: lot.id, baseSpecies: lot.species });
    acquiredByMember.set(lot.currentBidderId, list);
  }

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
  const recentBids = bidsByLot
    .slice(-20)
    .map((bid, index) => ({
      id: bid.id,
      lotId: bid.lotId,
      bidderId: bid.memberId,
      amount: bid.amount,
      sequence: index + 1,
      acceptedAt: bid.createdAt.toISOString(),
    }));

  const auction: AuctionSnapshot = {
    currentLot: activeLot
      ? {
          id: activeLot.id,
          position: room.lots.indexOf(activeLot) + 1,
          state: activeLot.state as LotState,
          pokemonId: activeLot.id,
          pokemonName: activeLot.species,
          baseSpecies: activeLot.species,
          endsAt: activeLot.endsAt ? activeLot.endsAt.toISOString() : null,
          highestBid: activeLot.currentBid > 0 ? activeLot.currentBid : null,
          highestBidderId: activeLot.currentBidderId,
        }
      : null,
    lotQueueLength: queuedLots.length,
    recentBids,
  };

  const teams = await prisma.team.findMany({ where: { roomId } });
  const teamViews: TeamSnapshotView[] = teams.map((team) => ({
    memberId: team.memberId,
    state: team.state as TeamState,
    slots: [],
    validated: team.state === 'VALID' || team.state === 'CONFIRMED' || team.state === 'FROZEN',
    errors: [],
    confirmedAt: null,
  }));

  return {
    roomId: room.id,
    inviteCode: room.code,
    state: room.state as RoomSnapshot['state'],
    rules: buildRoomRules(room.rules),
    members,
    auction,
    teams: teamViews,
    tournament: null,
  };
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
    bidExtensionSeconds: rules.bidExtensionSeconds ?? 5,
    formatId: rules.formatId ?? 'gen9nationaldexag',
    tournamentFormat: rules.tournamentFormat ?? 'ROUND_ROBIN',
  };
}
