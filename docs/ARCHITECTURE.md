# Arquitetura

> Estado: Fase 0 (auditoria + contratos), Fase 1 (persistência, sessão, salas,
> rate limit e gateway Socket.IO), Fase 2 (catálogo do Dex, presets validados e
> relatório de cobertura), Fase 3 (leilão funcional: fila persistida, lances
> idempotentes, cronômetro autoritativo e liquidação transacional), Fase 4
> (Team Builder: seleção de preset por slot adquirido, validação da equipe em
> duas camadas e snapshot imutável), Fase 5 (batalha no backend com decisões
> via Socket.IO), Fase 6 (torneio persistido: chave e classificação) e Fase 7
> (QA e estabilização: concorrência entre instâncias, reconexão/replay e E2E
> com 4 participantes até o campeão). O frontend (`apps/web`, React + Vite)
> entregue na sequência cobre o fluxo inteiro sobre a API real.
> Este documento reflete a implementação real do repositório.

## 1. Estado real do repositório

Na auditoria inicial (2026-12-01) o repositório continha **apenas** `README.md` com a
especificação do produto. Não havia `package.json`, código, banco, rotas ou documentação.

Portanto, tudo abaixo foi criado do zero seguindo a estrutura sugerida pelo README §5.3,
adaptada ao monorepo pnpm.

## 2. Visão geral

```text
apps/
  api/                     API HTTP (Fastify) + Socket.IO (a partir da Fase 1/2)
  web/                     Frontend React + Vite (TypeScript, CSS próprio por componente)
packages/
  shared/                  DTOs, estados do domínio, constantes e nomes de eventos
  domain/                  Regras puras de domínio (sem I/O, sem React, sem Showdown)
  showdown-adapter/        Fronteira única com o Pokémon Showdown
```

Monólito modular, TypeScript em todas as camadas (README §5.1).

## 3. Responsabilidades

| Pacote | Responsabilidade | Não faz |
|---|---|---|
| `shared` | Tipos de contrato versionados, estados, eventos | Regras de negócio |
| `domain` | Regras puras: lance máximo, validação de lance, exclusividade de espécie-base, chave de eliminação, pontuação e desempates | I/O, banco, HTTP, WebSocket, Showdown |
| `showdown-adapter` | `Dex`, `TeamValidator`, `BattleStream`, classificação público/privado do protocolo | Regras de sala/leilão/torneio |
| `api` | HTTP, WebSocket, autorização, persistência, orquestração | Regras de cálculo puras (delegadas a `domain`) |

Nenhum módulo fora de `showdown-adapter` importa classes internas do Pokémon Showdown
(README §5.4).

## 4. Decisões técnicas

| Decisão | Motivo |
|---|---|
| pnpm workspaces | Sugerido no README §5.2; monorepo real do projeto |
| `packages/shared` com `type: module` e `exports` | Contratos consumidos por backend e frontend sem duplicar tipos |
| Regras de lance em funções puras | Reexecutáveis dentro da transação de confirmação (RF-09) sem duplicar lógica |
| Formato do simulador como constante única (`SHOWDOWN_FORMAT_ID`) | README §2.2 exige configuração versionada, não string repetida |
| `assertFormatAvailable()` falha explícita | O backend não pode trocar silenciosamente de formato |
| Chave de eliminação determinística e persistida | RF-23 |
| `pokemon-showdown` fixado em `0.11.11` (versão exata) | README §6.1 exige versão pinada; o pacote publicado usa engines `node >=16.0.0`, enquanto o repositório upstream declara `>=22.18.0` — o repositório exige `node >=22.18.0` |
| Carga do pacote via `createRequire(import.meta.url)` | `pokemon-showdown` é CommonJS; o bundle ESM do `tsx`/esbuild não expõe named exports detectáveis pelo Node (`SyntaxError: does not provide an export named 'Dex'`) |
| Protocolo do `BattleStream` lido da fonte instalada | O protocolo real é `>start {json}` / `>p1 <decisão>` / `>p2 <decisão>` com saída em blocos `type\ndata`; nada de API foi inventado |
| Regra de exatamente 6 Pokémon aplicada no `domain` do adaptador | O formato `gen9nationaldexag` não impõe tamanho de equipe; "exatamente 6" é regra de produto (RF-20), não do simulador |
| Desempate por mini-campeonato do grupo empatado | Confronto direto entre 3+ empatados não é transitivo; a pontuação 3/1/0 dentro do grupo desempata de forma consistente |
| Byes derivados do par de slots, não de uma lista de jogadores | O gerador carrega `Slot {player, source}` para que o participante com bye avance de fato para a rodada seguinte |

## 5. Estados do domínio

Ver `packages/shared/src/domain/states.ts` (README §9):

- Sala: `LOBBY → AUCTION → TEAM_BUILD → TOURNAMENT → COMPLETED`, auxiliares `PAUSED`/`CANCELLED`
- Lote: `QUEUED → ACTIVE → SOLD | UNSOLD`
- Equipe: `INCOMPLETE → DRAFTING → VALIDATING → VALID | INVALID → CONFIRMED → FROZEN`
- Confronto: `PENDING → READY → IN_PROGRESS → COMPLETED | INTERRUPTED | CANCELLED`

