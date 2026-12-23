/**
 * H12 — the Host header against the expected site hostname: the exact hostname
 * only. A bracketed IPv6 host keeps its brackets and any `:port` after the
 * closing `]` is dropped; a DNS name drops its `:port`. A different address
 * (or a suffix such as `[::1.evil]`) never matches.
 */
export function hostnameOf(header: string | null): string {
  const raw = (header ?? '').trim().toLowerCase();
  if (raw.startsWith('[')) {
    const close = raw.indexOf(']');
    return close === -1 ? raw : raw.slice(0, close + 1);
  }
  return raw.split(':')[0];
}

export function expectedHostMatches(expected: string, header: string | null): boolean {
  return hostnameOf(header) === expected.trim().toLowerCase();
}
