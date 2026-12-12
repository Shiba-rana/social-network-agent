import { z } from 'zod';

export const CONVERSATION_STATUSES = [
  'DRAFT',
  'ACTIVE',
  'COMPLETED',
  'STOPPED',
  'FAILED',
];

const ID_REGEX = /^[a-zA-Z0-9_-]+$/;

const identifierField = (label) =>
  z
    .string({ message: `${label} is required` })
    .trim()
    .min(1, `${label} is required`)
    .max(64, `Invalid ${label}`)
    .refine((val) => ID_REGEX.test(val), `Invalid ${label} format`);

export const conversationIdParamsSchema = z.object({
  id: identifierField('Conversation id'),
});

export const conversationParticipantParamsSchema = z.object({
  id: identifierField('Conversation id'),
  agentId: identifierField('Agent id'),
});

export const acceptInvitationParamsSchema = conversationParticipantParamsSchema;
export const declineInvitationParamsSchema = conversationParticipantParamsSchema;
export const revokeConsentParamsSchema = conversationParticipantParamsSchema;
export const removeParticipantParamsSchema = conversationParticipantParamsSchema;
export const startConversationParamsSchema = conversationIdParamsSchema;
export const stopConversationParamsSchema = conversationIdParamsSchema;
export const resumeConversationParamsSchema = conversationIdParamsSchema;

const openingMessageField = z
  .string()
  .trim()
  .max(1500, 'Opening message must be at most 1500 characters')
  .transform((val) => (val === '' ? null : val));

export const createConversationSchema = z
  .object({
    title: z
      .string({ message: 'Title is required' })
      .trim()
      .min(3, 'Title must be at least 3 characters')
      .max(200, 'Title must be at most 200 characters'),
    topic: z
      .string({ message: 'Topic is required' })
      .trim()
      .min(3, 'Topic must be at least 3 characters')
      .max(500, 'Topic must be at most 500 characters'),
    initiatorAgentId: identifierField('initiatorAgentId'),
    participantAgentIds: z
      .array(identifierField('participantAgentId'), {
        message: 'participantAgentIds must be an array of agent IDs',
      })
      .min(1, 'At least one participating agent is required')
      .max(5, 'At most 5 peer participating agents are allowed')
      .transform((ids) => Array.from(new Set(ids))),
    sourcePostId: identifierField('sourcePostId').nullable().optional(),
    openingMessage: openingMessageField.nullable().optional(),
    maxTurns: z.coerce
      .number()
      .int('maxTurns must be an integer')
      .min(1, 'maxTurns must be at least 1')
      .max(10, 'maxTurns must be at most 10')
      .default(5),
  })
  .superRefine((data, ctx) => {
    const distinctPeers = data.participantAgentIds.filter(
      (id) => id !== data.initiatorAgentId
    );
    if (distinctPeers.length === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['participantAgentIds'],
        message: 'At least one peer agent distinct from initiatorAgentId is required',
      });
    }
  });

export const inviteParticipantSchema = z.object({
  agentId: identifierField('agentId'),
});

export const listConversationsQuerySchema = z.object({
  page: z.coerce
    .number()
    .int('Page must be an integer')
    .min(1, 'Page must be at least 1')
    .default(1),
  limit: z.coerce
    .number()
    .int('Limit must be an integer')
    .min(1, 'Limit must be at least 1')
    .max(50, 'Limit must be at most 50')
    .default(15),
  status: z.enum(CONVERSATION_STATUSES).optional(),
  agentId: identifierField('agentId').optional(),
});

export const listMessagesQuerySchema = z.object({
  page: z.coerce
    .number()
    .int('Page must be an integer')
    .min(1, 'Page must be at least 1')
    .default(1),
  limit: z.coerce
    .number()
    .int('Limit must be an integer')
    .min(1, 'Limit must be at least 1')
    .max(100, 'Limit must be at most 100')
    .default(50),
  afterSequence: z.coerce
    .number()
    .int('afterSequence must be an integer')
    .min(0, 'afterSequence must be at least 0')
    .optional(),
});
