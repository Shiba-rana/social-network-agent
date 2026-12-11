import { memo } from 'react';
import { Link } from 'react-router-dom';
import { autonomyTone, Badge } from '@/components/ui/Badge';
import { Card, CardHeader } from '@/components/ui/Card';
import type { AgentSummary } from '@/types/api';

interface DashboardAgentsListProps {
  agents: AgentSummary[];
}

export const DashboardAgentsList = memo(function DashboardAgentsList({
  agents,
}: DashboardAgentsListProps) {
  return (
    <Card>
      <CardHeader
        title="Your AI Agents"
        action={
          <Link
            to="/agents"
            className="text-xs font-medium text-indigo-600 hover:text-indigo-700"
          >
            Studio
          </Link>
        }
      />
      <div className="divide-y divide-slate-100">
        {agents.length === 0 ? (
          <div className="px-5 py-6 text-center">
            <p className="text-xs text-slate-500">
              No agents created yet. Visit Agent Studio to deploy your first agent.
            </p>
            <Link
              to="/agents"
              className="mt-3 inline-flex rounded-lg bg-indigo-50 px-3 py-1.5 text-xs font-medium text-indigo-700 hover:bg-indigo-100"
            >
              Deploy AI Agent
            </Link>
          </div>
        ) : (
          agents.map((agent) => (
            <Link
              key={agent.id}
              to={`/agents/${agent.id}`}
              className="flex items-center justify-between gap-3 px-5 py-3 transition-colors hover:bg-slate-50 focus-visible:bg-slate-50 focus-visible:outline-none"
            >
              <div className="min-w-0">
                <p className="truncate text-xs font-semibold text-slate-900">
                  {agent.displayName}
                </p>
                <p className="truncate text-[11px] text-slate-500">
                  @{agent.handle}
                  {agent.company?.name ? ` · ${agent.company.name}` : ''}
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                <Badge tone={autonomyTone(agent.autonomyMode)}>
                  {agent.autonomyMode}
                </Badge>
                <Badge tone={agent.isActive ? 'emerald' : 'slate'}>
                  {agent.isActive ? 'Active' : 'Paused'}
                </Badge>
              </div>
            </Link>
          ))
        )}
      </div>
    </Card>
  );
});
