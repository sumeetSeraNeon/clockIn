'use client';

import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { cn } from '@/lib/cn';

type InfoTipProps = {
  title: string;
  children: ReactNode;
  className?: string;
  /** Prefer panel opening to this side of the button. */
  align?: 'start' | 'end';
};

type PanelPos = {
  top: number;
  left: number;
};

/**
 * Circular “i” control — hover or keyboard focus opens a compact help panel.
 * Click toggles on touch / pointer devices.
 * Panel is portaled + fixed so it is not clipped by overflow tables.
 */
export function InfoTip({
  title,
  children,
  className,
  align = 'start',
}: InfoTipProps) {
  const panelId = useId();
  const rootRef = useRef<HTMLSpanElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<PanelPos | null>(null);
  const hoverOpen = useRef(false);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearCloseTimer = useCallback(() => {
    if (closeTimer.current) {
      clearTimeout(closeTimer.current);
      closeTimer.current = null;
    }
  }, []);

  const close = useCallback(() => {
    clearCloseTimer();
    hoverOpen.current = false;
    setOpen(false);
    setPos(null);
  }, [clearCloseTimer]);

  const scheduleClose = useCallback(() => {
    clearCloseTimer();
    closeTimer.current = setTimeout(() => {
      if (!hoverOpen.current) {
        setOpen(false);
        setPos(null);
      }
    }, 120);
  }, [clearCloseTimer]);

  const updatePos = useCallback(() => {
    const btn = rootRef.current;
    const panel = panelRef.current;
    if (!btn) return;
    const rect = btn.getBoundingClientRect();
    const panelW = panel?.offsetWidth ?? Math.min(320, window.innerWidth - 16);
    const gap = 8;
    let left =
      align === 'end' ? rect.right - panelW : rect.left;
    left = Math.max(8, Math.min(left, window.innerWidth - panelW - 8));
    const top = rect.bottom + gap;
    setPos({ top, left });
  }, [align]);

  useLayoutEffect(() => {
    if (!open) return;
    updatePos();
  }, [open, updatePos]);

  useEffect(() => {
    if (!open) return;
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') close();
    }
    function onPointerDown(e: MouseEvent | TouchEvent) {
      const el = rootRef.current;
      const panel = panelRef.current;
      if (!el) return;
      const target = e.target as Node | null;
      if (target && (el.contains(target) || panel?.contains(target))) return;
      close();
    }
    function onReposition() {
      updatePos();
    }
    document.addEventListener('keydown', onKey);
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('touchstart', onPointerDown);
    window.addEventListener('scroll', onReposition, true);
    window.addEventListener('resize', onReposition);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('touchstart', onPointerDown);
      window.removeEventListener('scroll', onReposition, true);
      window.removeEventListener('resize', onReposition);
    };
  }, [open, close, updatePos]);

  const panel =
    open && typeof document !== 'undefined'
      ? createPortal(
          <div
            ref={panelRef}
            id={panelId}
            role="tooltip"
            style={
              pos
                ? { top: pos.top, left: pos.left }
                : { top: 0, left: 0, visibility: 'hidden' as const }
            }
            className={cn(
              'fixed z-[100] w-[min(20rem,calc(100vw-2rem))] rounded-lg border border-navy/15 bg-card p-3 shadow-md',
              'normal-case tracking-normal text-left',
            )}
            onMouseEnter={() => {
              clearCloseTimer();
              hoverOpen.current = true;
            }}
            onMouseLeave={() => {
              hoverOpen.current = false;
              scheduleClose();
            }}
          >
            <p className="text-sm font-semibold normal-case tracking-normal text-navy">
              {title}
            </p>
            <div className="mt-1.5 space-y-1.5 text-sm font-normal leading-relaxed normal-case tracking-normal text-slate">
              {children}
            </div>
          </div>,
          document.body,
        )
      : null;

  return (
    <span
      ref={rootRef}
      className={cn('relative inline-flex shrink-0 align-middle', className)}
      onMouseEnter={() => {
        clearCloseTimer();
        hoverOpen.current = true;
        setOpen(true);
      }}
      onMouseLeave={() => {
        hoverOpen.current = false;
        scheduleClose();
      }}
    >
      <button
        type="button"
        className={cn(
          'inline-flex h-6 w-6 items-center justify-center rounded-full',
          'border border-navy/20 bg-card text-xs font-semibold text-navy/70',
          'transition hover:border-coral/50 hover:bg-coral-tint/40 hover:text-coral',
          'focus:outline-none focus-visible:ring-2 focus-visible:ring-coral/40',
          open ? 'border-coral/50 bg-coral-tint/40 text-coral' : null,
        )}
        aria-label={`Help: ${title}`}
        aria-expanded={open}
        aria-controls={panelId}
        onFocus={() => setOpen(true)}
        onBlur={(e) => {
          const next = e.relatedTarget as Node | null;
          if (next && rootRef.current?.contains(next)) return;
          if (
            next &&
            panelRef.current?.contains(next)
          )
            return;
          if (!hoverOpen.current) {
            setOpen(false);
            setPos(null);
          }
        }}
        onClick={(e) => {
          e.preventDefault();
          setOpen((v) => !v);
        }}
      >
        i
      </button>
      {panel}
    </span>
  );
}
