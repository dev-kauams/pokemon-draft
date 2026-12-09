# Plano de desenvolvimento

> Ajustado ao estado real do repositório (auditoria de 2026-12-01: repositório vazio,
> apenas `README.md`). As fases do README §13 são respeitadas; a ordem abaixo reflete
> as dependências entre módulos.

## Fase 0 — Auditoria e contratos (concluída)

- [x] Auditoria do repositório: vazio, sem `package.json` nem código.
- [x] Estrutura base do monorepo pnpm (`apps/api`, `packages/shared`, `packages/domain`,
      `packages/showdown-adapter`).
- [x] Contratos compartilhados: estados, DTOs, constantes, nomes de eventos, formato de ack.
- [x] Regras puras de domínio: lance máximo (RF-10), validação de lance (RF-09),
      exclusividade de espécie-base (RF-06), chave de eliminação (RF-23),
      pontuação e desempates (RF-24).
- [x] Verificação de ambiente com Zod (README §17).
- [x] Prova técnica do simulador: formato, `TeamValidator`, `BattleStream`,
      separação público/privado.
- [x] `pnpm -r build` / `typecheck` / `test` verdes e `pnpm proof:battle` executável.
## Fase 1 — Infraestrutura mínima

- [x] PostgreSQL + Prisma: schema inicial e migrations.
      `prisma@7.10.1` (versão estável pinada; `latest` no npm é `8.0.0-rc.36`).
      Modelos: `Room`, `Member`, `Lot`, `Bid`, `LedgerEntry`, `Team`, `Preset`,
      `Match`, `Tournament`. Migration `20261201000000_init` aplicada e sem drift.
- [x] Socket.IO no `apps/api` com namespace de sala.
      Namespace `/room`, path `/socket.io`, autenticação pelo cookie `pd_session`,
      validação de origem (`WEB_ORIGIN`), autorização por evento e snapshot
      autoritativo. Eventos `room:join` e `room:ready` implementados; falta o
      lobby completo (remoção, fechamento, início do leilão) e a reconexão.
- [x] Sessão de convidado (token opaco, hash no banco).
      Token de 256 bits em cookie `HttpOnly`/`SameSite=Lax`/`Secure` (produção);
      o banco guarda apenas `HMAC-SHA256(SESSION_SECRET, token)`. Validade 7 dias.
- [x] Rotas HTTP de sessão e sala com rate limit e validação Zod.
      Limite global (120/min) e limites por rota (criar sala 20/min, entrar em sala
      10/min). As rotas são declaradas em um plugin carregado **depois** do
      `@fastify/rate-limit`, porque o hook `onRoute` do limitador roda de forma
      síncrona na declaração da rota —_declaração anterior ao carregamento do
      plugin ficaria sem limite_.
- [x] Frontend React + Vite com design tokens e layout base.
      `apps/web` ligado à API real: sessão de convidado, criar/entrar em
      sala, lobby, leilão, Team Builder, preparação do campeonato, chave,
      batalha e resultado. CSS próprio por componente (BEM + nesting, sem
      CSS Modules), tokens globais em `styles/tokens.css`, proxy do Vite
      para a API (HTTP e WebSocket) em desenvolvimento. O snapshot
      autoritativo é a única fonte do estado; o frontend apenas renderiza e
      emite comandos com ack.
- [x] Pipeline de testes/lint/typecheck no CI.
      `.github/workflows/ci.yml`: PostgreSQL 17 como serviço, migrations,
      `pnpm -r typecheck`, `pnpm -r build` e `pnpm -r test` (inclui os testes
      de integração contra o banco real).

## Fase 2 — Catálogo e sala

- [x] Importação do Dex: espécies/formas, espécie-base normalizada.
      `showdown-adapter/src/dex.ts` expõe o `Dex` instalado;
      `apps/api/src/lib/catalog.ts` indexa as 1517 espécies/formas do
      National Dex em `PokemonCatalog` (import idempotente por `upsert`).
      Comando: `pnpm --filter @pokemon-draft/api run catalog:import`.
- [x] Relatório de cobertura do catálogo (README RF-05).
      `GET /api/pokemon/coverage`: 1517 catalogadas, 1196 elegíveis,
      1196 com preset validado, 0 pendências.
- [x] Estrutura versionada de presets com validação pelo `TeamValidator`.
      `Preset` versionado (`version`, `source`, `isAutomatic`, `validatedAt`)
      com set completo; todo preset é validado antes de ser persistido.
      Presets manuais alternativos ainda não existem.