## 6. Contratos de comunicação

Ver `packages/shared/src/realtime/events.ts` (README §7): nomes de eventos cliente→servidor,
servidor→cliente e o formato padrão de acknowledgement (`{ ok: true, data }` ou
`{ ok: false, error: { code, message, details? } }`).

## 7. Estado do adaptador do Showdown

`packages/showdown-adapter` isola:

- `showdown()` (`src/showdown.ts`) — carregamento único do pacote CommonJS via
  `createRequire`; nenhum outro módulo importa o Showdown diretamente.
- `checkFormat()` / `assertFormatAvailable()` — verificação do formato na versão instalada.
- `validateTeam()` — `TeamValidator` como autoridade de legalidade **e** regra de
  produto: exatamente `TEAM_SIZE` (6) sets (RF-20).
- `packTeam()` — conversão dos sets do domínio para o modelo do pacote.
- `protocol.ts` — parsing das mensagens `update` / `sideupdate` / `end`, incluindo os
  blocos `|split|pN` (canal 0 público, 1 p1, 2 p2).
- `stream-commands.ts` — comandos `>start {json}` e `>pN <decisão>`.
- `auto-choose.ts` — gerador de decisões para `wait`, `teamPreview`, `forceSwitch`
  e escolha de movimento (usado na prova técnica e nos testes).
- `BattleSession` — execução do `BattleStream` com separação rigorosa entre mensagens
  públicas e solicitações privadas (RF-30), idempotência por `operationId` e
  mapeamento de vencedor para o lado correspondente.

## 8. Persistência (Fase 1)

Prisma `7.10.1` (versão estável pinada — `latest` no npm é `8.0.0-rc.36`, um
release candidate). Configuração em `apps/api/prisma/schema.prisma` e
`apps/api/prisma7.config.ts`; migration inicial em
`apps/api/prisma/migrations/20261201000000_init/`.

| Modelo | Papel |
|---|---|
| `Room` | Sala, código de convite, estado, regras em JSON |
| `Member` | Participante da sala, saldo (coins fictícios), prontidão |
| `Lot` | Lote do leilão: espécie, estado, lance atual, `endsAt`, extensões |
| `Bid` | Lance com `operationId` único (idempotência, RF-09) |
| `LedgerEntry` | Razão da carteira: débito/crédito com referência |
| `Team` | Snapshot imutável da equipe, com `formatId` e `showdownVersion` |
| `Preset` | Versão de preset com espécies em JSON |
| `Match` | Confronto: lados, vencedor, pontos, log bruto do simulador |
| `Tournament` | Pontos corridos ou eliminação, com classificação em JSON |

Regras de integridade no banco:

- `Bid.operationId` é `@unique` — idempotência de lance garantida pelo índice.
- `Member.userId` é `@unique` — uma sessão por participante.
- `Room.code` é `@unique` — código de convite não sequencial.
- Todas as relações de `Member`, `Lot` e `Room` usam `onDelete: Cascade`;
  remover uma sala remove membros, lotes, lances, razão e equipes.
- `Match` referencia `Room`, `Tournament` e ambos os lados com cascade.

Prisma 7 mudou o contrato de conexão:

- A URL do datasource **não** vai mais no `schema.prisma` — fica em
  `prisma7.config.ts` (`datasource.url`).
- O cliente exige um *driver adapter*: `new PrismaPg({ connectionString }, { schema })`.
  O schema Postgres é configurável por `DATABASE_SCHEMA` (padrão `public`).
- O cliente gerado é TypeScript puro (`src/generated/prisma/client.ts`), não
  JavaScript; o diretório é gerado e está no `.gitignore`.

Teste de integração real (`apps/api/src/__tests__/prisma.integration.test.ts`)
executa CRUD contra um PostgreSQL de verdade; sem `DATABASE_URL` o teste é
ignorado, mantendo a suíte verde em ambientes sem banco.

## 9. Sessão de convidado e salas (Fase 1)

**Sessão** (`apps/api/src/lib/session.ts`)

- Token opaco de 256 bits (`randomBytes(32)`, base64url). Nunca sequencial.
- O token em claro **nunca** é persistido: o banco guarda apenas
  `HMAC-SHA256(SESSION_SECRET, token)`.
- O token viaja somente em cookie `pd_session` — `HttpOnly`, `SameSite=Lax`,
  `Secure` quando `NODE_ENV=production`, `Path=/`. Nunca no corpo da resposta.
- Validade de 7 dias; sessão expirada é rejeitada e removida.
- `purgeExpiredSessions()` só remove sessões **órfãs** e expiradas: sessão que
  ainda tem membro não é apagada, para não derrubar a presença do jogador na sala.

**Código de convite** (`apps/api/src/lib/rooms.ts`)

