# syntax=docker/dockerfile:1
# Monorepo pokemon-draft — imagem única: API (Fastify + Socket.IO) servindo
# também o build do frontend (apps/web/dist) na mesma origem.
# Build context = raiz do repositório (o workspace pnpm exige todos os pacotes).

# ---------- build ----------
FROM node:22-bookworm-slim AS build
WORKDIR /repo
RUN corepack enable
# Manifesto do workspace primeiro: camada de cache das dependências.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json apps/api/package.json
COPY apps/web/package.json apps/web/package.json
COPY packages/domain/package.json packages/domain/package.json
COPY packages/shared/package.json packages/shared/package.json
COPY packages/showdown-adapter/package.json packages/showdown-adapter/package.json
RUN pnpm install --frozen-lockfile
# Fontes (o cliente Prisma gerado entra via build abaixo).
COPY . .
# Cliente Prisma + build completo do workspace (shared/domain → web/api).
# Prisma 7 gera o cliente sem DATABASE_URL; sem schemas próprios de build.
RUN pnpm --filter @pokemon-draft/api exec prisma generate \
 && pnpm --filter @pokemon-draft/shared build \
 && pnpm --filter @pokemon-draft/domain build \
 && pnpm --filter @pokemon-draft/showdown-adapter build \
 && pnpm --filter @pokemon-draft/web build \
 && pnpm --filter @pokemon-draft/api build

# ---------- runtime ----------
FROM node:22-bookworm-slim AS runtime
WORKDIR /repo
ENV NODE_ENV=production
RUN corepack enable
# Instala direto da imagem de build para preservar a estrutura do workspace
# (node_modules com symlinks internos já resolvendo e o store do pnpm).
COPY --from=build /repo /repo
# Remove o que o runtime não precisa. Cuidado: apps/api/src/generated (cliente
# Prisma) é necessário em runtime e NÃO pode ser removido.
RUN rm -rf apps/web/src packages/domain/src packages/shared/src packages/showdown-adapter/src \
 && find apps/api/src -mindepth 1 -maxdepth 1 ! -name generated -exec rm -rf {} + \
 && rm -rf .git coverage
EXPOSE 3000
CMD ["node", "apps/api/dist/server.js"]
