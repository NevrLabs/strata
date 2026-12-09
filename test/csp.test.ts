import { describe, expect, it } from 'vitest';

import { CSP, SCRIPT_HASHES } from '../src/csp';

const hash = async (body: string): Promise<string> => {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(body));
  return `'sha256-${btoa(String.fromCharCode(...new Uint8Array(digest)))}'`;
};

describe('§8 CSP (K4)', () => {
  it('is a fixed policy: script-src is self plus the listed hashes, nothing else', () => {
    const scriptSrc = CSP.split('; ').find((part) => part.startsWith('script-src '));
    expect(scriptSrc).toBe(['script-src', "'self'", ...SCRIPT_HASHES].join(' '));
    expect(CSP).toContain("frame-ancestors 'none'");
  });

  it('never allows a script injected into a page', async () => {
    expect(CSP).not.toContain(await hash('alert(document.cookie)'));
  });
});
