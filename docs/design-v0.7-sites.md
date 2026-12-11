# Strata v0.7 — Sites and the service

**Status:** designed, not built. Nothing in this document exists in code at `65024ec`.
**Base:** `main` at `65024ec` (product), branch `lane/admin-design` at `606e0037de9d` (§12, the admin panel).
**Evidence:** every tool claim names the URL read on 2026-12-10 UTC; every repository claim names file:line at `65024ec` unless marked `606e:` (the §12 file at `606e0037de9d`). Claims I could not prove are numbered U1–U11 in §12 of this document.
**Research used:** `RESEARCH-01-package-build-deploy.md` (its recommendations are the starting point; where I changed one, the section says why).

## 0. Decisions taken before this document (from the owner, not reopened)

| # | Decision | Reason |
|---|---|---|
| O1 | Each site is its own deployment: its own Worker, D1, R2, domain and dashboard. Sites share no database. A dashboard across sites is out of scope for v0.7 and must stay possible. | One database per site keeps the classification rules (design §2) inside one trust boundary; a cross-site view can later read each site's API. |
| O2 | A site depends on the package pinned to a commit: `npm i github:NevrLabs/strata#<sha>`. npm publish waits for the first site outside the owner's GitHub organisation. | The pin is the version; no registry ceremony per change (RESEARCH-01 §1.1). |
| O3 | A reusable workflow shipped by `NevrLabs/strata` builds and deploys a site, in the pattern of `.github/workflows/sync.yml`. | Already the repo's proven pattern (`.github/workflows/sync.yml:60-65` checks out the pinned product commit). |
| O4 | The landing page is a designed page in the site repository's code; each deployment serves either it or the redirect to `/docs/`. | Owner: "Strata itself should have the ability to build the frontend"; "strata.nevrlabs.com with good landing page". |
| O5 | The personal wiki stays in this repository under `sites/wiki/`; its domain and deployment do not change. `NevrLabs/strata-site` is the separate example. | Owner: "we'll keep NevrLabs/Strata as the source code and we'll have NevrLabs/strata-site for the example of a Strata repo." |
| O6 | One sign-in project per site in the identity provider, as today. | `OIDC_PROJECT_ID` is already per install (`wrangler.jsonc:9`). |
| O7 | The site repository holds its own scoped Cloudflare token as a secret. | As this repository does today (`.github/workflows/deploy.yml:20-21`). |
| O8 | Git sync exists from day one: a site's docs are Markdown in its repository, pushed by the sync workflow. The package ships the Worker entry and its scheduled handler. | `src/worker.ts:1-19`. |

