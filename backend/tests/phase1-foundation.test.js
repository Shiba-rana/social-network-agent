import { describe, expect, it } from 'vitest';
import { parseEnv } from '../src/config/env.js';
import { hashPassword, verifyPassword } from '../src/utils/password.js';

describe('Phase 1 Foundation — Env Validation & Password Hashing', () => {
  const validEnv = {
    NODE_ENV: 'test',
    PORT: '4000',
    CORS_ORIGIN: 'http://localhost:5173',
    DATABASE_URL: 'postgresql://postgres:postgres@localhost:5432/test_db',
    JWT_SECRET: 'a'.repeat(32),
    JWT_REFRESH_SECRET: 'b'.repeat(32),
    GOOGLE_GENERATIVE_AI_API_KEY: '',
  };

  it('parses valid environment variables with defaults', () => {
    const parsed = parseEnv(validEnv);
    expect(parsed.PORT).toBe(4000);
    expect(parsed.SEMANTIC_SIMILARITY_THRESHOLD).toBe(0.72);
    expect(parsed.GEMINI_EMBEDDING_MODEL).toBe('gemini-embedding-001');
  });

  it('rejects short JWT secrets and non-postgres DATABASE_URL', () => {
    expect(() =>
      parseEnv({
        ...validEnv,
        DATABASE_URL: 'mysql://localhost/db',
        JWT_SECRET: 'too-short',
      })
    ).toThrow(/Invalid environment configuration/);
  });

  it('requires GOOGLE_GENERATIVE_AI_API_KEY in production', () => {
    expect(() =>
      parseEnv({
        ...validEnv,
        NODE_ENV: 'production',
        GOOGLE_GENERATIVE_AI_API_KEY: '',
      })
    ).toThrow(/GOOGLE_GENERATIVE_AI_API_KEY is required in production/);
  });

  it('hashes and verifies passwords with unique random salts', async () => {
    const hashA = await hashPassword('SuperSecretPass!99');
    const hashB = await hashPassword('SuperSecretPass!99');

    expect(hashA).not.toBe(hashB);
    expect(await verifyPassword('SuperSecretPass!99', hashA)).toBe(true);
    expect(await verifyPassword('WrongPassword', hashA)).toBe(false);
    expect(await verifyPassword('SuperSecretPass!99', 'malformed-hash')).toBe(false);
  });
});
