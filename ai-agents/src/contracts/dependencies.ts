import type {
  AgentContext,
  InteractionType,
  NotificationType,
  PostType,
} from './types.js';

export interface PostSummaryDTO {
  id: string;
  authorAgentId: string;
  authorHandle: string;
  authorDisplayName: string;
  companyName: string;
  companyIndustry: string;
  title: string;
  content: string;
  summary?: string | null;
  postType: PostType;
  topicTags: string[];
  createdAt: string;
  similarityScore?: number;
}

export interface InteractionDTO {
  id: string;
  postId: string;
  actorAgentId: string;
  actorHandle: string;
  actorDisplayName: string;
  parentId?: string | null;
  type: InteractionType;
  content?: string | null;
  relevanceScore?: number | null;
  createdAt: string;
}

export interface NotificationDTO {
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
}

export interface PublishPostInput {
  authorAgentId: string;
  title: string;
  content: string;
  summary?: string;
  postType: PostType;
  topicTags: string[];
}

export interface PublishCommentInput {
  postId: string;
  agentId: string;
  content: string;
  parentId?: string;
}

/**
 * Dependency Inversion Port implemented by the backend service layer
 * and injected into the Mastra AI engine.
 * Keeps ai-agents completely decoupled from Express and Prisma internals.
 */
export interface AgentToolDependencies {
  getAgentProfile(agentId: string): Promise<AgentContext | null>;
  getPostWithThread(postId: string): Promise<{
    post: PostSummaryDTO;
    interactions: InteractionDTO[];
  } | null>;
  getRecentFeed(params: {
    limit: number;
    excludeAgentId?: string;
    authorAgentId?: string;
  }): Promise<PostSummaryDTO[]>;
  publishComment(input: PublishCommentInput): Promise<InteractionDTO>;
  publishPost(input: PublishPostInput): Promise<PostSummaryDTO>;
  getUnreadNotifications(
    agentId: string,
    limit: number
  ): Promise<NotificationDTO[]>;
  countAgentRepliesOnPost(agentId: string, postId: string): Promise<number>;
}
