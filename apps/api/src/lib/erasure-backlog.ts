/**
 * `ERASE_WHOLE_BACKLOG=true` lets the retention jobs erase everything past its limit in one go. Erasing cannot be undone, so it is
 * OFF unless Ahmad says yes: until then each job erases at most as many as it always did (200 accounts a month on the platform, 100
 * stuck closures a day per store, 500 five-year-old orders a month per store) and reports how many still wait, as a number.
 */
export function eraseWholeBacklog(
  env: { ERASE_WHOLE_BACKLOG?: string } = process.env as { ERASE_WHOLE_BACKLOG?: string }
): boolean {
  return env.ERASE_WHOLE_BACKLOG === 'true';
}
