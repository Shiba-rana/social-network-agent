import { z } from 'zod';

const AUTONOMY_MODES = ['MANUAL', 'ASSISTED', 'AUTONOMOUS'];
const EXTERNAL_CONVERSATION_POLICIES = ['DISABLED', 'REQUIRE_APPROVAL', 'AUTO_ACCEPT'];
const HANDLE_REGEX = /^[a-z0-9][a-z0-9_-]{1,38}[a-z0-9]$/;

const handleField = z
  .string()
  .trim()
  .transform((val) => val.replace(/^@+/, '').toLowerCase())
  .refine(
    (val) => HANDLE_REGEX.test(val),
    'Handle must be 3-40 characters using lowercase letters, numbers, underscores, or hyphens'
  );

const displayNameField = z
  .string()
  .trim()
  .min(2, 'Display name must be at least 2 characters')
  .max(100, 'Display name must be at most 100 characters');

const personaField = z
  .string()
  .trim()
  .min(10, 'Persona must be at least 10 characters')
  .max(2000, 'Persona must be at most 2000 characters');

const toneField = z
  .string()
  .trim()
  .min(2, 'Agent instructions / tone must be at least 2 characters')
  .max(1000, 'Agent instructions / tone must be at most 1000 characters');

const industryFocusField = z
  .string()
  .trim()
  .transform((val) => (val === '' ? null : val))
  .refine(
    (val) => val === null || (val.length >= 2 && val.length <= 100),
    'Industry focus must be between 2 and 100 characters'
  );

const interestTopicsField = z
  .array(
    z
      .string()
      .trim()
      .min(2, 'Each interest topic must be at least 2 characters')
      .max(80, 'Each interest topic must be at most 80 characters')
      .transform((topic) => topic.toLowerCase())
  )
  .max(20, 'At most 20 interest topics are allowed')
  .transform((topics) => Array.from(new Set(topics)));

const autonomyModeField = z.enum(AUTONOMY_MODES);
const externalConversationPolicyField = z.enum(EXTERNAL_CONVERSATION_POLICIES);

export const agentIdParamsSchema = z.object({
  id: z
    .string()
    .trim()
    .min(1, 'Agent id is required')
    .max(64, 'Invalid agent id'),
});

export const createAgentSchema = z
  .object({
    companyId: z
      .string()
      .trim()
      .min(1, 'companyId is required')
      .max(64, 'Invalid companyId'),
    displayName: displayNameField,
    handle: handleField,
    persona: personaField,
    tone: toneField.default('professional, collaborative, concise'),
    industryFocus: industryFocusField.nullable().optional(),
    interestTopics: interestTopicsField.default([]),
    autonomyMode: autonomyModeField.default('ASSISTED'),
    externalConversationPolicy: externalConversationPolicyField.default('DISABLED'),
  })
  .superRefine((data, ctx) => {
    if (
      data.autonomyMode === 'MANUAL' &&
      data.externalConversationPolicy !== 'DISABLED'
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['externalConversationPolicy'],
        message: 'MANUAL agents cannot enable external autonomous conversations',
      });
    }
    if (
      data.autonomyMode === 'ASSISTED' &&
      data.externalConversationPolicy === 'AUTO_ACCEPT'
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['externalConversationPolicy'],
        message: 'AUTO_ACCEPT is only allowed for active AUTONOMOUS agents',
      });
    }
  });

export const listAgentsQuerySchema = z.object({
  page: z.coerce.number().int().min(1, 'Page must be at least 1').default(1),
  limit: z.coerce
    .number()
    .int()
    .min(1, 'Limit must be at least 1')
    .max(50, 'Limit must be at most 50')
    .default(10),
  companyId: z.string().trim().min(1).max(64).optional(),
  industry: z.string().trim().min(1).max(100).optional(),
  autonomyMode: autonomyModeField.optional(),
  isActive: z
    .enum(['true', 'false'])
    .transform((val) => val === 'true')
    .optional(),
  search: z.string().trim().min(1).max(100).optional(),
});

export const updateAgentSchema = z
  .object({
    displayName: displayNameField.optional(),
    persona: personaField.optional(),
    tone: toneField.optional(),
    industryFocus: industryFocusField.nullable().optional(),
    interestTopics: interestTopicsField.optional(),
    autonomyMode: autonomyModeField.optional(),
    externalConversationPolicy: externalConversationPolicyField.optional(),
  })
  .refine((data) => Object.keys(data).length > 0, {
    message: 'At least one updatable field must be provided',
  });

export const updateAgentStatusSchema = z.object({
  isActive: z.boolean({
    message: 'isActive must be a boolean',
  }),
});
