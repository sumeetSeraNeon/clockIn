'use client';

import { useEffect, type ReactNode } from 'react';
import { cn } from '@/lib/cn';

type ModalSize = 'md' | 'lg' | 'xl' | '2xl' | 'full';

type ModalProps = {
  open: boolean;
  title: string;
  description?: string;
  onClose: () => void;
  children?: ReactNode;
  footer?: ReactNode;
  /** Right side of the title row (e.g. Replace file). */
  headerActions?: ReactNode;
  className?: string;
  headerClassName?: string;
  /**
   * Body layout classes. When set, replaces default padding/overflow so
   * callers can own spacing (cn does not dedupe conflicting utilities).
   */
  bodyClassName?: string;
  footerClassName?: string;
  /** Compact title + description typography. */
  compactHeader?: boolean;
  /** md = short/confirm; lg = simple forms; xl = multi-field create/edit; 2xl/full = import. */
  size?: ModalSize;
};

const sizeClass: Record<ModalSize, string> = {
  md: 'w-full max-w-2xl',
  lg: 'w-full max-w-3xl',
  xl: 'w-full max-w-4xl',
  /** Wide tables / multi-column import preview. */
  '2xl': 'w-full max-w-6xl',
  /** Freshdesk ticket import — many columns. */
  full: 'w-[min(100vw-1.5rem,96rem)] max-w-[96rem]',
};

/** Quiet centered modal for create/edit forms. */
export function Modal({
  open,
  title,
  description,
  onClose,
  children,
  footer,
  headerActions,
  className,
  headerClassName,
  bodyClassName,
  footerClassName,
  compactHeader = false,
  size = 'md',
}: ModalProps) {
  useEffect(() => {
    if (!open) return;
    function onKey(event: KeyboardEvent) {
      if (event.key === 'Escape') onClose();
    }
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    document.addEventListener('keydown', onKey);
    return () => {
      document.body.style.overflow = prevOverflow;
      document.removeEventListener('keydown', onKey);
    };
  }, [open, onClose]);

  if (!open) return null;

  const descriptionId = description ? 'modal-description' : undefined;

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center sm:items-center">
      <button
        type="button"
        className="absolute inset-0 bg-ink/30"
        aria-label="Close dialog"
        onClick={onClose}
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="modal-title"
        aria-describedby={descriptionId}
        className={cn(
          'relative z-10 flex max-h-[90vh] flex-col overflow-hidden rounded-t-2xl bg-card shadow-[0_16px_48px_rgba(26,26,26,0.12)] sm:rounded-2xl',
          sizeClass[size],
          className,
        )}
      >
        <div
          className={cn(
            'shrink-0 border-b border-border/70',
            compactHeader ? 'px-3 py-2' : 'px-6 py-5',
            headerClassName,
          )}
        >
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0 flex-1">
              <h2
                id="modal-title"
                className={cn(
                  'font-semibold tracking-tight text-ink',
                  compactHeader ? 'text-sm' : 'text-lg',
                )}
              >
                {title}
              </h2>
              {description ? (
                <p
                  id={descriptionId}
                  className={cn(
                    'text-slate',
                    compactHeader ? 'mt-0 text-[11px] leading-snug' : 'mt-1 text-sm',
                  )}
                >
                  {description}
                </p>
              ) : null}
            </div>
            {headerActions ? (
              <div className="flex shrink-0 flex-wrap items-center justify-end gap-2">
                {headerActions}
              </div>
            ) : null}
          </div>
        </div>
        {children ? (
          <div
            className={
              bodyClassName ??
              'min-h-0 flex-1 overflow-y-auto px-6 py-5'
            }
          >
            {children}
          </div>
        ) : null}
        {footer ? (
          <div
            className={cn(
              'flex shrink-0 items-center justify-end gap-2 border-t border-border/70 px-6 py-4',
              footerClassName,
            )}
          >
            {footer}
          </div>
        ) : null}
      </div>
    </div>
  );
}
