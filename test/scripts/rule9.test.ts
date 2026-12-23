/**
 * H1 — guard rule 9 (#79) as a test: the smoke never reaches the live issuer.
 *
 * The rule is a pure function over the files as text (scripts/guards/rule9.mjs);
 * the guard script reports what it returns. The repository as it is must pass,
 * and each broken copy below — the four the review of #83 tried — must fail it:
 * a later `grep` line is not a write, a commented-out start is not a start, and
 * the live issuer is refused wherever it appears, not only where it is read.
 * The test pool bundles the tests and runs them from `/bundle`, so the files are
 * inlined with Vite's `?raw`.
 */
import { describe, expect, it } from 'vitest';

import { rule9 } from '../../scripts/guards/rule9.mjs';
import ci from '../../.github/workflows/ci.yml?raw';
import smoke from '../../scripts/smoke.sh?raw';
import wrangler from '../../wrangler.jsonc?raw';

const files = { smoke, ci, wrangler, idpExists: true };
const live = wrangler.match(/"OIDC_ISSUER":\s*"([^"]+)"/)?.[1] ?? '';

/** The smoke's one bindings write, as the shell source spells it. */
const write = String.raw`\nOIDC_ISSUER="http://127.0.0.1:4603"\n' > "$THROWAWAY"`;
const writeWithoutIssuer = String.raw`\n' > "$THROWAWAY"`;

describe("guard rule 9 — the smoke's issuer is local (#79)", () => {
  it('names the live issuer from wrangler.jsonc (the fixture is honest)', () => {
    expect(live).toMatch(/^https:\/\//);
  });

  it('passes the repository as it is', () => {
    expect(rule9(files)).toEqual([]);
  });

  it('fails a smoke whose throwaway write carries no issuer — a later grep line is not a write', () => {
    const broken = smoke.replace(write, writeWithoutIssuer);
    expect(broken).not.toBe(smoke);
    expect(rule9({ ...files, smoke: broken }).length).toBeGreaterThan(0);
  });

  it('fails a step whose fake IdP start is commented out', () => {
    const broken = ci.replace(/^(\s*)node scripts\/smoke-idp\.mjs /m, '$1# node scripts/smoke-idp.mjs ');
    expect(broken).not.toBe(ci);
    expect(rule9({ ...files, ci: broken }).length).toBeGreaterThan(0);
  });

  it('fails a smoke whose throwaway write is commented out — a comment is not a write', () => {
    const broken = smoke.replace(/^(\s*)(if ! \(set -o noclobber; printf )/m, '$1# $2');
    expect(broken).not.toBe(smoke);
    expect(rule9({ ...files, smoke: broken }).length).toBeGreaterThan(0);
  });

  it('fails a step whose bindings writers are all commented out', () => {
    const broken = ci.replace(/^(\s*)(.*printf '# a rebuild emitted new bindings)/gm, '$1# $2');
    expect(broken).not.toBe(ci);
    expect(rule9({ ...files, ci: broken }).length).toBeGreaterThan(0);
  });

  it('fails a step whose replacement writer is commented out while the checksum line remains — a calculation is not a write', () => {
    const broken = ci.replace(/^(\s*)(printf '# a rebuild emitted new bindings)/m, '$1# $2');
    expect(broken).not.toBe(ci);
    expect(rule9({ ...files, ci: broken }).length).toBeGreaterThan(0);
  });

  it('fails a new bindings writer without the issuer whose path is unquoted', () => {
    const broken = `${ci}\n      printf '%s\\\\n' 'SESSION_SECRET=smoke-session-secret-0123456789abcdef\\nNEW=from-the-build\\n' > dist/server/.dev.vars.next\n`;
    expect(rule9({ ...files, ci: broken }).length).toBeGreaterThan(0);
  });

  it('fails a new bindings writer without the issuer that writes through tee', () => {
    const broken = `${ci}\n      printf '%s\\\\n' 'SESSION_SECRET=smoke-session-secret-0123456789abcdef\\nNEW=from-the-build\\n' | tee "$GITHUB_WORKSPACE/dist/server/.dev.vars.next"\n`;
    expect(rule9({ ...files, ci: broken }).length).toBeGreaterThan(0);
  });

  it('fails the live issuer written in upper case', () => {
    const broken = `${ci}\n      echo 'OIDC_ISSUER="${live.toUpperCase()}"'\n`;
    expect(rule9({ ...files, ci: broken }).length).toBeGreaterThan(0);
  });

  it('fails a new writer that carries the live issuer beside another secret', () => {
    const broken = `${ci}\n      printf '%s\\n' 'SESSION_SECRET=another-secret\\nOIDC_ISSUER="${live}"' > "$THROWAWAY"\n`;
    expect(rule9({ ...files, ci: broken }).length).toBeGreaterThan(0);
  });

  it('fails a throwaway file that gains the live issuer after the write', () => {
    const broken = `${smoke}\nprintf '%s\\n' 'OIDC_ISSUER="${live}"' >> "$THROWAWAY"\n`;
    expect(rule9({ ...files, smoke: broken }).length).toBeGreaterThan(0);
  });

  it('fails when the fake IdP is missing', () => {
    expect(rule9({ ...files, idpExists: false }).length).toBeGreaterThan(0);
  });
});
