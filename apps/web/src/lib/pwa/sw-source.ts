/**
 * The two bodies `/sw.js` can answer with (PW1, PWA-OFF-KILLSWITCH-1). The real worker is the push worker that
 * used to be the static `public/sw.js`, with main's later changes folded in (the synchronous `message` no-op and the
 * bilingual push title and body); the kill-switch is what a store with the phone-app switch off serves so a
 * browser that registered the real one earlier removes it. There is no static `public/sw.js` any more: a static
 * file is served before the Worker, so the route (and the kill-switch) would never be reached. Kept as strings so
 * ONE route picks by the store's switch.
 */
export const REAL_SW = `// Service worker exists for web push notifications only. Earlier versions also
// intercepted fetches to serve a "static asset cache," which kept returning
// broken responses (undefined -> "Failed to convert value to 'Response'",
// then the synthetic 503 fallback breaking /checkout navigations). The app
// relies on live API data anyway, so there's nothing to gain from caching
// pages. We now take over existing clients, purge all old caches, and leave
// network requests to the browser.

// Every worker event listener is registered synchronously here, on the first evaluation of the script (browsers warn
// about, and may drop, handlers added later from async code). 'message' is a deliberate no-op: no page messages us.
self.addEventListener('message', () => {});

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', event => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(keys.map(key => caches.delete(key)));
      await self.clients.claim();
    })()
  );
});

// Web Push: show notification when a push arrives
self.addEventListener('push', event => {
  let payload = {};
  try {
    payload = event.data ? event.data.json() : {};
  } catch {
    payload = { title: event.data ? event.data.text() : 'Notification' };
  }

  // A merchant broadcast carries both languages in data.i18n: show the one that matches the browser, Arabic by default.
  const i18n = payload.data && payload.data.i18n;
  const lang = String((self.navigator && self.navigator.language) || 'ar')
    .toLowerCase()
    .startsWith('en')
    ? 'en'
    : 'ar';
  const localized = i18n && (i18n[lang] || i18n.ar || i18n.en);
  const title = (localized && localized.title) || payload.title || 'Notification';
  const options = {
    body: (localized && localized.body) || payload.body || '',
    icon: payload.icon || '/icon-192.png',
    badge: payload.badge || '/icon-192.png',
    data: payload.data || {},
    tag: payload.tag,
    requireInteraction: payload.requireInteraction || false,
  };

  event.waitUntil(self.registration.showNotification(title, options));
});

// Focus existing tab or open a new one when notification is clicked
self.addEventListener('notificationclick', event => {
  event.notification.close();
  const url = (event.notification.data && event.notification.data.url) || '/';

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(clientList => {
      for (const client of clientList) {
        if ('focus' in client) {
          client.navigate(url).catch(() => {});
          return client.focus();
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(url);
      }
    })
  );
});

// No fetch handler — all network requests go straight to the browser.
`;

/** A shop's name as a string literal of the worker script, safe to put in the notice's HTML. */
const inScript = (text: string): string =>
  JSON.stringify(text.replace(/[&<>"]/g, c => `&#${c.charCodeAt(0)};`));

/**
 * Added to REAL_SW unless the shop switched "works offline" off (question 125, GROUP-A-1222): a page that cannot be
 * reached shows a short notice. NOTHING is cached, and only a failed GET navigation is answered, so every page that loads
 * is the network's own answer.
 */
export const offlineNoticeSw = (
  name: string,
  nameAr?: string | null,
  defaultLanguage: 'ar' | 'en' = 'ar'
): string => `
self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.mode !== 'navigate' || request.method !== 'GET') return;
  event.respondWith(
    fetch(request).catch(() => {
      // the installed app opens "/", which names no language: the shop's default answers
      const first = new URL(request.url).pathname.split('/')[1];
      const en = (first === 'en' || first === 'ar' ? first : '${defaultLanguage}') === 'en';
      const shop = en ? ${inScript(name)} : ${inScript(nameAr || name)};
      const text = en ? 'You have no internet connection right now.' : 'مفيش اتصال بالإنترنت دلوقتي.';
      const again = en ? 'Try again' : 'جرّب تاني';
      return new Response(
        '<!doctype html><html lang="' + (en ? 'en' : 'ar') + '" dir="' + (en ? 'ltr' : 'rtl') + '"><meta charset="utf-8">' +
          '<meta name="viewport" content="width=device-width,initial-scale=1"><title>' + shop + '</title>' +
          '<body style="margin:0;font-family:system-ui,sans-serif;text-align:center;padding:30vh 24px 0;color:#111;background:#fff">' +
          '<h1 style="margin:0 0 12px;font-size:24px">' + shop + '</h1><p style="margin:0 0 24px;color:#555">' + text + '</p>' +
          '<a href="" style="display:inline-block;min-height:44px;line-height:44px;padding:0 24px;border-radius:8px;background:#111;color:#fff;font-size:14px;text-decoration:none">' + again + '</a>',
        { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } }
      );
    })
  );
});
`;

export const KILL_SW =
  "// Kill-switch worker: this store's phone app (PWA) is off. A browser that registered the real worker earlier\n// fetches this at /sw.js, takes over, deletes every cache and unregisters itself, so no stale page or\n// offline copy outlives the merchant's switch. Served only while the switch is off (PW1).\nself.addEventListener('install', () => {\n  self.skipWaiting();\n});\n\nself.addEventListener('activate', event => {\n  event.waitUntil(\n    (async () => {\n      const keys = await caches.keys();\n      await Promise.all(keys.map(key => caches.delete(key)));\n      await self.clients.claim();\n      await self.registration.unregister();\n    })()\n  );\n});\n";
