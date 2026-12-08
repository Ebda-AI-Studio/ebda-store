/**
 * One step back in history that the router does not hear, between two entries of the SAME address (the unsaved-changes
 * guard's parked entry). The router answers every popstate by restoring that entry's page, and drops a navigation it has
 * started but not finished: the address changes only when the server has answered. A merchant who switched page right after
 * a save stayed on the old page that way.
 *
 * Browsers call `popstate` listeners on `window` in the order they were added (Chrome ignores `capture` here), so ours has to
 * be there BEFORE the router's: `instrumentation-client.ts`, which runs before hydration, installs it. The waiting step is
 * kept on `window`, so it does not matter whether both callers share one copy of this module. No imports: loaded on every page.
 */
type Write = 'pushState' | 'replaceState';
interface Step {
  /** The address the step starts from and lands on. */
  from: string;
  settled: () => void;
  expiry: ReturnType<typeof setTimeout>;
  /** The router finished a navigation after back() was called and before the step arrived. */
  committed?: { how: Write; state: unknown; href: string };
}
type StepWindow = Window & { __adminSilentBack?: Step };

/** A step the browser never delivers must not swallow the merchant's own Back later. */
const STEP_LIFE_MS = 1000;

export function installSilentHistoryBack(): void {
  const w = window as StepWindow;
  const write = {
    pushState: w.history.pushState.bind(w.history),
    replaceState: w.history.replaceState.bind(w.history),
  };
  for (const how of ['pushState', 'replaceState'] as const) {
    w.history[how] = (state, unused, url) => {
      write[how](state, unused, url);
      const step = w.__adminSilentBack;
      if (!step) return;
      const href = w.location.href;
      // a push stays a push when the router then refreshes its own new entry
      const first = step.committed?.how ?? how;
      step.committed = href === step.from ? undefined : { how: first, state, href };
    };
  }
  w.addEventListener(
    'popstate',
    e => {
      const step = w.__adminSilentBack;
      // no step of ours, or another address: the merchant's own Back or Forward, everyone hears it
      if (!step || w.location.href !== step.from) return;
      delete w.__adminSilentBack;
      clearTimeout(step.expiry);
      e.stopImmediatePropagation();
      // The browser aims the step when back() is called, so it lands on the old entry although the screen shows the new
      // page already: write the new page's entry again, so that address and screen agree.
      if (step.committed) write[step.committed.how](step.committed.state, '', step.committed.href);
      step.settled();
    },
    true
  );
}

/** `settled` runs when the step has arrived, or when it is given up. */
export function silentHistoryBack(settled: () => void): void {
  const w = window as StepWindow;
  const step: Step = {
    from: w.location.href,
    settled,
    expiry: setTimeout(() => {
      if (typeof window === 'undefined' || w.__adminSilentBack !== step) return;
      delete w.__adminSilentBack;
      settled();
    }, STEP_LIFE_MS),
  };
  w.__adminSilentBack = step;
  w.history.back();
}
