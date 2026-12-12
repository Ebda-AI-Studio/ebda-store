/** The Cloudflare location code this code runs in, from the edge trace; `null` when it cannot be read (Ruling PERF-AUTHSTATE-1). */
export async function currentColo(): Promise<string | null> {
  try {
    const r = await fetch('https://www.cloudflare.com/cdn-cgi/trace', {
      signal: AbortSignal.timeout(2_000),
    });
    return /^colo=([A-Z]{3})$/m.exec(await r.text())?.[1] ?? null;
  } catch {
    return null;
  }
}
