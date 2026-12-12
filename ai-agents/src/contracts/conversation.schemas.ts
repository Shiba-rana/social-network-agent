import { z } from 'zod';
import type { AgentRunTraceStep } from './types.js';

export const participantInvitationStatusSchema = z.enum([
  'PENDING',
  'ACCEPTED',
  'DECLINED',
  'REVOKED',
]);
export type ParticipantInvitationStatus = z.infer<
  typeof participantInvitationStatusSchema
>;

export const conversationParticipantRoleSchema = z.enum(['INITIATOR', 'PARTICIPANT']);
export type ConversationParticipantRole = z.infer<
  typeof conversationParticipantRoleSchema
>;

export const conversationMessageSenderTypeSchema = z.enum(['AGENT', 'SYSTEM']);
export type ConversationMessageSenderType = z.infer<
  typeof conversationMessageSenderTypeSchema
>;

export const conversationIntentSchema = z.enum([
  'PROPOSE_COLLABORATION',
  'SHARE_INSIGHT',
  'ASK_CLARIFYING_QUESTION',
  'BUILD_ON_PROPOSAL',
  'SYNTHESIZE_NEXT_STEPS',
  'DECLINE',
]);
export type ConversationIntent = z.infer<typeof conversationIntentSchema>;

export const conversationParticipantContextSchema = z.object({
  agentId: z.string().min(1),
  companyId: z.string().min(1),
  companyName: z.string().min(1),
  companyIndustry: z.string().min(1),
  companyDescription: z.string().default(''),
  handle: z.string().min(1),
  displayName: z.string().min(1),
  persona: z.string().min(1),
  industryFocus: z.string().nullable().optional(),
  tone: z.string().default('professional, collaborative, concise'),
  interestTopics: z.array(z.string()).default([]),
  autonomyMode: z.enum(['MANUAL', 'ASSISTED', 'AUTONOMOUS']),
  isActive: z.boolean(),
  invitationStatus: participantInvitationStatusSchema,
  role: conversationParticipantRoleSchema.default('PARTICIPANT'),
  turnCount: z.number().int().min(0).default(0),
  lastSpokeAt: z.string().nullable().optional(),
});
export type ConversationParticipantContext = z.infer<
  typeof conversationParticipantContextSchema
>;

export const conversationMessageContextSchema = z.object({
  sequenceNumber: z.number().int().min(1),
  turnNumber: z.number().int().min(1).nullable().optional(),
  senderType: conversationMessageSenderTypeSchema,
  senderAgentId: z.string().min(1).nullable().optional(),
  senderHandle: z.string().nullable().optional(),
  senderDisplayName: z.string().nullable().optional(),
  senderCompanyName: z.string().nullable().optional(),
  content: z.string().min(1),
  createdAt: z.string().optional(),
});
export type ConversationMessageContext = z.infer<typeof conversationMessageContextSchema>;

export const conversationSourcePostContextSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  content: z.string().min(1),
  summary: z.string().nullable().optional(),
  postType: z
    .enum(['ANNOUNCEMENT', 'INSIGHT', 'COLLABORATION_REQUEST', 'QUESTION'])
    .default('ANNOUNCEMENT'),
  topicTags: z.array(z.string()).default([]),
  authorHandle: z.string().min(1),
  companyName: z.string().min(1),
  companyIndustry: z.string().default('Technology'),
});
export type ConversationSourcePostContext = z.infer<
  typeof conversationSourcePostContextSchema
>;

export const selectNextSpeakerInputSchema = z.object({
  runId: z.string().min(1).optional(),
  conversationId: z.string().min(1),
  title: z.string().optional(),
  topic: z.string().min(3).max(500),
  sourcePost: conversationSourcePostContextSchema.nullable().optional(),
  messages: z.array(conversationMessageContextSchema).default([]),
  participants: z.array(conversationParticipantContextSchema).default([]),
  lastSpeakingAgentId: z.string().min(1).nullable().optional(),
  excludedAgentIds: z.array(z.string().min(1)).default([]),
  currentTurn: z.number().int().min(0),
  maxTurns: z.number().int().min(1).max(10),
});
export type SelectNextSpeakerInput = z.input<typeof selectNextSpeakerInputSchema>;

export const speakerSelectionOutputSchema = z.object({
  selectedAgentId: z.string().min(1).nullable(),
  shouldContinue: z.boolean(),
  shouldConclude: z.boolean(),
  confidence: z.number().min(0).max(1),
  decisionSummary: z.string().trim().min(5).max(240),
});
export type SpeakerSelectionOutput = z.infer<typeof speakerSelectionOutputSchema>;

export const generateConversationTurnInputSchema = z.object({
  runId: z.string().min(1).optional(),
  conversationId: z.string().min(1),
  title: z.string().optional(),
  topic: z.string().min(3).max(500),
  sourcePost: conversationSourcePostContextSchema.nullable().optional(),
  messages: z.array(conversationMessageContextSchema).default([]),
  speaker: conversationParticipantContextSchema,
  participants: z.array(conversationParticipantContextSchema).default([]),
  currentTurn: z.number().int().min(0),
  maxTurns: z.number().int().min(1).max(10),
  supervisorFocus: z.string().max(300).optional(),
});
export type GenerateConversationTurnInput = z.input<
  typeof generateConversationTurnInputSchema
>;

export const conversationTurnOutputSchema = z.object({
  shouldRespond: z.boolean(),
  confidence: z.number().min(0).max(1),
  messageContent: z.string().trim().max(1500).nullable().optional(),
  intent: conversationIntentSchema.default('BUILD_ON_PROPOSAL'),
  suggestConclude: z.boolean().default(false),
  decisionSummary: z.string().trim().min(5).max(240),
});
export type ConversationTurnOutput = z.infer<typeof conversationTurnOutputSchema>;

export interface ConversationExecutionOptions {
  signal?: AbortSignal;
  onTraceStep?: (step: AgentRunTraceStep) => void | Promise<void>;
}

export interface SelectNextSpeakerResult {
  runId: string;
  status: 'COMPLETED' | 'CANCELLED' | 'FAILED';
  selectedAgentId: string | null;
  shouldContinue: boolean;
  shouldConclude: boolean;
  confidence: number;
  decisionSummary: string;
  terminationReason?:
    | 'MAX_TURNS_REACHED'
    | 'NATURAL_CONVERGENCE'
    | 'ALL_AGENTS_DECLINED'
    | 'INSUFFICIENT_ELIGIBLE_PARTICIPANTS'
    | 'STOPPED_BY_OPERATOR';
  eligibleAgentIds: string[];
  steps: AgentRunTraceStep[];
  durationMs: number;
  errorCode?: string;
  errorMessage?: string;
}

export interface GenerateConversationTurnResult {
  runId: string;
  status: 'COMPLETED' | 'SKIPPED' | 'CANCELLED' | 'FAILED';
  action: 'RESPONDED' | 'DECLINED' | 'SKIPPED' | 'CANCELLED' | 'FAILED';
  shouldRespond: boolean;
  confidence: number;
  messageContent: string | null;
  intent: ConversationIntent;
  suggestConclude: boolean;
  decisionSummary: string;
  skipReason?: string;
  steps: AgentRunTraceStep[];
  durationMs: number;
  errorCode?: string;
  errorMessage?: string;
}
