'use client';

/** The assistant's launcher and panel for one store. Renders nothing until the server says the assistant is on for this store; Ctrl/Cmd + J toggles it. */
import { CircleHelp } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { useAuth } from '@/lib/auth';
import { useT } from '@/i18n/useT';
import { getAssistantStatus, type AssistantMode } from '@/lib/assistant';
import { Button } from '@/components/ui/Button';
import { AssistantPanel } from './AssistantPanel';

export function AssistantDock({ storeId }: { storeId: string }) {
  const t = useT('assistant');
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

  useEffect(() => {
    if (!enabled) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'j') {
        e.preventDefault();
        setOpen(o => !o);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [enabled]);

  const close = useCallback(() => {
    setOpen(false);
    document.getElementById('assistant-launcher')?.focus();
  }, []);

  if (!enabled) return null;
  // In the page's top bar, never floating over the page: a floating button lay on save bars, the order's "..." menu and
  // whatever scrolled under it, and a tap there opened the assistant. Icon only where the bar is narrow.
  const launcher = (
    <Button
      type="button"
      variant="outline"
      id="assistant-launcher"
      aria-label={t('title')}
      aria-expanded={open}
      aria-controls="assistant-panel"
      aria-keyshortcuts="Control+J Meta+J"
      onClick={() => setOpen(o => !o)}
      className="shrink-0"
    >
      <CircleHelp className="h-[18px] w-[18px]" aria-hidden="true" />
      <span className="hidden xl:inline">{t('title')}</span>
    </Button>
  );
  const slot = document.getElementById('assistant-launcher-slot');
  return (
    <>
      {slot ? createPortal(launcher, slot) : launcher}
      {open && (
        <AssistantPanel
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
