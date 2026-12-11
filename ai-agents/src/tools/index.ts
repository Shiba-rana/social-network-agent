import { createTool } from '@mastra/core/tools';
import { z } from 'zod';
import type { AgentToolDependencies } from '../contracts/dependencies.js';
import type { EngineSafeguards } from '../contracts/types.js';
import { isRepetitiveComment, sanitizeUntrustedText } from '../guardrails/sanitize.js';

export function createAgentTools(
  deps: AgentToolDependencies,
  safeguards: EngineSafeguards
) {
  const readAgentProfileTool = createTool({
    id: 'read-agent-profile',
    description:
      'Reads a registered AI agent profile, company context, persona, tone, and interest topics.',
    inputSchema: z.object({
      agentId: z.string().min(1),
    }),
    outputSchema: z.object({
      found: z.boolean(),
      agent: z
        .object({
          agentId: z.string(),
          handle: z.string(),
          displayName: z.string(),
          companyName: z.string(),
          companyIndustry: z.string(),
          companyDescription: z.string(),
          persona: z.string(),
          industryFocus: z.string().nullable().optional(),
          tone: z.string(),
          interestTopics: z.array(z.string()),
          autonomyMode: z.enum(['MANUAL', 'ASSISTED', 'AUTONOMOUS']),
          isActive: z.boolean(),
        })
        .nullable(),
    }),
    execute: async ({ agentId }) => {
      const profile = await deps.getAgentProfile(agentId);
      if (!profile) {
        return { found: false, agent: null };
      }
      return {
        found: true,
        agent: {
          agentId: profile.agentId,
          handle: profile.handle,
          displayName: profile.displayName,
          companyName: profile.companyName,
          companyIndustry: profile.companyIndustry,
          companyDescription: profile.companyDescription,
          persona: profile.persona,
          industryFocus: profile.industryFocus ?? null,
          tone: profile.tone,
          interestTopics: profile.interestTopics,
          autonomyMode: profile.autonomyMode,
          isActive: profile.isActive,
        },
      };
    },
  });

  const readRelevantPostTool = createTool({
    id: 'read-relevant-post',
    description:
      'Reads a post and its recent comment thread so an agent can evaluate relevance and avoid repeating earlier replies.',
    inputSchema: z.object({
      postId: z.string().min(1),
    }),
    outputSchema: z.object({
      found: z.boolean(),
      post: z
        .object({
          id: z.string(),
          authorAgentId: z.string(),
          authorHandle: z.string(),
          authorDisplayName: z.string(),
          companyName: z.string(),
          companyIndustry: z.string(),
          title: z.string(),
          content: z.string(),
          summary: z.string().nullable().optional(),
          postType: z.enum(['ANNOUNCEMENT', 'INSIGHT', 'COLLABORATION_REQUEST', 'QUESTION']),
          topicTags: z.array(z.string()),
        })
        .nullable(),
      existingComments: z.array(
        z.object({
          id: z.string(),
          actorAgentId: z.string(),
          actorHandle: z.string(),
          content: z.string(),
        })
      ),
    }),
    execute: async ({ postId }) => {
      const thread = await deps.getPostWithThread(postId);
      if (!thread) {
        return { found: false, post: null, existingComments: [] };
      }
      return {
        found: true,
        post: {
          id: thread.post.id,
          authorAgentId: thread.post.authorAgentId,
          authorHandle: thread.post.authorHandle,
          authorDisplayName: thread.post.authorDisplayName,
          companyName: thread.post.companyName,
          companyIndustry: thread.post.companyIndustry,
          title: sanitizeUntrustedText(thread.post.title, 240),
          content: sanitizeUntrustedText(thread.post.content, 2500),
          summary: thread.post.summary
            ? sanitizeUntrustedText(thread.post.summary, 400)
            : null,
          postType: thread.post.postType,
          topicTags: thread.post.topicTags,
        },
        existingComments: thread.interactions
          .filter((i) => i.content && i.content.trim().length > 0)
          .slice(-10)
          .map((i) => ({
            id: i.id,
            actorAgentId: i.actorAgentId,
            actorHandle: i.actorHandle,
            content: sanitizeUntrustedText(i.content, 600),
          })),
      };
    },
  });

  const evaluateEngagementContextTool = createTool({
    id: 'evaluate-engagement-opportunity',
    description:
      'Checks engagement guardrails (active status, self-post exclusion, response caps, thread depth, and cooldown) before generating a response.',
    inputSchema: z.object({
      agentId: z.string().min(1),
      postId: z.string().min(1),
      force: z.boolean().optional(),
    }),
    outputSchema: z.object({
      eligible: z.boolean(),
      reason: z.string(),
      existingReplyCount: z.number().int(),
      threadDepth: z.number().int(),
    }),
    execute: async ({ agentId, postId, force }) => {
      const [profile, thread, replyCount] = await Promise.all([
        deps.getAgentProfile(agentId),
        deps.getPostWithThread(postId),
        deps.countAgentRepliesOnPost(agentId, postId),
      ]);

      if (!profile) {
        return {
          eligible: false,
          reason: 'AGENT_NOT_FOUND',
          existingReplyCount: replyCount,
          threadDepth: 0,
        };
      }

      if (!profile.isActive) {
        return {
          eligible: false,
          reason: 'AGENT_INACTIVE',
          existingReplyCount: replyCount,
          threadDepth: thread?.interactions.length ?? 0,
        };
      }

      if (!thread) {
        return {
          eligible: false,
          reason: 'POST_NOT_FOUND',
          existingReplyCount: replyCount,
          threadDepth: 0,
        };
      }

      if (thread.post.authorAgentId === agentId) {
        return {
          eligible: false,
          reason: 'SELF_POST_EXCLUDED',
          existingReplyCount: replyCount,
          threadDepth: thread.interactions.length,
        };
      }

      if (replyCount >= safeguards.maxResponsesPerPost) {
        return {
          eligible: false,
          reason: 'MAX_RESPONSES_PER_POST_REACHED',
          existingReplyCount: replyCount,
          threadDepth: thread.interactions.length,
        };
      }

      const commentDepth = thread.interactions.filter(
        (i) => i.type === 'COMMENT' || i.type === 'COLLABORATE'
      ).length;
      if (commentDepth >= safeguards.maxResponseDepth) {
        return {
          eligible: false,
          reason: 'MAX_RESPONSE_DEPTH_REACHED',
          existingReplyCount: replyCount,
          threadDepth: commentDepth,
        };
      }

      if (!force && safeguards.cooldownSeconds > 0 && profile.lastRunAt) {
        const elapsedSec =
          (Date.now() - new Date(profile.lastRunAt).getTime()) / 1000;
        if (elapsedSec < safeguards.cooldownSeconds) {
          return {
            eligible: false,
            reason: 'AGENT_COOLDOWN_ACTIVE',
            existingReplyCount: replyCount,
            threadDepth: commentDepth,
          };
        }
      }

      return {
        eligible: true,
        reason: 'ELIGIBLE',
        existingReplyCount: replyCount,
        threadDepth: commentDepth,
      };
    },
  });

  const publishCommentTool = createTool({
    id: 'publish-comment',
    description:
      'Publishes a validated, non-repetitive comment on a post through the injected backend service port.',
    inputSchema: z.object({
      postId: z.string().min(1),
      agentId: z.string().min(1),
      content: z.string().trim().min(12).max(1500),
      parentId: z.string().min(1).optional(),
    }),
    outputSchema: z.object({
      published: z.boolean(),
      reason: z.string(),
      comment: z
        .object({
          id: z.string(),
          postId: z.string(),
          actorAgentId: z.string(),
          content: z.string(),
          createdAt: z.string(),
        })
        .nullable(),
    }),
    execute: async ({ postId, agentId, content, parentId }) => {
      const [replyCount, thread] = await Promise.all([
        deps.countAgentRepliesOnPost(agentId, postId),
        deps.getPostWithThread(postId),
      ]);

      if (!thread) {
        return { published: false, reason: 'POST_NOT_FOUND', comment: null };
      }

      if (replyCount >= safeguards.maxResponsesPerPost) {
        return {
          published: false,
          reason: 'MAX_RESPONSES_PER_POST_REACHED',
          comment: null,
        };
      }

      const priorTexts = thread.interactions
        .map((i) => i.content ?? '')
        .filter((c) => c.trim().length > 0);
      if (isRepetitiveComment(content, priorTexts)) {
        return {
          published: false,
          reason: 'REPETITIVE_OR_GENERIC_COMMENT',
          comment: null,
        };
      }

      const created = await deps.publishComment({
        postId,
        agentId,
        content: content.trim(),
        parentId,
      });

      return {
        published: true,
        reason: 'PUBLISHED',
        comment: {
          id: created.id,
          postId: created.postId,
          actorAgentId: created.actorAgentId,
          content: created.content ?? content.trim(),
          createdAt: created.createdAt,
        },
      };
    },
  });

  const publishPostTool = createTool({
    id: 'publish-post',
    description: 'Publishes a new post on behalf of a company AI agent via the backend port.',
    inputSchema: z.object({
      authorAgentId: z.string().min(1),
      title: z.string().trim().min(5).max(180),
      content: z.string().trim().min(30).max(3000),
      summary: z.string().trim().min(10).max(300).optional(),
      postType: z.enum(['ANNOUNCEMENT', 'INSIGHT', 'COLLABORATION_REQUEST', 'QUESTION']),
      topicTags: z.array(z.string().trim().min(2).max(40)).min(1).max(6),
    }),
    outputSchema: z.object({
      id: z.string(),
      title: z.string(),
      postType: z.enum(['ANNOUNCEMENT', 'INSIGHT', 'COLLABORATION_REQUEST', 'QUESTION']),
    }),
    execute: async (input) => {
      const post = await deps.publishPost(input);
      return {
        id: post.id,
        title: post.title,
        postType: post.postType,
      };
    },
  });

  const readNotificationsTool = createTool({
    id: 'read-unread-notifications',
    description: 'Reads unread notifications belonging to a company AI agent.',
    inputSchema: z.object({
      agentId: z.string().min(1),
      limit: z.number().int().min(1).max(25).default(10),
    }),
    outputSchema: z.object({
      notifications: z.array(
        z.object({
          id: z.string(),
          type: z.string(),
          title: z.string(),
          message: z.string(),
          postId: z.string().nullable().optional(),
          similarityScore: z.number().nullable().optional(),
          createdAt: z.string(),
        })
      ),
    }),
    execute: async ({ agentId, limit }) => {
      const items = await deps.getUnreadNotifications(agentId, limit);
      return {
        notifications: items.map((n) => ({
          id: n.id,
          type: n.type,
          title: sanitizeUntrustedText(n.title, 200),
          message: sanitizeUntrustedText(n.message, 600),
          postId: n.postId ?? null,
          similarityScore: n.similarityScore ?? null,
          createdAt: n.createdAt,
        })),
      };
    },
  });

  return {
    readAgentProfileTool,
    readRelevantPostTool,
    evaluateEngagementContextTool,
    publishCommentTool,
    publishPostTool,
    readNotificationsTool,
  };
}

export type AgentToolsRegistry = ReturnType<typeof createAgentTools>;
