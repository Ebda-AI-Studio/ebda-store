'use client';

/** The assistant's launcher and panel for one store. Renders nothing until the server says the assistant is on for this store; Ctrl/Cmd + J toggles it. */
import { CircleHelp } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useAuth } from '@/lib/auth';
import { useT } from '@/i18n/useT';
import { getAssistantStatus, type AssistantMode } from '@/lib/assistant';
import { Button } from '@/components/ui/Button';
import { AssistantPanel } from './AssistantPanel';

/**
 * The button, in the page's top bar and nowhere else: a floating button lay on save bars, the order's "..." menu and
 * whatever scrolled under it, and a tap there opened the assistant. The bar can mount after this or be replaced, so its slot
 * is looked up after mounting and followed. No bar, no button. Icon only where the bar is narrow.
 */
function AssistantLauncher({ open, onToggle }: { open: boolean; onToggle: () => void }) {
  const t = useT('assistant');
  const [slot, setSlot] = useState<HTMLElement | null>(null);

  useLayoutEffect(() => {
    const find = () => setSlot(document.getElementById('assistant-launcher-slot'));
    find();
    const observer = new MutationObserver(find);
    observer.observe(document.body, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, []);

  if (!slot) return null;
  return createPortal(
    <Button
      type="button"
      variant="outline"
      id="assistant-launcher"
      aria-label={t('title')}
      aria-expanded={open}
      aria-controls="assistant-panel"
      aria-keyshortcuts="Control+J Meta+J"
      onClick={onToggle}
      className="shrink-0"
    >
      <CircleHelp className="h-[18px] w-[18px]" aria-hidden="true" />
      <span className="hidden xl:inline">{t('title')}</span>
    </Button>,
    slot
  );
}

export function AssistantDock({ storeId }: { storeId: string }) {
  const { user } = useAuth();
  const userId = user?.id ?? 'anonymous';
  const [enabled, setEnabled] = useState(false);
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<AssistantMode>('answer-only');

  useEffect(() => {
    let alive = true;
    setEnabled(false);
    setOpen(false);
    if (!storeId) return;
    void getAssistantStatus(storeId).then(r => {
      if (!alive) return;
      setEnabled(r.data?.enabled === true);
      setMode(r.data?.mode === 'suggest' || r.data?.mode === 'act' ? r.data.mode : 'answer-only');
    });
    return () => {
      alive = false;
    };
  }, [storeId]);

  // Whatever had focus when the panel opened (a form field, say): closing returns there, not to the top bar.
  const opener = useRef<HTMLElement | null>(null);
  const openPanel = useCallback(() => {
    const a = document.activeElement;
    opener.current = a instanceof HTMLElement && a !== document.body ? a : null;
    setOpen(true);
  }, []);
  const close = useCallback(() => {
    setOpen(false);
    const back = opener.current;
    opener.current = null;
    // The field is gone (or hidden) by now: the launcher is the way back.
    if (back?.isConnected && back.id !== 'assistant-launcher') back.focus();
    if (document.activeElement !== back || !back)
      document.getElementById('assistant-launcher')?.focus();
  }, []);

  useEffect(() => {
    if (!enabled) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'j') {
        e.preventDefault();
        // Closing goes the same way as Esc: the focused field leaves the page with the panel, so focus needs a new home.
        if (open) close();
        else openPanel();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [enabled, open, close, openPanel]);

  if (!enabled) return null;
  return (
    <>
      <AssistantLauncher open={open} onToggle={() => (open ? close() : openPanel())} />
      {open && (
        <AssistantPanel
          // another store or account starts its own chat: the history is added to what is on screen
          key={`${storeId}:${userId}`}
          storeId={storeId}
          userId={userId}
          mode={mode}
          onClose={close}
          onUnavailable={() => {
            setEnabled(false);
            setOpen(false);
          }}
        />
      )}
    </>
  );
}
