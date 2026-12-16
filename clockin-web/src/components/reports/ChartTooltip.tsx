import type { ReactNode } from 'react';

type ChartTooltipRow = {
  label: string;
  value: ReactNode;
};

type ChartTooltipProps = {
  title: ReactNode;
  rows?: ChartTooltipRow[];
  /** Optional colour swatch next to the title. */
  color?: string;
  children?: ReactNode;
};

/**
 * Shared white-card tooltip for Nivo charts — readable, no wrap of currency.
 */
export function ChartTooltip({
  title,
  rows,
  color,
  children,
}: ChartTooltipProps) {
  return (
    <div className="min-w-[11rem] max-w-[16rem] rounded-lg border border-border bg-white px-3 py-2.5 text-sm shadow-[0_4px_16px_rgba(20,20,43,0.12)]">
      <div className="flex items-center gap-2 font-medium text-navy">
        {color ? (
          <span
            className="h-2.5 w-2.5 shrink-0 rounded-sm"
            style={{ backgroundColor: color }}
          />
        ) : null}
        <span className="break-words">{title}</span>
      </div>
      {rows && rows.length > 0 ? (
        <dl className="mt-1.5 space-y-1">
          {rows.map((row) => (
            <div
              key={row.label}
              className="flex items-baseline justify-between gap-3"
            >
              <dt className="shrink-0 text-slate">{row.label}</dt>
              <dd className="whitespace-nowrap tabular-nums text-navy">
                {row.value}
              </dd>
            </div>
          ))}
        </dl>
      ) : null}
      {children}
    </div>
  );
}
