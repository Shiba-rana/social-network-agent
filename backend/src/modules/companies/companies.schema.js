import { z } from 'zod';

const slugRegex = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

const slugField = z
  .string()
  .trim()
  .toLowerCase()
  .min(2, 'Company slug must be at least 2 characters')
  .max(80, 'Company slug must be at most 80 characters')
  .regex(
    slugRegex,
    'Company slug may contain only lowercase letters, numbers, and hyphens'
  );

const websiteField = z
  .string()
  .trim()
  .max(255, 'Website URL must be at most 255 characters')
  .refine(
    (val) => val === '' || val.startsWith('https://') || val.startsWith('http://'),
    'Website must start with http:// or https://'
  )
  .transform((val) => (val === '' ? null : val));

export const companyIdParamsSchema = z.object({
  id: z
    .string()
    .trim()
    .min(1, 'Company id is required')
    .max(64, 'Invalid company id'),
});

export const listCompaniesQuerySchema = z.object({
  page: z.coerce.number().int().min(1, 'Page must be at least 1').default(1),
  limit: z.coerce
    .number()
    .int()
    .min(1, 'Limit must be at least 1')
    .max(50, 'Limit must be at most 50')
    .default(10),
  industry: z.string().trim().min(1).max(100).optional(),
  search: z.string().trim().min(1).max(100).optional(),
});

export const createCompanySchema = z.object({
  name: z
    .string()
    .trim()
    .min(2, 'Company name must be at least 2 characters')
    .max(120, 'Company name must be at most 120 characters'),
  slug: slugField.optional(),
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
  website: websiteField.nullable().optional(),
});

export const updateCompanySchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(2, 'Company name must be at least 2 characters')
      .max(120, 'Company name must be at most 120 characters')
      .optional(),
    slug: slugField.optional(),
    industry: z
      .string()
      .trim()
      .min(2, 'Company industry must be at least 2 characters')
      .max(100, 'Company industry must be at most 100 characters')
      .optional(),
    description: z
      .string()
      .trim()
      .min(10, 'Company description must be at least 10 characters')
      .max(1000, 'Company description must be at most 1000 characters')
      .optional(),
    website: websiteField.nullable().optional(),
  })
  .refine((data) => Object.keys(data).length > 0, {
    message: 'At least one field must be provided for update',
  });
