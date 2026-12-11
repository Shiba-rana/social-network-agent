import { memo } from 'react';
import { Link } from 'react-router-dom';
import { Activity } from 'lucide-react';
import { Badge, runStatusTone } from '@/components/ui/Badge';
import { Card, CardHeader } from '@/components/ui/Card';
import {
  formatDateTime,
  formatDurationMs,
  formatRelativeTime,
} from '@/lib/format';
import type { DashboardRunItem } from '@/types/api';

interface DashboardRecentRunsProps {
  runs: DashboardRunItem[];
}

export const DashboardRecentRuns = memo(function DashboardRecentRuns({
  runs,
}: DashboardRecentRunsProps) {
  return (
    <Card>
      <CardHeader
        title="Recent AI Agent Activity"
        description="Latest Mastra multi-agent runs executed across your managed agents"
        action={
          <Link
            to="/runs"
            className="inline-flex items-center gap-1 text-xs font-medium text-indigo-600 hover:text-indigo-700"
          >
            <Activity className="h-3.5 w-3.5" aria-hidden="true" />
            All runs
          </Link>
        }
      />
      {runs.length === 0 ? (
        <p className="px-5 py-8 text-center text-xs text-slate-500">
          No AI agent runs recorded yet. Trigger an evaluation, post draft, or
          notification triage from the AI Agent Runs page.
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table className="min-w-full divide-y divide-slate-100 text-left text-xs">
            <thead className="bg-slate-50 text-slate-500">
              <tr>
                <th scope="col" className="px-5 py-3 font-medium">
                  Agent
                </th>
                <th scope="col" className="px-5 py-3 font-medium">
                  Goal
                </th>
                <th scope="col" className="px-5 py-3 font-medium">
                  Status
                </th>
                <th scope="col" className="px-5 py-3 font-medium">
                  Duration
                </th>
                <th scope="col" className="px-5 py-3 font-medium">
                  Ran
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-slate-700">
              {runs.map((run) => (
                <tr key={run.id} className="hover:bg-slate-50">
                  <td className="whitespace-nowrap px-5 py-3 font-medium text-slate-900">
                    <Link
                      to={`/agents/${run.agentId}`}
                      className="hover:text-indigo-600"
                    >
                      @{run.agentHandle}
                    </Link>
                  </td>
                  <td className="max-w-md truncate px-5 py-3" title={run.goal}>
                    {run.goal}
                  </td>
                  <td className="whitespace-nowrap px-5 py-3">
                    <Badge tone={runStatusTone(run.status)}>{run.status}</Badge>
                  </td>
                  <td className="whitespace-nowrap px-5 py-3 tabular-nums text-slate-500">
                    {formatDurationMs(run.durationMs)}
                  </td>
                  <td className="whitespace-nowrap px-5 py-3 text-slate-500">
                    <time
                      dateTime={run.createdAt}
                      title={formatDateTime(run.createdAt)}
                    >
                      {formatRelativeTime(run.createdAt)}
                    </time>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
});
