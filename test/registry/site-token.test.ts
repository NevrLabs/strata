/**
 * R2 — K15/D7: the site's operator token is found by its SHA-256; the route
 * compares the stored hash with the computed one in constant time, and an
 * unknown or wrong token is the one 404.
 */
import { describe, expect, it } from 'vitest';

import { sha256Hex } from '../../src/auth/cookies';
import { createSite, findSiteByTokenHash } from '../../src/store/registry/sites';
import { admin } from './helpers';

describe('findSiteByTokenHash (K15, D7)', () => {
  it('finds the site by the hash of its operator token and nothing for another hash', async () => {
    const hash = await sha256Hex('site-token-store-alpha');
    const site = await createSite(admin, {
      slug: 'token-lookup-alpha',
      name: 'Token lookup',
      runtime: 'bun',
      operator_token_sha256: hash,
    });
    expect(await findSiteByTokenHash(admin, hash)).toEqual({ id: site.id, operator_token_sha256: hash });
    expect(await findSiteByTokenHash(admin, await sha256Hex('another-token'))).toBeNull();
  });

  it('two sites with different hashes never resolve to each other', async () => {
    const hashA = await sha256Hex('site-token-store-beta');
    const hashB = await sha256Hex('site-token-store-gamma');
    const siteA = await createSite(admin, {
      slug: 'token-lookup-beta',
      name: 'Beta',
      runtime: 'bun',
      operator_token_sha256: hashA,
    });
    const siteB = await createSite(admin, {
      slug: 'token-lookup-gamma',
      name: 'Gamma',
      runtime: 'bun',
      operator_token_sha256: hashB,
    });
    expect((await findSiteByTokenHash(admin, hashA))?.id).toBe(siteA.id);
    expect((await findSiteByTokenHash(admin, hashB))?.id).toBe(siteB.id);
    expect(siteA.id).not.toBe(siteB.id);
  });
});