- 10 caracteres de um alfabeto sem ambiguidades (`A-Z` sem `I`/`O`, `2-9`) →
  50 bits de entropia.
- Gerado por `HMAC-SHA256(INVITE_CODE_SECRET, bytes aleatórios)`: a aleatoriedade
  vem dos bytes, e o HMAC amarra o código ao servidor.
- Unicidade garantida pelo índice único `Room.code`; colisão gera novo código.

**Rotas HTTP** (`apps/api/src/routes/`)

| Rota | Efeito | Rate limit |
|---|---|---|
| `POST /api/session` | Cria sessão e emite o cookie | 10/min |
| `GET /api/session` | Estado da sessão atual | global |
| `DELETE /api/session` | Encerra a sessão | global |
| `POST /api/rooms` | Cria sala e entra como criador | 20/min |
| `POST /api/rooms/join` | Entra por código de convite | 10/min |

Regras transversais:

- `SESSION_SECRET` e `INVITE_CODE_SECRET` são **obrigatórios** (mínimo 16
  caracteres); sem eles a aplicação falha na inicialização (README §17).
- Payloads validados com Zod; erro padrão `{ ok: false, error: { code, message } }`.
- Autorização por rota: criar/entrar em sala exige sessão válida (401).
- Rate limit global (120/min) mais limites por rota; `bodyLimit` de 32 KiB.
- Sem CORS aberto — a origem do frontend é validada explicitamente.

**Rate limit e a ordem de declaração das rotas** (`apps/api/src/server.ts`)

O `@fastify/rate-limit` instala um hook `onRoute` no carregamento do plugin, e o
Fastify executa os hooks `onRoute` **de forma síncrona na declaração da rota**. Logo,
uma rota declarada antes do plugin carregar fica sem limite — nem o global.

Por isso o `server.ts`:

1. registra `cookie` e `rateLimit` **sem `await`** (`fastify.register()` devolve a
   própria instância, que é *thenable* no Fastify v5: um `await` nela dispara o boot
   da árvore de plugins);
2. declara todas as rotas dentro de um plugin registrado **depois** do limitador. O
   escopo filho é criado no momento em que o limitador já carregou e herda o hook
   `onRoute` da instância raiz.

`errorResponseBuilder` devolve um `AppError` (`RATE_LIMITED`, 429) — e não um objeto
simples — para que o envelope `{ ok: false, error }` e o status 429 sejam preservados
pelo handler de erro da aplicação. `toAppError()` também preserva o `statusCode` de
erros genéricos do framework (sem isso, um 429 viraria 500).

## 10. Gateway em tempo real (Fase 1)

`apps/api/src/realtime/gateway.ts` — Socket.IO `4.8.4` sobre a **mesma** HTTP server
do Fastify (`path: /socket.io`, namespace `/room`).

| Aspecto | Decisão |
|---|---|
| Autenticação | Middleware do namespace lê o cookie `pd_session` e resolve a sessão pelo hash salvo; sem sessão válida a conexão é recusada (401) |
| Origem | `cors.origin` = `WEB_ORIGIN` (+ variantes de loopback fora de produção); `credentials: true` |
| Autorização | Por evento: `room:join` exige que o membro participe da sala (`FORBIDDEN` caso contrário) |
| Autorização (ação) | `room:ready` exige estar conectado a uma sala antes de alterar a prontidão |
| Payloads | Zod por evento; erro no `ack` (`{ ok: false, error }`) e no evento `system:error` |
| Limite de quadro | `maxHttpBufferSize: 64 KiB` |

Eventos implementados:

- `room:join` → valida `roomId`, entra no canal `room:<id>`, responde o snapshot
  autoritativo e emite `room:snapshot` para a sala.
- `room:ready` → grava `Member.ready`, emite `room:member-updated`
  (`{ memberId, isReady }`) e republica o snapshot.
- `disconnect` → emite `room:member-updated` com `isConnected: false`; o membro
  permanece na sala.

O snapshot autoritativo é montado em `apps/api/src/realtime/snapshot.ts`
(`Room` + membros + lotes + regras com defaults do `shared`).

Teste de integração real (`apps/api/src/__tests__/gateway.integration.test.ts`):
entra na sala e recebe o snapshot, recusa entrada de quem não participa, propaga
prontidão e rejeita payload inválido.

## 11. Catálogo e presets (Fase 2)

### 11.1 Importação do Dex

`packages/showdown-adapter/src/dex.ts` expõe o `Dex` instalado (`showdown().Dex` é
a instância única confirmada na fonte `dist/sim/index.js`) e
`listSpecies()` devolve as **1517** espécies/formas reconhecidas pela versão
fixada — dados brutos do Dex, nada digitado à mão (RF-04).

`apps/api/src/lib/catalog.ts` (`importCatalog`) indexa o catálogo no Postgres:

| Campo persistido (`PokemonCatalog`) | Origem no Dex |
|---|---|
| `id`, `name` | `species.id`, `species.name` |
| `baseSpecies`, `baseName`, `forme` | `species.baseSpecies`, `forme` |
| `num` | National Dex Number |
| `types`, `baseStats`, `abilities` | dados da espécie |
| `tier`, `isNonstandard`, `battleOnly`, `cosmeticFormes` | disponibilidade no formato |
| `spriteId` | **apenas o identificador** do sprite (nenhum asset é distribuído) |
| `otherFormes`, `changesFrom` | variantes e forma de origem |
| `eligible`, `ineligibleReason` | resultado da elegibilidade no formato |

A importação é **idempotente**: `upsert` por `id` e preset com id
determinístico `auto:<formatId>:<speciesId>:v1`.

Comando:

```bash
DATABASE_URL=... DATABASE_SCHEMA=public \
pnpm --filter @pokemon-draft/api run catalog:import
```

### 11.2 Elegibilidade (RF-05)

`speciesEligibility()` (adaptador) decide com o `RuleTable` do formato:

1. a espécie existe no Dex;
2. não está banida pela banlist do formato (`ruleTable.isBannedSpecies`);
3. existe no National Dex (`natDexTier` diferente de `Illegal`).

Formas cosméticas e formas temporárias de batalha (Mega, Primal) continuam
**catalogadas**, mas não são apresentáveis no leilão (RF-06).

### 11.3 Presets automáticos (RF-17/RF-18)

`buildAutomaticPreset()` monta um set genérico e o valida com o
`TeamValidator` do formato antes de existir:

- movimentos vêm do **pool de learnset** do formato (`getMovePool` com
  National Dex), ordenados por poder de base — determinístico, nunca aleatório;
- habilidades são testadas na ordem dos slots do Dex (`0`, `1`, `H`);
- itens obrigatórios da forma (`requiredItems`, ex.: *Insect Plate* do
  Arceus-Bug) são testados antes do set sem item;
- formas com movimento obrigatório (ex.: *Secret Sword* do Keldeo Resolute)
  são detectadas a partir do próprio erro do validador e refeitas com o
  movimento exigido;
- EVs usam spread neutro 85/85/85/85/85/85 (o validador recusa set com 0 EVs) —
  sem pretensão de otimização competitiva;
- apelido do set = espécie-base (o simulador recusa apelidos > 18 caracteres).

Se nenhuma combinação passar pelo validador, **não há preset** e a espécie
aparece como pendência no relatório de cobertura — nunca como legal por
decreto (RF-05).

### 11.4 Rotas de catálogo

| Rota | Efeito | Rate limit |
|---|---|---|
| `GET /api/pokemon` | Pesquisa o catálogo (`q`, `limit`, `offset`, `eligible`) | global |
| `GET /api/pokemon/coverage` | Relatório de cobertura (RF-05) | global |
| `GET /api/pokemon/:pokemonId` | Detalhe + presets da espécie | global |

Payloads seguem o envelope `{ ok: true, data }`; `404` para espécie ausente e
`400` para parâmetros inválidos (Zod).

### 11.5 Estado real da cobertura (import real, `gen9nationaldexag`)

| Métrica | Valor |
|---|---|
| Total catalogado | 1517 |
| Total elegível | 1196 |
| Total com preset validado | 1196 |
| Pendências | 0 |

As 321 espécies não elegíveis são: formas cosméticas, formas temporárias de
batalha e espécies fora do National Dex do formato (tier `Illegal`).

## 12. Leilão funcional (Fase 3)

### 12.1 Motor do leilão

`apps/api/src/auction/engine.ts` (`AuctionEngine`) concentra a autoridade do
leilão; `apps/api/src/auction/runtime.ts` (`createAuctionRuntime`) mantém o
motor vivo e roda o **cronômetro autoritativo**. As regras puras de fila,
janela de extensão e requeue estão em `packages/domain/src/auction/queue.ts`.

| Passo | Implementação |
|---|---|
| Fila (RF-07) | `startAuction` monta a fila a partir de `PokemonCatalog` elegível **com preset validado**, com um lote por espécie-base e ordem persistida em `Lot.position` |
| Ativação | Só um lote `ACTIVE` por sala; `endsAt` gravado no ato |
| Lance (RF-09/RF-11) | `placeBid` valida dentro da transação (`Serializable`), confirma com compare-and-swap em `Lot.currentBid` e grava `Bid.sequence` (único por lote) |
| Idempotência (RF-11) | `Bid.operationId` é único; o comando repetido devolve o lance aceito com `idempotentReplay: true` |
| Cronômetro (RF-12) | Ticker de 1 s fecha lotes expirados; `closeLot` é idempotente (CAS em `state = 'ACTIVE'`); lance na janela final soma a extensão |
| Liquidação (RF-13) | Débito único no saldo, `LedgerEntry` `DEBIT`, lote `SOLD` com vencedor e preço final, exclusividade de espécie-base revalidada |
| Fila sem loop (RF-13) | Lote sem lance volta ao fim da fila com `retryCount`++; acima de `unsoldLotMaxRetries` é descartado como `UNSOLD`; fila esgotada pausa a sala (`PAUSED`) ou vai a `TEAM_BUILD` (RF-14) |