- [x] Rotas de catálogo: `GET /api/pokemon` (pesquisa),
      `GET /api/pokemon/coverage`, `GET /api/pokemon/:pokemonId`.
- [x] Criar/entrar em sala, código de convite, prontidão, remoção no lobby.
      Criar e entrar em sala por HTTP; prontidão, remoção de participante
      (`room:remove-member`, só o anfitrião e só no lobby) e fechamento da
      sala (`room:close` → `CANCELLED`) por Socket.IO com snapshot broadcast.
      O removido recebe `system:error` `REMOVED_FROM_ROOM` e é desconectado.
- [x] Snapshot autoritativo e reconexão.
      Snapshot emitido em `room:join`/`room:ready`/acks e a cada 30 s pelo
      gateway para salas com sockets conectados; presença (`isConnected`)
      calculada dos sockets reais do canal. Reconexão = novo socket +
      `room:join` idempotente (testado na Fase 7; o frontend reentra sozinho).

## Fase 3 — Leilão funcional

- [x] Fila de lotes persistida, um lote ativo por sala.
      `Lot` ganha `position`, `pokemonId`, `baseSpecies`, `minBid`, `retryCount`
      e estados `QUEUED | ACTIVE | SOLD | UNSOLD`. A fila é criada a partir do
      catálogo elegível (`catalog:import`), com **um lote por espécie-base** —
      a exclusividade de sala (RF-06) fica garantida pela própria fila.
      Só o anfitrião inicia o leilão (`auction:start`), com todos prontos.
- [x] Lances com idempotência (`operationId`) e ordem serializável.
      `Bid.operationId` é único; o comando repetido devolve o lance aceito
      (`idempotentReplay`). `Bid.sequence` é único por lote (`@@unique`) e
      grava a ordem de aceitação; a transação roda em `Serializable` e
      confirma o lance com compare-and-swap em `Lot.currentBid` — lance
      concorrente é revalidado, nunca aceito sobre um estado obsoleto.
- [x] Cronômetro autoritativo (`endsAt`) com extensão no período final.
      O ticker do runtime (`apps/api/src/auction/runtime.ts`) fecha os lotes
      expirados a cada segundo; `closeLot` é idempotente (CAS em
      `state = 'ACTIVE'`). Lance aceito na janela final soma a extensão ao
      prazo e transmite `auction:timer-updated`.
- [x] Liquidação transacional: débito, ledger, aquisição, reserva de espécie-base.
      A liquidação debita o saldo uma única vez, grava `LedgerEntry` `DEBIT`,
      marca o lote `SOLD` com vencedor e preço final, e vincula a espécie-base
      ao vencedor. A exclusividade é revalidada na transação.
- [x] Fila de lotes não vendidos sem loop infinito.
      Lote sem lance volta ao fim da fila com `retryCount`++; ao passar de
      `unsoldLotMaxRetries` (padrão 2) é descartado como `UNSOLD`. Fila
      esgotada com vagas em aberto pausa a sala (`PAUSED`); com todos
      completos, a sala vai para `TEAM_BUILD` (RF-14).

## Fase 4 — Presets e Team Builder

- [x] Seleção de preset por slot adquirido.
      O slot nasce da **aquisição** (lote `SOLD` com `winnerId`): `TeamService`
      semeia `TeamSlot` a partir dos lotes vendidos e só aceita preset de
      espécie **adquirida** e **validada** (`checkPresetSelection` no domínio).
      A escolha é livre e trocável antes da confirmação
      (`team:select-preset` no Socket.IO; `GET /api/rooms/:roomId/roster` devolve
      o elenco com os presets disponíveis por espécie).
- [x] Validação da equipe (6 Pokémon, pertencimento, sem espécie-base duplicada).
      Duas camadas: regras puras de domínio (`validateTeamComposition` em
      `packages/domain/src/team/team.ts` — exatamente 6, pertencimento, preset
      escolhido, espécie-base única) e o `TeamValidator` do formato
      (`validateTeam` no adaptador), que é a autoridade final de legalidade.
- [x] Snapshot imutável de equipe com versão de formato/preset/Showdown.
      A confirmação (`team:confirm` / `POST /api/rooms/:roomId/teams/confirm`)
      revalida, congela os seis sets em `Team.sets` e grava `formatId`,
      `showdownVersion` e a versão de cada preset usado. Depois de `CONFIRMED`
      a equipe é imutável (nova seleção → `CONFLICT`). Concorrência protegida
      por `teamVersion` (versão desatualizada → `CONFLICT`).

