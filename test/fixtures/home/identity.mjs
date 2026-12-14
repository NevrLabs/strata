/**
 * §6: ownership is file identity, compared by real path. A workspace and a
 * packed install reach the same file by different spellings, and pnpm's
 * `node_modules` entry is a symlink — so a suffix or string comparison would
 * accept a competitor in one shape and reject the plugin in another.
 *
 * Node, not the Workers runtime: workerd's file system is memory-based and its
 * `realpath` does not resolve symlinks, so this half of the proof cannot live in
 * the Vitest pool (`test/plugin/home.test.ts` holds the rest of the predicate).
 *
 * Run: `node test/fixtures/home/identity.mjs`.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { homeProblem } from '../../../src/plugin/home.js';

const base = fs.mkdtempSync(path.join(os.tmpdir(), 'strata-home-'));
try {
  const root = path.join(base, 'site');
  const endpoint = path.join(root, 'src/plugin/routes/home.ts');
  fs.mkdirSync(path.dirname(endpoint), { recursive: true });
  fs.mkdirSync(path.join(root, 'src/pages'), { recursive: true });
  fs.writeFileSync(endpoint, '');
  fs.writeFileSync(path.join(root, 'src/pages/index.astro'), '');
  const linked = path.join(base, 'link');
  fs.symlinkSync(root, linked);

  const route = (entrypoint) => ({ pathname: '/', origin: 'external', type: 'endpoint', entrypoint });

  // The strings differ, the file is the same: only a real-path comparison holds.
  assert.notEqual(
    path.resolve(linked, 'src/plugin/routes/home.ts'),
    path.resolve(root, 'src/plugin/routes/home.ts'),
  );
  assert.equal(
    homeProblem({ home: 'docs', homeEndpoint: endpoint, root: linked, routes: [route('src/plugin/routes/home.ts')] }),
    null,
  );

  // The endpoint reached through the symlink, the route through the root.
  assert.equal(
    homeProblem({
      home: 'docs',
      homeEndpoint: path.join(linked, 'src/plugin/routes/home.ts'),
      root,
      routes: [route('src/plugin/routes/home.ts')],
    }),
    null,
  );

  // A look-alike beside it is still refused, by name.
  fs.writeFileSync(path.join(root, 'src/plugin/routes/other.ts'), '');
  assert.match(
    homeProblem({ home: 'docs', homeEndpoint: endpoint, root: linked, routes: [route('src/plugin/routes/other.ts')] }) ?? '',
    /other\.ts/,
  );

  console.log('- ✅ §6 identity is compared by real path, through a symlinked root and endpoint');
} finally {
  fs.rmSync(base, { recursive: true, force: true });
}