### 12.2 Eventos

| Evento | Direção | Conteúdo |
|---|---|---|
| `auction:start` | cliente → servidor | Só o anfitrião; exige todos prontos e ao menos `MIN_PARTICIPANTS` |
| `auction:bid` | cliente → servidor | `{ lotId, amount, operationId }`; responde o lance aceito ou o código de recusa |
| `auction:lot-started` | servidor → sala | Lote ativado, com `endsAt` e `minBid` |
| `auction:bid-accepted` | servidor → sala | Lance aceito, com `sequence` e novo prazo |
| `auction:timer-updated` | servidor → sala | Novo `endsAt` após extensão |
| `auction:lot-ended` | servidor → sala | Lote `SOLD`/`UNSOLD`, vencedor, preço final e próximo lote |
| `auction:state-updated` | servidor → sala | Estado da sala (`AUCTION`, `PAUSED`, `TEAM_BUILD`) |

### 12.3 Persistência (Fase 3)

Migration `20261207000000_auction`:

- `Lot`: `pokemonId`, `baseSpecies`, `position`, `minBid`, `winnerId`,
  `finalPrice`, `closedReason`, `retryCount`, `startsAt`, `closedAt`.
- `Bid`: `sequence` (único por lote) e `acceptedAt`.
- FK `Lot.winnerId → Member.id` com `onDelete: SetNull`.

A aquisição do participante é derivada dos lotes `SOLD` (`winnerId`), e a
reserva de espécie-base vem de `Lot.baseSpecies` — não há tabela extra.

### 12.4 Concorrência

- **Ordem serializável**: transação `Serializable` + compare-and-swap em
  `Lot.currentBid`; um lance concorrente é revalidado contra o novo estado
  (rejeitado com `NOT_ABOVE_HIGHEST` quando não supera).
- **Fechamento único**: `closeLot` só vence o CAS em `state = 'ACTIVE'`; várias
  instâncias do servidor podem rodar o ticker sem liquidar duas vezes.
- **Prepared statement**: o adapter-pg reusa a prepared statement sem nome na
  mesma conexão — queries concorrentes no mesmo cliente podem misturar
  parâmetros (`bind message supplies N parameters`). Por isso as leituras do
  catálogo são sequenciais e o runtime do leilão usa um **cliente Prisma
  próprio**, separado do caminho de requisição.

## 13. Team Builder (Fase 4)

### 13.1 Regras de domínio

`packages/domain/src/team/team.ts` contém as regras puras (sem I/O, sem
simulador):

| Regra | Implementação |
|---|---|
| Exatamente 6 (RF-20) | `validateTeamComposition` — `TEAM_SIZE` do `shared`, sobre o tamanho gravado em `Room.rules.teamSize` |
| Pertencimento (RF-19) | Todo slot precisa estar em `acquiredPokemonIds` (derivado dos lotes `SOLD` do membro) |
| Preset escolhido (RF-19) | Slot sem preset → `MISSING_PRESET` |
| Espécie-base única (RF-06) | `seenBaseSpecies` no próprio draft → `DUPLICATE_BASE_SPECIES` |
| Seleção de preset (RF-19) | `checkPresetSelection` — espécie adquirida, preset existente, da mesma espécie e validado |

Os erros são tipados (`TEAM_SIZE_MISMATCH`, `SLOT_NOT_ACQUIRED`,
`MISSING_PRESET`, `DUPLICATE_BASE_SPECIES`, `POKEMON_NOT_ACQUIRED`,
`PRESET_NOT_FOUND`, `PRESET_WRONG_SPECIES`, `PRESET_NOT_VALID`).

### 13.2 Serviço de equipes

`apps/api/src/team/service.ts` (`TeamService`) é a autoridade do Team Builder:

- **Elenco**: `getRoster` devolve as aquisições (lotes `SOLD` com `winnerId`)
  e, por espécie, os presets disponíveis e o preset já escolhido.
- **Slots**: `ensureTeam` semeia `TeamSlot` a partir das aquisições
  (`skipDuplicates`), preservando a escolha anterior.
- **Seleção**: `selectPreset` recusa preset de espécie não adquirida, de outra
  espécie ou não validado; a escolha volta o estado para `DRAFTING`, limpa os
  erros e incrementa `version`.
- **Validação**: `validate` roda primeiro as regras puras e depois o
  `TeamValidator` do formato (`validateTeam` no adaptador Showdown); o estado
  fica `VALID` ou `INVALID` com a lista de erros.
- **Confirmação**: `confirmTeam` revalida e **congela** o snapshot — seis sets
  em `Team.sets`, `formatId`, `showdownVersion` e a versão de cada preset
  (`presetVersions`). Estado `CONFIRMED` e `confirmedAt` gravado; depois disso a
  equipe é imutável.

