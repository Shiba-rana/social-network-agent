import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { z } from 'zod';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Load backend/.env first, then fallback to workspace root .env
dotenv.config({ path: path.resolve(__dirname, '../../.env') });
dotenv.config({ path: path.resolve(__dirname, '../../../.env') });

export const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    HOST: z.string().min(1).default('0.0.0.0'),
    PORT: z.coerce.number().int().min(1).max(65535).default(4000),
    CORS_ORIGIN: z.string().min(1).default('http://localhost:5173'),
    COOKIE_SAME_SITE: z.enum(['lax', 'strict', 'none']).default('lax'),

    DATABASE_URL: z
      .string()
      .min(1, 'DATABASE_URL is required')
      .refine(
        (val) => val.startsWith('postgresql://') || val.startsWith('postgres://'),
        'DATABASE_URL must be a valid PostgreSQL connection string'
      ),

    JWT_SECRET: z.string().min(32, 'JWT_SECRET must be at least 32 characters'),
    JWT_REFRESH_SECRET: z
      .string()
      .min(32, 'JWT_REFRESH_SECRET must be at least 32 characters'),
    JWT_EXPIRES_IN: z
      .string()
      .trim()
      .regex(/^\d+[smhd]$/, 'JWT_EXPIRES_IN must match format like 15m, 1h, or 7d')
      .default('15m'),
    JWT_REFRESH_EXPIRES_IN: z
      .string()
      .trim()
      .regex(/^\d+[smhd]$/, 'JWT_REFRESH_EXPIRES_IN must match format like 7d or 24h')
      .default('7d'),

    GOOGLE_GENERATIVE_AI_API_KEY: z.string().optional().default(''),
    GEMINI_SUPERVISOR_MODEL: z.string().min(1).default('gemini-3.5-flash-lite'),
    GEMINI_WORKER_MODEL: z.string().min(1).default('gemini-3.5-flash-lite'),
    GEMINI_EMBEDDING_MODEL: z.string().min(1).default('gemini-embedding-001'),

    SEMANTIC_SIMILARITY_THRESHOLD: z.coerce.number().min(0).max(1).default(0.72),
    RELEVANCE_MIN_THRESHOLD: z.coerce.number().min(0).max(1).default(0.35),
    RELEVANCE_MAX_RECIPIENTS: z.coerce.number().int().min(1).max(500).default(25),
    RELEVANCE_CANDIDATE_LIMIT: z.coerce.number().int().min(1).max(1000).default(100),
    RELEVANCE_WEIGHT_TOPIC: z.coerce.number().min(0).max(1).default(0.4),
    RELEVANCE_WEIGHT_INDUSTRY: z.coerce.number().min(0).max(1).default(0.25),
    RELEVANCE_WEIGHT_VECTOR: z.coerce.number().min(0).max(1).default(0.35),
    RELEVANCE_SUBSCRIPTION_BOOST: z.coerce.number().min(0).max(0.5).default(0.15),
    AI_MIN_CONFIDENCE: z.coerce.number().min(0).max(1).default(0.65),
    AI_MAX_RESPONSE_DEPTH: z.coerce.number().int().min(1).max(20).default(4),
    AI_MAX_RESPONSES_PER_POST: z.coerce.number().int().min(1).max(5).default(1),
    AI_EXECUTION_TIMEOUT_MS: z.coerce.number().int().min(1000).max(120_000).default(25_000),
    AGENT_MAX_STEPS: z.coerce.number().int().min(1).max(20).default(8),
    AGENT_COOLDOWN_SECONDS: z.coerce.number().int().min(0).max(3600).default(30),
    POST_PROCESSOR_MAX_CONCURRENCY: z.coerce.number().int().min(1).max(10).default(2),
    POST_PROCESSOR_MAX_RETRIES: z.coerce.number().int().min(0).max(5).default(2),
    POST_PROCESSOR_RETRY_DELAY_MS: z.coerce.number().int().min(0).max(10_000).default(500),
    POST_PROCESSOR_EMBEDDING_TIMEOUT_MS: z.coerce
      .number()
      .int()
      .min(500)
      .max(30_000)
      .default(8_000),
  })
  .superRefine((data, ctx) => {
    if (data.JWT_SECRET === data.JWT_REFRESH_SECRET) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['JWT_REFRESH_SECRET'],
        message: 'JWT_REFRESH_SECRET must be different from JWT_SECRET',
      });
    }

    if (
      data.NODE_ENV === 'production' &&
      data.GOOGLE_GENERATIVE_AI_API_KEY.trim().length === 0
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['GOOGLE_GENERATIVE_AI_API_KEY'],
        message: 'GOOGLE_GENERATIVE_AI_API_KEY is required in production',
      });
    }
  });

/**
 * Validates environment variables against envSchema.
 * @param {NodeJS.ProcessEnv} [rawEnv]
 */
export function parseEnv(rawEnv = process.env) {
  const parsed = envSchema.safeParse(rawEnv);

  if (!parsed.success) {
    const details = parsed.error.issues
      .map((issue) => `  - ${issue.path.join('.') || 'env'}: ${issue.message}`)
      .join('\n');

    throw new Error(
      `Invalid environment configuration:\n${details}\n\nCopy backend/.env.example to backend/.env and configure required variables.`
    );
  }

  return parsed.data;
}

let cachedEnv = null;

export function getEnv() {
  if (!cachedEnv) {
    cachedEnv = parseEnv(process.env);
  }
  return cachedEnv;
}

export function resetEnvCache() {
  cachedEnv = null;
}
