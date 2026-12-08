/**
 * Which tab the connect card opens on. The shop's active mode wins; but when it would be the test side and no test key is stored
 * (a new connection, or a shop that only ever saved a real key), the card opens on Live: a real key does not belong on the test tab.
 */
export type ConnectMode = 'sandbox' | 'live';

export function initialConnectMode(
  config:
    | {
        mode?: ConnectMode | null;
        testMode?: boolean | null;
        credentialHints?: Partial<Record<ConnectMode, Record<string, unknown>>> | null;
      }
    | null
    | undefined
): ConnectMode {
  const active: ConnectMode = config?.mode ?? (config?.testMode === false ? 'live' : 'sandbox');
  if (active === 'live') return 'live';
  const storedTestKey = Object.keys(config?.credentialHints?.sandbox ?? {}).length > 0;
  return storedTestKey ? 'sandbox' : 'live';
}
