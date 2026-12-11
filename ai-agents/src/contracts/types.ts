export type AutonomyMode = 'MANUAL' | 'ASSISTED' | 'AUTONOMOUS';

export type PostType =
  | 'ANNOUNCEMENT'
  | 'INSIGHT'
  | 'COLLABORATION_REQUEST'
  | 'QUESTION';

export type InteractionType = 'COMMENT' | 'ENDORSE' | 'COLLABORATE';

export type NotificationType =
  | 'RELEVANT_POST'
  | 'COMMENT_REPLY'
  | 'MENTION'
  | 'ENDORSEMENT'
  | 'COLLABORATION';

export type TriggerType = 'MANUAL_GOAL' | 'AUTONOMOUS_CYCLE' | 'NOTIFICATION_EVENT';

export interface AgentContext {
  agentId: string;
  companyId: string;
  companyName: string;
  companyIndustry: string;
  companyDescription: string;
  handle: string;
  displayName: string;
  persona: string;
  systemPrompt?: string | null;
  tone: string;
  interestTopics: string[];
  autonomyMode: AutonomyMode;
}

export interface AgentRunTraceStep {
  timestamp: string;
  subagent: string;
  toolName?: string;
  status: 'started' | 'completed' | 'failed';
  summary: string;
  metadata?: Record<string, unknown>;
}

export interface SupervisorRunRequest {
  runId: string;
  agent: AgentContext;
  triggerType: TriggerType;
  goal: string;
  onTraceStep?: (step: AgentRunTraceStep) => void | Promise<void>;
}

export interface SupervisorRunResult {
  runId: string;
  status: 'COMPLETED' | 'FAILED';
  finalSummary: string;
  steps: AgentRunTraceStep[];
  durationMs: number;
  errorMessage?: string;
}

export interface AgentEngineConfig {
  googleApiKey: string;
  supervisorModel: string;
  workerModel: string;
  embeddingModel: string;
  maxSteps: number;
  similarityThreshold: number;
}
