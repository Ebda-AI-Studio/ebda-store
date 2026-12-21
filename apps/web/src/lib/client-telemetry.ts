/**
 * SCALE-31 B: the error and analytics SDKs (about 242 KB compressed) are not part of the first-load script. This file is
 * the only thing the page loads up front: it keeps what goes wrong early and loads Sentry when the page is idle, or at
 * once when there is something to report.
 */
type Sentry = typeof import('./sentry-client');

const QUEUE_MAX = 20;
const queue: Array<(sentry: Sentry) => void> = [];
let sentry: Sentry | null = null;
let loading: Promise<void> | null = null;
let detach: () => void = () => {};

/** Runs `fn` once the page has loaded and the browser has a free moment (a short timer where idle callbacks are missing). */
export function afterLoadIdle(fn: () => void): void {
  const idle = () => {
    if (typeof window.requestIdleCallback === 'function') {
      window.requestIdleCallback(() => fn(), { timeout: 4000 });
    } else {
      window.setTimeout(fn, 200);
    }
  };
  if (document.readyState === 'complete') idle();
  else window.addEventListener('load', idle, { once: true });
}

function load(dsn: string): Promise<void> {
  loading ??= import('./sentry-client').then(
    sdk => {
      // Sentry installs its own global handlers in init: ours come off first, so nothing is reported twice.
      detach();
      sdk.initSentry(dsn);
      sentry = sdk;
      for (const use of queue.splice(0)) use(sdk);
    },
    () => {
      // The chunk did not arrive (offline, a deploy in between): try again with the next report.
      loading = null;
    }
  );
  return loading;
}

/** Use Sentry now, or as soon as it has loaded. Asking for it loads it. */
export function withSentry(use: (sdk: Sentry) => void): void {
  const dsn = process.env.NEXT_PUBLIC_SENTRY_DSN_WEB;
  if (!dsn) return;
  if (sentry) {
    use(sentry);
    return;
  }
  if (queue.length < QUEUE_MAX) queue.push(use);
  void load(dsn);
}

/** Called once from instrumentation-client.ts, before the app's own code runs. */
export function startSentry(): void {
  const dsn = process.env.NEXT_PUBLIC_SENTRY_DSN_WEB;
  if (!dsn || typeof window === 'undefined') return;
  const onError = (event: ErrorEvent) => {
    const error: unknown = event.error ?? new Error(event.message);
    withSentry(sdk => sdk.captureException(error));
  };
  const onRejection = (event: PromiseRejectionEvent) => {
    const reason: unknown = event.reason;
    withSentry(sdk => sdk.captureException(reason));
  };
  window.addEventListener('error', onError);
  window.addEventListener('unhandledrejection', onRejection);
  detach = () => {
    window.removeEventListener('error', onError);
    window.removeEventListener('unhandledrejection', onRejection);
  };
  afterLoadIdle(() => void load(dsn));
}

/** Route changes are traced only once Sentry is there; before that there is no trace to continue. */
export function onRouterTransitionStart(
  ...args: Parameters<Sentry['captureRouterTransitionStart']>
): void {
  sentry?.captureRouterTransitionStart(...args);
}
