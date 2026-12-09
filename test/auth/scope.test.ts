import { describe, expect, it } from 'vitest';

import { bearerScope } from '../../src/auth';

/**
 * F1's root cause: a bearer was verified on every route, so an agent token
 * became an editor reader. Only the JSON API may build a reader from a token;
 * everywhere else `resolveReader` ignores `Authorization` and uses the cookie.
 */
describe('bearer scope (K7, F1)', () => {
  it('verifies a bearer only on the JSON API', () => {
    expect(bearerScope(new Request('https://strata.test/_strata/api/pages/public'))).toBe(true);
    expect(bearerScope(new Request('https://strata.test/_strata/api/revisions/1'))).toBe(true);

    for (const path of [
      '/_strata/edit/public',
      '/_strata/edit/write/public',
      '/_strata/edit/preview',
      '/_strata/edit/client.js',
      '/_strata/diff/1/2',
      '/_strata/history/public',
      '/docs/public',
      '/',
    ]) {
      expect(bearerScope(new Request('https://strata.test' + path))).toBe(false);
    }
  });
});
