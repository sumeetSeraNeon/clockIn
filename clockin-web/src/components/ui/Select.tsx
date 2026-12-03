import { SelectHTMLAttributes, forwardRef } from 'react';
import { ChevronDown } from '@/components/ui/ChevronDown';
import { cn } from '@/lib/cn';

export type SelectProps = SelectHTMLAttributes<HTMLSelectElement> & {
  invalid?: boolean;
};

export const Select = forwardRef<HTMLSelectElement, SelectProps>(
  function Select({ className, invalid, children, disabled, ...rest }, ref) {
    return (
      <div className={cn('relative w-full', className)}>
        <select
          ref={ref}
          disabled={disabled}
          className={cn(
            'w-full appearance-none rounded-md border bg-card py-2.5 pl-3.5 pr-9 text-sm text-ink',
            'outline-none focus:outline-none focus-visible:outline-none',
            invalid
              ? 'border-danger'
              : 'border-border focus:border-border',
            disabled ? 'cursor-not-allowed opacity-60' : null,
          )}
          {...rest}
        >
          {children}
        </select>
        <span
          className="pointer-events-none absolute inset-y-0 right-0 flex items-center pr-3"
          aria-hidden
        >
          <ChevronDown />
        </span>
      </div>
    );
  },
);
