/** One full-page navigation, in one place so a test can see WHEN it happens (jsdom cannot spy on `window.location`). */
export function goTo(href: string): void {
  if (typeof window !== 'undefined') window.location.assign(href);
}
