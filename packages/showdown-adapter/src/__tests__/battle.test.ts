import { describe, expect, it } from 'vitest';
import { SHOWDOWN_FORMAT_ID } from '@pokemon-draft/shared';
import { autoChoose } from '../auto-choose.js';
import { BattleSession } from '../battle.js';
import { PROOF_TEAM_P1, PROOF_TEAM_P2 } from '../scripts/proof-teams.js';
import type { BattleSide } from '../types.js';

describe('BattleSession (README RF-26 a RF-31)', () => {
  it('executa uma batalha real até o resultado final', async () => {
    const publicLines: string[] = [];
    const privateTypes: Record<string, string[]> = { p1: [], p2: [] };

    const session = new BattleSession({
      formatId: SHOWDOWN_FORMAT_ID,
      players: [
        { side: 'p1', name: 'Ana', team: PROOF_TEAM_P1 },
        { side: 'p2', name: 'Bruno', team: PROOF_TEAM_P2 },
      ],
      onRequest: (side: BattleSide, request) => autoChoose(request),
      onEvent: (event) => {
        if (event.kind === 'public') publicLines.push(String(event.payload.line ?? ''));
        else privateTypes[event.side].push(event.type);
      },
    });

    const result = await session.run();
    await session.close();

    expect(result.winner === 'p1' || result.winner === 'p2' || result.isDraw).toBe(true);
    expect(publicLines.length).toBeGreaterThan(0);
    expect(result.log.length).toBeGreaterThan(0);
  }, 120_000);

  it('não envia solicitação privada pelo canal público', async () => {
    const publicLines: string[] = [];
    const privateTypes: Record<string, string[]> = { p1: [], p2: [] };

    const session = new BattleSession({
      formatId: SHOWDOWN_FORMAT_ID,
      players: [
        { side: 'p1', name: 'Ana', team: PROOF_TEAM_P1 },
        { side: 'p2', name: 'Bruno', team: PROOF_TEAM_P2 },
      ],
      onRequest: (side: BattleSide, request) => autoChoose(request),
      onEvent: (event) => {
        if (event.kind === 'public') publicLines.push(String(event.payload.line ?? ''));
        else privateTypes[event.side].push(event.type);
      },
    });

    await session.run();
    await session.close();

    expect(publicLines.some((line) => line.startsWith('|request|'))).toBe(false);
    expect(privateTypes.p1?.length).toBeGreaterThan(0);
    expect(privateTypes.p2?.length).toBeGreaterThan(0);
  }, 120_000);
});
