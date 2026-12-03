'use client';

import { useMemo } from 'react';
import {
  calendarWeeksMonSun,
  formatDisplayDate,
  parseDateParam,
} from '@/lib/date-range';
import { cn } from '@/lib/cn';

const WEEKDAY_HEADERS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] as const;

type PeriodDayCalendarProps = {
  days: string[];
  selected: string | 'range';
  onSelectDay: (day: string) => void;
};

/**
 * Compact Mon–Sun grid for Timesheet Week / Period day picking.
 */
export function PeriodDayCalendar({
  days,
  selected,
  onSelectDay,
}: PeriodDayCalendarProps) {
  const weeks = useMemo(() => calendarWeeksMonSun(days), [days]);

  if (weeks.length === 0) {
    return (
      <p className="text-sm text-slate">No days in this range.</p>
    );
  }

  return (
    <div
      className="rounded-lg border border-border bg-card p-2 shadow-sm"
      role="grid"
      aria-label="Days"
    >
      <div className="mb-1 grid grid-cols-7 gap-1" role="row">
        {WEEKDAY_HEADERS.map((label) => (
          <div
            key={label}
            role="columnheader"
            className="py-1 text-center text-[10px] font-medium uppercase tracking-wide text-slate"
          >
            {label}
          </div>
        ))}
      </div>
      <div className="space-y-1">
        {weeks.map((week, weekIndex) => (
          <div
            key={weekIndex}
            className="grid grid-cols-7 gap-1"
            role="row"
          >
            {week.map((day, dayIndex) => {
              if (!day) {
                return (
                  <div
                    key={`empty-${weekIndex}-${dayIndex}`}
                    className="min-h-10 rounded-md"
                    role="gridcell"
                    aria-hidden
                  />
                );
              }
              const date = parseDateParam(day);
              const dayNumber = date.getDate();
              const isSelected = selected === day;
              return (
                <button
                  key={day}
                  type="button"
                  role="gridcell"
                  aria-label={formatDisplayDate(day)}
                  aria-selected={isSelected}
                  onClick={() => onSelectDay(day)}
                  className={cn(
                    'min-h-10 cursor-pointer rounded-md border px-1 py-1.5 text-center text-sm font-semibold tabular-nums shadow-sm transition',
                    isSelected
                      ? 'border-coral/40 bg-coral-tint text-coral'
                      : 'border-border bg-card text-ink hover:border-coral/30 hover:bg-coral-tint/40',
                  )}
                >
                  {dayNumber}
                </button>
              );
            })}
          </div>
        ))}
      </div>
    </div>
  );
}
