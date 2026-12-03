import { getPrisma, closePrisma } from '../lib/prisma.js';
import { importCatalog } from '../lib/catalog.js';

/**
 * Importa/indexa o catálogo do Dex fixado e gera presets automáticos
 * validados (RF-04/RF-05/RF-18).
 *
 * Uso:
 *   DATABASE_URL=... DATABASE_SCHEMA=public \
 *   pnpm --filter @pokemon-draft/api run catalog:import
 */

async function main(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    console.error('DATABASE_URL é obrigatória para importar o catálogo.');
    process.exitCode = 1;
    return;
  }

  const schema = process.env.DATABASE_SCHEMA ?? 'public';
  const formatId = process.env.SHOWDOWN_FORMAT_ID ?? 'gen9nationaldexag';

  const prisma = getPrisma({ connectionString: databaseUrl, schema });
  const report = await importCatalog(prisma, { formatId });

  console.log(
    JSON.stringify(
      {
        formatId,
        schema,
        ...report,
      },
      null,
      2,
    ),
  );

  await closePrisma();
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
