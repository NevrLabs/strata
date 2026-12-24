/**
 * R2-2 — the deploy preflight for stored paths ending in `.md`.
 *
 * The twin route `/docs/[...slug].md` claims `/docs/<path>.md` as the twin of
 * `<path>`, so a page stored at `/a.md` (accepted before F1's write guards) has
 * no reachable HTML and its twin would serve `/a`. The guards stop new ones; the
 * deploy refuses to run while one exists, before any migration. The test reads
 * the workflow as text: the pool bundles the tests and runs them from `/bundle`,
 * so the file is inlined with Vite's `?raw`. R3-3: the query itself runs on the
 * test D1 — SQLite — so the match is proved, not the string.
 */
import { env } from 'cloudflare:workers';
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

  it('matches exactly the paths the write guards refuse (R3-3)', async () => {
    const sql = deploy.match(/--command "(SELECT[^"]*)"/)?.[1] ?? '';
    expect(sql).not.toBe('');
    for (const path of ['/guide.md', '/Guide.MD', '/guide.Md', '/guide']) {
      await env.DB.prepare('INSERT INTO pages (path) VALUES (?)').bind(path).run();
    }
    const count = await env.DB.prepare(sql).all<{ n: number }>();
    expect(count.results).toEqual([{ n: 1 }]);
    const where = sql.slice(sql.indexOf(' WHERE ') + 1);
    const matched = await env.DB.prepare(`SELECT path FROM pages ${where}`).all<{ path: string }>();
    expect(matched.results.map((row) => row.path)).toEqual(['/guide.md']);
  });

  it('runs before the migrations are applied', () => {
    const at = deploy.indexOf('--command "SELECT count(*) AS n FROM pages WHERE path');
    expect(at).toBeGreaterThan(-1);
    expect(at).toBeLessThan(deploy.indexOf('wrangler d1 migrations apply'));
  });
});
