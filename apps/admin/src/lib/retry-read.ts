const DELAYS_MS = [3_000, 12_000, 40_000];

/** No answer, a timeout, a throttle or a server fault can pass by itself. A refusal (4xx) will not. */
const mayPass = (error: { status: number } | null) =>
  !!error &&
  (error.status < 400 || error.status >= 500 || error.status === 408 || error.status === 429);

/**
 * Ask again, saying nothing, when a read failed for a passing reason: for a banner that otherwise shows nothing on a failure.
 * Three more tries within a minute, then the last answer is returned. `stopped` ends it once the caller is gone.
 */
export async function readAgainIfItFails<T extends { error: { status: number } | null }>(
  read: () => Promise<T>,
  stopped: () => boolean
): Promise<T> {
  let result = await read();
  for (const delay of DELAYS_MS) {
    if (!mayPass(result.error)) break;
    await new Promise(resolve => setTimeout(resolve, delay));
    if (stopped()) break;
    result = await read();
  }
  return result;
}