## Fase 5 — Batalha Showdown

- [x] `BattleSession` executando batalha real com eventos normalizados.
- [x] Separação rigorosa entre dados públicos e privados por lado (verificado na prova).
- [x] Fluxo de decisões validado (`isChoiceAllowed`, idempotência por `operationId`).
- [x] Integração do `BattleSession` com o backend e persistência do resultado/log bruto.
      `BattleService` (`apps/api/src/battle/service.ts`) inicia o confronto com as
      equipes **congeladas** (`POST /api/rooms/:roomId/matches`), revalida os sets no
      `TeamValidator` e roda a batalha em segundo plano. As decisões chegam pelo
      Socket.IO (`battle:choose`), validadas contra a solicitação vigente
      (`isChoiceAllowed`), e a solicitação privada vai só para o lado
      (`battle:private-request`). O resultado é gravado **uma única vez**
      (compare-and-swap em `Match.state`) com o log bruto em `Match.resultJson`.

## Fase 6 — Campeonatos

- [x] Gerador de eliminação direta com byes no `domain`.
- [x] Pontos corridos e desempate por mini-campeonato do grupo empatado.
- [x] Persistência do torneio, geração da chave a partir do estado do banco e
      atualização idempotente da classificação.
      `TournamentService` (`apps/api/src/tournament/service.ts`) escolhe o formato
      antes do início (`POST /api/rooms/:roomId/tournament`) e o **trava** quando a
      primeira partida começa. O início (`POST /api/rooms/:roomId/tournament/start`)
      gera a chave — eliminação direta com bye ou pontos corridos pelo método do
      círculo — a partir dos membros da sala com **equipe confirmada**, e persiste
      chave, participantes e classificação junto com as partidas da primeira
      rodada. O resultado só conta uma vez: `Match.resultAppliedAt` faz o
      compare-and-swap no banco e a regra de domínio barra a repetição. A
      classificação é atualizada quando a batalha termina (`onMatchCompleted`), e o
      campeão só existe quando todas as partidas do torneio acabaram.

## Fase 7 — QA e estabilização

- [x] Testes de concorrência de lances.
      `apps/api/src/__tests__/phase7.integration.test.ts` disputa o mesmo lote
      com **dois motores e dois clientes Prisma** (duas instâncias do servidor):
      lances paralelos mantêm ordem serializável e sequências únicas, o mesmo
      `operationId` em paralelo grava um lance só, e fechamento concorrente
      liquida uma única vez (um `LedgerEntry`, um débito). A corrida expôs dois
      defeitos reais no motor, corrigidos: falha de serialização/duplicidade
      (`P2034`/`P2002`) vira retentativa revalidada em vez de erro ao cliente, e
      a idempotência passou a ser checada **dentro** da transação (o replay
      paralelo caía em `SELF_OUTBID` contra o próprio lance já aceito).
- [x] Testes de reconexão e repetição de eventos.
      Desconexão não remove o membro; novo socket com o mesmo token faz
      `room:join` outra vez e recebe o snapshot autoritativo sem duplicar
      membro (prontidão preservada). `room:join`/`room:ready` repetidos são
      idempotentes, e a repetição de uma decisão de batalha com o mesmo
      `operationId` é recusada (`DUPLICATE_OPERATION`) sem derrubar a batalha
      (teste na suíte da Fase 5).
- [x] Verificação de vazamento de solicitações privadas (prova técnica + teste de
      batalha real).
- [x] E2E: 4 participantes, leilão completo, equipes, campeonato, final.
      `apps/api/src/__tests__/e2e.integration.test.ts`: sala real via HTTP +
      Socket.IO, leilão sobre a fila do catálogo até todos terem 6 Pokémon
      (saldo conferido), presets e confirmação via socket, torneio de
      eliminação com as três batalhas decididas por decisões reais via socket,
      até `championId` e sala `COMPLETED`. O E2E expôs um defeito que as suítes
      isoladas não viam: partida de torneio nasce `READY` e o `BattleService`,
      ao reaproveitá-la, não a marcava `IN_PROGRESS` — o resultado era
      recusado pelo guard de transição e a chave nunca avançava. Corrigido no
      `startBattle` (READY → IN_PROGRESS ao reaproveitar).
