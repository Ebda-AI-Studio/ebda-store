/**
 * A `globalSetup` of both workerd lanes. The per-test check cannot see a call made after the last `afterAll`, so this one asks
 * once more when the run is over, and fails the run.
 */
import { takeBlocked } from './workers-outbound';

export function checkNoCallLeft(): void {
  const calls = takeBlocked();
  if (calls.length === 0) return;
  console.error(
    `outside call after the last test check: add a stand-in or stub it\n  ${calls.join('\n  ')}`
  );
  process.exitCode = 1;
}

export default function setup(): () => void {
  return checkNoCallLeft;
}
