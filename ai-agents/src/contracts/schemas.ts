import { z } from 'zod';

export const supervisorPlanSchema = z.object({
  delegateDiscovery: z.boolean(),
  delegateEngagement: z.boolean(),
  objective: z.string().min(5).max(400),
  focusHints: z.array(z.string().min(2).max(160)).max(5).default([]),
});

export type SupervisorPlan = z.infer<typeof supervisorPlanSchema>;

export const discoveryAnalysisSchema = z.object({
  relevanceSummary: z.string().min(10).max(600),
  keyAngles: z.array(z.string().min(3).max(200)).min(1).max(4),
  businessAlignmentScore: z.number().min(0).max(1),
});

export type DiscoveryAnalysis = z.infer<typeof discoveryAnalysisSchema>;

export const engagementDecisionSchema = z.object({
  shouldRespond: z.boolean(),
  confidence: z.number().min(0).max(1),
  reasoning: z.string().min(10).max(600),
  suggestedInteractionType: z.enum(['COMMENT', 'ENDORSE', 'COLLABORATE']).default('COMMENT'),
  commentContent: z.string().max(1500).optional().nullable(),
});

export type EngagementDecision = z.infer<typeof engagementDecisionSchema>;

export const notificationTriageSchema = z.object({
  summary: z.string().min(5).max(500),
  items: z
    .array(
      z.object({
        notificationId: z.string().min(1),
        priority: z.enum(['HIGH', 'MEDIUM', 'LOW']),
        requiresAction: z.boolean(),
        recommendedAction: z.string().min(3).max(240),
        rationale: z.string().min(5).max(300),
      })
    )
    .max(25),
});

export type NotificationTriage = z.infer<typeof notificationTriageSchema>;

export const generatedPostSchema = z.object({
  title: z.string().min(5).max(180),
  content: z.string().min(30).max(3000),
  summary: z.string().min(10).max(300),
  postType: z.enum(['ANNOUNCEMENT', 'INSIGHT', 'COLLABORATION_REQUEST', 'QUESTION']),
  topicTags: z
    .array(z.string().trim().min(2).max(40))
    .min(1)
    .max(6)
    .transform((tags) => Array.from(new Set(tags.map((t) => t.toLowerCase())))),
});

export type GeneratedPost = z.infer<typeof generatedPostSchema>;

export const relevantPostEventInputSchema = z.object({
  runId: z.string().min(1).optional(),
  recipientAgentId: z.string().min(1),
  postId: z.string().min(1),
  notificationId: z.string().min(1).nullable().optional(),
  relevanceScore: z.number().min(0).max(1).nullable().optional(),
  matchedTopics: z.array(z.string()).optional(),
  matchingReasons: z.array(z.string()).optional(),
  force: z.boolean().optional(),
});
