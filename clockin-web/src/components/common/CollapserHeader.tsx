'use client';

import type { ComponentType, ReactNode } from 'react';
import {
  IconChevronDown,
  IconClients,
  IconProjects,
  IconTasks,
} from '@/components/ui/icons';
import { cn } from '@/lib/cn';

export type CollapserLevel = 'client' | 'project' | 'task';

type IconComp = ComponentType<{ className?: string }>;

type LevelStyle = {
  Icon: IconComp;
  button: string;
  tile: string;
  title: string;
  hours: string;
};

const LEVEL_STYLES: Record<CollapserLevel, LevelStyle> = {
  client: {
    Icon: IconClients,
    button:
      'border-l-4 border-navy bg-navy/[0.07] px-4 py-3.5 hover:bg-navy/[0.1] sm:px-5',
    tile: 'bg-navy/10 text-navy',
    title: 'text-lg font-semibold tracking-tight text-navy',
    hours: 'text-sm font-semibold text-navy',
  },
  project: {
    Icon: IconProjects,
    button:
      'border-l-4 border-slate/40 bg-paper/80 px-4 py-3 pl-5 hover:bg-paper sm:px-5 sm:pl-7',
    tile: 'bg-card text-slate ring-1 ring-border/60',
    title: 'text-base font-medium tracking-tight text-ink',
    hours: 'text-sm font-medium text-ink',
  },
  task: {
    Icon: IconTasks,
    button:
      'border-l-4 border-coral/50 bg-card/40 px-4 py-3 pl-5 hover:bg-coral-tint/30 sm:px-5 sm:pl-8',
    tile: 'bg-coral-tint text-coral',
    title: 'text-base font-semibold tracking-tight text-navy',
    hours: 'text-sm font-semibold text-navy',
  },
};

/** Expanded client — coral so the viewing context stands out. */
const CLIENT_OPEN_STYLE: LevelStyle = {
  Icon: IconClients,
  button:
    'border-l-4 border-coral bg-coral/[0.12] px-4 py-3.5 hover:bg-coral/[0.16] sm:px-5',
  tile: 'bg-coral/15 text-coral',
  title: 'text-lg font-semibold tracking-tight text-coral',
  hours: 'text-sm font-semibold text-coral',
};

/** Expanded project — lighter coral so it sits under the open client. */
const PROJECT_OPEN_STYLE: LevelStyle = {
  Icon: IconProjects,
  button:
    'border-l-4 border-coral/70 bg-coral/[0.08] px-4 py-3 pl-5 hover:bg-coral/[0.12] sm:px-5 sm:pl-7',
  tile: 'bg-coral/10 text-coral',
  title: 'text-base font-semibold tracking-tight text-coral',
  hours: 'text-sm font-semibold text-coral',
};

type CollapserHeaderProps = {
  level: CollapserLevel;
  open: boolean;
  title: string;
  hoursLabel: string;
  hoursSubLabel?: string;
  /** e.g. approved/total on project rows */
  metaLabel?: string;
  metaTitle?: string;
  onToggle: () => void;
  /** Optional actions (e.g. Submit) before hours + chevron — not nested in the toggle. */
  actions?: ReactNode;
};

/** Shared Client / Project / Task expand chrome (Timesheet + Approvals). */
export function CollapserHeader({
  level,
  open,
  title,
  hoursLabel,
  hoursSubLabel,
  metaLabel,
  metaTitle,
  onToggle,
  actions,
}: CollapserHeaderProps) {
  const style =
    level === 'client' && open
      ? CLIENT_OPEN_STYLE
      : level === 'project' && open
        ? PROJECT_OPEN_STYLE
        : LEVEL_STYLES[level];
  const Icon = style.Icon;

  return (
    <div
      className={cn(
        'flex w-full items-center gap-2 sm:gap-3 transition',
        style.button,
      )}
    >
      <button
        type="button"
        onClick={onToggle}
        className="flex min-w-0 flex-1 items-center gap-3 text-left"
        aria-expanded={open}
      >
        <span
          className={cn(
            'flex h-9 w-9 shrink-0 items-center justify-center rounded-lg',
            style.tile,
          )}
          aria-hidden
        >
          <Icon className="h-4 w-4" />
        </span>
        <div className="min-w-0">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <p className={cn('truncate', style.title)}>{title}</p>
            {metaLabel ? (
              <span
                className="shrink-0 rounded-md bg-navy/5 px-1.5 py-0.5 text-xs font-medium tabular-nums text-slate"
                title={metaTitle}
              >
                {metaLabel}
              </span>
            ) : null}
          </div>
          {hoursSubLabel ? (
            <p className="mt-0.5 truncate text-xs text-slate sm:hidden">
              {hoursSubLabel}
            </p>
          ) : null}
        </div>
      </button>

      {actions ? <div className="shrink-0">{actions}</div> : null}

      <button
        type="button"
        onClick={onToggle}
        className="flex shrink-0 items-center gap-2.5 text-left"
        aria-label={open ? `Collapse ${title}` : `Expand ${title}`}
      >
        <div className="text-right">
          <p className={cn('tabular-nums', style.hours)}>{hoursLabel}</p>
          {hoursSubLabel ? (
            <p className="hidden text-xs text-slate sm:block">{hoursSubLabel}</p>
          ) : null}
        </div>
        <span
          className="flex h-8 w-8 items-center justify-center rounded-md text-slate transition-colors hover:bg-navy/5"
          aria-hidden
        >
          <IconChevronDown
            className={cn(
              'h-4 w-4 transition-transform duration-200',
              open ? 'rotate-180' : 'rotate-0',
            )}
          />
        </span>
      </button>
    </div>
  );
}
