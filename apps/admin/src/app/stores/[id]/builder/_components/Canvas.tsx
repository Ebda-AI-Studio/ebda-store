'use client';

/**
 * Center pane: the REAL storefront in an iframe, rendering the unsaved
 * document (BUILDER-PREVIEW-1: desktop 1280 / tablet 820 / mobile 390, scaled
 * to fit the pane). Talks `ebda-builder:v1`: a message is accepted only from
 * the storefront origin we framed AND from that iframe's window, and only
 * when it parses; we post only to that origin.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { RotateCw } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { createFrameCoalescer, type FrameCoalescer } from '../_lib/frame-coalescer';
import {
  BUILDER_PROTOCOL,
  VIEWPORT_RANGES,
  acceptMessage,
  childToParentSchema,
  originOf,
  type ChildToParent,
  type PageDefinition,
  type ParentToChild,
  type Viewport,
} from '@ebda/shared';
import { useT } from '@/i18n/useT';

/** No `ready` from the storefront within this long = the preview did not load (B5.3). */
/**
 * Room the frame leaves in the pane: top bar 3.5rem + a 2.5rem strip for the pane-open buttons + a 3rem strip
 * for the zoom readout + 0.5rem spare, so neither control overlaps the frame and the pane does not scroll.
 */
const FRAME_CHROME = '9.5rem';
/** The viewport minus the chrome around the frame, as a CSS length. A join, not a template: the sign guard reads a dash before an interpolation as a hand-built sign. */
const FRAME_AVAILABLE = ['100vh', FRAME_CHROME].join(' - ');
const PREVIEW_TIMEOUT_MS = 20_000;

type Zoom = 'fit' | '100';

interface Props {
  storefrontUrl: string;
  /** The storefront path this page renders on (`/` home, `/cart`, `/products`, `/products/<slug>`). */
  path?: string;
  token: string;
  doc: PageDefinition;
  viewport: Viewport;
  selectedId: string | null;
  selectedBlockId?: string | null;
  /** Bumps when saved data changed (new carousel, product source): reload the canvas. */
  reloadKey: number;
  /** Move keyboard focus onto this target on the canvas; a new `n` is a new request. */
  focusRequest?: { sectionId: string; blockId?: string; n: number } | null;
  onMessage: (msg: ChildToParent) => void;
}

