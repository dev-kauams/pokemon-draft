import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, extname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import rateLimit from '@fastify/rate-limit';
import { loadEnv } from './config.js';
import { createPrismaClient, getPrisma } from './lib/prisma.js';
import { serialQueueFor } from './lib/serial.js';
import { AppError, toAppError } from './lib/errors.js';
import { registerRoomRoutes } from './routes/rooms.js';
import { registerSessionRoutes } from './routes/session.js';
import { registerPokemonRoutes } from './routes/pokemon.js';
import { registerBattleRoutes } from './routes/battles.js';
import { registerTournamentRoutes } from './routes/tournaments.js';
import { createGateway, roomChannel, ROOM_NAMESPACE } from './realtime/gateway.js';
import { createAuctionRuntime } from './auction/runtime.js';
import { checkFormat, formatMetadata } from '@pokemon-draft/showdown-adapter';

/**
 * API do MVP (Fase 1).
 *
 * Rotas de saúde, formato do simulador, sessão de convidado e salas.
 * Leilão, batalhas e torneios entram nas fases seguintes.
 */
export async function buildServer(env = loadEnv()) {
  const app = Fastify({
    logger: { level: env.LOG_LEVEL },
    // Sem CORS aberto: a origem do frontend é validada explicitamente.
    bodyLimit: 32 * 1024,
  });

  // Plugins são registrados sem `await`: `fastify.register()` devolve a própria
  // instância, que é *thenable* no Fastify v5, e um `await` nela dispara o boot
  // da árvore de plugins. A ordem de carregamento é a ordem de registro, e o
  // boot completo acontece em `app.ready()`.
  app.register(cookie);
  app.register(rateLimit, {
    global: true,
    max: 120,
    timeWindow: '1 minute',
    // O limitador lança o valor devolvido aqui; um `AppError` preserva o
    // envelope `{ ok: false, error }` e o status 429 do projeto.
    errorResponseBuilder: () =>
      new AppError('RATE_LIMITED', 'Muitas requisições. Tente novamente em instantes.'),
  });

  app.setErrorHandler((error, request, reply) => {
    const appError = toAppError(error);
    if (appError.statusCode >= 500) {
      request.log.error({ err: error }, 'erro ao processar requisição');
    }
    return reply.status(appError.statusCode).send({
      ok: false,
      error: {
        code: appError.code,
        message: appError.message,
        ...(appError.details === undefined ? {} : { details: appError.details }),
      },
    });
  });

  // Socket.IO compartilha a mesma HTTP server do Fastify.
  const prisma = getPrisma({ schema: env.DATABASE_SCHEMA });
  // O runtime do leilão usa um cliente próprio: o ticker consulta o banco em
  // intervalos curtos e não deve disputar conexão com o caminho de requisição.
  const auctionPrisma = createPrismaClient({ schema: env.DATABASE_SCHEMA });
  const auctionRuntime = createAuctionRuntime({ prisma: auctionPrisma });
  // O gateway também usa um cliente dedicado: o adapter-pg reutiliza a
  // prepared statement sem nome na mesma conexão, e queries concorrentes no
  // mesmo cliente misturam os parâmetros.
  const gatewayPrisma = createPrismaClient({ schema: env.DATABASE_SCHEMA });
  const gateway = createGateway(app.server, { env, prisma: gatewayPrisma, auction: auctionRuntime.engine });

  // As rotas ficam em um plugin registrado DEPOIS do rate-limit. O limitador
  // instala o hook `onRoute` quando carrega, e esse hook roda de forma
  // síncrona na declaração da rota — logo a rota precisa ser declarada depois
  // que o limitador carregou. O escopo filho é criado nesse momento e herda o
  // hook da instância raiz.
  app.register(async (instance) => {
    instance.get('/health', async () => {
      let db = 'down';
      try {
        const client = getPrisma({ schema: env.DATABASE_SCHEMA });
        await serialQueueFor(client).run(() => client.$queryRawUnsafe('SELECT 1'));
        db = 'ok';
      } catch {
        // DB não está disponível nesta sessão; não falha o health check.
      }
      return { status: 'ok', db };
    });

    instance.get('/api/showdown/format', async () => {
      const format = checkFormat(env.SHOWDOWN_FORMAT_ID);
      const metadata = formatMetadata(env.SHOWDOWN_FORMAT_ID);
      return {
        ...format,
        showdownVersion: metadata.showdownVersion,
        // Versão fixada no ambiente divergente da instalada: falha explícita,
        // nunca troca silenciosa de versão do simulador (README §6.1).
        versionMatches:
          env.SHOWDOWN_PACKAGE_VERSION === undefined ||
          env.SHOWDOWN_PACKAGE_VERSION === metadata.showdownVersion,
      };
    });

    await registerSessionRoutes(instance, { env });
    await registerRoomRoutes(instance, { env });
    await registerPokemonRoutes(instance, { env });
    // As rotas de batalha compartilham o serviço do gateway: a batalha
    // iniciada por HTTP é respondida pelas decisões via Socket.IO.
    await registerBattleRoutes(instance, { env, battles: gateway.battles });
    // O torneio usa o mesmo serviço do gateway: a classificação é atualizada
    // quando a batalha termina.
    await registerTournamentRoutes(instance, { env, tournaments: gateway.tournaments });
  });

  // Em produção a API pode servir o build do frontend (`apps/web/dist`) na
  // mesma origem — cookie e socket same-origin, sem proxy. Ausente o
  // diretório (dev/teste/CI), nada é registrado. Handler manual mínimo:
  // assets conhecidos + fallback SPA para `index.html`.
  const webDistPath = resolve(
    env.WEB_DIST_PATH ??
      join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'web', 'dist'),
  );
  if (existsSync(join(webDistPath, 'index.html'))) {
    const contentTypes: Record<string, string> = {
      '.html': 'text/html; charset=utf-8',
      '.js': 'text/javascript; charset=utf-8',
      '.css': 'text/css; charset=utf-8',
      '.json': 'application/json; charset=utf-8',
      '.svg': 'image/svg+xml',
      '.png': 'image/png',
      '.ico': 'image/x-icon',
      '.woff2': 'font/woff2',
    };
    app.setNotFoundHandler((request, reply) => {
      const url = request.raw.url ?? '';
      const pathname = normalize(decodeURIComponent(url.split('?')[0] ?? '/'));
      if (
        request.method !== 'GET' ||
        pathname.startsWith('/api/') ||
        pathname.startsWith('/socket.io')
      ) {
        return reply.code(404).send({
          ok: false,
          error: { code: 'NOT_FOUND', message: 'Rota não encontrada.' },
        });
      }
      // Anti traversal: o caminho resolvido precisa ficar dentro do dist.
      const filePath = resolve(join(webDistPath, pathname));
      const inside = filePath === webDistPath || filePath.startsWith(webDistPath + sep);
      if (
        inside &&
        request.method === 'GET' &&
        existsSync(filePath) &&
        statSync(filePath).isFile()
      ) {
        const type = contentTypes[extname(filePath)] ?? 'application/octet-stream';
        return reply.type(type).send(readFileSync(filePath));
      }
      return reply
        .type(contentTypes['.html']!)
        .send(readFileSync(join(webDistPath, 'index.html')));
    });
  }

  // O motor do leilão transmite os eventos para a sala; o snapshot autoritativo
  // acompanha cada mudança relevante.
  auctionRuntime.setBroadcaster({
    emit: (roomId, event, payload) => {
      gateway.io.of(ROOM_NAMESPACE).to(roomChannel(roomId)).emit(event, payload);
    },
  });
  auctionRuntime.start();

  app.addHook('onClose', async () => {
    auctionRuntime.stop();
    await auctionPrisma.$disconnect();
    await gateway.close();
    await gatewayPrisma.$disconnect();
  });

  return app;
}

async function main(): Promise<void> {
  const env = loadEnv();
  const app = await buildServer(env);
  await app.listen({ port: env.PORT, host: '0.0.0.0' });
}

const entrypoint = process.argv[1] ?? '';
if (entrypoint.endsWith('server.ts') || entrypoint.endsWith('server.js')) {
  main().catch((error: unknown) => {
    console.error(error);
    process.exit(1);
  });
}
