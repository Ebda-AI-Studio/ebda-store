'use client';

/**
 * "My recent changes": everything this person changed with the assistant in the last 24 hours, in ONE place of the panel, so Undo is still there after a
 * reload and in a new chat (the button used to live only in the chat that made the change). Each change shows what it changed (old and new value),
 * when, how long Undo still works, and the Undo button. A change that has no undo shows no button. If the item was edited by hand since, Undo answers with
 * the new situation as a card and writes nothing (the server decides; this component only shows it).
 */
import { ChevronDown, Undo2 } from 'lucide-react';
import { useEffect, useState, type ComponentProps } from 'react';
import { useLocale } from 'next-intl';
import { useT } from '@/i18n/useT';
import { Button } from '@/components/ui/Button';
import type { PreviewCardData, RecentChange, UndoData } from '@/lib/assistant';
import { CARD_FOOT, CardRows } from './CardRows';
import { ConfirmCard } from './ConfirmCard';
import { PreviewCard } from './PreviewCard';

type Result = { data?: UndoData | null; error?: { code: string } | null };
type Fresh = { card: PreviewCardData; token?: string };

const HOUR = 3_600_000;
const MIN = 60_000;

/** "2 hours ago" / "قبل ساعتين", from the server's clock so a wrong device clock cannot lie about the window. */
function ago(locale: 'ar' | 'en', at: number, now: number): string {
  const diff = Math.max(0, now - at);
  const rtf = new Intl.RelativeTimeFormat(`${locale}-u-nu-latn`, { numeric: 'auto' });
  return diff < HOUR
    ? rtf.format(-Math.max(1, Math.round(diff / MIN)), 'minute')
    : rtf.format(-Math.round(diff / HOUR), 'hour');
}

export function RecentChanges({
  items,
  now,
  grants,
  onUndo,
  onConfirm,
  onReject,
  onApply,
  onChanged,
  defaultOpen,
}: {
  items: RecentChange[];
  now: number;
  /** The one-time confirmation tokens handed out of band (in memory only). */
  grants: Record<string, string>;
  onUndo: (appliedId: string) => Promise<Result>;
  onConfirm: ComponentProps<typeof ConfirmCard>['onConfirm'];
  onReject: ComponentProps<typeof ConfirmCard>['onReject'];
  onApply: ComponentProps<typeof PreviewCard>['onApply'];
  /** Called after anything that may have changed the list (an undo, an apply from the fresh card). */
  onChanged: () => void;
  defaultOpen: boolean;
}) {
  const t = useT('assistant');
  const lang = useLocale() === 'en' ? 'en' : 'ar';
  const [open, setOpen] = useState(defaultOpen);
  // Once the chat has something to read it gets the room: the list folds to its title, one tap away. An empty chat shows it again.
  useEffect(() => {
    setOpen(defaultOpen);
  }, [defaultOpen]);
  const [busy, setBusy] = useState<string | null>(null);
  const [fresh, setFresh] = useState<Record<string, Fresh>>({});
  const [done, setDone] = useState<Record<string, 'undone' | 'failed'>>({});

  if (items.length === 0 && Object.keys(done).length === 0) return null;

  const undo = async (id: string) => {
    setBusy(id);
    const r = await onUndo(id);
    setBusy(null);
    if (r.error || !r.data) return setDone(d => ({ ...d, [id]: 'failed' }));
    if (r.data.status === 'undone') {
      return setDone(d => ({ ...d, [id]: 'undone' })); // stays on screen with its "put back" line; the next refresh drops it
    }
    // changed by hand since (or the undo needs its own confirmation): the new situation as a card, nothing was written
    const data = r.data;
    const approvalId = data.card.approvalId;
    const token = data.approvals?.find(a => a.approvalId === approvalId)?.token;
    if (approvalId && token) grants[approvalId] = token;
    setFresh(f => ({ ...f, [id]: { card: data.card, token } }));
  };

  return (
    <section
      data-testid="recent-changes"
      aria-labelledby="recent-changes-title"
      className="border-b border-border bg-card"
    >
      <h3 id="recent-changes-title" className="m-0 text-sm font-semibold">
        <Button
          type="button"
          variant="ghost"
          size="md"
          aria-expanded={open}
          aria-controls="recent-changes-list"
          onClick={() => setOpen(o => !o)}
          className="w-full justify-start gap-2 text-start"
        >
          <span className="me-auto">{t('recent.title', { count: items.length })}</span>
          <ChevronDown
            className={`h-4 w-4 transition-transform motion-reduce:transition-none ${open ? 'rotate-180' : ''}`}
            aria-hidden="true"
          />
        </Button>
      </h3>
      {open && (
        <ul
          id="recent-changes-list"
          className="m-0 grid max-h-[45vh] list-none gap-3 overflow-y-auto overscroll-contain px-4 pb-3"
        >
          {items.map(c => {
            const left = Math.max(0, Math.ceil((c.undoUntil - now) / HOUR));
            const f = fresh[c.appliedId];
            const result = done[c.appliedId];
            return (
              <li
                key={c.appliedId}
                data-testid="recent-change"
                className="grid gap-2 rounded-md border border-border bg-background p-3 text-sm"
              >
                {f ? (
                  f.card.policy === 'confirm' ? (
                    <ConfirmCard
                      card={f.card}
                      token={f.card.approvalId ? grants[f.card.approvalId] : undefined}
                      onConfirm={onConfirm}
                      onReject={onReject}
                      onUndo={onUndo}
                      onFresh={(id, tok) => {
                        grants[id] = tok;
                      }}
                    />
                  ) : (
                    <PreviewCard
                      card={f.card}
                      mode="act"
                      onApply={async id => {
                        const r = await onApply(id);
                        if (r.data?.status === 'applied') onChanged();
                        return r;
                      }}
                      onUndo={onUndo}
                      onConfirm={onConfirm}
                      onReject={onReject}
                    />
                  )
                ) : (
                  <>
                    <p className="font-medium" dir="auto">
                      {c.summary?.[lang] ?? t('recent.noSummary')}
                    </p>
                    <CardRows rows={c.rows} showPrice={false} />
                    <div className={CARD_FOOT}>
                      <p className="text-sm text-muted-foreground">
                        {ago(lang, c.appliedAt, now)}
                        {c.undoUntil > now && ` · ${t('recent.left', { hours: left })}`}
                      </p>
                      {result === 'undone' && (
                        <p role="status" className="text-sm text-muted-foreground">
                          {t('card.undone')}
                        </p>
                      )}
                      {result === 'failed' && (
                        <p role="alert" className="text-sm text-destructive-ink">
                          {t('card.undoFailed')}
                        </p>
                      )}
                      {c.undoUntil > now && result !== 'undone' && (
                        <div>
                          <Button
                            type="button"
                            size="md"
                            variant="outline"
                            disabled={busy === c.appliedId}
                            onClick={() => void undo(c.appliedId)}
                          >
                            <Undo2 className="h-4 w-4" aria-hidden="true" />
                            {t('recent.undo')}
                          </Button>
                        </div>
                      )}
                      {c.undoUntil === 0 && (
                        <p className="text-sm text-muted-foreground">{t('recent.noUndo')}</p>
                      )}
                    </div>
                  </>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
