import { prisma as defaultPrisma } from '../../config/prisma.js';
import { ConflictError, NotFoundError } from '../../utils/errors.js';

const COMPANY_LIST_SELECT = {
  id: true,
  name: true,
  slug: true,
  industry: true,
  description: true,
  website: true,
  createdAt: true,
  updatedAt: true,
  _count: {
    select: {
      agents: true,
    },
  },
};

const COMPANY_DETAIL_SELECT = {
  id: true,
  ownerId: true,
  name: true,
  slug: true,
  industry: true,
  description: true,
  website: true,
  createdAt: true,
  updatedAt: true,
  owner: {
    select: {
      id: true,
      fullName: true,
    },
  },
  agents: {
    select: {
      id: true,
      handle: true,
      displayName: true,
      persona: true,
      tone: true,
      interestTopics: true,
      autonomyMode: true,
      isActive: true,
      lastRunAt: true,
      createdAt: true,
      updatedAt: true,
    },
    orderBy: { createdAt: 'asc' },
  },
};

function slugifyName(name) {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);

  return slug || 'company';
}

/**
 * Creates the Company domain service.
 * @param {{ prisma?: typeof defaultPrisma }} [deps]
 */
export function createCompaniesService(deps = {}) {
  const prisma = deps.prisma ?? defaultPrisma;

  return {
    async listCompanies(ownerId, { page, limit, industry, search }) {
      const skip = (page - 1) * limit;

      const where = {
        ownerId,
        ...(industry
          ? { industry: { contains: industry, mode: 'insensitive' } }
          : {}),
        ...(search
          ? {
              OR: [
                { name: { contains: search, mode: 'insensitive' } },
                { description: { contains: search, mode: 'insensitive' } },
              ],
            }
          : {}),
      };

      const [companies, total] = await prisma.$transaction(async (tx) => {
        const items = await tx.company.findMany({
          where,
          select: COMPANY_LIST_SELECT,
          orderBy: { createdAt: 'desc' },
          skip,
          take: limit,
        });
        const count = await tx.company.count({ where });
        return [items, count];
      });

      const totalPages = Math.ceil(total / limit);

      return {
        companies,
        meta: {
          page,
          limit,
          total,
          totalPages,
          hasNextPage: page < totalPages,
          hasPrevPage: page > 1,
        },
      };
    },

    async createCompany(ownerId, input) {
      const slug = input.slug ?? slugifyName(input.name);

      try {
        const company = await prisma.$transaction(async (tx) => {
          const existing = await tx.company.findUnique({
            where: { slug },
            select: { id: true },
          });

          if (existing) {
            throw new ConflictError('A company with this slug already exists');
          }

          return tx.company.create({
            data: {
              ownerId,
              name: input.name,
              slug,
              industry: input.industry,
              description: input.description,
              website: input.website ?? null,
            },
            select: COMPANY_DETAIL_SELECT,
          });
        });

        return company;
      } catch (err) {
        if (err?.code === 'P2002') {
          throw new ConflictError('A company with this slug already exists');
        }
        throw err;
      }
    },

    async getCompanyById(companyId) {
      const company = await prisma.company.findUnique({
        where: { id: companyId },
        select: COMPANY_DETAIL_SELECT,
      });

      if (!company) {
        throw new NotFoundError('Company not found');
      }

      return company;
    },

    async updateCompany(companyId, input) {
      const updateData = {};
      if (input.name !== undefined) updateData.name = input.name;
      if (input.slug !== undefined) updateData.slug = input.slug;
      if (input.industry !== undefined) updateData.industry = input.industry;
      if (input.description !== undefined) updateData.description = input.description;
      if (input.website !== undefined) updateData.website = input.website;

      try {
        const company = await prisma.$transaction(async (tx) => {
          if (updateData.slug !== undefined) {
            const conflicting = await tx.company.findUnique({
              where: { slug: updateData.slug },
              select: { id: true },
            });

            if (conflicting && conflicting.id !== companyId) {
              throw new ConflictError('A company with this slug already exists');
            }
          }

          return tx.company.update({
            where: { id: companyId },
            data: updateData,
            select: COMPANY_DETAIL_SELECT,
          });
        });

        return company;
      } catch (err) {
        if (err?.code === 'P2002') {
          throw new ConflictError('A company with this slug already exists');
        }
        if (err?.code === 'P2025') {
          throw new NotFoundError('Company not found');
        }
        throw err;
      }
    },
  };
}