**Why not Cloudflare Workers Builds.** It can do all of this, but its API "requires requests to act on behalf of a Cloudflare user. An account-owned API token does not represent a user, so the Builds API returns `Invalid token`" (https://developers.cloudflare.com/workers/ci-cd/builds/api-reference/), so a site would need a person's token instead of the scoped account token of O7; connecting the repository also needs the Cloudflare GitHub App installed in a browser (same page); and it has no migration step, so `wrangler d1 migrations apply` would have to ride inside the build command (RESEARCH-01 §2.1). Revisit when a non-technical site owner must deploy without GitHub Actions.

**Why not Alchemy.** The current release is `2.0.0-beta.88` (https://registry.npmjs.org/alchemy, `dist-tags.latest`). Its Astro resource "injects" its own Cloudflare adapter and "Declaring an `adapter` in `astro.config.*` fails the build" (https://alchemy.run/cloudflare/frontend/astro/), while Strata needs the site's own adapter plus a custom Worker entry for `scheduled` (`src/worker.ts:11`, `wrangler.jsonc:3`). It records migrations in `__alchemy_migrations` (https://alchemy.run/cloudflare/data/d1/) instead of Wrangler's table, so the live wiki would have two bookkeepers. Revisit when it leaves beta and can carry a custom entry.

## 1. What a site repository is

`NevrLabs/strata-site` (does not exist yet: `gh repo view NevrLabs/strata-site` answered "Could not resolve", read 2026-12-10) holds exactly these files:

```
strata-site/
  package.json
  pnpm-workspace.yaml            allows the git dependency's build, see U1
  astro.config.mjs
  wrangler.jsonc
  src/content.config.ts          the empty collection Starlight requires
  src/env.d.ts
  src/pages/index.astro          the landing page (this site uses home: 'site')
  src/components/Landing/*.astro the landing page's parts
  src/styles/site.css            the site's look (Starlight customCss)
  public/_headers
  docs/**/*.md                   the site's documentation, pushed by sync
  .github/workflows/sync.yml     caller of NevrLabs/strata sync.yml
  .github/workflows/deploy.yml   caller of NevrLabs/strata site-deploy.yml
```

`package.json`:

```json
{
  "name": "strata-site",
  "private": true,
  "type": "module",
  "scripts": { "dev": "astro dev", "build": "astro build", "check": "astro check" },
  "dependencies": {
    "@nevrlabs/strata": "github:NevrLabs/strata#<40-hex sha>",
    "@astrojs/cloudflare": "^14.4.10",
    "@astrojs/starlight": "^0.43.2",
    "astro": "^7.4.14"
  },
  "devDependencies": { "@astrojs/check": "^0.9.12", "typescript": "^6.0.3", "wrangler": "^4.172.0" }
}
```

The ranges copy today's (`package.json:16-29`).

`astro.config.mjs` (the shape of `astro.config.mjs:1-29`, importing the package instead of `./src/plugin/index.ts`):

```js
// @ts-check
import cloudflare from '@astrojs/cloudflare';
import starlight from '@astrojs/starlight';
import { defineConfig } from 'astro/config';
import { strata } from '@nevrlabs/strata';

export default defineConfig({
  output: 'server',
  adapter: cloudflare(),
  prefetch: false,
  session: false,
  integrations: [
    starlight({
      title: 'Strata',
      prerender: false,
      pagefind: false,
      disable404Route: true,
      customCss: ['./src/styles/site.css'],
      components: {
        Search: '@nevrlabs/strata/components/Search.astro',
        SocialIcons: '@nevrlabs/strata/components/SignIn.astro',
      },
      plugins: [strata({ levels: ['Public', 'Internal', 'Confidential', 'Restricted'], home: 'site' })],
    }),
  ],
});
```

A bare specifier in `components` works: Starlight turns each entry into `export { default } from <id>` and only resolves ids starting with `.` against the root (`@astrojs/starlight@0.43.2` `dist/integrations/vite-virtual-modules.js:21,38`, read from https://unpkg.com/@astrojs/starlight@0.43.2/dist/integrations/vite-virtual-modules.js).

`wrangler.jsonc` (the shape of `wrangler.jsonc:1-23`):

```jsonc
{
  "name": "strata-nevrlabs",
  "main": "@nevrlabs/strata/worker",
  "compatibility_date": "2026-12-01",
  "compatibility_flags": ["nodejs_compat"],
  "vars": {
    "OIDC_ISSUER": "https://<issuer>",
    "OIDC_CLIENT_ID": "<from checklist step 6>",
    "OIDC_PROJECT_ID": "<from checklist step 6>",
    "OIDC_AGENT_CLIENT_IDS": ""
  },
  "d1_databases": [{
    "binding": "DB", "database_name": "strata-nevrlabs", "database_id": "<from step 3>",
    "migrations_dir": "node_modules/@nevrlabs/strata/migrations"
  }],
  "r2_buckets": [{ "binding": "FILES", "bucket_name": "strata-nevrlabs-files" }],
  "routes": [{ "pattern": "strata.nevrlabs.com", "custom_domain": true }],
  "triggers": { "crons": ["*/10 * * * *"] },
  "secrets": { "required": ["OIDC_CLIENT_SECRET", "SESSION_SECRET", "OPERATOR_TOKEN"] }
}
```

`secrets.required` makes `wrangler deploy` "fail with a clear error if any required secrets are not configured" (https://developers.cloudflare.com/workers/configuration/secrets/).

`src/pages/index.astro` — the landing page. It is an ordinary Astro page; it may wrap itself in `StarlightPage` with `template: 'splash'`, "a wider layout without any sidebars designed for landing pages" (https://starlight.astro.build/reference/frontmatter/), or draw its own markup:

```astro
---
import StarlightPage from '@astrojs/starlight/components/StarlightPage.astro';
import Hero from '../components/Landing/Hero.astro';
import Steps from '../components/Landing/Steps.astro';
---
<StarlightPage frontmatter={{ title: 'Strata', template: 'splash' }}>
  <Hero />
  <Steps />
</StarlightPage>
```

Its look comes from the approved site mockup (`/home/rpw/.cache/strata-lanes/site-mockup/`, lane M1), which is still under review; this document fixes only where the page lives. The CSP rule applies to it: an inline script needs a hash in the package's fixed list (`src/csp.ts:8-20`), so a landing page uses no inline script (Astro may inline a small processed script, https://docs.astro.build/en/guides/client-side-scripts/ "Automatic inlining"; a site that needs a script serves it as a file).

`docs/` — Markdown with `title`, `level`, `order` frontmatter, the three fields the sync reads (`src/sync/reconcile.ts:148-153`). A file without `level:` publishes at the top level (README.md:32).

`.github/workflows/sync.yml` (the README's caller, `README.md:13-26`):

```yaml
on: { push: { branches: [main] } }
jobs:
  sync:
    uses: NevrLabs/strata/.github/workflows/sync.yml@<sha>
    with: { docs-dir: docs/, path-prefix: '' }
    secrets:
      STRATA_URL: ${{ secrets.STRATA_URL }}
      STRATA_SYNC_TOKEN: ${{ secrets.STRATA_SYNC_TOKEN }}
```

`.github/workflows/deploy.yml`:

```yaml
on:
  pull_request:
  push: { branches: [main] }
  workflow_dispatch:
jobs:
  site:
    uses: NevrLabs/strata/.github/workflows/site-deploy.yml@<same sha as package.json>
    with:
      deploy: ${{ github.event_name != 'pull_request' }}
    secrets:
      CLOUDFLARE_API_TOKEN: ${{ secrets.CLOUDFLARE_API_TOKEN }}
      CLOUDFLARE_ACCOUNT_ID: ${{ secrets.CLOUDFLARE_ACCOUNT_ID }}
      OIDC_CLIENT_SECRET: ${{ secrets.OIDC_CLIENT_SECRET }}
      SESSION_SECRET: ${{ secrets.SESSION_SECRET }}
      OPERATOR_TOKEN: ${{ secrets.OPERATOR_TOKEN }}
```

Secrets are named, never `inherit`: the called workflow then sees only these five, not the site's sync token. The same sha pins the workflow and the package; the workflow fails if they differ (§4, step 3).

## 2. The package

### 2.1 Layout after the change

The repository root is the package `@nevrlabs/strata` and the pnpm workspace root; `src/` stays where it is.

```
package.json                 name @nevrlabs/strata, exports, files, peers
pnpm-workspace.yaml          packages: [sites/*]
src/                         the product, shipped as source (unchanged paths)
  plugin/index.js            config-time entry, JavaScript (was index.ts)
  plugin/config.js           (was config.ts)
  auth/routes/index.js       (was index.ts)
  worker.ts                  the Worker entry, exported as ./worker
  components/*.astro         exported as ./components/*
migrations/                  shipped
sites/wiki/                  the personal wiki, an ordinary site (§3)
test/, scripts/, eslint.config.mjs, vitest.config.ts, tsconfig.json   product tooling
.github/workflows/ci.yml, sync.yml, site-deploy.yml (new), deploy.yml (now a caller)
```

### 2.2 The one module Node loads must be JavaScript — and it is written as JavaScript

A site's `astro.config.mjs` is loaded by Node: Astro imports a `.js/.mjs` config with plain `import()` (`packages/astro/src/core/config/vite-load.ts:20-22` at withastro/astro `5083c654`, https://raw.githubusercontent.com/withastro/astro/5083c6540cfe47fb9658ce71f424a3a03448ffaf/packages/astro/src/core/config/vite-load.ts). Node "refuses to handle TypeScript files inside folders under a `node_modules` path" (https://nodejs.org/docs/latest-v22.x/api/typescript.html, "Type stripping in dependencies"). So everything the config imports at load time must be JavaScript. That graph is three files: `src/plugin/index.ts` imports `../auth/routes` and `./config` (`src/plugin/index.ts:1-4`); `config.ts` and `auth/routes/index.ts` import nothing.

**Decision: rename those three files to `.js` with `// @ts-check` and JSDoc types, and give their relative imports explicit extensions (`'../auth/routes/index.js'`, `'./config.js'`).** RESEARCH-01 §1.5 proposed an esbuild bundle produced by a `prepare` script. I take the smaller path, for three reasons:

1. No build step, no `dist/`, no `esbuild` dependency, no `prepare`. The research's own risk 1 ("forgetting `prepare` breaks every site's config load") disappears.
2. pnpm 10.26 and later block a git-hosted dependency's `prepare` "unless they are explicitly allowed in `onlyBuiltDependencies` (or `allowBuilds`)" (https://pnpm.io/blog/releases/10.26). CI uses pnpm 10 (`.github/workflows/ci.yml:18-20`), whose newest release is 10.34.10 (https://registry.npmjs.org/pnpm `latest-10`, read 2026-12-10). A package with no install script is untouched by that rule.
3. `import.meta.url` keeps pointing at the real file, so the route bases at `src/plugin/index.ts:14` and `src/auth/routes/index.ts:7` stay correct. **The `src/auth/routes/index.ts` change the research names (`authRoutes(base)`, RESEARCH-01 §1.3) is therefore not needed**: it was only needed because a bundle moves the file. The file is renamed and its body is unchanged.

The `.js` files are still type-checked: Astro's base tsconfig sets `allowJs` (https://raw.githubusercontent.com/withastro/astro/5083c6540cfe47fb9658ce71f424a3a03448ffaf/packages/astro/tsconfigs/base.json), the repo extends it (`tsconfig.json:2`), and `// @ts-check` turns on checking per file (https://www.typescriptlang.org/docs/handbook/intro-to-js-ts.html). ESLint already lints `.js` under `src/` (`eslint.config.mjs:16,52`).

### 2.3 What ships as source

Everything else stays `.ts`/`.astro` and is compiled by Vite inside the site's build: routes are injected as file paths (`src/plugin/index.ts:43-62`), and the Cloudflare adapter forces `ssr.noExternal = true` so package sources are bundled into the Worker (RESEARCH-01 §1.6, source [6]). Starlight ships the same way: its `exports` maps `./components` to `./dist/components.ts` and `./routes/*` to `.astro` files (https://unpkg.com/@astrojs/starlight@0.43.2/package.json).

### 2.4 `package.json`

```json
{
  "name": "@nevrlabs/strata",
  "version": "0.7.0",
  "type": "module",
  "exports": {
    ".": "./src/plugin/index.js",
    "./worker": "./src/worker.ts",
    "./components/*": "./src/components/*",
    "./env": "./src/env.d.ts",
    "./package.json": "./package.json"
  },
  "files": ["src", "migrations"],
  "peerDependencies": {
    "astro": "^7.4.14",
    "@astrojs/starlight": "^0.43.2",
    "@astrojs/cloudflare": "^14.4.10"
  },
  "dependencies": { "jose": "^6.3.1", "markdown-it": "^15.0.3" },
  "devDependencies": { "...": "today's devDependencies (package.json:22-30) plus the three peers" },
  "scripts": { "check": "astro sync && astro check", "test": "vitest run", "lint": "eslint .", "guards": "node scripts/guards.mjs", "types": "wrangler types" }
}
```

`files` decides what is packed and `exports` what can be imported (https://docs.npmjs.com/cli/v11/configuring-npm/package-json). `private: true` (`package.json:4`) is dropped: it only stops `npm publish` ("npm will refuse to publish it", same page), and nothing publishes until O2's trigger; that it is irrelevant to git installs is **U2**. The `dev`/`build` scripts move to `sites/wiki` (`package.json:7-8`).

### 2.5 The Worker entry inside the package

`wrangler.jsonc` `main` becomes the package subpath `@nevrlabs/strata/worker`. Astro's Cloudflare adapter "relies on the Cloudflare Vite plugin" (https://docs.astro.build/en/guides/integrations-guide/cloudflare/, "Changed: Deploy to Cloudflare Environment"), and that plugin supports "packages and virtual modules in the `main` field of the Worker config" (workers-sdk commit `0837a8d`, https://github.com/cloudflare/workers-sdk/commit/0837a8d4e406809e388dc06ad0b26a77b350f7b4). The adapter documents that a custom entry goes in Wrangler's `main` and imports `handle` from `@astrojs/cloudflare/handler` (same Astro page, "Changed: Custom entrypoint API"), which is what `src/worker.ts:1-19` is. That the combination builds end to end is **U3**; the fallback is a one-line `src/worker.ts` in the site: `export { default } from '@nevrlabs/strata/worker';`.

### 2.6 Migrations reach the site's database

`migrations_dir` is resolved with `path.resolve(projectPath, migrationsDir)` where `projectPath` is the directory of the Wrangler config (`packages/wrangler/src/d1/migrations/helpers.ts:68,175` and `packages/workers-utils/src/d1-migrations.ts:45` at workers-sdk `8ec5f3dd`, wrangler 4.173.1, https://raw.githubusercontent.com/cloudflare/workers-sdk/8ec5f3dd6ed1492198b961ce5ebe51b269fecb86/…). A relative path into `node_modules` is therefore an ordinary directory to Wrangler. **Decision: `"migrations_dir": "node_modules/@nevrlabs/strata/migrations"`** — no copy step (RESEARCH-01 §1.7's option (b), now read in the source; its U3 becomes a run check, **U4**). Applied migrations are tracked by file name in the site's `d1_migrations` table (`helpers.ts:238-251`), so moving the folder does not re-run anything as long as names stay `0001_…`–`0008_…`.

Rule for the package from v0.7: **a migration must leave the previous Strata commit working** (add columns and tables; never drop or rename in the same release), because a deploy applies migrations before the new Worker version is live (§4) and a rollback reverts code but not schema. `migrations/0008_push_sync.sql:37-38` (drop and rename) would break this rule today; it is already applied everywhere (`Apply D1 migrations` log of run 48420863744: "No migrations to apply").

### 2.7 Correction to `docs/design.md`

`docs/design.md:16` shows `cloudflare({ workerEntryPoint: { path: 'src/worker.ts' } })`, which the adapter removed ("If you were using a custom `workerEntryPoint` configuration in the adapter options, this has been removed", https://docs.astro.build/en/guides/integrations-guide/cloudflare/). The code already does it the current way (`astro.config.mjs:14`, `wrangler.jsonc:3`). PR S1 corrects the snippet to `adapter: cloudflare()` plus `"main"` in Wrangler; this lane does not edit `docs/design.md`.

## 3. Every file that moves, is added or is deleted

| Path at `65024ec` | After | Its tests and guards |
|---|---|---|
| `src/plugin/index.ts` | `src/plugin/index.js` (`@ts-check`, explicit `.js` imports) | `test/plugin/config.test.ts:6` imports `../../src/plugin/index` — extensionless, Vite resolves `.js` (https://vite.dev/config/shared-options `resolve.extensions`), unchanged |
| `src/plugin/config.ts` | `src/plugin/config.js` | `vitest.config.ts:4`, `test/plugin/config.test.ts:5`: unchanged imports |
| `src/auth/routes/index.ts` | `src/auth/routes/index.js` (body unchanged) | eslint override `src/auth/routes/**` (`eslint.config.mjs:68`) still matches |
| `package.json` | rewritten as §2.4 | — |
| new `pnpm-workspace.yaml` | `packages: [sites/*]`; the root package "is always included" (https://pnpm.io/settings) | — |
| `astro.config.mjs` | `sites/wiki/astro.config.mjs`, `:6` imports `@nevrlabs/strata`, components via the package, `home: 'docs'` | guards: `scripts/guards.mjs:24` lists `astro.config.mjs` → `sites/wiki/astro.config.mjs` |
| `wrangler.jsonc` | `sites/wiki/wrangler.jsonc`; `name`, ids, route, cron verbatim (`wrangler.jsonc:2-22`); `main` per §2.5; `migrations_dir` per §2.6; `secrets.required` | — |
| `src/pages/index.astro` | deleted; the redirect becomes the plugin's `home: 'docs'` route (§6) | smoke gains `/` → 302 `/docs/` |
| `src/content.config.ts`, `src/content/docs/.gitkeep` | `sites/wiki/src/…` | — |
| `src/env.d.ts` | stays (package types, exported as `./env`), minus its first line (`src/env.d.ts:1`, a reference to the repo's own `.astro/types.d.ts`, which does not exist inside `node_modules`); `sites/wiki/src/env.d.ts` = that reference plus `/// <reference types="@nevrlabs/strata/env" />` | `astro check` runs in both roots |
| `public/_headers` | `sites/wiki/public/_headers` | — |
| new `sites/wiki/package.json` | `"@nevrlabs/strata": "workspace:*"` plus the three peers, wrangler, @astrojs/check | the in-repo site always builds the commit under test, which is the point of keeping it here |
| `.github/workflows/deploy.yml` | becomes the wiki's caller: `uses: ./.github/workflows/site-deploy.yml` with `working-directory: sites/wiki`; a local reference runs "from the same commit as the caller" (https://docs.github.com/en/actions/how-tos/reuse-automations/reuse-workflows) | `scripts/guards.mjs:85` reads `deploy.yml` for the `STRATA_GH_*` names → reads `site-deploy.yml` |
| new `.github/workflows/site-deploy.yml` | the reusable build and deploy (§4) | guard 5 moves here |
| `.github/workflows/ci.yml` | package job unchanged (types, check, lint, guards, test: `ci.yml:29-42`); build, local migrations, smoke and bundle size (`ci.yml:44-67`) get `working-directory: sites/wiki`; the migration command uses the binding `DB` instead of `strata-wiki` (`ci.yml:48`; the argument is "The name or binding of the DB", https://developers.cloudflare.com/workers/wrangler/commands/d1/) | bundle-size step reads `sites/wiki/deploy.log` and `sites/wiki/dist` |
| new CI step "package loads from node_modules" | `pnpm pack`, install the tarball into a scratch project with the three peers, `node -e "import('@nevrlabs/strata').then(m => { if (typeof m.strata !== 'function') process.exit(1) })"` | the test that fails if any config-time file is TypeScript (§2.2) |
| `scripts/smoke.sh` | runs from `sites/wiki`; `strata-wiki` / `strata-wiki-files` (`scripts/smoke.sh:15,19,194`) become `DB` and `${BUCKET:-strata-wiki-files}`; `test/fixtures/seed.sql` and `scripts/csp-hashes.mjs` (`:15,213`) addressed as `../../…` | every existing check keeps its assertion |
| `scripts/guards.mjs` | `sources` (`:24`) adds `sites/*/src`; K1 scan (`:72-80`) covers site code too, with the same exceptions | the K1 fixture proof (`:47-69`) unchanged |
| `eslint.config.mjs` | `files` at `:52` adds `sites/**/*.${EXT}`; ignores (`:25-34`) add `sites/*/dist/**`, `sites/*/.astro/**`, `sites/*/.wrangler/**` | K1 rules then apply to site code |
| `AGENTS.md` | layout block (`AGENTS.md:15-27`) updated; `src/pages/_strata/` (`:24`) was already wrong (routes live in `src/plugin/routes/`) | — |
| `README.md` | adds "Make a site" pointing at `NevrLabs/strata-site` | — |

Deleted: `src/pages/index.astro` only. Nothing else.

## 4. Build and deploy

### 4.1 `site-deploy.yml`

```yaml
on:
  workflow_call:
    inputs:
      working-directory: { type: string, default: '.' }
      deploy: { type: boolean, default: true }
    secrets:
      CLOUDFLARE_API_TOKEN: { required: false }   # absent on fork PRs
      CLOUDFLARE_ACCOUNT_ID: { required: false }
      OIDC_CLIENT_SECRET: { required: false }
      SESSION_SECRET: { required: false }
      OPERATOR_TOKEN: { required: false }
      STRATA_GH_APP_ID: { required: false }        # optional cron pull, all three or none
      STRATA_GH_APP_PRIVATE_KEY: { required: false }
      STRATA_GH_INSTALLATION_ID: { required: false }
permissions: { contents: read }
jobs:
  site:
    runs-on: ubuntu-latest
    timeout-minutes: 20
    concurrency: { group: 'strata-deploy-${{ github.repository }}-${{ inputs.deploy }}', cancel-in-progress: false }
    defaults: { run: { working-directory: '${{ inputs.working-directory }}' } }
```

Steps, in order:

1. `actions/checkout` the site; `pnpm/action-setup` (10), `setup-node` (22), as `deploy.yml:23-31`.
2. `pnpm install --frozen-lockfile` in a site repository (a site commits its lockfile); `--no-frozen-lockfile` for `sites/wiki` until this repo commits one (`ci.yml:26`).
3. **Pin check.** For a caller in another repository, read `job.workflow_sha` (the called workflow's commit, as `sync.yml:63` uses it) and compare it with the commit the lockfile resolved for `@nevrlabs/strata`; fail if they differ. Skipped when `job.workflow_repository` is the caller's own repository (the wiki builds the workspace copy). This is what makes "deploy site X at Strata Y" one sha.
4. `pnpm exec wrangler types`, `pnpm exec astro check`, `pnpm exec astro build`.
5. `pnpm exec wrangler deploy --dry-run --outdir .worker-snapshot` — the bundle compiles with real bindings config. **A pull request stops here** (`deploy: false`): nothing on Cloudflare changes, and no Cloudflare secret is needed, which matters because "secrets are not passed to the runner when a workflow is triggered from a forked repository" (https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows).
6. `pnpm exec wrangler d1 migrations apply DB --remote`.
7. Write the three Worker secrets (plus the GitHub App trio when all three are set, the rule of `deploy.yml:60-85`) to `$RUNNER_TEMP/secrets.json` with mode 600; fail on any empty required value (`deploy.yml:50-52`).
8. `pnpm exec wrangler deploy --secrets-file "$RUNNER_TEMP/secrets.json" --tag "strata-${STRATA_SHA:0:12}" --message "site ${GITHUB_SHA}"`; delete the file in an `always()` step. `--secrets-file` uploads secrets "alongside the deployment … Existing secrets not included in the file are preserved", and `--tag`/`--message` label the version (https://developers.cloudflare.com/workers/wrangler/commands/workers/, `deploy`).

Step 8 replaces today's three `wrangler secret put` calls (`deploy.yml:53-55`). Each of those "creates a new version of the Worker and deploys it immediately" (https://developers.cloudflare.com/workers/configuration/secrets/), so today a secret change goes live on the *old* code before the new code is deployed; with the secrets file, code and secrets land as one version.

### 4.2 Pull request versus push to main

| Event | Runs | Cloudflare state |
|---|---|---|
| `pull_request` | steps 1–5 | unchanged |
| `push` to `main`, `workflow_dispatch` | steps 1–8 | new version at 100% |

A re-run of a failed run uses "the same `GITHUB_SHA`" (https://docs.github.com/en/actions/how-tos/manage-workflow-runs/re-run-workflows-and-jobs), so re-running deploys the same commit.

Preview deployments (Cloudflare Worker Previews, https://developers.cloudflare.com/workers/previews/) are **later**: a preview "do[es] not inherit production settings", so each needs its own D1 and R2 bindings and its own secrets (https://developers.cloudflare.com/workers/previews/configuration/), and a preview against the production D1 would let unreviewed code read classified pages.

### 4.3 A failed build leaves the live site untouched

Steps 1–5 change nothing remote. A failure in step 6 leaves the old version serving on a schema that §2.6's rule keeps compatible. A failure in step 8 has, by §2.6, applied only additive migrations, so the old version keeps working. Only step 8 changes what is served.

### 4.4 Rollback

`wrangler rollback [VERSION_ID] --message "…"` deploys an earlier version; without an id it takes "the version uploaded before the latest version" (https://developers.cloudflare.com/workers/wrangler/commands/workers/, `rollback`). Limits: only "the 100 most recently published versions", and not across a deleted binding (https://developers.cloudflare.com/workers/configuration/versions-and-deployments/rollbacks/). A rollback restores code and the secrets of that version, never D1 data; data goes back with D1 Time Travel (`docs/design.md:164`). The version tag from step 8 tells which Strata commit each version ran. A rollback is a person's command with the site's token; the site's next push to `main` deploys forward again.

## 5. First site checklist: `strata.nevrlabs.com`

`nevrlabs.com` is served by Cloudflare name servers (`dig NS nevrlabs.com` → `melinda`/`sterling.ns.cloudflare.com`, the same pair as `entelechia.cloud`, 2026-12-10); whether it is in the same Cloudflare account as the wiki is **U5**. `strata.nevrlabs.com` has no record yet. The NevrLabs organisation allows all actions and reusable workflows (`gh api orgs/NevrLabs/actions/permissions`: `allowed_actions: all`), and `NevrLabs/strata` is public, so a caller needs no access setting (the Access policy "only applies to internal and private repositories", `gh api repos/NevrLabs/strata/actions/permissions/access`).

In order (👤 = a person in a browser):

1. **Merge S1–S3** (§10), and note the merge sha `<S>` of S3.
2. **Repository.** `gh repo create NevrLabs/strata-site --public`; push §1's files with `<S>` in `package.json` and both callers. (Owner's action; this lane creates nothing.)
3. **D1.** `npx wrangler d1 create strata-nevrlabs` — "provides the binding and UUID that you will put in your config file" (https://developers.cloudflare.com/d1/wrangler-commands/); id into `wrangler.jsonc`.
4. **R2.** `npx wrangler r2 bucket create strata-nevrlabs-files` (https://developers.cloudflare.com/r2/buckets/create-buckets/).
5. 👤 **Cloudflare token.** An account API token, which "act[s] as [a] service principal" suited to CI (https://developers.cloudflare.com/fundamentals/api/get-started/account-owned-tokens/), scoped to Workers Scripts Edit, D1 Edit, Workers R2 Storage Edit, and the `nevrlabs.com` zone for the custom domain. Created in the dashboard. Its exact permission names are **U6**.
6. 👤 **Sign-in project.** In the identity provider, a new project with the roles of the Zitadel preset (`src/auth/claims.ts:72-83`) and a Web application, redirect URI `https://strata.nevrlabs.com/_strata/callback` (`src/auth/routes/index.ts:11`) and post-logout URI `https://strata.nevrlabs.com/` (`src/auth/routes/logout.ts:45`); "PKCE recommended" (https://zitadel.com/docs/guides/manage/console/applications). Client id and project id into `wrangler.jsonc` vars. Which IdP instance holds it is an open question (§11, Q1).
7. **Repository secrets.** `gh secret set -R NevrLabs/strata-site` for `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `OIDC_CLIENT_SECRET`, `SESSION_SECRET` (`openssl rand -base64 32`; at least 32 characters, `src/auth/config.ts:30,37`), `OPERATOR_TOKEN`. Each value piped from where it is made, never printed.
8. **First deploy.** `gh workflow run deploy.yml -R NevrLabs/strata-site --ref main`. The deploy creates the Worker, applies migrations 0001–0008 (0002 seeds one public page, `migrations/0002_seed.sql:1-3`), and attaches the domain; custom domains "create DNS records and issue necessary certificates" (https://developers.cloudflare.com/workers/configuration/routing/custom-domains/). Proof: the log lists the eight migrations with ✅ and a `Current Version ID`.
9. **Verify.** `curl -sI https://strata.nevrlabs.com/` → 200 (the landing page, `home: 'site'`); `/docs/` → 200; `/_strata/login` → 302; one admin route byte-identical to an unmatched one (skill rule "guarded routes are proven byte-wise").
10. **Sync source.** `POST https://strata.nevrlabs.com/_strata/admin/sync-sources` with the operator token, body `{ "name": "strata-site", "path_prefix": "" }` (`README.md:28`); the returned token goes straight into `gh secret set STRATA_SYNC_TOKEN`, and `STRATA_URL` = `https://strata.nevrlabs.com`.
11. **First sync.** Push to `docs/`; the run log ends `finish: 0 archived, 0 remaining` and the applied count equals the Markdown file count.

Browser steps in total: 5 and 6. Nothing else needs a dashboard.

## 6. The home rule

**Astro's behaviour.** When a project file and an injected route define the same static route, Astro warns: "The route "/…" is defined in both … A static route cannot be defined more than once" and "A collision will result in a hard error in following versions of Astro" (`packages/astro/src/core/routing/create-manifest.ts:629-655` at `5083c654`, https://raw.githubusercontent.com/withastro/astro/5083c6540cfe47fb9658ce71f424a3a03448ffaf/packages/astro/src/core/routing/create-manifest.ts; the unit test "report colliding static routes" covers exactly an injected route against `src/pages`). The routing guide says only that configured redirects lose to page files (https://docs.astro.build/en/guides/routing/, "Configured Redirects"); a page-versus-injected tie is not documented beyond that warning. Starlight's own `[...slug]` (`@astrojs/starlight@0.43.2 dist/index.js:42-45`) also matches `/`, but a static route sorts before a rest route (https://docs.astro.build/en/guides/routing/, "Route Priority Order"), which is why `src/pages/index.astro:2-3` works today.

**Rule.** One plugin option, `strata({ home })`:

- `home: 'docs'` (the default): the plugin injects `/` → 302 `/docs/`, the redirect today's `src/pages/index.astro:3` does. The site must not have `src/pages/index.*`.
- `home: 'site'`: the plugin injects nothing at `/`; the site's `src/pages/index.astro` is the landing page and must exist.

The plugin enforces it in `astro:routes:resolved`, whose routes carry `origin` `'project'` or `'external'` (https://docs.astro.build/en/reference/integrations-reference/, `RouteData.origin`): with `'docs'` a project route at `/` fails the build; with `'site'` a missing one fails it. So `/` never has two owners and Astro's future hard error never applies. `sites/wiki` uses `'docs'`; `strata-site` uses `'site'`.

## 7. The dashboard

In v0.7 the service's dashboard is **the admin panel of §12 on each site** (`606e:188-1284`, screens at `606e:201-216`, build order A1–A8 at `606e:1214-1240`), at `/_strata/admin` of that site, gated by `space:manage`. Nothing of §12 is restated here.

What a Mintlify dashboard does that §12 does not:

| Mintlify | Source | v0.7? | Why |
|---|---|---|---|
| Deployment history ("Publishes"), manual redeploy, rollback to an earlier build | https://www.mintlify.com/docs/deploy/deployments, https://www.mintlify.com/docs/deploy/rollbacks | **Partly.** One line in Settings (§12.7): the running Worker version, its tag (Strata commit) and message (site commit), read through the `version_metadata` binding (https://developers.cloudflare.com/workers/runtime-apis/bindings/version-metadata/). No deploy list or button. | The list lives in GitHub Actions and Cloudflare; reading it needs a credential in the Worker, which today holds none for either (design §6, "the wiki holds no git credentials"). The line costs one binding and answers "what is live". Rollback stays the `wrangler` command (§4.4). |
| Preview deployments for pull requests | https://www.mintlify.com/docs/deploy/preview-deployments | Later | Needs isolated D1/R2/secrets per preview (§4.2). |
| Analytics: traffic, search, feedback | https://www.mintlify.com/docs/analytics | Later | Per-reader read logging beyond K12's top-level audit is a privacy decision the owner has not made; aggregated counts need new storage. |
| Members: invite, change roles | https://www.mintlify.com/docs/dashboard/members | No, by design | Roles come from the IdP (design §5); People (§12.6) is a read-only mirror. Inviting belongs to the IdP's console. |
| Web editor with navigation editing and publish-to-git | https://www.mintlify.com/docs/editor, https://www.mintlify.com/docs/editor/pages | Editor: §8. Navigation: no separate editor | The sidebar is derived from page paths and `order` (`docs/design.md:76`); changing `order` is an edit. Publishing back to git is a non-goal ("Export to git", `docs/design.md:39`). |

Out of v0.7 and kept possible: a dashboard across sites (O1). Each site already exposes a bearer API (`/_strata/api/*`, `src/auth/index.ts:145`); a later cross-site view reads each site through it and needs no shared database.

## 8. Editing

Constraint: **Markdown is the stored form and the interchange with git.** The sync pushes Markdown (`scripts/strata-sync.mjs`), the store keeps `body_md` (`docs/design.md:94`), and a synced page is read-only on the web (`src/store/write.ts:172`). Any editor is judged on its Markdown round trip first.

> **[SLOT — EDITOR]** The editor is chosen by `RESEARCH-02-editor.md`, which is still being written. This section does not choose one. When it lands, this slot names the editor, its round-trip result on this repository's own docs, its bundle cost, and how it loads under the §8 CSP.

## 9. Controls

| ID | After this work |
|---|---|
| K1 | Unchanged rule. Lint and guard scope widen to `sites/**` (§3); `src/` paths do not move, so `eslint.config.mjs:61` and `scripts/guards.mjs:72` keep their exceptions. |
| K2 | Unchanged; smoke runs from `sites/wiki`. The site's landing page is not a page route and renders no D1 content. |
| K3 | Unchanged. |
| K4 | Unchanged for stored pages. A site's own `.astro` pages are code the site owner writes, reviewed in their repository. |
| K5 | Unchanged: the middleware sets `private, no-store` on every Worker response (`src/middleware.ts:27`), the landing page included. |
| K6 | Unchanged. |
| K7 | Unchanged. |
| K8 | Unchanged. |
| K9 | Unchanged. |
| K10 | Unchanged; `public/_headers` moves to each site, which then owns it. |
| K11 | Unchanged. |
| K12 | Unchanged; `scripts/guards.mjs:37-45` keeps scanning `src/` and adds `sites/*/src`. |
| K13 | Unchanged. |
| K14 | Unchanged. |
| K15 | Unchanged in code. The `OPERATOR_TOKEN` now lives per site, in that site's repository secrets and Worker; `secrets.required` makes a deploy without it fail (§1). |

§8 (CSP) gains one sentence: a site's own inline script needs its hash added to the package list, so sites ship scripts as files.

## 10. Build order

Each is one pull request, one review, CI green as it stands. §12's A1–A8 are independent of S1–S3 except S4.

| PR | Scope | Test that proves it |
|---|---|---|
| **S1** package shape | §2.2 renames and `@ts-check` JSDoc; `package.json` as §2.4 (still the install: `astro.config.mjs:6` imports `./src/plugin/index.js`); `docs/design.md:16` correction | New CI step "package loads from node_modules" (§3); existing CI unchanged |
| **S2** home rule | `home` option and the `astro:routes:resolved` check (§6); `src/pages/index.astro` deleted, `home: 'docs'` | `test/plugin/home.test.ts`: `'docs'` with a project `/` throws, `'site'` without one throws, `'docs'` injects exactly one `/`; smoke: `/` → 302 `/docs/` |
| **S3** move the wiki into `sites/wiki` (**risky**) | every row of §3 not in S1/S2; `site-deploy.yml`; `deploy.yml` as caller | PR: the whole CI on `sites/wiki` incl. smoke and dry-run. After merge: deploy log shows "No migrations to apply", `Current Version ID`, `wiki.entelechia.cloud` custom domain; `curl` `/` 302, `/docs/` 200, `/_strata/login` 302 |
| **S4** version line | `version_metadata` binding in both Wrangler configs; one row in §12.7 Settings; after A7 | `test/http/admin-settings.test.ts` gains: the payload carries the version id, tag and message and nothing else from the binding |
| **S5** `strata-site` | in `NevrLabs/strata-site`, the checklist of §5 | §5 steps 8–11 |

**Why S3 is the risky one and how it rolls back.** It changes where the live wiki builds from and how it deploys, in one commit, while `name`, D1 id, R2 bucket and route stay identical (`wrangler.jsonc:2-22`). Failure modes: CI green but the deploy job reads the wrong directory, or a secret missing from the new caller. Protection: §4.3 — a build or dry-run failure deploys nothing, and the old version keeps serving. If a bad version does go live: `wrangler rollback` to the previous version id (the last one at `65024ec` is `8a4fb317-ad41-4cce-bb8b-73d35a067aa5`, deploy run 48420863744), then `git revert` the merge and let the restored `deploy.yml` redeploy. No migration ships in S3, so the database needs nothing.

## 11. Open questions for the owner

1. **Q1.** Which identity provider holds `strata.nevrlabs.com`'s sign-in project? Today's issuer is `auth.entelechia.cloud` (`wrangler.jsonc:7`), the owner's personal instance; a NevrLabs product site there ties the product to a personal service.
2. **Q2.** Is `nevrlabs.com` in the same Cloudflare account as `entelechia.cloud` (U5)? If not, the site's token and step 5 belong to another account.
3. **Q3.** Should `strata.nevrlabs.com` have sign-in at all on day one, or serve only public pages (no OIDC vars: sign-in answers "not configured", `src/auth/config.ts:37`) until there are non-public docs? That removes browser step 6.
4. **Q4.** Analytics (§7): is per-page traffic counting acceptable on a classified wiki, and at what granularity?

## 12. Unverified claims

- **U1.** That pnpm installs a `github:` dependency with no install script without any `allowBuilds` entry. §2.2 removes the script so the pnpm 10.26 rule should not apply; not run. `pnpm-workspace.yaml` in §1 is kept for that reason and may be empty.
- **U2.** That dropping `"private": true` has no effect on git installs, and that keeping it would not block them either.
- **U3.** That `"main": "@nevrlabs/strata/worker"` builds through the Astro adapter and Wrangler end to end (§2.5). Supported by the Vite plugin commit, not run. Fallback: a one-line re-export file.
- **U4.** That `wrangler d1 migrations apply DB --remote` with `migrations_dir` inside `node_modules` finds the files when pnpm makes that path a symlink, and that the migrations command reads the user config rather than the build's redirected `dist/server/wrangler.json` (the deploy log shows "Using redirected Wrangler configuration" for `deploy` only).
- **U5.** That `nevrlabs.com` is in the same Cloudflare account as the wiki (only the name servers were read).
- **U6.** The exact permission names an account API token needs for Workers, D1, R2 and a custom domain.
- **U7.** That `// @ts-check` `.js` files pass `astro check` with the repo's strict settings without new errors.
- **U8.** That `astro:routes:resolved` runs during `astro build` early enough to fail the build (the docs say it runs before `astro:config:done`, https://docs.astro.build/en/reference/integrations-reference/).
- **U9.** That `job.workflow_sha` and the lockfile's resolved sha are comparable inside a called workflow in another organisation's repository (the sync workflow proves only a same-repo dispatch, per the skill).
- **U10.** That `secrets.required` and `--secrets-file` are accepted together on a Worker's first deploy, when no secret exists yet.
- **U11.** That Starlight's `template: 'splash'` works through `StarlightPage` with `prerender: false` and Strata's middleware unchanged.
