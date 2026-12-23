import { createHash } from 'node:crypto';

/** The same audit row id for the same fact, whoever writes it and however often: a repeat lands on the row that is already there. */
export function fixedAuditId(fact: string, key: string): string {
  const h = createHash('sha256').update(`${fact}:${key}`).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-8${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}
