/**
 * A browser keeps a sign-in per site, and `localhost` and `127.0.0.1` are different sites: the board lives at
 * 127.0.0.1 only, so one sign-in serves both (plan 41). Other hosts (Tailscale, a LAN name) are left alone.
 */
export function oneAddress(href: string): string | null {
  const url = new URL(href);
  if (url.hostname !== 'localhost') return null;
  url.hostname = '127.0.0.1';
  return url.toString();
}
