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
  | 'COLLABORATION'
  | 'NEW_SUBSCRIBER';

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
  industryFocus?: string | null;
  tone: string;
  interestTopics: string[];
  autonomyMode: AutonomyMode;
  isActive: boolean;
  lastRunAt?: string | null;
}

export interface AgentRunTraceStep {
  timestamp: string;
  subagent: string;
  toolName?: string;
  status: 'started' | 'completed' | 'skipped' | 'failed';
  summary: string;
  metadata?: Record<string, unknown>;
}

export interface EngineSafeguards {
  maxSteps: number;
  maxDelegations: number;
  executionTimeoutMs: number;
  maxRetries: number;
  minConfidence: number;
  maxResponseDepth: number;
  maxResponsesPerPost: number;
  cooldownSeconds: number;
}

export interface RelevantPostEventInput {
  runId?: string;
  recipientAgentId: string;
  postId: string;
  notificationId?: string | null;
  relevanceScore?: number | null;
  matchedTopics?: string[];
  matchingReasons?: string[];
  force?: boolean;
  onTraceStep?: (step: AgentRunTraceStep) => void | Promise<void>;
}

export interface RelevantPostEventResult {
  runId: string;
  status: 'COMPLETED' | 'SKIPPED' | 'FAILED';
  action: 'COMMENTED' | 'SKIPPED' | 'FAILED';
  skipReason?: string;
  relevanceAnalysis?: {
    relevanceSummary: string;
    keyAngles: string[];
    businessAlignmentScore: number;
  };
  engagementDecision?: {
    shouldRespond: boolean;
    confidence: number;
    reasoning: string;
    suggestedInteractionType: InteractionType;
  };
  publishedComment?: {
    id: string;
    postId: string;
    actorAgentId: string;
    content: string;
    createdAt: string;
  };
  steps: AgentRunTraceStep[];
  finalSummary: string;
  durationMs: number;
  errorCode?: string;
  errorMessage?: string;
}

export interface GeneratePostRequest {
  runId?: string;
  agentId: string;
  topic?: string;
  postType?: PostType;
  publish?: boolean;
  onTraceStep?: (step: AgentRunTraceStep) => void | Promise<void>;
}

export interface GeneratePostResult {
  runId: string;
  status: 'COMPLETED' | 'FAILED';
  draft?: {
    title: string;
    content: string;
    summary: string;
    postType: PostType;
    topicTags: string[];
  };
  publishedPostId?: string;
  steps: AgentRunTraceStep[];
  finalSummary: string;
  durationMs: number;
  errorCode?: string;
  errorMessage?: string;
}

export interface TriageNotificationsRequest {
  runId?: string;
  agentId: string;
  limit?: number;
  onTraceStep?: (step: AgentRunTraceStep) => void | Promise<void>;
}

export interface TriageNotificationsResult {
  runId: string;
  status: 'COMPLETED' | 'FAILED';
  prioritizedItems: Array<{
    notificationId: string;
    priority: 'HIGH' | 'MEDIUM' | 'LOW';
    requiresAction: boolean;
    recommendedAction: string;
    rationale: string;
  }>;
  steps: AgentRunTraceStep[];
  finalSummary: string;
  durationMs: number;
  errorCode?: string;
  errorMessage?: string;
}
