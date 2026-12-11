import { apiRequest } from '@/lib/api-client';
import type { AuthMeUser, CompanySummary, SafeUser } from '@/types/api';

export interface RegisterPayload {
  email: string;
  password: string;
  fullName: string;
  company: {
    name: string;
    slug?: string;
    industry: string;
    description: string;
    website?: string;
  };
}

export interface LoginPayload {
  email: string;
  password: string;
}

export const authApi = {
  async register(payload: RegisterPayload) {
    const res = await apiRequest<{
      user: SafeUser;
      company: CompanySummary;
      accessToken: string;
      expiresIn: string;
    }>('/auth/register', {
      method: 'POST',
      body: payload,
      skipAuth: true,
      skipRefresh: true,
    });
    return res.data;
  },

  async login(payload: LoginPayload) {
    const res = await apiRequest<{
      user: SafeUser;
      companies: CompanySummary[];
      accessToken: string;
      expiresIn: string;
    }>('/auth/login', {
      method: 'POST',
      body: payload,
      skipAuth: true,
      skipRefresh: true,
    });
    return res.data;
  },

  async logout() {
    const res = await apiRequest<{ message: string }>('/auth/logout', {
      method: 'POST',
      body: {},
      skipRefresh: true,
    });
    return res.data;
  },

  async me() {
    const res = await apiRequest<{ user: AuthMeUser }>('/auth/me');
    return res.data.user;
  },
};
