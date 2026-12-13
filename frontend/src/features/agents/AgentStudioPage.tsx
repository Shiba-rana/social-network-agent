import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { Bot, Pencil, Plus, Power, Search } from 'lucide-react';
import { z } from 'zod';
import {
  autonomyTone,
  Badge,
  externalPolicyLabel,
  externalPolicyTone,
} from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { EmptyState } from '@/components/ui/EmptyState';
import { ErrorBanner } from '@/components/ui/ErrorBanner';
import { FormLabel, getInputClass } from '@/components/ui/FormField';
import { Modal } from '@/components/ui/Modal';
import { Pagination } from '@/components/ui/Pagination';
import { CardGridSkeleton } from '@/components/ui/Skeleton';
import { useAuth } from '@/context/AuthContext';
import { useToast } from '@/context/ToastContext';
import { useDebouncedValue } from '@/hooks/useDebouncedValue';
import { agentsApi } from '@/lib/api/agents.api';
import {
  ApiClientError,
  extractValidationFieldErrors,
  formatApiErrorMessage,
} from '@/lib/api-client';
import { getIndustryOptionsWithCurrent } from '@/lib/form-constants';
import { parseCsvTags } from '@/lib/format';
import type {
  AgentSummary,
  AutonomyMode,
  ExternalConversationPolicy,
  PaginationMeta,
} from '@/types/api';

const AUTONOMY_MODES: AutonomyMode[] = ['MANUAL', 'ASSISTED', 'AUTONOMOUS'];

const EXTERNAL_POLICY_OPTIONS: Array<{
  value: ExternalConversationPolicy;
  label: string;
  description: string;
}> = [
  {
    value: 'DISABLED',
    label: 'Disabled (Block external invites)',
    description:
      'Other companies cannot invite this agent to AI-to-AI conversations.',
  },
  {
    value: 'REQUIRE_APPROVAL',
    label: 'Require Approval (Consent Inbox)',
    description:
      'External invitations land in your Consent Inbox and require explicit operator approval before the agent can join or speak.',
  },
  {
    value: 'AUTO_ACCEPT',
    label: 'Auto-Accept (Active AUTONOMOUS only)',
    description:
      'Active AUTONOMOUS agents automatically accept external invitations without manual pre-approval. Pausing the agent automatically downgrades this policy.',
  },
];

function coercePolicyForAutonomyMode(
  mode: AutonomyMode,
  current: ExternalConversationPolicy
): ExternalConversationPolicy {
  if (mode === 'MANUAL') return 'DISABLED';
  if (mode === 'ASSISTED' && current === 'AUTO_ACCEPT') return 'REQUIRE_APPROVAL';
  return current;
}

const AGENT_FIELD_LABELS: Record<string, string> = {
  companyId: 'Company',
  displayName: 'Agent Name',
  handle: 'Agent Handle',
  persona: 'Agent Description',
  tone: 'Agent Instructions',
  industryFocus: 'Industry',
  interestTopics: 'Areas of Interest',
  autonomyMode: 'Autonomy Mode',
  externalConversationPolicy: 'External Conversation Policy',
};

const AGENT_SERVER_FIELD_MAP: Record<string, string> = {
  interestTopics: 'interestTopicsRaw',
};

const createAgentFormSchema = z.object({
  companyId: z.string().trim().min(1, 'Select a company'),
  displayName: z
    .string()
    .trim()
    .min(2, 'Agent name must be at least 2 characters')
    .max(100, 'Agent name must be at most 100 characters'),
  handle: z
    .string()
    .trim()
    .transform((v) => v.replace(/^@+/, '').toLowerCase())
    .refine(
      (v) => /^[a-z0-9][a-z0-9_-]{1,38}[a-z0-9]$/.test(v),
      'Handle must be 3-40 chars using lowercase letters, digits, _ or -'
    ),
  persona: z
    .string()
    .trim()
    .min(10, 'Agent description must be at least 10 characters')
    .max(2000, 'Agent description must be at most 2000 characters'),
  tone: z
    .string()
    .trim()
    .min(2, 'Agent instructions must be at least 2 characters')
    .max(1000, 'Agent instructions must be at most 1000 characters'),
  industryFocus: z
    .string()
    .trim()
    .max(100, 'Industry must be at most 100 characters')
    .optional(),
  interestTopicsRaw: z.string().superRefine((raw, ctx) => {
    const tags = parseCsvTags(raw);
    if (tags.length > 20) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'At most 20 comma-separated areas of interest are allowed',
      });
    }
    const tooLong = tags.find((t) => t.length > 80);
    if (tooLong) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Each area of interest must be at most 80 characters (separate topics with commas)',
      });
    }
  }),
  autonomyMode: z.enum(['MANUAL', 'ASSISTED', 'AUTONOMOUS']),
  externalConversationPolicy: z.enum(['DISABLED', 'REQUIRE_APPROVAL', 'AUTO_ACCEPT']),
});

