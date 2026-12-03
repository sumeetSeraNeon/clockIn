'use client';

import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { ChevronDown } from '@/components/ui/ChevronDown';
import { cn } from '@/lib/cn';

export type FilterMultiSelectOption = {
  value: string;
  label: string;
};

type FilterMultiSelectProps = {
  options: FilterMultiSelectOption[];
  value: string[];
  onChange: (next: string[]) => void;
  allLabel: string;
  searchPlaceholder?: string;
  className?: string;
  disabled?: boolean;
};

function triggerLabel(
  value: string[],
  options: FilterMultiSelectOption[],
  allLabel: string,
): string {
  if (value.length === 0) return allLabel;
  if (value.length === 1) {
    return options.find((o) => o.value === value[0])?.label ?? '1 selected';
  }
  const first =
    options.find((o) => o.value === value[0])?.label ?? 'Selected';
  return `${first} +${value.length - 1}`;
}

/**
 * Compact multi-select with searchable checkbox list.
 * Empty selection means “all” (caller omits the filter).
 */
export function FilterMultiSelect({
  options,
  value,
  onChange,
  allLabel,
  searchPlaceholder = 'Search…',
  className,
  disabled = false,
}: FilterMultiSelectProps) {
  const listId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');

  const selected = useMemo(() => new Set(value), [value]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return options;
    return options.filter((o) => o.label.toLowerCase().includes(q));
  }, [options, query]);

  useEffect(() => {
    if (!open) return;
    function onDocMouseDown(event: MouseEvent) {
      if (!rootRef.current?.contains(event.target as Node)) {
        setOpen(false);
        setQuery('');
      }
    }
    function onKey(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        setOpen(false);
        setQuery('');
      }
    }
    document.addEventListener('mousedown', onDocMouseDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDocMouseDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  function toggle(id: string) {
    if (selected.has(id)) {
      onChange(value.filter((v) => v !== id));
    } else {
      onChange([...value, id]);
    }
  }

  function clearAll() {
    onChange([]);
  }

  return (
    <div ref={rootRef} className={cn('relative w-full', className)}>
      <button
        type="button"
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={listId}
        onClick={() => {
          if (disabled) return;
          setOpen((prev) => !prev);
          if (open) setQuery('');
        }}
        className={cn(
          'flex w-full items-center justify-between gap-2 rounded-md border bg-card px-3.5 py-2.5 text-left text-sm text-ink',
          'outline-none focus:outline-none focus-visible:outline-none',
          disabled
            ? 'cursor-not-allowed opacity-60'
            : 'border-border hover:border-border',
          open ? 'border-border' : 'border-border',
        )}
      >
        <span className="min-w-0 truncate">
          {triggerLabel(value, options, allLabel)}
        </span>
        <ChevronDown
          className={cn('transition-transform', open ? 'rotate-180' : null)}
        />
      </button>

      {open ? (
        <div
          id={listId}
          role="listbox"
          aria-multiselectable="true"
          className="absolute left-0 right-0 z-40 mt-1 max-h-64 overflow-hidden rounded-md border border-border bg-card shadow-[0_8px_24px_rgba(20,20,43,0.12)]"
        >
          <div className="border-b border-border/70 p-2">
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={searchPlaceholder}
              className="w-full rounded-md border border-border bg-card px-2.5 py-1.5 text-sm text-ink outline-none placeholder:text-slate/55"
              autoFocus
            />
          </div>
          <div className="max-h-44 overflow-y-auto py-1">
            {filtered.length === 0 ? (
              <p className="px-3 py-2 text-sm text-slate">No matches</p>
            ) : (
              filtered.map((option) => {
                const checked = selected.has(option.value);
                return (
                  <label
                    key={option.value}
                    className={cn(
                      'flex cursor-pointer items-center gap-2 px-3 py-1.5 text-sm hover:bg-navy/[0.04]',
                      checked ? 'text-ink' : 'text-slate',
                    )}
                  >
                    <input
                      type="checkbox"
                      className="h-3.5 w-3.5 rounded border-border"
                      checked={checked}
                      onChange={() => toggle(option.value)}
                    />
                    <span className="min-w-0 truncate">{option.label}</span>
                  </label>
                );
              })
            )}
          </div>
          <div className="flex items-center justify-between border-t border-border/70 px-2 py-1.5">
            <button
              type="button"
              className="rounded px-2 py-1 text-xs font-medium text-slate hover:bg-navy/[0.04] hover:text-ink"
              onClick={clearAll}
            >
              Clear
            </button>
            <span className="px-2 text-xs text-slate">
              {value.length === 0 ? 'All' : `${value.length} selected`}
            </span>
          </div>
        </div>
      ) : null}
    </div>
  );
}
