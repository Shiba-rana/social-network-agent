import { createGoogleGenerativeAI } from '@ai-sdk/google';
import type { AgentConfig } from '@mastra/core/agent';
import { AIProviderError } from '../guardrails/errors.js';

export type AgentModel = AgentConfig['model'];

export interface GeminiProviderBundle {
  supervisorModel: AgentModel;
  workerModel: AgentModel;
  supervisorModelId: string;
  workerModelId: string;
  isConfigured: boolean;
}

export interface GeminiFactoryOptions {
  apiKey: string;
  supervisorModelId: string;
  workerModelId: string;
  customSupervisorModel?: AgentModel;
  customWorkerModel?: AgentModel;
}

/**
 * Instantiates Google Gemini language models via @ai-sdk/google.
 * Accepts optional injected models for deterministic unit testing without live API calls.
 */
export function createGeminiModels(options: GeminiFactoryOptions): GeminiProviderBundle {
  if (options.customSupervisorModel && options.customWorkerModel) {
    return {
      supervisorModel: options.customSupervisorModel,
      workerModel: options.customWorkerModel,
      supervisorModelId: options.supervisorModelId,
      workerModelId: options.workerModelId,
      isConfigured: true,
    };
  }

  const apiKey = options.apiKey.trim();
  if (!apiKey) {
    throw new AIProviderError(
      'Google Gemini API key is not configured. Set GOOGLE_GENERATIVE_AI_API_KEY in ai-agents/.env.',
      { code: 'GEMINI_NOT_CONFIGURED', retryable: false }
    );
  }

  const googleProvider = createGoogleGenerativeAI({ apiKey });

  return {
    supervisorModel:
      options.customSupervisorModel ??
      (googleProvider(options.supervisorModelId) as unknown as AgentModel),
    workerModel:
      options.customWorkerModel ??
      (googleProvider(options.workerModelId) as unknown as AgentModel),
    supervisorModelId: options.supervisorModelId,
    workerModelId: options.workerModelId,
    isConfigured: true,
  };
}
