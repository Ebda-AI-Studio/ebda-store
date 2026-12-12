import { describe, expect, it } from 'vitest';
import { initialConnectMode } from './connect-mode';

describe('the connect card opens on Live when no test key is stored', () => {
  it('a new connection (no saved row) opens on Live', () => {
    expect(initialConnectMode(null)).toBe('live');
    expect(initialConnectMode(undefined)).toBe('live');
  });
  it('a row with no stored test key opens on Live', () => {
    expect(
      initialConnectMode({ testMode: true, credentialHints: { live: { apiKey: '••1' } } })
    ).toBe('live');
    expect(initialConnectMode({ mode: 'sandbox', credentialHints: { sandbox: {} } })).toBe('live');
  });
  it('a stored test key keeps the test side while it is the active mode', () => {
    expect(
      initialConnectMode({ mode: 'sandbox', credentialHints: { sandbox: { apiKey: '••9' } } })
    ).toBe('sandbox');
  });
  it('an active live mode stays Live', () => {
    expect(
      initialConnectMode({ mode: 'live', credentialHints: { sandbox: { apiKey: 'x' } } })
    ).toBe('live');
    expect(initialConnectMode({ testMode: false })).toBe('live');
  });
});
