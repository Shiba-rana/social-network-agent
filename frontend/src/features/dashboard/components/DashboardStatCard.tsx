import { memo, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight } from 'lucide-react';
import { Card } from '@/components/ui/Card';

interface DashboardStatCardProps {
  label: string;
  value: number;
  icon: ReactNode;
  subtext?: string;
  linkTo?: string;
  linkLabel?: string;
}

export const DashboardStatCard = memo(function DashboardStatCard({
  label,
  value,
  icon,
  subtext,
  linkTo,
  linkLabel,
}: DashboardStatCardProps) {
  return (
    <Card className="p-5">
      <div className="flex items-center justify-between">
        <span className="text-xs font-medium text-slate-500">{label}</span>
        <span aria-hidden="true">{icon}</span>
      </div>
      <p
        aria-label={`${label}: ${value}`}
        className="mt-2 text-2xl font-semibold tabular-nums text-slate-900"
      >
        {value.toLocaleString()}
      </p>
      {linkTo && linkLabel ? (
        <Link
          to={linkTo}
          className="mt-2 inline-flex items-center gap-1 text-xs font-medium text-indigo-600 hover:text-indigo-700"
        >
          {linkLabel} <ArrowRight className="h-3 w-3" aria-hidden="true" />
        </Link>
      ) : subtext ? (
        <p className="mt-2 text-xs text-slate-500 tabular-nums">{subtext}</p>
      ) : null}
    </Card>
  );
});
