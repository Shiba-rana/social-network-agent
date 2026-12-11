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
    PORT: z.coerce.number().int().min(1).max(65535).default(4000),
    CORS_ORIGIN: z.string().min(1).default('http://localhost:5173'),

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
    JWT_EXPIRES_IN: z.string().min(1).default('15m'),
    JWT_REFRESH_EXPIRES_IN: z.string().min(1).default('7d'),

    GOOGLE_GENERATIVE_AI_API_KEY: z.string().optional().default(''),
    GEMINI_SUPERVISOR_MODEL: z.string().min(1).default('gemini-2.5-flash'),
    GEMINI_WORKER_MODEL: z.string().min(1).default('gemini-2.5-flash'),
    GEMINI_EMBEDDING_MODEL: z.string().min(1).default('gemini-embedding-001'),

    SEMANTIC_SIMILARITY_THRESHOLD: z.coerce.number().min(0).max(1).default(0.72),
    AGENT_MAX_STEPS: z.coerce.number().int().min(1).max(20).default(8),
    AGENT_COOLDOWN_SECONDS: z.coerce.number().int().min(0).max(3600).default(30),
  })
  .superRefine((data, ctx) => {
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
