/**
 * A signed token with its signature changed, every time.
 *
 * Writing fixed letters over the end of a token is sometimes no change at all: the ending may already
 * be those letters, and the last character of a base64 signature carries unused bits, so another
 * letter there can decode to the same bytes. This changes the character before the last one, where
 * every bit counts in base64, base64url and hex, and it never writes the letter already there.
 */
export function tamper(token: string): string {
  const at = token.replace(/=+$/, '').length - 2;
  if (at < 0 || token[at] === '.') throw new Error('no signature to tamper with');
  return `${token.slice(0, at)}${token[at] === '0' ? '1' : '0'}${token.slice(at + 1)}`;
}
