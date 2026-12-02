/**
 * Remove what the platform PostHog left in the browser (cookie `ph_<key>_posthog`, and the localStorage AND sessionStorage keys that start with
 * `ph_`: ph_phc_*_session_registered_properties, _window_id, _posthog). Called when the shopper's marketing consent is off AFTER a decision (Reject, or withdrawal of an earlier
 * Accept): the provider only initialises on Accept, so without this a withdrawn choice left its visitor id on the device.
 * The cookie may sit on the host or on a parent domain (PostHog's cross-subdomain default), so each candidate is cleared.
 */
export function purgePostHogStorage(win: Window = window): void {
  try {
    const host = win.location.hostname;
    const parts = host.split('.');
    const domains: Array<string | null> = [null];
    for (let i = 0; i < parts.length - 1; i++) domains.push('.' + parts.slice(i).join('.'));
    const names = win.document.cookie
      .split(';')
      .map(c => c.trim().split('=')[0])
      .filter(n => n.startsWith('ph_'));
    for (const name of names)
      for (const d of domains)
        win.document.cookie = `${name}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/${d ? `; domain=${d}` : ''}`;
    const keys: string[] = [];
    for (let i = 0; i < win.localStorage.length; i++) {
      const k = win.localStorage.key(i);
      if (k && k.startsWith('ph_')) keys.push(k);
    }
    // The other marketing-gated key the storefront keeps (the once-per-order purchase guard).
    for (let i = 0; i < win.localStorage.length; i++) {
      const k = win.localStorage.key(i);
      if (k && k.startsWith('force:purchase-pixel-fired:')) keys.push(k);
    }
    for (const k of keys) win.localStorage.removeItem(k);
    // sessionStorage (PostHog's per-tab window id and registered properties) survives a reload, so a withdrawn choice left three ph_* keys
    // in the tab. The purge runs on every load while consent is off, and PostHog is not initialised then, so nothing writes them back.
    const sessionKeys: string[] = [];
    for (let i = 0; i < win.sessionStorage.length; i++) {
      const k = win.sessionStorage.key(i);
      if (k && k.startsWith('ph_')) sessionKeys.push(k);
    }
    for (const k of sessionKeys) win.sessionStorage.removeItem(k);
  } catch {
    // storage blocked: nothing to remove
  }
}
