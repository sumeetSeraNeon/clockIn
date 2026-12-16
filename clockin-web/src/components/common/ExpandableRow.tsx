'use client';

import type { ReactNode } from 'react';
import { IconChevronDown } from '@/components/ui/icons';
import { cn } from '@/lib/cn';

type ExpandToggleProps = {
  open: boolean;
  onToggle: () => void;
  labelOpen?: string;
  labelClosed?: string;
  className?: string;
};

/** Chevron button matching the Approvals pending expand pattern. */
export function ExpandToggle({
  open,
  onToggle,
  labelOpen = 'Hide details',
  labelClosed = 'Show details',
  className,
}: ExpandToggleProps) {
  return (
    <button
      type="button"
      onClick={onToggle}
      className={cn(
        'inline-flex h-8 w-8 items-center justify-center rounded-md transition-colors',
        open
          ? 'bg-coral-tint text-coral'
          : 'text-slate hover:bg-navy/5 hover:text-navy',
        className,
      )}
      aria-expanded={open}
      aria-label={open ? labelOpen : labelClosed}
    >
      <IconChevronDown
        className={cn(
          'h-4 w-4 transition-transform',
          open ? 'rotate-180' : 'rotate-0',
        )}
      />
    </button>
  );
}

type ExpandDetailRowProps = {
  colSpan: number;
  open: boolean;
  children: ReactNode;
  className?: string;
  /** Optional classes for the detail cell (defaults to px-4 py-3). */
  cellClassName?: string;
};

/** Full-width detail row under an expandable table row. */
export function ExpandDetailRow({
  colSpan,
  open,
  children,
  className,
  cellClassName,
}: ExpandDetailRowProps) {
  if (!open) return null;
  return (
    <tr className={cn('border-b border-navy/10 bg-paper/60', className)}>
      <td
        colSpan={colSpan}
        className={cellClassName ?? 'px-4 py-3'}
      >
        {children}
      </td>
    </tr>
  );
}
