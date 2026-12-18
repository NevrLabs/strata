// The smoke's preview config: the real one, with the output directory pointed at
// the copy the smoke made of the build output (scripts/smoke.sh). Astro's
// adapter derives the preview's server directory, its wrangler config and its
// local bindings file from the configured outDir, so the copy must be the
// config's outDir — a CLI --outDir does not reach the adapter's preview.
import base from '../astro.config.mjs';

export default {
  ...base,
  outDir: process.env.STRATA_SMOKE_OUT_DIR,
};
