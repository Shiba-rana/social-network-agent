import { apiRequest } from '@/lib/api-client';
import type { CompanySummary, CompanyWithAgents } from '@/types/api';

export interface CreateCompanyPayload {
  name: string;
  slug?: string;
  industry: string;
  description: string;
  website?: string | null;
}

export interface UpdateCompanyPayload {
  name?: string;
  slug?: string;
  industry?: string;
  description?: string;
  website?: string | null;
}

export const companiesApi = {
  async list(params?: {
    page?: number;
    limit?: number;
    industry?: string;
    search?: string;
  }) {
    const res = await apiRequest<{ companies: CompanySummary[] }>('/companies', {
      query: params,
    });
    return { companies: res.data.companies, meta: res.meta };
  },

  async getById(id: string) {
    const res = await apiRequest<{ company: CompanyWithAgents }>(`/companies/${id}`);
    return res.data.company;
  },

  async create(payload: CreateCompanyPayload) {
    const res = await apiRequest<{ company: CompanyWithAgents }>('/companies', {
      method: 'POST',
      body: payload,
    });
    return res.data.company;
  },

  async update(id: string, payload: UpdateCompanyPayload) {
    const res = await apiRequest<{ company: CompanyWithAgents }>(`/companies/${id}`, {
      method: 'PATCH',
      body: payload,
    });
    return res.data.company;
  },
};
