import { z } from 'zod';

/**
 * Validação de ambiente (README §17).
 * A aplicação deve falhar na inicialização quando variáveis obrigatórias
 * estiverem ausentes ou inválidas.
 */
const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  WEB_ORIGIN: z.string().url().default('http://localhost:5173'),
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
  SHOWDOWN_FORMAT_ID: z.string().min(1).default('gen9nationaldexag'),
  SHOWDOWN_PACKAGE_VERSION: z.string().min(1).optional(),
  DATABASE_URL: z.string().optional(),
  DATABASE_SCHEMA: z.string().min(1).default('public'),
  SESSION_SECRET: z.string().min(16, 'SESSION_SECRET precisa de ao menos 16 caracteres'),
  INVITE_CODE_SECRET: z.string().min(16, 'INVITE_CODE_SECRET precisa de ao menos 16 caracteres'),
  // 'lax' no mesmo site (padrão); 'none' só com domínios distintos (exige Secure).
  SESSION_COOKIE_SAME_SITE: z.enum(['lax', 'none', 'strict']).optional(),
  /** Diretório do `apps/web/dist` servido pela API em produção (opcional). */
  WEB_DIST_PATH: z.string().min(1).optional(),
});

export type AppEnv = z.infer<typeof envSchema>;

export function loadEnv(source: NodeJS.ProcessEnv = process.env): AppEnv {
  const parsed = envSchema.safeParse(source);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`)
      .join('; ');
    throw new Error(`Configuração de ambiente inválida: ${issues}`);
  }
  return parsed.data;
}
