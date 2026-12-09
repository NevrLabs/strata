import { describe, expect, it } from 'vitest';

import {
  SESSION_COOKIE,
  TX_COOKIE,
  clearCookie,
  readCookie,
  seal,
  serializeCookie,
  unseal,
} from '../../src/auth/cookies';
import { isSameOrigin, nextTarget, safeNext } from '../../src/auth/http';

describe('session cookies (K8)', () => {
  it('carries the __Host- flags on both cookies', () => {
    for (const name of [SESSION_COOKIE, TX_COOKIE]) {
      const cookie = serializeCookie(name, 'value', 600);
      expect(name.startsWith('__Host-')).toBe(true);
      expect(cookie).toContain(`${name}=value`);
      expect(cookie).toContain('Secure');
      expect(cookie).toContain('HttpOnly');
      expect(cookie).toContain('SameSite=Lax');
      expect(cookie).toContain('Path=/');
      expect(cookie).not.toContain('Domain=');
      expect(cookie).toContain('Max-Age=600');
    }
  });

  it('expires a cookie with Max-Age=0', () => {
    expect(clearCookie(SESSION_COOKIE)).toContain('Max-Age=0');
  });

  it('reads a cookie out of a header', () => {
    const request = new Request('https://wiki.test/', { headers: { cookie: `a=1; ${SESSION_COOKIE}=abc; b=2` } });
    expect(readCookie(request, SESSION_COOKIE)).toBe('abc');
    expect(readCookie(request, 'missing')).toBeNull();
    expect(readCookie(new Request('https://wiki.test/'), SESSION_COOKIE)).toBeNull();
  });
});

describe('Origin check (K8)', () => {
  const withOrigin = (origin: string | undefined) =>
    new Request('https://wiki.test/_strata/logout', origin === undefined ? {} : { headers: { origin } });

  it('accepts the same origin', () => {
    expect(isSameOrigin(withOrigin('https://wiki.test'))).toBe(true);
  });

  it('rejects another origin, a null origin, and a missing one', () => {
    expect(isSameOrigin(withOrigin('https://evil.test'))).toBe(false);
    expect(isSameOrigin(withOrigin('null'))).toBe(false);
    expect(isSameOrigin(withOrigin(undefined))).toBe(false);
  });
});

describe('safeNext', () => {
  it('allows same-origin paths only', () => {
    expect(safeNext('/docs/secret')).toBe('/docs/secret');
    expect(safeNext(null)).toBe('/');
    expect(safeNext('https://evil.test/')).toBe('/');
    expect(safeNext('//evil.test/')).toBe('/');
    expect(safeNext('/\\evil.test')).toBe('/');
  });

  it('rejects what a browser would resolve off-origin (tab, newline, dot segments)', () => {
    expect(safeNext('/\t/evil.test')).toBe('/');
    expect(safeNext('/\n/evil.test')).toBe('/');
    expect(safeNext('/.//evil.test')).toBe('/');
    expect(safeNext('/%09/evil.test')).toBe('/%09/evil.test');
    expect(safeNext('/docs/a?b=1#c')).toBe('/docs/a?b=1#c');
  });
});

describe('nextTarget', () => {
  const at = (url: string, referer?: string): string =>
    nextTarget(new Request(url, referer === undefined ? {} : { headers: { referer } }));

  it('prefers an explicit same-origin next', () => {
    expect(at('https://wiki.test/_strata/login?next=%2Fdocs%2Fa', 'https://wiki.test/docs/b')).toBe('/docs/a');
  });

  it('falls back to the same-origin Referer: the sign-in link on a 404 page has no next (R-P5A m2)', () => {
    expect(at('https://wiki.test/_strata/login', 'https://wiki.test/docs/internal?x=1#top')).toBe(
      '/docs/internal?x=1#top',
    );
  });

  it('ignores an off-site next, a foreign or malformed Referer, and no Referer at all', () => {
    expect(at('https://wiki.test/_strata/login?next=https%3A%2F%2Fevil.test%2F', 'https://wiki.test/docs/x')).toBe(
      '/docs/x',
    );
    expect(at('https://wiki.test/_strata/login', 'https://evil.test/docs/x')).toBe('/');
    expect(at('https://wiki.test/_strata/login', 'not a url')).toBe('/');
    expect(at('https://wiki.test/_strata/login')).toBe('/');
  });

  it('passes the Referer path through safeNext, so a protocol-relative path cannot leave the origin (R-P6 m5)', () => {
    expect(at('https://wiki.test/_strata/login', 'https://wiki.test//evil.test')).toBe('/');
    expect(at('https://wiki.test/_strata/login', 'https://wiki.test/\\evil.test')).toBe('/');
  });
});

describe('tx cookie sealing', () => {
  it('round-trips and rejects a different secret or a tampered value', async () => {
    const sealed = await seal('secret-a', { state: 's', next: '/docs/x' });
    expect(await unseal('secret-a', sealed)).toEqual({ state: 's', next: '/docs/x' });
    expect(await unseal('secret-b', sealed)).toBeNull();
    expect(await unseal('secret-a', `${sealed.slice(0, -4)}AAAA`)).toBeNull();
    expect(await unseal('secret-a', 'not-a-cookie')).toBeNull();
  });
});
