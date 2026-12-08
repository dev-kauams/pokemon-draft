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
- [ ] Frontend React + Vite com design tokens e layout base.
- [ ] Pipeline de testes/lint/typecheck no CI.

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
- [ ] Criar/entrar em sala, código de convite, prontidão, remoção no lobby.
      Criar e entrar em sala já funciona por HTTP (`POST /api/rooms`,
      `POST /api/rooms/join`); a prontidão já funciona por Socket.IO
      (`room:ready`); falta a remoção de participante e o fechamento/início do
      lobby.
- [ ] Snapshot autoritativo e reconexão.
      O snapshot autoritativo já é emitido em `room:join`/`room:ready`; falta a
      política de reconexão (reexecutar `room:join` ao voltar) e o snapshot
      periódico.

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

- [ ] Seleção de preset por slot adquirido.
- [ ] Validação da equipe (6 Pokémon, pertencimento, sem espécie-base duplicada).
      `validateTeam()` já aplica a regra de 6 e o `TeamValidator`; falta a camada de
      domínio (pertencimento e espécie-base duplicada) e o snapshot imutável.
- [ ] Snapshot imutável de equipe com versão de formato/preset/Showdown.

## Fase 5 — Batalha Showdown

- [x] `BattleSession` executando batalha real com eventos normalizados.
- [x] Separação rigorosa entre dados públicos e privados por lado (verificado na prova).
- [x] Fluxo de decisões validado (`isChoiceAllowed`, idempotência por `operationId`).
- [ ] Integração do `BattleSession` com o backend e persistência do resultado/log bruto.

## Fase 6 — Campeonatos

- [x] Gerador de eliminação direta com byes no `domain`.
- [x] Pontos corridos e desempate por mini-campeonato do grupo empatado.
- [ ] Persistência do torneio, geração da chave a partir do estado do banco e
      atualização idempotente da classificação.

## Fase 7 — QA e estabilização

- [ ] Testes de concorrência de lances.
- [ ] Testes de reconexão e repetição de eventos.
- [x] Verificação de vazamento de solicitações privadas (prova técnica + teste de
      batalha real).
- [ ] E2E: 4 participantes, leilão completo, equipes, campeonato, final.
