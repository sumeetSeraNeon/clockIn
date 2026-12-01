import { type ReactNode } from 'react';
import { Button } from '@/components/ui/Button';
import { cn } from '@/lib/cn';

type PaginationProps = {
  page: number;
  totalPages: number;
  total: number;
  pageSize: number;
  onPageChange: (page: number) => void;
  className?: string;
  /**
   * bar = Showing left, Previous/Next centered, optional endSlot right.
   * default = Showing left, controls right.
   */
  layout?: 'default' | 'bar';
  /** Right-side actions when layout is bar (e.g. Cancel / Import). */
  endSlot?: ReactNode;
};

/** Simple prev/next pagination footer for list screens. */
export function Pagination({
  page,
  totalPages,
  total,
  pageSize,
  onPageChange,
  className,
  layout = 'default',
  endSlot,
}: PaginationProps) {
  const from = total === 0 ? 0 : (page - 1) * pageSize + 1;
  const to = Math.min(page * pageSize, total);
  const showing = (
    <p className="text-sm tabular-nums text-slate">
      {totalPages <= 1 && total <= pageSize
        ? `${total} ${total === 1 ? 'result' : 'results'}`
        : `Showing ${from}–${to} of ${total}`}
    </p>
  );

  const controls =
    totalPages <= 1 && total <= pageSize ? null : (
      <div className="flex items-center gap-2">
        <Button
          type="button"
          variant="secondary"
          size="sm"
          disabled={page <= 1}
          onClick={() => onPageChange(page - 1)}
        >
          Previous
        </Button>
        <span className="min-w-[3.5rem] text-center text-sm tabular-nums text-slate">
          {page} / {totalPages || 1}
        </span>
        <Button
          type="button"
          variant="secondary"
          size="sm"
          disabled={page >= totalPages}
          onClick={() => onPageChange(page + 1)}
        >
          Next
        </Button>
      </div>
    );

  if (layout === 'bar') {
    return (
      <div
        className={cn(
          'grid w-full grid-cols-[1fr_auto_1fr] items-center gap-3',
          className,
        )}
      >
        <div className="justify-self-start">{showing}</div>
        <div className="justify-self-center">{controls}</div>
        <div className="flex items-center justify-end gap-2 justify-self-end">
          {endSlot}
        </div>
      </div>
    );
  }

  if (totalPages <= 1 && total <= pageSize) {
    return <div className={cn('mt-4', className)}>{showing}</div>;
  }

  return (
    <div
      className={cn(
        'mt-4 flex flex-wrap items-center justify-between gap-3',
        className,
      )}
    >
      {showing}
      {controls}
    </div>
  );
}