export function Canvas({
  storefrontUrl,
  path = '/',
  token,
  doc,
  viewport,
  selectedId,
  selectedBlockId,
  reloadKey,
  focusRequest,
  onMessage,
}: Props) {
  const t = useT('builder.canvas');
  const frame = useRef<HTMLIFrameElement>(null);
  const wrap = useRef<HTMLDivElement>(null);
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);
  /** A retry remounts the iframe without changing the URL the storefront sees. */
  const [attempt, setAttempt] = useState(0);
  const [zoom, setZoom] = useState<Zoom>('fit');
  const [fitScale, setFitScale] = useState(1);
  const scale = zoom === 'fit' ? fitScale : 1;
  const origin = originOf(storefrontUrl);
  const width = VIEWPORT_RANGES[viewport].previewPx;
  const src = `${storefrontUrl.replace(/\/$/, '')}${path}?_preview=${reloadKey}&_builder=${encodeURIComponent(token)}${attempt ? `&_retry=${attempt}` : ''}`;

  const post = useCallback(
    (msg: Omit<ParentToChild, 'protocol'>) => {
      const win = frame.current?.contentWindow;
      if (win && origin) win.postMessage({ protocol: BUILDER_PROTOCOL, ...msg }, origin);
    },
    [origin]
  );

  useEffect(() => {
    const handler = (event: MessageEvent) => {
      const msg = acceptMessage(
        event,
        origin,
        frame.current?.contentWindow ?? null,
        childToParentSchema
      );
      if (!msg) return;
      if (msg.type === 'ready') {
        setReady(true);
        setFailed(false);
      }
      onMessage(msg);
    };
    window.addEventListener('message', handler);
    return () => window.removeEventListener('message', handler);
  }, [origin, onMessage]);

  // Every document change re-renders the canvas without a reload. The post is a structured clone of
  // the whole document, so a burst of edits inside one frame is ONE post of the latest document.
  const renderPost = useRef<FrameCoalescer<PageDefinition> | null>(null);
  useEffect(() => {
    const c = createFrameCoalescer<PageDefinition>(definition =>
      post({ type: 'render', definition } as Omit<ParentToChild, 'protocol'>)
    );
    renderPost.current = c;
    return () => {
      c.cancel();
      renderPost.current = null;
    };
  }, [post]);
  useEffect(() => {
    if (ready) renderPost.current?.schedule(doc);
  }, [ready, doc]);

  // Keyboard path: Enter on a tree row hands focus to the section's first target on the canvas.
  const focusN = focusRequest?.n;
  useEffect(() => {
    if (!ready || !focusRequest) return;
    frame.current?.focus();
    post({
      type: 'focus',
      sectionId: focusRequest.sectionId,
      ...(focusRequest.blockId ? { blockId: focusRequest.blockId } : {}),
    } as Omit<ParentToChild, 'protocol'>);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- a new request number is the trigger
  }, [ready, focusN, post]);

  useEffect(() => {
    if (ready)
      post({
        type: 'select',
        sectionId: selectedId,
        ...(selectedBlockId ? { blockId: selectedBlockId } : {}),
      } as Omit<ParentToChild, 'protocol'>);
  }, [ready, selectedId, selectedBlockId, post]);

  useEffect(() => {
    setReady(false);
    setFailed(false);
  }, [src, attempt]);
  // The storefront answers `ready` once it has rendered; silence past the timeout is a failed load.
  useEffect(() => {
    if (ready) return;
    const id = window.setTimeout(() => setFailed(true), PREVIEW_TIMEOUT_MS);
    return () => window.clearTimeout(id);
  }, [ready, src, attempt]);

  useLayoutEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const fit = () => setFitScale(Math.min(1, (el.clientWidth - 32) / width));
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, [width]);

  const percent = Math.round(scale * 100);

  return (
    <div className="relative h-full w-full">
      <div
        ref={wrap}
        // A scrollable region must be keyboard-reachable (axe scrollable-region-focusable): the
        // phone header is two rows tall, so the preview can be taller than the pane.
        id="builder-canvas-region"
        tabIndex={0}
        role="region"
        aria-label={t('title')}
        data-zoom={zoom}
        // Fit mode never scrolls sideways (the 1280 px layout box overflows by design, only its scaled
        // picture is seen); 100% scrolls inside this area and nowhere else.
        className={`relative flex h-full w-full overflow-y-auto bg-muted/40 px-4 pb-12 pt-10 focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring ${
          zoom === 'fit' ? 'justify-center overflow-x-hidden' : 'justify-start overflow-x-auto'
        }`}
      >
        <div
          style={{ width, transform: `scale(${scale})`, transformOrigin: 'top center' }}
          className={`relative shrink-0 ${zoom === '100' ? 'mx-auto' : ''}`}
        >
          <iframe
            ref={frame}
            key={src}
            src={src}
            title={t('title')}
            data-testid="builder-canvas"
            data-viewport={viewport}
            style={{ width, height: `calc((${FRAME_AVAILABLE}) / ${scale})` }}
            className="rounded-md border border-border bg-white shadow-xl"
            sandbox="allow-scripts allow-same-origin allow-forms"
          />
          {!ready && (
            <div
              style={{ width, height: `calc((${FRAME_AVAILABLE}) / ${scale})` }}
              className="absolute inset-0 rounded-md border border-border bg-card"
            >
              {!failed && (
                <div role="status" data-testid="canvas-skeleton" className="flex h-full flex-col">
                  <span className="sr-only">{t('loading')}</span>
                  <div
                    className="h-14 shrink-0 border-b border-border bg-muted"
                    aria-hidden="true"
                  />
                  <div className="flex flex-1 flex-col gap-4 p-6" aria-hidden="true">
                    <div className="h-1/3 rounded-lg bg-muted" />
                    <div className="h-1/4 rounded-lg bg-muted" />
                    <div className="h-1/5 rounded-lg bg-muted" />
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
      {failed && !ready && (
        // Not inside the scaled frame: the message and the button stay full size at any fit.
        <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center">
          <div
            role="alert"
            data-testid="canvas-failed"
            className="pointer-events-auto flex flex-col items-center gap-3 px-6 text-center"
          >
            <p className="text-base font-medium text-foreground">{t('failed')}</p>
            <Button
              type="button"
              variant="outline"
              size="md"
              data-testid="canvas-retry"
              onClick={() => setAttempt(n => n + 1)}
            >
              <RotateCw className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
              {t('retry')}
            </Button>
          </div>
        </div>
      )}
      <div
        role="group"
        aria-label={t('zoomLabel')}
        className="absolute bottom-4 end-4 z-10 inline-flex h-11 items-center rounded-full border border-border bg-card text-xs sm:h-6 font-medium tabular-nums text-foreground"
      >
        <span data-testid="canvas-zoom" className="px-2.5">
          <bdi dir="ltr">{`${percent}%`}</bdi>
        </span>
        {(['fit', '100'] as const).map(z => (
          <button
            key={z}
            type="button"
            aria-pressed={zoom === z}
            data-testid={`zoom-${z}`}
            data-ui="canvas"
            onClick={() => setZoom(z)}
            className={`relative inline-flex h-11 min-w-11 items-center sm:h-6 justify-center rounded-full px-2.5 transition-colors sm:min-w-0 duration-150 before:absolute before:inset-x-0 before:-inset-y-2.5 before:content-[''] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:before:hidden ${
              zoom === z ? 'bg-primary/15 text-foreground' : 'text-foreground hover:bg-accent'
            }`}
          >
            {z === 'fit' ? t('zoomFit') : <bdi dir="ltr">100%</bdi>}
          </button>
        ))}
      </div>
    </div>
  );
}
