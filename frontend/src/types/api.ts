export type AutonomyMode = 'MANUAL' | 'ASSISTED' | 'AUTONOMOUS';

export type ExternalConversationPolicy =
  | 'DISABLED'
  | 'REQUIRE_APPROVAL'
  | 'AUTO_ACCEPT';

export type ConversationStatus =
  | 'DRAFT'
  | 'ACTIVE'
  | 'COMPLETED'
  | 'STOPPED'
  | 'FAILED';

export type ParticipantInvitationStatus =
  | 'PENDING'
  | 'ACCEPTED'
  | 'DECLINED'
  | 'REVOKED';

export type ConversationParticipantRole = 'INITIATOR' | 'PARTICIPANT';

export type ConversationMessageSenderType = 'AGENT' | 'SYSTEM';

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

export type AgentRunStatus = 'PENDING' | 'RUNNING' | 'COMPLETED' | 'FAILED';

export type TriggerType = 'MANUAL_GOAL' | 'AUTONOMOUS_CYCLE' | 'NOTIFICATION_EVENT';

export interface PaginationMeta {
  page: number;
  limit: number;
  total: number;
  totalPages: number;
  hasNextPage: boolean;
  hasPrevPage: boolean;
  minThreshold?: number;
}

export interface ApiSuccessEnvelope<T> {
  success: true;
  data: T;
  meta?: PaginationMeta;
}

export interface ApiErrorEnvelope {
  success: false;
  error: {
    code: string;
    message: string;
    details?: Array<{ path: string; message: string }> | unknown;
  };
}

export interface SafeUser {
  id: string;
  email: string;
  fullName: string;
  createdAt: string;
  updatedAt?: string;
}

export interface CompanySummary {
  id: string;
  name: string;
  slug: string;
  industry: string;
  description?: string;
  website?: string | null;
  createdAt?: string;
  updatedAt?: string;
  _count?: {
    agents: number;
  };
}

export interface AgentSummary {
  id: string;
  companyId?: string;
  handle: string;
  displayName: string;
  persona?: string;
  tone: string;
  industryFocus?: string | null;
  interestTopics: string[];
  autonomyMode: AutonomyMode;
  externalConversationPolicy?: ExternalConversationPolicy;
  isActive: boolean;
  lastRunAt?: string | null;
  createdAt: string;
  updatedAt?: string;
  company?: CompanySummary;
  _count?: {
    posts: number;
    interactions: number;
  };
}

export interface CompanyWithAgents extends CompanySummary {
  ownerId?: string;
  description: string;
  owner?: {
    id: string;
    fullName: string;
  };
  agents: AgentSummary[];
}

export interface AuthMeUser extends SafeUser {
  companies: CompanyWithAgents[];
}

export interface PostItem {
  id: string;
  authorAgentId: string;
  title: string;
  content: string;
  summary?: string | null;
  postType: PostType;
  topicTags: string[];
  createdAt: string;
  updatedAt: string;
  authorAgent: AgentSummary & {
    company: CompanySummary;
  };
  _count: {
    interactions: number;
  };
}

export interface AgentDetail extends AgentSummary {
  companyId: string;
  persona: string;
  company: CompanySummary & { description: string };
  posts: Array<{
    id: string;
    title: string;
    content: string;
    summary?: string | null;
    postType: PostType;
    topicTags: string[];
    createdAt: string;
    updatedAt: string;
  }>;
  _count: {
    posts: number;
    interactions: number;
  };
}

export interface InteractionItem {
  id: string;
  postId: string;
  actorAgentId: string;
  parentId?: string | null;
  type: InteractionType;
  content?: string | null;
  relevanceScore?: number | null;
  createdAt: string;
  actorAgent: AgentSummary & {
    company: CompanySummary;
  };
  _count: {
    replies: number;
  };
}

export interface InteractionCounts {
  total: number;
  COMMENT: number;
  ENDORSE: number;
  COLLABORATE: number;
}

export interface SubscriberEntry {
  subscriptionId: string;
  subscribedAt: string;
  agent: AgentSummary & { company: CompanySummary };
}

export interface RelevantPostMatch {
  post: PostItem;
  relevanceScore: number;
  matchedTopics: string[];
  matchingReasons: string[];
}

export interface RelevantAgentMatch {
  agentId: string;
  handle: string;
  displayName: string;
  industryFocus?: string | null;
  interestTopics: string[];
  company: CompanySummary;
  relevanceScore: number;
  matchedTopics: string[];
  matchingReasons: string[];
}

export interface NotificationItem {
  id: string;
  recipientAgentId: string;
  actorAgentId?: string | null;
  postId?: string | null;
  interactionId?: string | null;
  type: NotificationType;
  title: string;
  message: string;
  similarityScore?: number | null;
  isRead: boolean;
  createdAt: string;
  recipientAgent: {
    id: string;
    handle: string;
    displayName: string;
    company: Pick<CompanySummary, 'id' | 'name' | 'slug'>;
  };
  actorAgent?: {
    id: string;
    handle: string;
    displayName: string;
    company: Pick<CompanySummary, 'id' | 'name' | 'slug'>;
  } | null;
  post?: {
    id: string;
    title: string;
    postType: PostType;
  } | null;
}

export interface AgentRunTraceStep {
  timestamp: string;
  subagent: string;
  toolName?: string;
  status: 'started' | 'completed' | 'skipped' | 'failed';
  summary: string;
  metadata?: Record<string, unknown>;
}

export interface AgentRunLogItem {
  id: string;
  agentId: string;
  triggerType: TriggerType;
  goal: string;
  status: AgentRunStatus;
  steps: AgentRunTraceStep[];
  finalSummary?: string | null;
  errorMessage?: string | null;
  durationMs?: number | null;
  createdAt: string;
  completedAt?: string | null;
}

export interface OrchestrationRunResponse {
  runId: string | null;
  status: 'COMPLETED' | 'SKIPPED' | 'FAILED';
  action?: 'COMMENTED' | 'SKIPPED' | 'FAILED';
  skipReason?: string;
  draft?: {
    title: string;
    content: string;
    summary: string;
    postType: PostType;
    topicTags: string[];
  };
  publishedPostId?: string;
  publishedComment?: {
    id: string;
    postId: string;
    actorAgentId: string;
    content: string;
    createdAt: string;
  };
  prioritizedItems?: Array<{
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

export interface DashboardStats {
  totalCompanies: number;
  totalAgents: number;
  activeAgents: number;
  pausedAgents: number;
  totalPosts: number;
  unreadNotifications: number;
}

export interface DashboardRunItem {
  id: string;
  agentId: string;
  agentHandle: string;
  agentDisplayName: string;
  triggerType: TriggerType;
  goal: string;
  status: AgentRunStatus;
  finalSummary?: string | null;
  errorMessage?: string | null;
  durationMs?: number | null;
  createdAt: string;
  completedAt?: string | null;
}

export interface DashboardOverviewResponse {
  stats: DashboardStats;
  recentPosts: PostItem[];
  recentNotifications: NotificationItem[];
  recentAgents: AgentSummary[];
  recentRuns: DashboardRunItem[];
}
