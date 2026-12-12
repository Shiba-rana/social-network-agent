import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { parseEnv } from '../src/config/env.js';
import { redactString, sanitizeMeta } from '../src/config/logger.js';

const testEnv = parseEnv({
  NODE_ENV: 'test',
  PORT: '4000',
  CORS_ORIGIN: 'http://localhost:5173,https://studio.example.com',
  DATABASE_URL: 'postgresql://postgres:secretpass@localhost:5432/test_db',
  JWT_SECRET: 'a'.repeat(32),
  JWT_REFRESH_SECRET: 'b'.repeat(32),
  GOOGLE_GENERATIVE_AI_API_KEY: '',
});

describe('Phase 2.1 — Express Backend Foundation', () => {
  it('returns 200 and healthy status when database is connected', async () => {
    const app = createApp({
      env: testEnv,
      checkDb: async () => ({
        status: 'connected',
        latencyMs: 4,
        pgvectorEnabled: true,
      }),
    });

    const res = await request(app).get('/api/v1/health');

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.status).toBe('ok');
    expect(res.body.data.service).toBe('social-network-agents-backend');
    expect(res.body.data.database).toEqual({
      status: 'connected',
      latencyMs: 4,
      pgvectorEnabled: true,
    });
    // Ensure Helmet headers are active and x-powered-by is hidden
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-powered-by']).toBeUndefined();
  });

  it('returns degraded status when database is disconnected and 503 when strict=true', async () => {
    const app = createApp({
      env: testEnv,
      checkDb: async () => ({ status: 'disconnected' }),
    });

    const livenessRes = await request(app).get('/api/v1/health');
    expect(livenessRes.status).toBe(200);
    expect(livenessRes.body.data.status).toBe('degraded');
    expect(livenessRes.body.data.database).toEqual({ status: 'disconnected' });

    const strictRes = await request(app).get('/api/v1/health?strict=true');
    expect(strictRes.status).toBe(503);
    expect(strictRes.body.data.status).toBe('degraded');
  });

  it('validates query parameters via Zod middleware', async () => {
    const app = createApp({
      env: testEnv,
      checkDb: async () => ({ status: 'connected', latencyMs: 1, pgvectorEnabled: true }),
    });

    const res = await request(app).get('/api/v1/health?strict=invalid');
    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('enforces CORS allowlist from environment variables', async () => {
    const app = createApp({
      env: testEnv,
      checkDb: async () => ({ status: 'connected', latencyMs: 1, pgvectorEnabled: true }),
    });

    const allowed = await request(app)
      .get('/api/v1/health')
      .set('Origin', 'http://localhost:5173');
    expect(allowed.status).toBe(200);
    expect(allowed.headers['access-control-allow-origin']).toBe('http://localhost:5173');

    const blocked = await request(app)
      .get('/api/v1/health')
      .set('Origin', 'https://untrusted.example.com');
    expect(blocked.status).toBe(403);
    expect(blocked.body.success).toBe(false);
    expect(blocked.body.error.code).toBe('FORBIDDEN');
  });

  it('handles unmatched routes with standardized 404 JSON envelope', async () => {
    const app = createApp({
      env: testEnv,
      checkDb: async () => ({ status: 'connected', latencyMs: 1, pgvectorEnabled: true }),
    });

    const res = await request(app).get('/api/v1/nonexistent');
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      success: false,
      error: {
        code: 'NOT_FOUND',
        message: 'Route GET /api/v1/nonexistent not found',
      },
    });
  });

  it('handles malformed JSON payloads with 400 INVALID_JSON', async () => {
    const app = createApp({
      env: testEnv,
      checkDb: async () => ({ status: 'connected', latencyMs: 1, pgvectorEnabled: true }),
    });

    const res = await request(app)
      .post('/api/v1/health')
      .set('Content-Type', 'application/json')
      .send('{"broken":');

    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
    expect(res.body.error.code).toBe('INVALID_JSON');
  });

  it('redacts database credentials and secrets from logs', () => {
    const redacted = redactString(
      'Failed connecting to postgresql://admin:SuperSecret99@db.internal:5432/prod'
    );
    expect(redacted).not.toContain('SuperSecret99');
    expect(redacted).toContain('postgresql://***:***@db.internal:5432/prod');

    const cleanMeta = sanitizeMeta({
      DATABASE_URL: 'postgresql://user:pass@localhost:5432/db',
      jwtSecret: 'very-secret',
      safeField: 'visible',
    });
    expect(cleanMeta).toEqual({
      DATABASE_URL: '[REDACTED]',
      jwtSecret: '[REDACTED]',
      safeField: 'visible',
    });
  });

  it('handles OPTIONS preflight for /auth/login and /auth/refresh with exact configured origins and credentials', async () => {
    const multiOriginEnv = {
      ...testEnv,
      CORS_ORIGIN: 'http://localhost:5173/, https://ainetwork.vercel.app ',
    };
    const app = createApp({
      env: multiOriginEnv,
      checkDb: async () => ({ status: 'connected', latencyMs: 1, pgvectorEnabled: true }),
    });

    for (const path of ['/api/v1/auth/login', '/api/v1/auth/refresh']) {
      for (const origin of ['http://localhost:5173', 'https://ainetwork.vercel.app']) {
        const res = await request(app)
          .options(path)
          .set('Origin', origin)
          .set('Access-Control-Request-Method', 'POST')
          .set('Access-Control-Request-Headers', 'content-type,authorization');

        expect(res.status).toBe(204);
        expect(res.headers['access-control-allow-origin']).toBe(origin);
        expect(res.headers['access-control-allow-credentials']).toBe('true');
        expect(res.headers['access-control-allow-methods']).toContain('POST');
        expect(res.headers['access-control-allow-methods']).toContain('OPTIONS');
        expect(res.headers['access-control-allow-headers']).toContain('Content-Type');
        expect(res.headers['access-control-allow-headers']).toContain('Authorization');
      }

      const blocked = await request(app)
        .options(path)
        .set('Origin', 'https://untrusted.example.com')
        .set('Access-Control-Request-Method', 'POST');

      expect(blocked.status).toBe(403);
      expect(blocked.headers['access-control-allow-origin']).toBeUndefined();
    }
  });
});
