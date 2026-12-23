/**
 * The Host header against the expected site hostname: exact hostname only.
 * A bracketed IPv6 host keeps its brackets; a DNS name drops its `:port`.
 */
export function hostnameOf(header: string | null): string {
  const raw = (header ?? '').trim().toLowerCase();
  if (raw.startsWith('[')) return raw;
  return raw.split(':')[0];
}

export function expectedHostMatches(expected: string, header: string | null): boolean {
  return hostnameOf(header) === expected.trim().toLowerCase();
}
