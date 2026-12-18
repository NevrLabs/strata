// The smoke's preview config: the real one, with the build output pointed at the
// copy the smoke made of it (scripts/smoke.sh). Astro's adapter derives the
// preview's server directory, its wrangler config and its local bindings file
// from the configured output paths, so the copy must be all three — outDir,
// build.server and build.client (the latter two default to ./dist/server and
// ./dist/client under the root and do not follow outDir) — and a CLI --outDir
// does not reach the adapter's preview at all.
import base from '../astro.config.mjs';

const outDir = process.env.STRATA_SMOKE_OUT_DIR;

export default {
  ...base,
  outDir,
  build: { ...base.build, server: `${outDir}/server`, client: `${outDir}/client` },
};
