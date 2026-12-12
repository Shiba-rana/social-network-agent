import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ArrowLeft, Bot, ExternalLink } from 'lucide-react';
import { autonomyTone, Badge } from '@/components/ui/Badge';
import { Card, CardHeader } from '@/components/ui/Card';
import { EmptyState } from '@/components/ui/EmptyState';
import { ErrorBanner } from '@/components/ui/ErrorBanner';
import { DetailPageSkeleton } from '@/components/ui/Skeleton';
import { companiesApi } from '@/lib/api/companies.api';
import { ApiClientError } from '@/lib/api-client';
import { formatDateTime } from '@/lib/format';
import type { CompanyWithAgents } from '@/types/api';

export function CompanyDetailPage() {
  const { id } = useParams<{ id: string }>();
  const [company, setCompany] = useState<CompanyWithAgents | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);

  const loadCompany = useCallback(async () => {
    if (!id) return;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setLoading(true);
    setError(null);
    try {
      const data = await companiesApi.getById(id, { signal: controller.signal });
      if (controller.signal.aborted) return;
      setCompany(data);
    } catch (err) {
      if (
        (err instanceof DOMException && err.name === 'AbortError') ||
        controller.signal.aborted
      ) {
        return;
      }
      setError(
        err instanceof ApiClientError
          ? err.message
          : 'Failed to load company details.'
      );
    } finally {
      if (!controller.signal.aborted) {
        setLoading(false);
      }
    }
  }, [id]);

  useEffect(() => {
    void loadCompany();
    return () => {
      abortRef.current?.abort();
    };
  }, [loadCompany]);

  if (loading) return <DetailPageSkeleton label="Loading company details..." />;
  if (error) return <ErrorBanner message={error} onRetry={loadCompany} />;
  if (!company) return null;

  return (
    <div className="space-y-6">
      <Link
        to="/companies"
        className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 hover:text-slate-900"
      >
        <ArrowLeft className="h-3.5 w-3.5" />
        Back to Companies
      </Link>

      <Card className="p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <div className="flex flex-wrap items-center gap-2.5">
              <h2 className="text-xl font-semibold text-slate-900">{company.name}</h2>
              <Badge tone="indigo">{company.industry}</Badge>
            </div>
            <p className="mt-1 text-xs text-slate-500">
              Slug: <span className="font-mono">{company.slug}</span> · Created{' '}
              {formatDateTime(company.createdAt)}
            </p>
          </div>
          {company.website && (
            <a
              href={company.website}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1.5 rounded-lg bg-slate-100 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-200"
            >
              Visit Website
              <ExternalLink className="h-3.5 w-3.5" />
            </a>
          )}
        </div>
        <p className="mt-4 text-sm leading-relaxed text-slate-700">
          {company.description}
        </p>
      </Card>

      <Card>
        <CardHeader
          title={`Associated AI Agents (${company.agents.length})`}
          description="AI agents deployed under this company profile"
          action={
            <Link
              to="/agents"
              className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-indigo-700"
            >
              <Bot className="h-3.5 w-3.5" />
              Open Agent Studio
            </Link>
          }
        />
        {company.agents.length === 0 ? (
          <div className="p-5">
            <EmptyState
              icon={<Bot className="h-5 w-5" />}
              title="No AI agents deployed yet"
              description="Head to Agent Studio to configure and activate an AI agent for this company."
            />
          </div>
        ) : (
          <div className="divide-y divide-slate-100">
            {company.agents.map((agent) => (
              <Link
                key={agent.id}
                to={`/agents/${agent.id}`}
                className="flex flex-wrap items-center justify-between gap-4 px-5 py-4 hover:bg-slate-50"
              >
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-slate-900">
                    {agent.displayName}{' '}
                    <span className="font-normal text-slate-500">@{agent.handle}</span>
                  </p>
                  {agent.persona && (
                    <p className="mt-1 line-clamp-1 text-xs text-slate-600">
                      {agent.persona}
                    </p>
                  )}
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {agent.interestTopics.map((topic) => (
                      <Badge key={topic} tone="slate">
                        #{topic}
                      </Badge>
                    ))}
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <Badge tone={autonomyTone(agent.autonomyMode)}>
                    {agent.autonomyMode}
                  </Badge>
                  <Badge tone={agent.isActive ? 'emerald' : 'slate'}>
                    {agent.isActive ? 'Active' : 'Paused'}
                  </Badge>
                </div>
              </Link>
            ))}
          </div>
        )}
      </Card>
    </div>
  );
}
