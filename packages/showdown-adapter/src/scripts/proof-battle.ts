import { SHOWDOWN_FORMAT_ID } from '@pokemon-draft/shared';
import { autoChoose } from '../auto-choose.js';
import { BattleSession } from '../battle.js';
import { checkFormat, formatMetadata } from '../format.js';
import { validateTeam } from '../validator.js';
import { PROOF_TEAM_P1, PROOF_TEAM_P2 } from './proof-teams.js';
import type { BattleSide } from '../types.js';
import type { ChoiceRequestPayload } from '../protocol.js';

/**
 * Prova técnica do simulador (README §21).
 *
 * Executa uma batalha Singles 6v6 real no formato `gen9nationaldexag`:
 * 1. confirma o formato na versão instalada;
 * 2. valida as duas equipes com o TeamValidator;
 * 3. roda a batalha com BattleStream;
 * 4. responde às solicitações de decisão;
 * 5. demonstra a separação entre mensagens públicas e privadas.
 */

const decisions: Record<BattleSide, number> = { p1: 0, p2: 0 };

function chooseFor(side: BattleSide, request: ChoiceRequestPayload): string {
  decisions[side] += 1;
  return autoChoose(request);
}

async function main(): Promise<void> {
  console.log('=== Prova técnica: Pokémon Showdown ===\n');

  const format = checkFormat(SHOWDOWN_FORMAT_ID);
  console.log('1) Formato');
  console.log(`   id=${format.formatId} nome="${format.name}" existe=${format.exists}`);
  console.log(`   esperado="${format.expectedName}" corresponde=${format.matchesExpected}`);

  if (!format.exists || !format.matchesExpected) {
    throw new Error(
      `Formato indisponível ou divergente: esperado "${format.expectedName}", obtido "${format.name}".`,
    );
  }

  console.log('\n2) Validação das equipes (TeamValidator)');
  const validationP1 = validateTeam(PROOF_TEAM_P1, SHOWDOWN_FORMAT_ID);
  const validationP2 = validateTeam(PROOF_TEAM_P2, SHOWDOWN_FORMAT_ID);
  console.log(`   p1 válida=${validationP1.valid} problemas=${validationP1.issues.length}`);
  console.log(`   p2 válida=${validationP2.valid} problemas=${validationP2.issues.length}`);

  for (const issue of [...validationP1.issues, ...validationP2.issues]) {
    console.log(`   - ${issue.raw}`);
  }

  if (!validationP1.valid || !validationP2.valid) {
    throw new Error('Equipes de teste inválidas no formato configurado.');
  }

  console.log('\n3) Execução da batalha');
  const publicLines: string[] = [];
  const privateEvents: Record<BattleSide, string[]> = { p1: [], p2: [] };

  const session = new BattleSession({
    formatId: SHOWDOWN_FORMAT_ID,
    players: [
      { side: 'p1', name: 'Ana', team: PROOF_TEAM_P1 },
      { side: 'p2', name: 'Bruno', team: PROOF_TEAM_P2 },
    ],
    onRequest: (side, request) => chooseFor(side, request),
    onEvent: (event) => {
      if (event.kind === 'public') {
        publicLines.push(String(event.payload.line ?? ''));
      } else {
        privateEvents[event.side].push(event.type);
      }
    },
  });

  const result = await session.run();
  await session.close();

  const metadata = formatMetadata(SHOWDOWN_FORMAT_ID);
  console.log(`   formato=${metadata.formatName} showdown=${metadata.showdownVersion}`);
  console.log(`   vencedor=${result.winner ?? (result.isDraw ? 'empate' : 'nenhum')}`);
  console.log(`   motivo=${result.reason ?? '(não informado)'}`);

  console.log('\n4) Separação público/privado');
  console.log(`   linhas públicas: ${publicLines.length}`);
  console.log(`   eventos privados p1: ${privateEvents.p1?.length ?? 0}`);
  console.log(`   eventos privados p2: ${privateEvents.p2?.length ?? 0}`);
  console.log(`   decisões enviadas p1=${decisions.p1} p2=${decisions.p2}`);

  const leak =
    publicLines.some((line) => line.startsWith('|request|')) ||
    (privateEvents.p1 ?? []).some((type) => type !== 'request' && type !== 'error') ||
    (privateEvents.p2 ?? []).some((type) => type !== 'request' && type !== 'error');

  if (leak) {
    throw new Error('Falha de privacidade: mensagem privada exposta no canal público.');
  }

  if (decisions.p1 === 0 || decisions.p2 === 0) {
    throw new Error('O simulador não solicitou decisões para ambos os lados.');
  }

  console.log('\nProva concluída com sucesso.');
}

main().catch((error: unknown) => {
  console.error('\nProva falhou:', error);
  process.exit(1);
});
