/**
 * R2-2 — the deploy preflight for stored paths ending in `.md`.
 *
 * The twin route `/docs/[...slug].md` claims `/docs/<path>.md` as the twin of
 * `<path>`, so a page stored at `/a.md` (accepted before F1's write guards) has
 * no reachable HTML and its twin would serve `/a`. The guards stop new ones; the
 * deploy refuses to run while one exists, before any migration. The test reads
 * the workflow as text: the pool bundles the tests and runs them from `/bundle`,
 * so the file is inlined with Vite's `?raw`.
 */
import { describe, expect, it } from 'vitest';

import deploy from '../../.github/workflows/deploy.yml?raw';

const QUERY = "FROM pages WHERE path GLOB '*.md'";

describe('deploy refuses a stored .md page path (R2-2)', () => {
  it('has a preflight step that counts the rows and fails on any', () => {
    expect(deploy).toContain(QUERY);
    // R3-3: `LIKE` is case-insensitive in SQLite and would match /Guide.MD,
    // which the write guards (case-sensitive `endsWith('.md')`) permit.
    expect(deploy).not.toContain("path LIKE '%.md'");
    expect(deploy).toContain("if [ \"${n:-1}\" != '0' ]; then");
    expect(deploy).toContain('::error::');
    expect(deploy).toMatch(/end in \.md[\s\S]*?exit 1/);
  });

  it('runs before the migrations are applied', () => {
    const at = deploy.indexOf(QUERY);
    expect(at).toBeGreaterThan(-1);
    expect(at).toBeLessThan(deploy.indexOf('wrangler d1 migrations apply'));
  });
});
