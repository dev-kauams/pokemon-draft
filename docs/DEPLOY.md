# Deploy — guia guiado (Neon + Fly.io)

> **Arquitetura escolhida:** uma única máquina no **Fly.io** serve a API
> (Fastify + Socket.IO) **e** o frontend buildado (`apps/web/dist`) na
> **mesma origem**; o banco é um **PostgreSQL gerenciado no Neon**.
>
> Por quê: leilão e batalhas são estado em memória do processo (Socket.IO),
> então a API precisa de processo longo — não roda em serverless (Vercel).
> Servir o front na mesma origem elimina CORS e cookie cross-site (`lax`
> basta), simplificando tudo. A Vercel volta só como opcional no §9
> (previews por PR).

```text
Navegador ──HTTPS/WSS (mesma origem)──► Fly.io:3000 ──► Neon (PostgreSQL 17)
```

**Tempo estimado:** ~15 minutos. **Custo:** free tiers (Neon free + Fly
pay-as-you-go mínimo) bastam para jogar com amigos.

## 0. Pré-requisitos

Na sua máquina, uma única vez:

```bash
# Node 22 (arquivo .nvmrc já define a versão)
nvm install && nvm use

# Dependências do monorepo
pnpm install --frozen-lockfile

# flyctl (CLI do Fly.io)
brew install flyctl        # macOS
# Windows/Linux: https://fly.io/docs/flyctl/install/
fly auth login
```

