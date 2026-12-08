/**
 * One step back in history that the router does not hear, for an entry of the SAME address (the unsaved-changes guard's
 * parked entry). The router answers every popstate by restoring that entry's page, and drops a navigation it has started
 * but not finished: the address changes only when the server has answered. A merchant who switched page right after a save
 * stayed on the old page that way.
 *
 * Browsers call `popstate` listeners on `window` in the order they were added (Chrome ignores `capture` here), so ours has to
 * be there BEFORE the router's: `instrumentation-client.ts`, which runs before hydration, installs it. The waiting step is
 * kept on `window`, so it does not matter whether both callers share one copy of this module. No imports: loaded on every page.
 */
type StepWindow = Window & { __adminSilentBack?: () => void };

export function installSilentHistoryBack(): void {
  window.addEventListener(
    'popstate',
    e => {
      const w = window as StepWindow;
      const landed = w.__adminSilentBack;
      if (!landed) return; // the merchant's own Back or Forward: everyone hears it
      delete w.__adminSilentBack;
      e.stopImmediatePropagation();
      landed();
    },
    true
  );
}

/** `landed` runs when the step has arrived. */
export function silentHistoryBack(landed: () => void): void {
  (window as StepWindow).__adminSilentBack = landed;
  window.history.back();
}
