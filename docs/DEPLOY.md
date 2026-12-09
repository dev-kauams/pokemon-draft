# Deploy passo a passo — do banco à Vercel

Arquitetura de produção (duas peças, porque Socket.IO/batalhas são estado de processo):

```text
Navegador ──HTTPS──► Vercel (apps/web estático)
           ──HTTPS/WSS─► API (Fastify + Socket.IO) ──► PostgreSQL gerenciado
```

A API **não** roda na Vercel (serverless sem WebSocket persistente e com a
batalha em memória). A Vercel hospeda só o frontend; a API roda em qualquer
host de processo longo (Fly.io, Render, Railway, VPS).

## 1. Banco PostgreSQL gerenciado

1. Crie um PostgreSQL 17+ (Neon, Supabase, Railway ou Vercel Postgres).
2. Guarde a connection string pública (`DATABASE_URL`). O Prisma 7 usa URL
   comum de Postgres via adapter-pg; não use a URL `prisma+postgres://`.
3. Rode as migrations a partir da sua máquina (uma vez, e a cada mudança de schema):

   ```bash
   cd apps/api
   DATABASE_URL="postgres://..." pnpm exec prisma migrate deploy
   ```

4. Importe o catálogo (espécies + presets automáticos validados):

   ```bash
   DATABASE_URL="postgres://..." pnpm run catalog:import
   ```

## 2. API (processo longo)

1. Escolha o host (ex.: Fly.io/Render/Railway) e aponte o build para a raiz do monorepo:
   - Build: `pnpm install --frozen-lockfile && pnpm -r build`
   - Start: `pnpm --filter @pokemon-draft/api start`
   - Porta: a plataforma injeta `PORT` (a API já lê `env.PORT`).
2. Configure as variáveis de ambiente:
   - `NODE_ENV=production`
   - `DATABASE_URL` (a do passo 1, com `?sslmode=require` se o provedor exigir)
   - `SESSION_SECRET` e `INVITE_CODE_SECRET` — aleatórios, ≥ 32 caracteres cada,
     **diferentes** entre si. Nunca reutilizar os de CI/teste.
   - `WEB_ORIGIN` — origem pública do frontend na Vercel (passo 3), ex.:
     `https://pokemon-draft.vercel.app`. Sem barra final.
   - `SESSION_COOKIE_SAME_SITE=none` — **obrigatório** se o frontend ficar em
     outro domínio que o da API (o `none` força `Secure`, exige HTTPS).
     Alternativa sem `none`: usar subdomínios do mesmo domínio
     (`app.seudominio.com` + `api.seudominio.com`) e manter `lax`.
   - `LOG_LEVEL=info`
3. Se o host tiver um passo de release/pre-deploy, rode ali também
   `prisma migrate deploy` (migrations idempotentes).
4. Valide: `curl https://SUA_API/health` deve responder `{"status":"ok","db":"ok"}`.
   Opcional: `GET /api/showdown/format` deve mostrar `versionMatches: true`.

## 3. Frontend na Vercel

1. Na Vercel: **Add New → Project**, importe este repositório.
2. Configurações do projeto:
   - **Root Directory:** `apps/web`
   - **Framework Preset:** Vite
   - **Build Command:** `cd ../.. && pnpm install --frozen-lockfile && pnpm --filter @pokemon-draft/shared build && pnpm --filter @pokemon-draft/web build`
     (o build do web precisa do `packages/shared` compilado; o comando acima
     sobe pela raiz do workspace).
   - **Output Directory:** `dist` (relativo a `apps/web`)
3. Variáveis de ambiente do projeto (Production):
   - `VITE_API_URL=https://SUA_API` (sem barra final) — é o que faz o
     frontend deixar de usar o proxy de dev e falar com a API pública
     (HTTP e Socket.IO/WSS) com cookie cross-site.
4. Deploy. Anote a URL de produção (`https://....vercel.app` ou domínio customizado).

## 4. Fechar o círculo

1. Volte à API e ajuste `WEB_ORIGIN` para a URL exata do passo 3.4
   (origem validada no CORS do Socket.IO e nas respostas HTTP).
2. Se usou domínio customizado na Vercel, use esse domínio (não o `*.vercel.app`).
3. Redeploy da API se a variável mudou.

## 5. Smoke test em produção

1. Abra a URL da Vercel, crie uma sala (a sessão de convidado é criada sozinha).
2. Abra uma janela anônima, entre com o código, marque pronto nos dois e
   inicie o leilão pelo anfitrião.
3. Confira no DevTools → Network: chamadas para `SUA_API/api/...` com cookie
   `pd_session`, e WebSocket `wss://SUA_API/socket.io` conectado.
4. Sinais de erro comuns:
   - `connect_error` de origem → `WEB_ORIGIN` divergente da URL da Vercel.
   - Login/sessão não persiste → `SESSION_COOKIE_SAME_SITE=none` ausente
     com domínios distintos, ou API em HTTP.
   - `db: "down"` no `/health` → `DATABASE_URL` errada ou migrations não aplicadas.

## 6. Alternativa de origem única (sem Vercel)

A API serve `apps/web/dist` se o diretório existir (ou via `WEB_DIST_PATH`):
build da web na imagem da API e pronto — mesma origem, cookie `lax`,
sem `VITE_API_URL`. A Vercel continua recomendada para preview deployments
por PR; cada preview precisa da própria origem em `WEB_ORIGIN` se for
apontar para a API real.

## 7. CI

O workflow `.github/workflows/ci.yml` roda em push/PR: sobe um PostgreSQL 17,
aplica migrations, e executa `pnpm -r build`, `pnpm -r typecheck` e
`pnpm -r test` (inclui os testes de integração contra o banco real).
