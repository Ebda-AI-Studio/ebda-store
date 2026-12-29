/**
 * Age limit of the failed mail and SMS lists (docs/RETENTION.md): an entry holds a recipient and a message text, and is only useful
 * while somebody may still send it again. Age = the last attempt, else the creation; the place in the list says nothing, because a
 * replay can put an old entry back at the head. An entry without a readable date is counted and never removed.
 *
 * The lists of UNREADABLE entries (`*:failed:corrupt`, lib/dead-letter.ts) expire as a whole, 30 days after the last write. Their
 * entries have no date of their own; the store keeps the date of the list and reports a list past it, but never removes it itself.
 *
 * Removing cannot be undone, so it is off: without FAILED_MESSAGE_EXPIRY_APPLY=true the sweep only counts.
 */
import { CORRUPT_TTL_S } from './dead-letter';

// pq-allow(unused-export): test seam, imported by tests/unit/failed-message-age.test.ts
export const FAILED_MESSAGE_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
const PAGE = 50;
/** Bound of one run per list; the next run goes on. */
const MAX_PAGES = 200;

export function failedMessageExpiryOn(
  env: { FAILED_MESSAGE_EXPIRY_APPLY?: string } = process.env as {
    FAILED_MESSAGE_EXPIRY_APPLY?: string;
  }
): boolean {
  return env.FAILED_MESSAGE_EXPIRY_APPLY === 'true';
}

interface FailedListClient {
  lrange(key: string, start: number, stop: number): Promise<string[]>;
  lrem(key: string, count: 1, value: string): Promise<number>;
  pttl(key: string): Promise<number>;
  expire(key: string, seconds: number): Promise<number>;
}

interface FailedListCount {
  read: number;
  expired: number;
  undated: number;
  removed: number;
}

/** Epoch ms of the last attempt (else the creation), or null when the entry has no readable date. */
function lastTouched(raw: string): number | null {
  try {
    const e = JSON.parse(raw) as { lastAttempt?: unknown; createdAt?: unknown } | null;
    const at = Date.parse(String(e?.lastAttempt ?? e?.createdAt));
    return Number.isNaN(at) ? null : at;
  } catch {
    return null;
  }
}

async function sweepList(
  client: FailedListClient,
  key: string,
  now: number,
  apply: boolean
): Promise<FailedListCount> {
  const out: FailedListCount = { read: 0, expired: 0, undated: 0, removed: 0 };
  let start = 0;
  for (let page = 0; page < MAX_PAGES; page++) {
    const rows = await client.lrange(key, start, start + PAGE - 1);
    let removedHere = 0;
    for (const raw of rows) {
      out.read++;
      const at = lastTouched(raw);
      if (at === null) out.undated++;
      else if (now - at > FAILED_MESSAGE_MAX_AGE_MS) {
        out.expired++;
        // by value: an entry replayed in the meantime is no longer there, and nothing else is touched
        if (apply) removedHere += await client.lrem(key, 1, raw);
      }
    }
    out.removed += removedHere;
    if (rows.length < PAGE) break;
    start += rows.length - removedHere;
  }
  return out;
}

/**
 * A list of unreadable entries: all of them are past the limit once the list's date is reached, or undated when the list never got
 * one (written before the store kept list dates). Switched on, an undated list gets its 30 days from now instead of being removed.
 */
async function sweepUnreadable(
  client: FailedListClient,
  key: string,
  apply: boolean
): Promise<FailedListCount> {
  // rows first, date second: an entry parked in between renews the date, and then nothing is removed
  const rows = await client.lrange(key, 0, -1);
  const out: FailedListCount = { read: rows.length, expired: 0, undated: 0, removed: 0 };
  if (rows.length === 0) return out;
  const left = await client.pttl(key);
  if (left === -1) {
    out.undated = rows.length;
    if (apply) await client.expire(key, CORRUPT_TTL_S);
  } else if (left === 0) {
    out.expired = rows.length;
    if (apply) for (const raw of rows) out.removed += await client.lrem(key, 1, raw);
  }
  return out;
}

interface FailedMessageCounts {
  email: FailedListCount;
  sms: FailedListCount;
  emailUnreadable: FailedListCount;
  smsUnreadable: FailedListCount;
}

/** Numbers only: no recipient, text or id leaves this function. */
export async function sweepFailedMessages(
  client: FailedListClient,
  now: number,
  apply: boolean
): Promise<FailedMessageCounts> {
  return {
    email: await sweepList(client, 'email:failed', now, apply),
    sms: await sweepList(client, 'sms:failed', now, apply),
    emailUnreadable: await sweepUnreadable(client, 'email:failed:corrupt', apply),
    smsUnreadable: await sweepUnreadable(client, 'sms:failed:corrupt', apply),
  };
}
