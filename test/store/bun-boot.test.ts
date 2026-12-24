/**
 * H12 — the boot Host contract (design v0.8 §3.2): the expected hostname is
 * matched exactly; a bracketed IPv6 host keeps its brackets and drops any
 * `:port`, and a different address (or a suffix such as `[::1.evil]`) is
 * refused. The boot-contract (H2) mode/uid cases live in `test/bun/env.test.ts`
 * because the Workers vitest fs does not report private modes.
 */
import { describe, expect, it } from 'vitest';

import { expectedHostMatches } from '../../src/bun/host';

describe('Bun boot host contract (H12)', () => {
  it('matches a bracketed IPv6 host with or without a port and refuses another address', () => {
    expect(expectedHostMatches('[::1]', '[::1]')).toBe(true);
    expect(expectedHostMatches('[::1]', '[::1]:4321')).toBe(true);
    expect(expectedHostMatches('[::1]', '[::2]')).toBe(false);
    expect(expectedHostMatches('[::1]', '[::1.evil]')).toBe(false);
    expect(expectedHostMatches('[::1]', '[::1.evil]:4321')).toBe(false);
    expect(expectedHostMatches('[::1]', '[::1]junk')).toBe(false);
    expect(expectedHostMatches('[::1]', '[::1]junk:4321')).toBe(false);
    expect(expectedHostMatches('[::1]', '[::1]:')).toBe(false);
    expect(expectedHostMatches('a.example.test', 'a.example.test:4611')).toBe(true);
    expect(expectedHostMatches('a.example.test', 'b.example.test')).toBe(false);
    expect(expectedHostMatches('[::1]', null)).toBe(false);
  });
});
