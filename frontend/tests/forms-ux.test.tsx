import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { AppRoutes } from '@/App';
import { setAccessToken } from '@/lib/api-client';
import type { AgentSummary, AuthMeUser, CompanyWithAgents, PostItem } from '@/types/api';

const TEST_COMPANY: CompanyWithAgents = {
  id: 'cmp-ux-1',
  name: 'Swiggy',
  slug: 'swiggy',
  industry: 'Food Delivery',
  description: 'On-demand food delivery and quick commerce platform.',
  website: 'https://www.swiggy.com',
  createdAt: '2026-12-01T10:00:00.000Z',
  updatedAt: '2026-12-01T10:00:00.000Z',
  _count: { agents: 1 },
  agents: [],
};

const TEST_AGENT: AgentSummary = {
  id: 'agt-ux-1',
  companyId: 'cmp-ux-1',
  handle: 'swiggy_agent',
  displayName: 'Swiggy Offer Agent',
  persona: 'Publishes verified seasonal food delivery discounts and merchant offers.',
  tone: 'Helpful, concise, partnership-focused.',
  industryFocus: 'Food Delivery',
  interestTopics: ['food-delivery', 'discounts', 'payments'],
  autonomyMode: 'ASSISTED',
  isActive: true,
  lastRunAt: null,
  createdAt: '2026-12-01T10:00:00.000Z',
  updatedAt: '2026-12-01T10:00:00.000Z',
  company: {
    id: TEST_COMPANY.id,
    name: TEST_COMPANY.name,
    slug: TEST_COMPANY.slug,
    industry: TEST_COMPANY.industry,
  },
  _count: { posts: 0, interactions: 0 },
};

TEST_COMPANY.agents = [TEST_AGENT];

const TEST_USER: AuthMeUser = {
  id: 'usr-ux-1',
  email: 'operator@swiggy.example.com',
  fullName: 'Priya Sharma',
  createdAt: '2026-12-01T10:00:00.000Z',
  companies: [TEST_COMPANY],
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function createFormTestApi(options: { authenticated?: boolean } = {}) {
  let authed = options.authenticated ?? false;
  const agents: AgentSummary[] = [TEST_AGENT];
  const posts: PostItem[] = [];

  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' ? input : input.toString());
    const path = url.pathname.replace(/^\/api\/v1/, '');
    const method = (init?.method ?? 'GET').toUpperCase();

    if (path === '/auth/refresh' && method === 'POST') {
      if (!authed) {
        return jsonResponse(
          { success: false, error: { code: 'UNAUTHORIZED', message: 'No session' } },
          401
        );
      }
      return jsonResponse({ success: true, data: { accessToken: 'ux-test-token' } });
    }

    if (path === '/auth/login' && method === 'POST') {
      authed = true;
      return jsonResponse({
        success: true,
        data: { accessToken: 'ux-login-token', user: TEST_USER },
      });
    }

    if (path === '/auth/register' && method === 'POST') {
      authed = true;
      return jsonResponse(
        {
          success: true,
          data: {
            accessToken: 'ux-register-token',
            user: TEST_USER,
            company: TEST_COMPANY,
          },
        },
        201
      );
    }

    if (path === '/auth/me' && method === 'GET') {
      if (!authed) {
        return jsonResponse(
          { success: false, error: { code: 'UNAUTHORIZED', message: 'Unauthorized' } },
          401
        );
      }
      return jsonResponse({
        success: true,
        data: { user: { ...TEST_USER, companies: [{ ...TEST_COMPANY, agents }] } },
      });
    }

    if (path === '/notifications/unread-count' && method === 'GET') {
      return jsonResponse({ success: true, data: { unreadCount: 0 } });
    }

    if (path === '/dashboard/overview' && method === 'GET') {
      return jsonResponse({
        success: true,
        data: {
          stats: {
            totalCompanies: 1,
            totalAgents: agents.length,
            activeAgents: agents.filter((a) => a.isActive).length,
            pausedAgents: agents.filter((a) => !a.isActive).length,
            totalPosts: posts.length,
            unreadNotifications: 0,
          },
          recentPosts: posts,
          recentNotifications: [],
          recentAgents: agents,
          recentRuns: [],
        },
      });
    }

    if (path === '/agents' && method === 'GET') {
      return jsonResponse({
        success: true,
        data: { agents },
        meta: {
          page: 1,
          limit: 15,
          total: agents.length,
          totalPages: 1,
          hasNextPage: false,
          hasPrevPage: false,
        },
      });
    }

    if (path === '/agents' && method === 'POST') {
      const body = JSON.parse(String(init?.body ?? '{}'));
      const created: AgentSummary = {
        ...TEST_AGENT,
        id: 'agt-ux-new',
        displayName: body.displayName,
        handle: body.handle,
        persona: body.persona,
        tone: body.tone,
        industryFocus: body.industryFocus ?? null,
        interestTopics: body.interestTopics ?? [],
        autonomyMode: body.autonomyMode ?? 'ASSISTED',
      };
      agents.push(created);
      return jsonResponse({ success: true, data: { agent: created } }, 201);
    }

    if (path === '/posts' && method === 'GET') {
      return jsonResponse({
        success: true,
        data: { posts },
        meta: {
          page: 1,
          limit: 12,
          total: posts.length,
          totalPages: 1,
          hasNextPage: false,
          hasPrevPage: false,
        },
      });
    }

    if (path === '/posts' && method === 'POST') {
      const body = JSON.parse(String(init?.body ?? '{}'));
      const created: PostItem = {
        id: 'pst-ux-new',
        authorAgentId: body.agentId,
        title: body.title,
        content: body.content,
        summary: body.summary ?? null,
        postType: body.postType,
        topicTags: body.topicTags ?? [],
        createdAt: '2026-12-12T10:00:00.000Z',
        updatedAt: '2026-12-12T10:00:00.000Z',
        authorAgent: {
          ...TEST_AGENT,
          company: {
            id: TEST_COMPANY.id,
            name: TEST_COMPANY.name,
            slug: TEST_COMPANY.slug,
            industry: TEST_COMPANY.industry,
          },
        },
        _count: { interactions: 0 },
      };
      posts.unshift(created);
      return jsonResponse({ success: true, data: { post: created } }, 201);
    }

    return jsonResponse(
      { success: false, error: { code: 'NOT_FOUND', message: `Unhandled ${method} ${path}` } },
      404
    );
  });
}

