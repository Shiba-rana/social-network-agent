import type { PaginationMeta } from '@/types/api';
import { Button } from './Button';

export function Pagination({
  meta,
  onPageChange,
}: {
  meta?: PaginationMeta;
  onPageChange: (nextPage: number) => void;
}) {
  if (!meta || meta.totalPages <= 1) return null;

  return (
    <div className="flex items-center justify-between gap-4 border-t border-slate-200 pt-4 text-xs text-slate-600">
      <span className="tabular-nums">
        Page <strong className="text-slate-900">{meta.page}</strong> of{' '}
        <strong className="text-slate-900">{meta.totalPages}</strong> ({meta.total}{' '}
        total)
      </span>
      <div className="flex items-center gap-2">
        <Button
          variant="secondary"
          size="sm"
          disabled={!meta.hasPrevPage}
          onClick={() => onPageChange(meta.page - 1)}
        >
          Previous
        </Button>
        <Button
          variant="secondary"
          size="sm"
          disabled={!meta.hasNextPage}
          onClick={() => onPageChange(meta.page + 1)}
        >
          Next
        </Button>
      </div>
    </div>
  );
}
