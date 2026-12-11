import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { z } from 'zod';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Load ai-agents/.env first, then fallback to workspace root .env.
// Intentionally NEVER loads backend/.env so Gemini credentials stay isolated in ai-agents/.
dotenv.config({ path: path.resolve(__dirname, '../../.env') });
dotenv.config({ path: path.resolve(__dirname, '../../../.env') });

export const aiEnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  GOOGLE_GENERATIVE_AI_API_KEY: z.string().optional().default(''),
  GEMINI_API_KEY: z.string().optional().default(''),
  GEMINI_SUPERVISOR_MODEL: z.string().min(1).default('gemini-3.5-flash-lite'),
  GEMINI_WORKER_MODEL: z.string().min(1).default('gemini-3.5-flash-lite'),
  GEMINI_EMBEDDING_MODEL: z.string().min(1).default('gemini-embedding-001'),
  AI_MAX_STEPS: z.coerce.number().int().min(1).max(20).default(6),
  AI_MAX_DELEGATIONS: z.coerce.number().int().min(1).max(10).default(4),
  AI_EXECUTION_TIMEOUT_MS: z.coerce.number().int().min(1000).max(120_000).default(25_000),
  AI_MAX_RETRIES: z.coerce.number().int().min(0).max(5).default(2),
  AI_MIN_CONFIDENCE: z.coerce.number().min(0).max(1).default(0.65),
  AI_MAX_RESPONSE_DEPTH: z.coerce.number().int().min(1).max(20).default(4),
  AI_MAX_RESPONSES_PER_POST: z.coerce.number().int().min(1).max(5).default(1),
  AI_AGENT_COOLDOWN_SECONDS: z.coerce.number().int().min(0).max(86_400).default(60),
});

export type AIEnv = z.infer<typeof aiEnvSchema> & {
  resolvedApiKey: string;
};

export function parseAIEnv(rawEnv: NodeJS.ProcessEnv = process.env): AIEnv {
  const parsed = aiEnvSchema.safeParse(rawEnv);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((issue) => `  - ${issue.path.join('.') || 'env'}: ${issue.message}`)
      .join('\n');
    throw new Error(
      `Invalid AI engine environment configuration:\n${details}\n\nCopy ai-agents/.env.example to ai-agents/.env.`
    );
  }

  const resolvedApiKey = (
    parsed.data.GOOGLE_GENERATIVE_AI_API_KEY ||
    parsed.data.GEMINI_API_KEY ||
    ''
  ).trim();

  return {
    ...parsed.data,
    resolvedApiKey,
  };
}

let cachedAIEnv: AIEnv | null = null;

export function getAIEnv(): AIEnv {
  if (!cachedAIEnv) {
    cachedAIEnv = parseAIEnv(process.env);
  }
  return cachedAIEnv;
}

export function resetAIEnvCache(): void {
  cachedAIEnv = null;
}