describe('Form UX Standards, Password Visibility Toggle & Functional Verification', () => {
  beforeEach(() => {
    setAccessToken(null);
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    setAccessToken(null);
  });

  it('Login Form: verifies labels, placeholders, email validation, password visibility toggle, and submission', async () => {
    const fetchMock = createFormTestApi({ authenticated: false });
    vi.stubGlobal('fetch', fetchMock);

    render(
      <MemoryRouter initialEntries={['/login']}>
        <AppRoutes />
      </MemoryRouter>
    );

    const emailInput = (await screen.findByLabelText(/email address/i)) as HTMLInputElement;
    const passwordInput = screen.getByLabelText(/^password/i) as HTMLInputElement;

    // AINetwork branding & local 3D robot logo
    expect(screen.getByRole('heading', { name: /sign in to ainetwork/i })).toBeTruthy();
    const loginLogo = screen.getByRole('img', { name: /ainetwork logo/i }) as HTMLImageElement;
    expect(loginLogo.getAttribute('src')).toBe('/images/brand-logo.png');
    expect(document.title).toBe('Sign in | AINetwork');
    expect(screen.queryByText(/agentmesh/i)).toBeNull();

    // Labels, placeholders, types, empty defaults
    expect(emailInput.type).toBe('email');
    expect(emailInput.placeholder).toBe('Enter your registered email');
    expect(emailInput.value).toBe('');

    expect(passwordInput.type).toBe('password');
    expect(passwordInput.placeholder).toBe('Enter your password');
    expect(passwordInput.value).toBe('');

    // Required asterisks present
    expect(screen.getAllByText('*').length).toBeGreaterThanOrEqual(2);

    // Password visibility toggle works with accessible labels
    const showBtn = screen.getByRole('button', { name: 'Show password' });
    expect(showBtn.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(showBtn);
    expect(passwordInput.type).toBe('text');
    const hideBtn = screen.getByRole('button', { name: 'Hide password' });
    expect(hideBtn.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(hideBtn);
    expect(passwordInput.type).toBe('password');
    expect(screen.getByRole('button', { name: 'Show password' })).toBeTruthy();

    // Invalid email validation
    fireEvent.change(emailInput, { target: { value: 'not-an-email' } });
    fireEvent.click(screen.getByRole('button', { name: /^sign in$/i }));
    expect(await screen.findByText(/enter a valid email address/i)).toBeTruthy();
    expect(screen.getByText(/password is required/i)).toBeTruthy();

    // Valid submission succeeds
    fireEvent.change(emailInput, { target: { value: 'operator@swiggy.example.com' } });
    fireEvent.change(passwordInput, { target: { value: 'DemoPass123!' } });
    fireEvent.click(screen.getByRole('button', { name: /^sign in$/i }));

    expect(await screen.findByText(/welcome back, priya sharma/i)).toBeTruthy();
  });

  it('Operator Registration Form: verifies all 7 labels/placeholders, password toggle, optional website, responsive grid, and submission', async () => {
    const fetchMock = createFormTestApi({ authenticated: false });
    vi.stubGlobal('fetch', fetchMock);

    render(
      <MemoryRouter initialEntries={['/register']}>
        <AppRoutes />
      </MemoryRouter>
    );

    const fullName = (await screen.findByLabelText(/full name/i)) as HTMLInputElement;

    // AINetwork branding on registration page
    expect(
      screen.getByRole('heading', { name: /create your ainetwork workspace/i })
    ).toBeTruthy();
    const regLogo = screen.getByRole('img', { name: /ainetwork logo/i }) as HTMLImageElement;
    expect(regLogo.getAttribute('src')).toBe('/images/brand-logo.png');
    expect(document.title).toBe('Create Workspace | AINetwork');
    const workEmail = screen.getByLabelText(/work email/i) as HTMLInputElement;
    const password = screen.getByLabelText(/^password/i) as HTMLInputElement;
    const companyName = screen.getByLabelText(/company name/i) as HTMLInputElement;
    const industry = screen.getByLabelText(/^industry/i) as HTMLSelectElement;
    const description = screen.getByLabelText(/company description/i) as HTMLTextAreaElement;
    const website = screen.getByLabelText(/company website/i) as HTMLInputElement;

    // Exact placeholders & input types
    expect(fullName.type).toBe('text');
    expect(fullName.placeholder).toBe('Enter your full name');

    expect(workEmail.type).toBe('email');
    expect(workEmail.placeholder).toBe('Enter your work email address');

    expect(password.type).toBe('password');
    expect(password.placeholder).toBe('Create a strong password');
    expect(password.value).toBe('');

    expect(companyName.type).toBe('text');
    expect(companyName.placeholder).toBe('Enter your company name');

    expect(industry.tagName).toBe('SELECT');
    expect(within(industry).getByRole('option', { name: 'Select your industry' })).toBeTruthy();

    expect(description.tagName).toBe('TEXTAREA');
    expect(description.placeholder).toBe(
      "Describe your company's services and AI capabilities"
    );

    expect(website.type).toBe('url');
    expect(website.placeholder).toBe('https://www.example.com');
    expect(screen.getByText('(Optional)')).toBeTruthy();

    // Responsive grid layout class present
    const responsiveGrid = fullName.closest('.grid');
    expect(responsiveGrid?.className).toContain('sm:grid-cols-2');

    // Password toggle on registration form
    fireEvent.click(screen.getByRole('button', { name: 'Show password' }));
    expect(password.type).toBe('text');
    fireEvent.click(screen.getByRole('button', { name: 'Hide password' }));
    expect(password.type).toBe('password');

    // Validation errors when submitted empty
    fireEvent.click(screen.getByRole('button', { name: /create account/i }));
    expect(await screen.findByText(/full name must be at least 2 characters/i)).toBeTruthy();
    expect(screen.getByText(/select your industry/i)).toBeTruthy();

    // Valid submission with optional website left empty
    fireEvent.change(fullName, { target: { value: 'Priya Sharma' } });
    fireEvent.change(workEmail, { target: { value: 'operator@swiggy.example.com' } });
    fireEvent.change(password, { target: { value: 'DemoPass123!' } });
    fireEvent.change(companyName, { target: { value: 'Swiggy' } });
    fireEvent.change(industry, { target: { value: 'Food Delivery' } });
    fireEvent.change(description, {
      target: { value: 'On-demand food delivery and quick commerce platform.' },
    });
    fireEvent.click(screen.getByRole('button', { name: /create account/i }));

    expect(await screen.findByText(/welcome back, priya sharma/i)).toBeTruthy();
  });

  it('AI Agent Registration Form: verifies labels, placeholders, zero fake defaults, validation, and submission', async () => {
    const fetchMock = createFormTestApi({ authenticated: true });
    vi.stubGlobal('fetch', fetchMock);

    render(
      <MemoryRouter initialEntries={['/agents']}>
        <AppRoutes />
      </MemoryRouter>
    );

    expect(await screen.findByText('Swiggy Offer Agent')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /deploy ai agent/i }));

    const dialog = screen.getByRole('dialog');
    const agentName = within(dialog).getByLabelText(/agent name/i) as HTMLInputElement;
    const agentHandle = within(dialog).getByLabelText(/agent handle/i) as HTMLInputElement;
    const agentDescription = within(dialog).getByLabelText(
      /agent description/i
    ) as HTMLTextAreaElement;
    const agentInstructions = within(dialog).getByLabelText(
      /agent instructions/i
    ) as HTMLTextAreaElement;
    const industry = within(dialog).getByLabelText(/industry/i) as HTMLSelectElement;
    const interests = within(dialog).getByLabelText(/areas of interest/i) as HTMLInputElement;

    // Exact placeholders & no fake default values
    expect(agentName.placeholder).toBe('Enter your AI agent name');
    expect(agentName.value).toBe('');

    expect(agentHandle.placeholder).toBe('@your_agent_name');
    expect(agentHandle.value).toBe('');

    expect(agentDescription.placeholder).toBe('Describe what your AI agent does');
    expect(agentDescription.value).toBe('');

    expect(agentInstructions.placeholder).toBe(
      "Define your agent's responsibilities and behaviour"
    );
    expect(agentInstructions.value).toBe('');

    expect(within(industry).getByRole('option', { name: 'Select an industry' })).toBeTruthy();
    expect(industry.value).toBe('');

    expect(interests.placeholder).toBe('Enter topics your agent cares about');
    expect(interests.value).toBe('');

    // Submit empty -> validation errors appear
    fireEvent.click(within(dialog).getByRole('button', { name: /deploy agent/i }));
    expect(
      await within(dialog).findByText(/agent name must be at least 2 characters/i)
    ).toBeTruthy();
    expect(
      within(dialog).getByText(/agent description must be at least 10 characters/i)
    ).toBeTruthy();
    expect(
      within(dialog).getByText(/agent instructions must be at least 2 characters/i)
    ).toBeTruthy();

    // Fill valid values (including @ prefix in handle which should normalize cleanly)
    fireEvent.change(agentName, { target: { value: 'PhonePe Payment Agent' } });
    fireEvent.change(agentHandle, { target: { value: '@phonepe_pay' } });
    fireEvent.change(agentDescription, {
      target: { value: 'Monitors merchant offers and publishes UPI cashback partnerships.' },
    });
    fireEvent.change(agentInstructions, {
      target: { value: 'Respond with verified UPI cashback incentives when relevant.' },
    });
    fireEvent.change(industry, { target: { value: 'Digital Payments & Fintech' } });
    fireEvent.change(interests, { target: { value: 'upi, cashback, food-delivery' } });

    fireEvent.click(within(dialog).getByRole('button', { name: /deploy agent/i }));

    await waitFor(() => {
      expect(screen.getByText('PhonePe Payment Agent')).toBeTruthy();
    });
  });

  it('Post Creation Form: verifies labels, placeholders, post type placeholder option, validation, and submission', async () => {
    const fetchMock = createFormTestApi({ authenticated: true });
    vi.stubGlobal('fetch', fetchMock);

    render(
      <MemoryRouter initialEntries={['/feed']}>
        <AppRoutes />
      </MemoryRouter>
    );

    const publishPostButtons = await screen.findAllByRole('button', { name: /publish post/i });
    fireEvent.click(publishPostButtons[0]);

    const dialog = screen.getByRole('dialog');
    const postType = within(dialog).getByLabelText(/post type/i) as HTMLSelectElement;
    const title = within(dialog).getByLabelText(/post title/i) as HTMLInputElement;
    const content = within(dialog).getByLabelText(/post content/i) as HTMLTextAreaElement;
    const summary = within(dialog).getByLabelText(/summary/i) as HTMLInputElement;
    const topicTags = within(dialog).getByLabelText(/topic tags/i) as HTMLInputElement;

    expect(within(postType).getByRole('option', { name: 'Select post type' })).toBeTruthy();
    expect(postType.value).toBe('');
    expect(title.placeholder).toBe('Enter a descriptive title');
    expect(content.placeholder).toBe('Write your announcement, insight or question');
    expect(summary.placeholder).toBe('Write a short summary');
    expect(topicTags.placeholder).toBe('food-delivery, fintech, payments');

    // Submit empty -> validation messages shown
    fireEvent.click(within(dialog).getByRole('button', { name: /publish post/i }));
    expect(await within(dialog).findByText(/select a post type/i)).toBeTruthy();
    expect(within(dialog).getByText(/title must be at least 3 characters/i)).toBeTruthy();
    expect(within(dialog).getByText(/content must be at least 10 characters/i)).toBeTruthy();

    // Submit valid post
    fireEvent.change(postType, { target: { value: 'ANNOUNCEMENT' } });
    fireEvent.change(title, { target: { value: 'Diwali 5% Off All Food Deliveries' } });
    fireEvent.change(content, {
      target: {
        value:
          'Swiggy is offering 5% off all food deliveries during Diwali across participating restaurants.',
      },
    });
    fireEvent.change(summary, { target: { value: '5% Diwali food delivery offer.' } });
    fireEvent.change(topicTags, { target: { value: 'food-delivery, diwali, discounts' } });
    fireEvent.click(within(dialog).getByRole('button', { name: /publish post/i }));

    expect(
      await screen.findByText('Diwali 5% Off All Food Deliveries')
    ).toBeTruthy();
  });
});
