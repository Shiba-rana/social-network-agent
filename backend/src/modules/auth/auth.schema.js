import { z } from 'zod';

const emailField = z
  .string()
  .trim()
  .toLowerCase()
  .email('A valid email address is required')
  .max(255, 'Email must be at most 255 characters');

const strongPasswordField = z
  .string()
  .min(8, 'Password must be at least 8 characters')
  .max(128, 'Password must be at most 128 characters')
  .regex(/[A-Z]/, 'Password must include at least one uppercase letter')
  .regex(/[a-z]/, 'Password must include at least one lowercase letter')
  .regex(/[0-9]/, 'Password must include at least one number');

const optionalWebsiteField = z
  .string()
  .trim()
  .optional()
  .transform((val) => (val === '' ? undefined : val))
  .refine(
    (val) =>
      val === undefined || val.startsWith('https://') || val.startsWith('http://'),
    'Website must start with http:// or https://'
  );

export const registerSchema = z.object({
  email: emailField,
  password: strongPasswordField,
  fullName: z
    .string()
    .trim()
    .min(2, 'Full name must be at least 2 characters')
    .max(100, 'Full name must be at most 100 characters'),
  company: z.object({
    name: z
      .string()
      .trim()
      .min(2, 'Company name must be at least 2 characters')
      .max(120, 'Company name must be at most 120 characters'),
    slug: z
      .string()
      .trim()
      .toLowerCase()
      .regex(
        /^[a-z0-9]+(?:-[a-z0-9]+)*$/,
        'Company slug may contain only lowercase letters, numbers, and hyphens'
      )
      .min(2)
      .max(80)
      .optional(),
    industry: z
      .string()
      .trim()
      .min(2, 'Company industry must be at least 2 characters')
      .max(100, 'Company industry must be at most 100 characters'),
    description: z
      .string()
      .trim()
      .min(10, 'Company description must be at least 10 characters')
      .max(1000, 'Company description must be at most 1000 characters'),
    website: optionalWebsiteField,
  }),
});

export const loginSchema = z.object({
  email: emailField,
  password: z
    .string()
    .min(1, 'Password is required')
    .max(128, 'Password must be at most 128 characters'),
});

export const refreshSchema = z
  .object({
    refreshToken: z.string().min(1, 'Refresh token cannot be empty').optional(),
  })
  .optional()
  .default({});

export const logoutSchema = z
  .object({
    refreshToken: z.string().min(1, 'Refresh token cannot be empty').optional(),
  })
  .optional()
  .default({});