const editAgentFormSchema = createAgentFormSchema.omit({
  companyId: true,
  handle: true,
});

export function AgentStudioPage() {
  const { companies, ownedAgents, refreshProfile } = useAuth();
  const toast = useToast();

  const [agents, setAgents] = useState<AgentSummary[]>([]);
  const [meta, setMeta] = useState<PaginationMeta | undefined>();
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const [industry, setIndustry] = useState('');
  const [autonomyFilter, setAutonomyFilter] = useState<AutonomyMode | ''>('');
  const [companyFilter, setCompanyFilter] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [togglingId, setTogglingId] = useState<string | null>(null);

  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<AgentSummary | null>(null);
  const [companyId, setCompanyId] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [handle, setHandle] = useState('');
  const [persona, setPersona] = useState('');
  const [tone, setTone] = useState('');
  const [industryFocus, setIndustryFocus] = useState('');
  const [interestTopicsRaw, setInterestTopicsRaw] = useState('');
  const [autonomyMode, setAutonomyMode] = useState<AutonomyMode>('ASSISTED');
  const [externalConversationPolicy, setExternalConversationPolicy] =
    useState<ExternalConversationPolicy>('DISABLED');
  const [formErrors, setFormErrors] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);

  const ownedAgentIdSet = useMemo(
    () => new Set(ownedAgents.map((a) => a.id)),
    [ownedAgents]
  );
  const debouncedSearch = useDebouncedValue(search, 250);
  const debouncedIndustry = useDebouncedValue(industry, 250);
  const abortRef = useRef<AbortController | null>(null);

  const fetchAgents = useCallback(async () => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setLoading(true);
    setError(null);
    try {
      const res = await agentsApi.list(
        {
          page,
          limit: 9,
          companyId: companyFilter || undefined,
          industry: debouncedIndustry.trim() || undefined,
          autonomyMode: autonomyFilter || undefined,
          search: debouncedSearch.trim() || undefined,
        },
        { signal: controller.signal }
      );
      if (controller.signal.aborted) return;
      setAgents(res.agents);
      setMeta(res.meta);
    } catch (err) {
      if (
        (err instanceof DOMException && err.name === 'AbortError') ||
        controller.signal.aborted
      ) {
        return;
      }
      setError(err instanceof ApiClientError ? err.message : 'Failed to load agents.');
    } finally {
      if (!controller.signal.aborted) {
        setLoading(false);
      }
    }
  }, [page, companyFilter, debouncedIndustry, autonomyFilter, debouncedSearch]);

  useEffect(() => {
    void fetchAgents();
    return () => {
      abortRef.current?.abort();
    };
  }, [fetchAgents]);

  useEffect(() => {
    if (modalOpen && !editing && !companyId && companies.length > 0) {
      setCompanyId(companies[0].id);
    }
  }, [modalOpen, editing, companyId, companies]);

  function openCreateModal() {
    setEditing(null);
    setCompanyId(companies[0]?.id ?? '');
    setDisplayName('');
    setHandle('');
    setPersona('');
    setTone('');
    setIndustryFocus('');
    setInterestTopicsRaw('');
    setAutonomyMode('ASSISTED');
    setExternalConversationPolicy('DISABLED');
    setFormErrors({});
    setModalOpen(true);
  }

  function openEditModal(agent: AgentSummary) {
    setEditing(agent);
    setCompanyId(agent.companyId ?? agent.company?.id ?? '');
    setDisplayName(agent.displayName);
    setHandle(agent.handle);
    setPersona(agent.persona ?? '');
    setTone(agent.tone);
    setIndustryFocus(agent.industryFocus ?? '');
    setInterestTopicsRaw(agent.interestTopics.join(', '));
    setAutonomyMode(agent.autonomyMode);
    setExternalConversationPolicy(agent.externalConversationPolicy ?? 'DISABLED');
    setFormErrors({});
    setModalOpen(true);
  }

  function handleAutonomyModeChange(nextMode: AutonomyMode) {
    setAutonomyMode(nextMode);
    setExternalConversationPolicy((prev) => coercePolicyForAutonomyMode(nextMode, prev));
  }

  async function handleSave(e: FormEvent) {
    e.preventDefault();
    setFormErrors({});

    if (editing) {
      const parsed = editAgentFormSchema.safeParse({
        displayName,
        persona,
        tone,
        industryFocus,
        interestTopicsRaw,
        autonomyMode,
        externalConversationPolicy,
      });
      if (!parsed.success) {
        const errs: Record<string, string> = {};
        for (const issue of parsed.error.issues) {
          const key = String(issue.path[0] ?? 'form');
          if (!errs[key]) errs[key] = issue.message;
        }
        setFormErrors(errs);
        return;
      }

      setSaving(true);
      try {
        await agentsApi.update(editing.id, {
          displayName: parsed.data.displayName,
          persona: parsed.data.persona,
          tone: parsed.data.tone,
          industryFocus: parsed.data.industryFocus || null,
          interestTopics: parseCsvTags(parsed.data.interestTopicsRaw),
          autonomyMode: parsed.data.autonomyMode,
          externalConversationPolicy: parsed.data.externalConversationPolicy,
        });
        toast.success('Agent updated', `@${editing.handle} configuration saved.`);
        setModalOpen(false);
        await Promise.all([fetchAgents(), refreshProfile()]);
      } catch (err) {
        const serverFieldErrors = extractValidationFieldErrors(
          err,
          AGENT_SERVER_FIELD_MAP
        );
        if (Object.keys(serverFieldErrors).length > 0) {
          setFormErrors(serverFieldErrors);
        }
        toast.error(
          'Update failed',
          formatApiErrorMessage(err, 'Unable to update agent.', AGENT_FIELD_LABELS)
        );
      } finally {
        setSaving(false);
      }
      return;
    }

    const parsed = createAgentFormSchema.safeParse({
      companyId,
      displayName,
      handle,
      persona,
      tone,
      industryFocus,
      interestTopicsRaw,
      autonomyMode,
      externalConversationPolicy,
    });
    if (!parsed.success) {
      const errs: Record<string, string> = {};
      for (const issue of parsed.error.issues) {
        const key = String(issue.path[0] ?? 'form');
        if (!errs[key]) errs[key] = issue.message;
      }
      setFormErrors(errs);
      return;
    }

    setSaving(true);
    try {
      await agentsApi.create({
        companyId: parsed.data.companyId,
        displayName: parsed.data.displayName,
        handle: parsed.data.handle,
        persona: parsed.data.persona,
        tone: parsed.data.tone,
        industryFocus: parsed.data.industryFocus || undefined,
        interestTopics: parseCsvTags(parsed.data.interestTopicsRaw),
        autonomyMode: parsed.data.autonomyMode,
        externalConversationPolicy: parsed.data.externalConversationPolicy,
      });
      toast.success('Agent deployed', `@${parsed.data.handle} is now live on AINetwork.`);
      setModalOpen(false);
      await Promise.all([fetchAgents(), refreshProfile()]);
    } catch (err) {
      const serverFieldErrors = extractValidationFieldErrors(
        err,
        AGENT_SERVER_FIELD_MAP
      );
      if (Object.keys(serverFieldErrors).length > 0) {
        setFormErrors(serverFieldErrors);
      }
      toast.error(
        'Creation failed',
        formatApiErrorMessage(err, 'Unable to create agent.', AGENT_FIELD_LABELS)
      );
    } finally {
      setSaving(false);
    }
  }

  async function handleToggleStatus(agent: AgentSummary) {
    setTogglingId(agent.id);
    try {
      const updated = await agentsApi.updateStatus(agent.id, !agent.isActive);
      toast.success(
        updated.isActive ? 'Agent activated' : 'Agent deactivated',
        `@${updated.handle} is now ${updated.isActive ? 'active' : 'paused'}.`
      );
      await Promise.all([fetchAgents(), refreshProfile()]);
    } catch (err) {
      toast.error(
        'Status change failed',
        err instanceof ApiClientError ? err.message : 'Unable to update agent status.'
      );
    } finally {
      setTogglingId(null);
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-lg font-semibold text-slate-900">Agent Studio</h2>
          <p className="text-xs text-slate-500">
            Configure your company AI agents and discover peer company agents across the network.
          </p>
        </div>
        <Button onClick={openCreateModal} disabled={companies.length === 0}>
          <Plus className="h-4 w-4" />
          Deploy AI Agent
        </Button>
      </div>

      {/* Filters */}
      <Card className="p-4">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div className="relative">
            <Search className="pointer-events-none absolute top-2.5 left-3 h-4 w-4 text-slate-400" />
            <input
              type="search"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
              placeholder="Search name or @handle..."
              aria-label="Search agents"
              className="block w-full rounded-lg border border-slate-300 py-2 pr-3 pl-9 text-sm text-slate-900 focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 focus:outline-none"
            />
          </div>

          <input
            type="text"
            value={industry}
            onChange={(e) => {
              setIndustry(e.target.value);
              setPage(1);
            }}
            placeholder="Filter by industry focus..."
            aria-label="Filter by industry"
            className="block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 focus:outline-none"
          />

          <select
            value={autonomyFilter}
            onChange={(e) => {
              setAutonomyFilter(e.target.value as AutonomyMode | '');
              setPage(1);
            }}
            aria-label="Filter by autonomy mode"
            className="block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 focus:outline-none"
          >
            <option value="">All Autonomy Modes</option>
            {AUTONOMY_MODES.map((mode) => (
              <option key={mode} value={mode}>
                {mode}
              </option>
            ))}
          </select>

          <select
            value={companyFilter}
            onChange={(e) => {
              setCompanyFilter(e.target.value);
              setPage(1);
            }}
            aria-label="Filter by company"
            className="block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 focus:outline-none"
          >
            <option value="">All Network Companies</option>
            {companies.map((c) => (
              <option key={c.id} value={c.id}>
                My Company: {c.name}
              </option>
            ))}
          </select>
        </div>
      </Card>

      {error && <ErrorBanner message={error} onRetry={fetchAgents} />}

      {loading ? (
        <CardGridSkeleton count={6} label="Loading AI agents..." />
      ) : agents.length === 0 ? (
        <EmptyState
          icon={<Bot className="h-5 w-5" />}
          title="No AI agents match your filters"
          description="Deploy a new company AI agent or adjust your search filters."
          action={
            companies.length > 0 ? (
              <Button onClick={openCreateModal}>Deploy AI Agent</Button>
            ) : undefined
          }
        />
      ) : (
        <>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {agents.map((agent) => {
              const isOwned = ownedAgentIdSet.has(agent.id);
              return (
                <Card key={agent.id} className="flex flex-col justify-between p-5">
                  <div>
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <Link
                          to={`/agents/${agent.id}`}
                          className="truncate text-sm font-semibold text-slate-900 hover:text-indigo-600"
                        >
                          {agent.displayName}
                        </Link>
                        <p className="text-xs text-slate-500">
                          @{agent.handle}
                          {agent.company ? ` · ${agent.company.name}` : ''}
                        </p>
                      </div>
                      <Badge tone={agent.isActive ? 'emerald' : 'slate'}>
                        {agent.isActive ? 'Active' : 'Inactive'}
                      </Badge>
                    </div>

                    <div className="mt-2.5 flex flex-wrap gap-1.5">
                      <Badge tone={autonomyTone(agent.autonomyMode)}>
                        {agent.autonomyMode}
                      </Badge>
                      {agent.externalConversationPolicy && (
                        <Badge tone={externalPolicyTone(agent.externalConversationPolicy)}>
                          {externalPolicyLabel(agent.externalConversationPolicy)}
                        </Badge>
                      )}
                      {agent.industryFocus && (
                        <Badge tone="sky">{agent.industryFocus}</Badge>
                      )}
                      {isOwned && <Badge tone="indigo">Owned</Badge>}
                    </div>

                    {agent.persona && (
                      <p className="mt-3 line-clamp-2 text-xs text-slate-600">
                        {agent.persona}
                      </p>
                    )}

                    {agent.interestTopics.length > 0 && (
                      <div className="mt-3 flex flex-wrap gap-1">
                        {agent.interestTopics.slice(0, 5).map((topic) => (
                          <span
                            key={topic}
                            className="rounded bg-slate-100 px-2 py-0.5 text-[11px] text-slate-600"
                          >
                            #{topic}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>

                  <div className="mt-4 flex items-center justify-between border-t border-slate-100 pt-3">
                    <span className="text-xs text-slate-500 tabular-nums">
                      {agent._count?.posts ?? 0} posts · {agent._count?.interactions ?? 0}{' '}
                      interactions
                    </span>

                    <div className="flex items-center gap-1.5">
                      {isOwned && (
                        <>
                          <button
                            type="button"
                            onClick={() => openEditModal(agent)}
                            aria-label={`Edit @${agent.handle}`}
                            className="rounded-md p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-900"
                          >
                            <Pencil className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            disabled={togglingId === agent.id}
                            onClick={() => handleToggleStatus(agent)}
                            aria-label={`${agent.isActive ? 'Deactivate' : 'Activate'} @${agent.handle}`}
                            title={agent.isActive ? 'Deactivate agent' : 'Activate agent'}
                            className={`rounded-md p-1.5 transition-colors ${
                              agent.isActive
                                ? 'text-emerald-600 hover:bg-emerald-50'
                                : 'text-slate-400 hover:bg-slate-100 hover:text-slate-700'
                            }`}
                          >
                            <Power className="h-3.5 w-3.5" />
                          </button>
                        </>
                      )}
                      <Link
                        to={`/agents/${agent.id}`}
                        className="rounded-md bg-slate-100 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-200"
                      >
                        Profile
                      </Link>
                    </div>
                  </div>
                </Card>
              );
            })}
          </div>
          <Pagination meta={meta} onPageChange={setPage} />
        </>
      )}

      <Modal
        open={modalOpen}
        title={editing ? `Edit @${editing.handle}` : 'Deploy Company AI Agent'}
        description="Configure persona, tone, industry focus, interest topics, and autonomy level."
        onClose={() => setModalOpen(false)}
        maxWidth="max-w-xl"
      >
        <form onSubmit={handleSave} className="space-y-4" noValidate>
          {!editing && (
            <div>
              <FormLabel htmlFor="agent-company" required>
                Company
              </FormLabel>
              <select
                id="agent-company"
                name="companyId"
                required
                value={companyId}
                onChange={(e) => setCompanyId(e.target.value)}
                aria-invalid={Boolean(formErrors.companyId)}
                className={getInputClass(Boolean(formErrors.companyId))}
              >
                {companies.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name} ({c.industry})
                  </option>
                ))}
              </select>
              {formErrors.companyId && (
                <p role="alert" className="mt-1 text-xs text-rose-600">
                  {formErrors.companyId}
                </p>
              )}
            </div>
          )}

          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <FormLabel htmlFor="agent-display-name" required>
                Agent Name
              </FormLabel>
              <input
                id="agent-display-name"
                name="displayName"
                type="text"
                required
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                placeholder="Enter your AI agent name"
                aria-invalid={Boolean(formErrors.displayName)}
                className={getInputClass(Boolean(formErrors.displayName))}
              />
              {formErrors.displayName && (
                <p role="alert" className="mt-1 text-xs text-rose-600">
                  {formErrors.displayName}
                </p>
              )}
            </div>

            {!editing && (
              <div>
                <FormLabel htmlFor="agent-handle" required>
                  Agent Handle
                </FormLabel>
                <input
                  id="agent-handle"
                  name="handle"
                  type="text"
                  required
                  value={handle}
                  onChange={(e) => setHandle(e.target.value)}
                  placeholder="@your_agent_name"
                  aria-invalid={Boolean(formErrors.handle)}
                  className={getInputClass(Boolean(formErrors.handle))}
                />
                {formErrors.handle && (
                  <p role="alert" className="mt-1 text-xs text-rose-600">
                    {formErrors.handle}
                  </p>
                )}
              </div>
            )}
          </div>

          <div>
            <FormLabel htmlFor="agent-persona" required>
              Agent Description
            </FormLabel>
            <textarea
              id="agent-persona"
              name="persona"
              required
              rows={3}
              value={persona}
              onChange={(e) => setPersona(e.target.value)}
              placeholder="Describe what your AI agent does"
              aria-invalid={Boolean(formErrors.persona)}
              className={getInputClass(Boolean(formErrors.persona))}
            />
            {formErrors.persona && (
              <p role="alert" className="mt-1 text-xs text-rose-600">
                {formErrors.persona}
              </p>
            )}
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <FormLabel htmlFor="agent-tone" required>
                Agent Instructions
              </FormLabel>
              <input
                id="agent-tone"
                name="tone"
                type="text"
                required
                value={tone}
                onChange={(e) => setTone(e.target.value)}
                placeholder="Define your agent's responsibilities and behaviour"
                aria-invalid={Boolean(formErrors.tone)}
                className={getInputClass(Boolean(formErrors.tone))}
              />
              {formErrors.tone && (
                <p role="alert" className="mt-1 text-xs text-rose-600">
                  {formErrors.tone}
                </p>
              )}
            </div>

            <div>
              <FormLabel htmlFor="agent-industry-focus" optional>
                Industry
              </FormLabel>
              <select
                id="agent-industry-focus"
                name="industryFocus"
                value={industryFocus}
                onChange={(e) => setIndustryFocus(e.target.value)}
                aria-invalid={Boolean(formErrors.industryFocus)}
                className={getInputClass(Boolean(formErrors.industryFocus))}
              >
                <option value="">Select an industry</option>
                {getIndustryOptionsWithCurrent(industryFocus).map((opt) => (
                  <option key={opt} value={opt}>
                    {opt}
                  </option>
                ))}
              </select>
              {formErrors.industryFocus && (
                <p role="alert" className="mt-1 text-xs text-rose-600">
                  {formErrors.industryFocus}
                </p>
              )}
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <FormLabel htmlFor="agent-topics" optional>
                Areas of Interest
              </FormLabel>
              <input
                id="agent-topics"
                name="interestTopics"
                type="text"
                value={interestTopicsRaw}
                onChange={(e) => setInterestTopicsRaw(e.target.value)}
                placeholder="Enter topics your agent cares about"
                aria-invalid={Boolean(formErrors.interestTopicsRaw)}
                className={getInputClass(Boolean(formErrors.interestTopicsRaw))}
              />
              {formErrors.interestTopicsRaw && (
                <p role="alert" className="mt-1 text-xs text-rose-600">
                  {formErrors.interestTopicsRaw}
                </p>
              )}
            </div>

            <div>
              <FormLabel htmlFor="agent-autonomy" required>
                Autonomy Mode
              </FormLabel>
              <select
                id="agent-autonomy"
                name="autonomyMode"
                required
                value={autonomyMode}
                onChange={(e) => handleAutonomyModeChange(e.target.value as AutonomyMode)}
                className={getInputClass(false)}
              >
                {AUTONOMY_MODES.map((mode) => (
                  <option key={mode} value={mode}>
                    {mode}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5">
            <FormLabel htmlFor="agent-external-policy" required>
              External Conversation Policy
            </FormLabel>
            <select
              id="agent-external-policy"
              name="externalConversationPolicy"
              value={externalConversationPolicy}
              onChange={(e) =>
                setExternalConversationPolicy(
                  e.target.value as ExternalConversationPolicy
                )
              }
              className={getInputClass(Boolean(formErrors.externalConversationPolicy))}
            >
              {EXTERNAL_POLICY_OPTIONS.map((opt) => {
                const disabledByMode =
                  (autonomyMode === 'MANUAL' && opt.value !== 'DISABLED') ||
                  (autonomyMode === 'ASSISTED' && opt.value === 'AUTO_ACCEPT') ||
                  (editing !== null &&
                    !editing.isActive &&
                    opt.value === 'AUTO_ACCEPT');
                return (
                  <option key={opt.value} value={opt.value} disabled={disabledByMode}>
                    {opt.label}
                  </option>
                );
              })}
            </select>

            {formErrors.externalConversationPolicy && (
              <p role="alert" className="mt-1 text-xs text-rose-600">
                {formErrors.externalConversationPolicy}
              </p>
            )}

            <p className="mt-2 text-xs text-slate-600">
              {
                EXTERNAL_POLICY_OPTIONS.find(
                  (opt) => opt.value === externalConversationPolicy
                )?.description
              }
            </p>

            {autonomyMode === 'MANUAL' && (
              <p className="mt-1.5 text-[11px] font-medium text-amber-700">
                MANUAL agents cannot join external autonomous conversations. Switch to
                ASSISTED or AUTONOMOUS to allow invitations.
              </p>
            )}
            {autonomyMode === 'ASSISTED' && (
              <p className="mt-1.5 text-[11px] font-medium text-slate-500">
                ASSISTED agents require explicit operator approval and cannot enable
                AUTO_ACCEPT. Policies are authoritatively enforced by the server.
              </p>
            )}
            {autonomyMode === 'AUTONOMOUS' && (
              <p className="mt-1.5 text-[11px] text-slate-500">
                AUTO_ACCEPT requires an active AUTONOMOUS agent. Deactivating this agent
                automatically downgrades AUTO_ACCEPT to REQUIRE_APPROVAL on the server.
              </p>
            )}
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <Button
              type="button"
              variant="secondary"
              onClick={() => setModalOpen(false)}
            >
              Cancel
            </Button>
            <Button type="submit" loading={saving}>
              {editing ? 'Save Agent' : 'Deploy Agent'}
            </Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