E uma conta no [Neon](https://neon.tech) (free tier basta).

## 1. Banco no Neon

1. Em [console.neon.tech](https://console.neon.tech): **New Project**.
   - Região: escolha a mais próxima do público (ex.: **sa-east-1 — São Paulo**,
     a mesma do Fly no passo 3).
   - PostgreSQL **17**.
2. Abra o projeto e copie a **connection string pública** (botão
   *Connect → Pooled connection*). Formato:
   `postgresql://usuario:senha@ep-xxx.sa-east-1.aws.neon.tech/neondb?sslmode=require`
3. Salve num cofre de senhas (não commite). Você vai usá-la como `DATABASE_URL`
   nos próximos passos. ⚠️ Use a URL **poolada** (`-pooler` no host) para a API.

## 2. Migrations + catálogo (da sua máquina)

O `.env.local` local (gitignored) já pode ser reutilizado — basta trocar a
`DATABASE_URL` pela do Neon:

```bash
cd /caminho/para/pokemon-draft
export DATABASE_URL="postgresql://...neon.tech/neondb?sslmode=require"

# 1) Aplica as 6 migrations
pnpm --filter @pokemon-draft/api exec prisma migrate deploy

# 2) Importa o catálogo (1517 espécies + presets automáticos validados)
pnpm --filter @pokemon-draft/api run catalog:import
```

Saída esperada do passo 2: `"totalCataloged": 1517, "eligible": 1196, "pending": 0`.

> Rode de novo o `migrate deploy` a cada mudança de schema (ele é idempotente).
> O catálogo só precisa ser reimportado ao trocar de banco ou atualizar o Dex.

## 3. Primeira subida no Fly.io

O repositório já traz `Dockerfile` e `fly.toml` na raiz (imagem única
API + web). Uma vez só:

```bash
# Cria o app (o nome precisa ser único globalmente; ajuste se já existir outro)
fly apps create pokemon-draft

# Segredos de produção (nunca commitar). Gere cada um com:
#   openssl rand -hex 32
fly secrets set \
  DATABASE_URL="postgresql://...neon.tech/neondb?sslmode=require" \
  SESSION_SECRET="<64 hex chars>" \
  INVITE_CODE_SECRET="<64 hex chars, DIFERENTE do anterior>" \
  WEB_ORIGIN="https://pokemon-draft.fly.dev"
```

> `WEB_ORIGIN` = origem pública exata do app, **sem barra final**. Como API e
> front são a mesma origem, **não** defina `SESSION_COOKIE_SAME_SITE`
> (fica no default `lax`).

## 4. Deploy

```bash
fly deploy
```

O `fly.toml` já define: região `sa-east`, build via `Dockerfile` da raiz,
health check em `/health`, HTTPS forçado e máquina **sempre ligada**
(`min_machines_running = 1`, sem auto-stop — o leilão é estado em memória).

Confirme:

```bash
curl https://pokemon-draft.fly.dev/health
# {"status":"ok","db":"ok"}

curl https://pokemon-draft.fly.dev/api/showdown/format
# versionMatches deve ser true (SHOWDOWN_PACKAGE_VERSION=0.11.11 já vem no fly.toml)
```

## 5. Smoke test (2 minutos)

1. Abra **https://pokemon-draft.fly.dev** — crie uma sala (a sessão de
   convidado é criada sozinha).
2. Abra uma janela anônima, entre com o código, marque pronto nos dois e
   inicie o leilão pelo anfitrião.
3. Confira DevTools → Network: tudo same-origin (`/api/...` e
   `wss://pokemon-draft.fly.dev/socket.io`), cookie `pd_session` presente.
   No leilão, o sprite do Pokémon do lote deve carregar.

## 6. Atualizações (deploy contínuo)

```bash
# Mudou código? Só isto:
fly deploy
```

```bash
# Mudou o schema do Prisma? Antes do deploy:
export DATABASE_URL="postgresql://...neon.tech/neondb?sslmode=require"
pnpm --filter @pokemon-draft/api exec prisma migrate deploy
fly deploy
```

## 7. Troubleshooting

| Sintoma | Causa provável | Correção |
|---|---|---|
| `db: "down"` no `/health` | `DATABASE_URL` errada ou migrations não aplicadas | Confira o segredo e rode o §2 |
| `connect_error` de origem no Socket.IO | `WEB_ORIGIN` ≠ URL pública | Ajuste o segredo (§3) e `fly deploy` |
| Sessão não persiste | `SESSION_COOKIE_SAME_SITE` definido à toa | Remova a variável (mesma origem = `lax`) |
| `versionMatches: false` | `SHOWDOWN_PACKAGE_VERSION` ≠ versão instalada (`0.11.11`) | Ajuste no `fly.toml` |
| Leilão/batalha “some” após deploy | Nova máquina substitui a antiga | Normal no deploy: avise os jogadores ou faça fora de horário de jogo |
| Erro de build do Docker | Contexto errado | O build roda da **raiz** do repo (`dockerfile = "Dockerfile"` no `fly.toml`) |

Logs e diagnóstico:

```bash
fly logs                    # logs da API em produção
fly status                  # saúde das máquinas
fly ssh console             # shell na máquina (cuidado)
```

## 8. Alternativa: frontend na Vercel (previews por PR)

Só vale a pena se você quiser preview deployments por pull request. Nesse
caso o front vai para outro domínio e o cookie precisa ser cross-site:

1. Na Vercel: **Add New → Project**, importe o repo.
   - **Root Directory:** `apps/web` · **Framework:** Vite
   - **Build Command:** `cd ../.. && pnpm install --frozen-lockfile && pnpm --filter @pokemon-draft/shared build && pnpm --filter @pokemon-draft/web build`
   - **Output Directory:** `dist`
   - Variável (Production): `VITE_API_URL=https://pokemon-draft.fly.dev`
2. Na API (Fly), troque os segredos:
   ```bash
   fly secrets set WEB_ORIGIN="https://SEU-APP.vercel.app" SESSION_COOKIE_SAME_SITE=none
   fly deploy
   ```
   (`none` exige HTTPS dos dois lados; a origem do Socket.IO valida só
   `WEB_ORIGIN` — um preview a cada PR exigiria a própria origem, por isso
   esta opção fica como alternativa, não o caminho padrão.)

## 9. CI

O workflow `.github/workflows/ci.yml` roda em push/PR: PostgreSQL 17 real,
`prisma migrate deploy`, `pnpm -r build`, `pnpm -r typecheck` e `pnpm -r test`
(integração contra o banco). Mantenha verde antes de cada `fly deploy`.
