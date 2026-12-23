'use client';

import { Fragment, ReactNode, useEffect, useRef, useId, useCallback } from 'react';
import { cn } from '../utils/cn';

interface ModalProps {
  isOpen: boolean;
  onClose: () => void;
  children: ReactNode;
  title?: string;
  className?: string;
  size?: 'sm' | 'md' | 'lg' | 'xl';
  /** Accessible name of the close button (defaults to Arabic on an Arabic page, else English). */
  closeLabel?: string;
  /** Stacking layer (default `base`). Use `top` for a confirmation dialog that opens over another modal. */
  layer?: keyof typeof MODAL_LAYER;
}

/**
 * Stacking layers from the foundation scale (--ebda-layer-modal 50, --ebda-layer-modal-top 58, tokens.css). `top` is for a dialog that can
 * open FROM INSIDE another modal (confirm / unsaved changes): it must sit above every `base` modal whatever the DOM order. The fallback
 * numbers keep an app that does not load tokens.css from dropping to z-index auto.
 */
const MODAL_LAYER = {
  base: 'z-[var(--ebda-layer-modal,50)]',
  top: 'z-[var(--ebda-layer-modal-top,58)]',
} as const;

const sizeClasses = {
  sm: 'max-w-md',
  md: 'max-w-lg',
  lg: 'max-w-2xl',
  xl: 'max-w-4xl',
};

const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function Modal({
  isOpen,
  onClose,
  children,
  title,
  className,
  size = 'md',
  closeLabel,
  layer = 'base',
}: ModalProps) {
  // Read only where it is drawn, which is while the dialog is open, so the server never renders it.
  const closeName =
    closeLabel ??
    (typeof document !== 'undefined' && document.documentElement.lang.startsWith('ar')
      ? 'إغلاق'
      : 'Close dialog');
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);

  // Escape key handler
  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  // Focus trap
  const handleKeyDown = useCallback((e: React.KeyboardEvent) => {
    if (e.key !== 'Tab' || !dialogRef.current) return;

    const focusable = dialogRef.current.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR);
    if (focusable.length === 0) return;

    const first = focusable[0];
    const last = focusable[focusable.length - 1];

    if (e.shiftKey) {
      if (document.activeElement === first) {
        e.preventDefault();
        last.focus();
      }
    } else {
      if (document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    }
  }, []);

  // Auto-focus first focusable element on open
  useEffect(() => {
    if (!isOpen || !dialogRef.current) return;
    const focusable = dialogRef.current.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR);
    if (focusable.length > 0) {
      focusable[0].focus();
    }
  }, [isOpen]);

  if (!isOpen) return null;

  return (
    <Fragment>
      {/* Backdrop */}
      <div
        className={cn('fixed inset-0 bg-black/50 backdrop-blur-sm', MODAL_LAYER[layer])}
        onClick={onClose}
      />
      {/* Modal */}
      <div className={cn('fixed inset-0 flex items-center justify-center p-4', MODAL_LAYER[layer])}>
        <div
          ref={dialogRef}
          role="dialog"
          aria-modal="true"
          aria-labelledby={title ? titleId : undefined}
          className={cn(
            // Never taller than the viewport: header + footer stay put, the body scrolls.
            'relative flex max-h-[calc(100dvh-2rem)] w-full flex-col rounded-lg bg-background shadow-xl',
            sizeClasses[size],
            className
          )}
          onClick={e => e.stopPropagation()}
          onKeyDown={handleKeyDown}
        >
          {title && (
            <div className="flex shrink-0 items-center justify-between gap-3 border-b px-6 py-4">
              <h2 id={titleId} className="text-lg font-semibold text-foreground">
                {title}
              </h2>
              <button
                onClick={onClose}
                aria-label={closeName}
                className="-m-2 inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2"
              >
                <svg
                  className="h-5 w-5"
                  fill="none"
                  viewBox="0 0 24 24"
                  stroke="currentColor"
                  aria-hidden="true"
                >
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth={2}
                    d="M6 18L18 6M6 6l12 12"
                  />
                </svg>
              </button>
            </div>
          )}
          <div className="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain px-6 py-4">
            {children}
          </div>
        </div>
      </div>
    </Fragment>
  );
}

export function ModalHeader({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn('border-b px-6 py-4', className)}>{children}</div>;
}

export function ModalBody({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn('px-6 py-4', className)}>{children}</div>;
}

export function ModalFooter({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div
      className={cn(
        'sticky bottom-0 z-10 -mx-6 -mb-4 mt-4 flex justify-end gap-3 border-t bg-background px-6 py-4',
        className
      )}
    >
      {children}
    </div>
  );
}