Concorrência: `teamVersion` é a versão otimista da equipe. O cliente confirma
com a versão que leu; versão desatualizada → `CONFLICT` ("a equipe mudou desde
a última leitura").

### 13.3 Eventos e rotas

| Evento / rota | Direção | Conteúdo |
|---|---|---|
| `team:select-preset` | cliente → servidor | `{ pokemonId, presetId }`; responde a equipe atualizada |
| `team:confirm` | cliente → servidor | `{ teamVersion }`; responde o snapshot congelado |
| `team:updated` | servidor → sala | Resultado da seleção de preset |
| `team:confirmed` | servidor → sala | Snapshot congelado da equipe |
| `GET /api/rooms/:roomId/roster` | HTTP | Elenco do membro com os presets por espécie |
| `POST /api/rooms/:roomId/teams/confirm` | HTTP | Confirmação pela via HTTP (o Socket.IO é o caminho preferencial) |

O snapshot autoritativo da sala (`room:snapshot`) passou a incluir `teams`.

### 13.4 Persistência (Fase 4)

Migration `20261207010000_team`:

- `Team`: `formatId`, `showdownVersion`, `sets` (snapshot JSON), `version`,
  `state`, `errors`, `confirmedAt`; único por `(roomId, memberId)`.
- `TeamSlot`: `pokemonId`, `baseSpecies`, `presetId` (FK `Preset` com
  `onDelete: SetNull`), único por `(teamId, pokemonId)`.

### 13.5 Concorrência e o adapter-pg

O `@prisma/adapter-pg` reusa a prepared statement sem nome na mesma conexão:
queries concorrentes no **mesmo** cliente Prisma cruzam parâmetros e resultados
(o sintoma é `Missing data field (Value): '<campo>'; data: {<linha de outra
tabela>}`). A defesa é estrutural e vale para todo o repositório:

- **um cliente Prisma por ator** — runtime do leilão (`auctionPrisma`), gateway
  (`gatewayPrisma`), serviço de equipes (`teamPrisma`) e o cliente singleton das
  rotas HTTP;
- **uma fila por cliente** (`apps/api/src/lib/serial.ts`) — `serialQueueFor(cliente)`
  devolve a mesma fila para o mesmo cliente (o singleton é compartilhado por
  vários módulos de rota), garantindo que apenas uma query por vez está em voo.

## 14. Batalha no backend (Fase 5)

### 14.1 Fluxo

`apps/api/src/battle/service.ts` (`BattleService`) é a autoridade do confronto:

1. `POST /api/rooms/:roomId/matches` (`apps/api/src/routes/battles.ts`) lê a
   sala e as **equipes congeladas** (`Team.sets`) dos dois lados.
2. `checkMatchReadiness` (domínio) recusa equipes não confirmadas, de outro
   membro, de tamanho errado, de outro formato ou sem sets
   (`TEAM_NOT_FROZEN`, `TEAM_WRONG_MEMBER`, `TEAM_SIZE_MISMATCH`,
   `TEAM_FORMAT_MISMATCH`, `SETS_MISSING`).
3. Os sets voltam ao `TeamValidator` do adaptador (`validateTeam`): o
   simulador é a autoridade, o backend não implementa regra de batalha.
4. A batalha roda em segundo plano (`BattleSession`), o endpoint devolve o
   `matchId` e o estado `IN_PROGRESS`.

Um confronto vivo (`READY`/`IN_PROGRESS`) para o mesmo par é reaproveitado;
depois de concluído, um novo `POST` cria outro confronto.

### 14.2 Decisões

| Evento / rota | Direção | Conteúdo |
|---|---|---|
| `battle:choose` | cliente → servidor | `{ battleId, choice, operationId }` |
| `battle:choice-accepted` | servidor → **lado** | Confirmação da decisão aceita |
| `battle:private-request` | servidor → **lado** | Solicitação privada do simulador (`|request|`) |
| `battle:public-update` | servidor → sala | Linha pública do log (`\|split\|` já resolvido) |
| `battle:ended` | servidor → sala | `{ matchId, winnerId, isDraw, reason, turns }` |
| `GET /api/battles/:battleId` | HTTP | Snapshot público do confronto |

A solicitação privada vai **apenas** para o socket do participante do lado
(RF-30); o canal público da sala nunca recebe `|request|`.

A validação da decisão (`isChoiceAllowed`, no adaptador) reproduz as regras do
simulador, lidas do `sim/` instalado:

- `switch N` escolhe a posição `N-1` do roster (`side.pokemon`), e o alvo não
  pode estar em campo (`active`) nem desmaiado (`0 fnt`). `forceSwitch` é
  paralelo aos **slots ativos** (`side.active`), não ao roster — indexar o
  roster por ele rejeita trocas legítimas.
- `move N` é 1-based dentro de `active[0].moves` e ignora movimentos
  desabilitados.
- Uma solicitação `wait` (lado sem Pokémon) não espera resposta: o
  `requestState` do lado é vazio e o simulador rejeita qualquer comando
  ("It's not your turn"), então o `BattleSession` não pergunta nada ao cliente.
- `operationId` repetido → `DUPLICATE_OPERATION`; escolha fora da solicitação →
  `INVALID_CHOICE`; sem solicitação pendente → `NO_PENDING_REQUEST`.

Sem resposta do cliente, a decisão expira em 60 s e o backend envia `default`
(o `autoChoose` do simulador escolhe).

### 14.3 Persistência (Fase 5)

O resultado é gravado **uma única vez**: `Match.resultJson` recebe
`{ winner, winnerId, isDraw, reason, turns, formatId, log, finishedAt }` — o
log bruto do simulador fica em `log` (RF-31). A gravação é compare-and-swap
(`updateMany` com o `state` lido), então um resultado repetido não duplica a
conclusão. O estado do confronto avança `IN_PROGRESS → COMPLETED` (ou
`INTERRUPTED` quando a sessão quebra).

## 15. Torneio persistido (Fase 6)

### 15.1 Formato e início

O formato (`ELIMINATION` ou `ROUND_ROBIN`) é escolhido antes do início e
**trava** quando a primeira partida começa (`TOURNAMENT_FORMAT_LOCKED`). O
início exige ao menos dois participantes e que todos tenham a equipe
**confirmada** ou **congelada** — a regra é do `domain`
(`checkTournamentStart`), não da camada HTTP.

A chave é gerada a partir do **estado do banco**: os membros da sala com
equipe confirmada, na ordem de entrada. A eliminação direta usa o gerador
com byes (`generateEliminationBracket`); os pontos corridos usam o método do
círculo (`buildRoundRobinSchedule`), em que cada confronto ocorre uma única
vez e um participante ímpar recebe bye interno.

A chave, a lista de participantes e a classificação inicial são persistidas
em `Tournament.bracket`, `Tournament.participants` e `Tournament.standings`; as
partidas da primeira rodada nascem como linhas `Match` com `bracketMatchId`
(`R1M1`, `RR1M1`) e `round`.

### 15.2 Resultado e classificação

Nada avança antes do resultado final confirmado pelo simulador. O
`BattleService` chama `TournamentService.applyResult` depois de persistir o
resultado da batalha (`onMatchCompleted`).

A aplicação é idempotente em duas barreiras:

1. **Banco**: `Match.resultAppliedAt` com compare-and-swap
   (`updateMany` filtrando `resultAppliedAt: null` e `state: 'COMPLETED'`).
2. **Domínio**: `applyTournamentResult` recusa `MATCH_RESULT_ALREADY_APPLIED`.

Com o resultado aplicado, a rodada seguinte é criada (vencedores da chave
eliminatória ou o próximo cronograma de pontos corridos) e o campeão é
resolvido: o vencedor da final na eliminação direta, o primeiro da tabela
empate resolvido nos pontos corridos. O torneio só passa a `COMPLETED`
quando **todas** as partidas acabaram.

### 15.3 Rotas e eventos

| Interface | Efeito |
|---|---|
| `POST /api/rooms/:roomId/tournament` | escolhe o formato (antes do início) |
| `POST /api/rooms/:roomId/tournament/start` | gera e persiste a chave |
| `GET /api/rooms/:roomId/tournament` | estado, chave e classificação |
| `tournament:configure` (Socket.IO) | escolhe o formato |
| `tournament:start` (Socket.IO) | inicia o torneio |
| `tournament:updated` (servidor) | publica o novo estado do torneio |

O snapshot da sala inclui o torneio (formato, estado, campeão, chave por
rodada com estado e vencedor, e a classificação ordenada).

## 16. Divergências e limitações conhecidas

- **Requisito de Node**: o README cita `>=22.18.0` a partir do repositório upstream do
  Showdown; o pacote npm `pokemon-showdown@0.11.11` declara `engines.node >=16.0.0`.
  O repositório adota `>=22.18.0` (com `.nvmrc`), que satisfaz os dois.
- **Tamanho de equipe**: o formato `gen9nationaldexag` aceita qualquer quantidade de
  sets. A exigência de exatamente 6 é imposta pelo `validateTeam()` do adaptador
  (RF-20), e não pelo simulador.
- **Desempate de 3+ participantes**: o confronto direto isolado não é transitivo; a
  implementação usa a pontuação 3/1/0 no mini-campeonato do grupo empatado.
- **Protocolo do `BattleStream`**: a documentação pública do Showdown descreve um
  protocolo de socket diferente do modo local (`BattleStream`). A implementação segue
  o código instalado em `sim/battle-stream.ts`.
- **Prisma 7**: URL do datasource no `prisma7.config.ts` (não no schema) e conexão
  via driver adapter `PrismaPg`. O pacote npm `latest` do Prisma é `8.0.0-rc.36`;
  o projeto fixa `7.10.1`, última estável.
- **Postgres local de desenvolvimento**: `prisma dev` (Postgres embutido do
  Prisma 7) resolve todos os nomes de banco para a mesma instância física — para
  isolar testes de integração usa-se um *schema* Postgres distinto
  (`DATABASE_SCHEMA`), não um nome de banco diferente.
- **`Session` × `Member`**: `Member.userId` é a chave estrangeira para
  `Session.id` (uma sessão = um participante). A migration
  `20261202000000_session` faz o backfill dos membros legados com sessões já
  expiradas e sem token conhecido — não podem ser reutilizadas.
- **Gateway Socket.IO**: existem `room:join`, `room:ready`,
  `room:remove-member` (só anfitrião, só no lobby; o removido é avisado e
  desconectado), `room:close` (anfitrião, lobby → `CANCELLED`),
  `auction:start`, `auction:bid`, `team:select-preset`, `team:confirm`,
  `battle:choose`, `tournament:configure` e `tournament:start`. O snapshot é
  reemitido a cada 30 s para salas com sockets conectados e
  `isConnected` é calculado dos sockets reais (a reconexão é por novo
  socket + `room:join`, coberta com teste na Fase 7).
- **Catálogo é só leitura**: a importação é um comando administrativo
  (`catalog:import`); não há rota HTTP para importar nem trigger automático.
  A elegibilidade e os presets foram calculados com a versão 0.11.11 do
  Showdown — trocar a versão exige reimportar.
- **Presets automáticos são genéricos**: spread neutro de EVs e movimentos por
  poder de base. Não são "melhores" nem otimizados (RF-18). Presets manuais
  alternativos existem via `POST /api/pokemon/:pokemonId/presets` (validados
  pelo `TeamValidator`, versionados), com formulário no Team Builder.
- **Frontend mínimo ligado à API real** (`apps/web`): cobre sessão, sala,
  lobby (com remoção/fechamento), leilão, Team Builder (com preset manual),
  preparação do campeonato, chave, batalha e resultado sobre o snapshot
  autoritativo. Espectador pode abrir batalha já iniciada pelo `matchId`
  persistido na chave, e o team preview permite reordenar. Em produção a
  Vercel hospeda o estático com `VITE_API_URL` apontando para a API
  (processo longo; Socket.IO não roda serverless) — passo a passo em
  `docs/DEPLOY.md`. A API também serve `apps/web/dist` na mesma origem
  quando presente (`WEB_DIST_PATH`).
  Detalhamento em `docs/DEVELOPMENT_PLAN.md`.
- **Batalha só em singles**: o backend valida `move N` contra `active[0]` e a
  troca forçada contra o roster inteiro; as tabelas de dupla não estão
  implementadas. O formato `gen9nationaldexag` usado nos testes é de singles
  (`gameType: singles`).
- **Decisão expirada**: sem resposta do cliente em 60 s, o backend envia
  `default` e o simulador escolhe sozinho. O timeout é anunciado como evento
  público `decision-timeout` (o frontend mostra "Decisão automática aplicada")
  e coberto por teste de integração.
- **CI**: `.github/workflows/ci.yml` roda em push/PR para `main` — PostgreSQL
  17, migrations, typecheck, build e todos os testes (inclui integração contra
  o banco real). Deploy manual documentado em `docs/DEPLOY.md`.
- **Concorrência no adapter-pg**: o `@prisma/adapter-pg` reusa a prepared
  statement sem nome na mesma conexão e mistura resultados quando duas queries
  voam no mesmo cliente Prisma. O repositório se protege com um cliente por
  ator e uma fila por cliente (`apps/api/src/lib/serial.ts`), mas a fila serializa
  as queries do mesmo cliente — no gateway isso significa que um snapshot grande
  atrasa os eventos da mesma sala.

## 17. Estado verificado (2026-12-09)

| Verificação | Resultado |
|---|---|
| `pnpm -r build` | 5 projetos, sucesso (`apps/web` incluído; `vite build` verde) |
| `pnpm -r typecheck` | 5 projetos, sucesso |
| `pnpm -r test` | `shared` 0 testes (sem arquivos), `domain` 63/63, `showdown-adapter` 36/36, `web` 4/4 (`battleOptions`) — 103 testes |
| `vitest run` (api, com `DATABASE_URL` real) | `api` 60/60 — 13 arquivos, incluindo os testes de integração contra PostgreSQL real, o E2E da Fase 7 (4 participantes: leilão completo, equipes, eliminação e final) e `lobby-admin` (remoção/fechamento, preset manual, timeout de decisão) |
| `prisma migrate deploy` | migrations `20261201000000_init`, `20261202000000_session`, `20261203000000_catalog_presets`, `20261207000000_auction`, `20261207010000_team` e `20261208010000_tournament` aplicadas em PostgreSQL real |
| `pnpm --filter @pokemon-draft/api run catalog:import` | 1517 catalogadas, 1196 elegíveis, 1196 com preset validado, 0 pendências |
| `pnpm proof:battle` | formato `gen9nationaldexag` confirmado, 2 equipes válidas, batalha concluída (`vencedor=p2`), 200 linhas públicas e 17/21 eventos privados por lado |

**Total com banco:** 63 (domínio) + 36 (adaptador) + 60 (api) + 4 (web) = 163
testes, todos passando.
