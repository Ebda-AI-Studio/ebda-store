'use client';

/**
 * The "more" menu of a section row in the tree (B5.1): move up / move down / duplicate, a divider,
 * then delete. Delete asks once, inline: the item turns into "Sure? Delete" + "Cancel" for 4 s, not a
 * modal; the undo toast comes from the editor (`removeSection` goes through the existing undo stack).
 * Same shell as `RowActions`: a portal with fixed coordinates (the tree pane scrolls and clips),
 * Arrow keys move, Escape closes and returns focus to the trigger. First/last move items are
 * `aria-disabled` at 50%.
 */
import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { ArrowDown, ArrowUp, Copy, MoreVertical, Trash2, X, type LucideIcon } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { placeRowMenu } from '@/components/RowActions';
import { cn } from '@ebda/ui/cn';
import { useT } from '@/i18n/useT';

const CONFIRM_MS = 4000;
const ICON = 'h-4 w-4';

interface Props {
  name: string;
  canMoveUp: boolean;
  canMoveDown: boolean;
  /** Only sections the document allows more than one of (the reducer still enforces the cap). */
  canDuplicate: boolean;
  onMoveUp: () => void;
  onMoveDown: () => void;
  onDuplicate: () => void;
  onDelete: () => void;
}

export function SectionRowMenu({
  name,
  canMoveUp,
  canMoveDown,
  canDuplicate,
  onMoveUp,
  onMoveDown,
  onDuplicate,
  onDelete,
}: Props) {
  const t = useT('builder.tree');
  const [open, setOpen] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [shown, setShown] = useState(false);
  const [pos, setPos] = useState<CSSProperties | null>(null);
  const rootRef = useRef<HTMLSpanElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const menuId = useId();

  const close = (returnFocus = true) => {
    setOpen(false);
    setConfirming(false);
    if (returnFocus) triggerRef.current?.focus();
  };

  useEffect(() => {
    if (!open) {
      setShown(false);
      return;
    }
    const raf = requestAnimationFrame(() => setShown(true));
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (rootRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      close(false);
    };
    const away = () => close(false);
    document.addEventListener('mousedown', onDown);
    window.addEventListener('resize', away);
    window.addEventListener('scroll', away, true);
    return () => {
      cancelAnimationFrame(raf);
      document.removeEventListener('mousedown', onDown);
      window.removeEventListener('resize', away);
      window.removeEventListener('scroll', away, true);
    };
  }, [open]);

  // The confirmation lasts 4 s, then the item goes back to "Delete".
  useEffect(() => {
    if (!confirming) return;
    const id = setTimeout(() => setConfirming(false), CONFIRM_MS);
    return () => clearTimeout(id);
  }, [confirming]);

  useLayoutEffect(() => {
    if (!open || !triggerRef.current) return;
    const rtl = getComputedStyle(triggerRef.current).direction === 'rtl';
    setPos(
      placeRowMenu({
        trigger: triggerRef.current.getBoundingClientRect(),
        menuWidth: menuRef.current?.offsetWidth ?? 0,
        menuHeight: menuRef.current?.offsetHeight ?? 0,
        viewport: { width: window.innerWidth, height: window.innerHeight },
        rtl,
      })
    );
  }, [open, confirming]);

  useEffect(() => {
    if (open)
      menuRef.current
        ?.querySelector<HTMLElement>('[role="menuitem"]:not([aria-disabled="true"])')
        ?.focus();
  }, [open, pos]);

  const onMenuKey = (e: React.KeyboardEvent) => {
    // The menu is a portal but React bubbles through it: Alt+Arrow here must not move the row.
    e.stopPropagation();
    const items = Array.from(
      menuRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? []
    );
    const at = items.indexOf(document.activeElement as HTMLElement);
    if (e.key === 'Escape') {
      e.preventDefault();
      close();
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      items[(at + 1) % items.length]?.focus();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      items[(at - 1 + items.length) % items.length]?.focus();
    } else if (e.key === 'Tab') {
      close(false);
    }
  };

  const item = (
    Icon: LucideIcon,
    label: string,
    onSelect: () => void,
    opts: { disabled?: boolean; destructive?: boolean; testId?: string } = {}
  ) => (
    <button
      type="button"
      role="menuitem"
      aria-disabled={opts.disabled ? 'true' : undefined}
      data-testid={opts.testId}
      onClick={() => {
        if (!opts.disabled) onSelect();
      }}
      className={cn(
        'flex min-h-11 w-full items-center gap-2 px-3 text-start text-sm transition-colors duration-150 hover:bg-muted focus:bg-muted focus:outline-none',
        opts.disabled && 'pointer-events-none opacity-50',
        opts.destructive ? 'text-destructive-ink' : 'text-foreground'
      )}
    >
      <Icon className={ICON} strokeWidth={1.75} aria-hidden="true" />
      {label}
    </button>
  );

  return (
    <span
      ref={rootRef}
      className="inline-flex"
      onKeyDown={e => {
        // Only Escape from the trigger itself; every other key (Alt+Arrow included) passes through.
        if (open && e.key === 'Escape' && e.target === triggerRef.current) close();
      }}
    >
      <Button
        ref={triggerRef}
        variant="ghost"
        size="icon-sm"
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-label={t('more', { name })}
        title={t('more', { name })}
        onClick={() => (open ? close(false) : setOpen(true))}
        className="text-muted-foreground"
        data-testid="tree-more"
      >
        <MoreVertical className={ICON} strokeWidth={1.75} aria-hidden="true" />
      </Button>
      {open &&
        createPortal(
          <div
            id={menuId}
            ref={menuRef}
            role="menu"
            aria-label={t('more', { name })}
            onKeyDown={onMenuKey}
            style={{ position: 'fixed', ...(pos ?? { top: 0, left: 0, visibility: 'hidden' }) }}
            className={cn(
              'z-50 min-w-48 overflow-hidden rounded-lg border border-border bg-card py-1 shadow-md transition-opacity duration-200 motion-reduce:transition-none',
              shown ? 'opacity-100' : 'opacity-0'
            )}
          >
            {item(ArrowUp, t('menuUp'), () => (close(), onMoveUp()), {
              disabled: !canMoveUp,
              testId: 'tree-menu-up',
            })}
            {item(ArrowDown, t('menuDown'), () => (close(), onMoveDown()), {
              disabled: !canMoveDown,
              testId: 'tree-menu-down',
            })}
            {canDuplicate &&
              item(Copy, t('menuDuplicate'), () => (close(), onDuplicate()), {
                testId: 'tree-menu-duplicate',
              })}
            <div role="separator" className="my-1 h-px bg-border" />
            {confirming ? (
              <>
                {item(Trash2, t('menuDeleteConfirm'), () => (close(), onDelete()), {
                  destructive: true,
                  testId: 'tree-menu-delete-confirm',
                })}
                {item(X, t('menuDeleteCancel'), () => setConfirming(false), {
                  testId: 'tree-menu-delete-cancel',
                })}
              </>
            ) : (
              item(Trash2, t('menuDelete'), () => setConfirming(true), {
                destructive: true,
                testId: 'tree-menu-delete',
              })
            )}
          </div>,
          document.body
        )}
    </span>
  );
}
