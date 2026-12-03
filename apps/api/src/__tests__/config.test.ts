import { describe, expect, it } from 'vitest';
import { loadEnv } from '../config.js';

const SECRETS = {
  SESSION_SECRET: 's'.repeat(32),
  INVITE_CODE_SECRET: 'i'.repeat(32),
};

describe('loadEnv', () => {
  it('aplica valores padrão', () => {
    const env = loadEnv(SECRETS);
    expect(env.PORT).toBe(3000);
    expect(env.SHOWDOWN_FORMAT_ID).toBe('gen9nationaldexag');
    expect(env.DATABASE_SCHEMA).toBe('public');
  });

  it('rejeita porta inválida', () => {
    expect(() => loadEnv({ ...SECRETS, PORT: 'abc' })).toThrow(
      /Configuração de ambiente inválida/,
    );
  });

  it('exige segredos de sessão e de código de convite', () => {
    expect(() => loadEnv({})).toThrow(/Configuração de ambiente inválida/);
    expect(() => loadEnv({ ...SECRETS, SESSION_SECRET: 'curta' })).toThrow(
      /Configuração de ambiente inválida/,
    );
  });
});
