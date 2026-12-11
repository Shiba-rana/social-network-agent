import { Loader2 } from 'lucide-react';

export function PageLoader({ label = 'Loading...' }: { label?: string }) {
  return (
    <div
      role="status"
      className="flex flex-col items-center justify-center gap-2 py-16 text-sm text-slate-500"
    >
      <Loader2 className="h-6 w-6 animate-spin text-indigo-600" />
      <span>{label}</span>
    </div>
  );
}
