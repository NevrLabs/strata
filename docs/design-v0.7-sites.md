# Strata v0.7 — Sites and the service

**Status:** designed, not built. Nothing in this document exists in code at `65024ec`.
**Base:** `main` at `65024ec` (product). The admin panel contract is `docs/design.md` §12 on pull request #25 (pin in §7).
**Evidence:** every repository claim names file:line at `65024ec`. Tool claims name the source read on 2026-12-10 or 2026-12-11 UTC; behaviour that decides a design choice was read in the pinned package or tag that the live deploy installs (run 48420863744: Astro 7.4.14, Starlight 0.43.2, `@astrojs/cloudflare` 14.4.10, Wrangler 4.172.1): `https://unpkg.com/<pkg>@<ver>/<path>` for published packages, `https://raw.githubusercontent.com/cloudflare/workers-sdk/wrangler@4.172.1/packages/<path>` for Wrangler (written `wrangler@4.172.1 <path>` below). §12 lists what is proven by reading, within stated bounds, and what stays a gate.
**Research used:** `RESEARCH-01-package-build-deploy.md` (its recommendations are the starting point; where I changed one, the section says why).
**Revision:** fix round 1 after review R1 (REVISE). Every change answers a finding F01–F14 of that review.

## 0. Where each decision comes from

Nothing below is reopened by this document; each item says whose it is.

**Owner decisions**

| # | Decision | Source |
|---|---|---|
| O4 | The landing page is a designed page in the site repository's code; each deployment serves either it or the redirect to `/docs/`, chosen with one setting. The setting's name and values (`home: 'docs' \| 'site'`, §6) are an implementation choice. | The owner's native prompt: "Strata itself should have the ability to build the frontend"; `strata.nevrlabs.com` "with good landing page". |

**Standing owner direction**

| # | Direction | Source |
|---|---|---|
| O8 | Git sync is the Markdown push endpoint, called by a reusable GitHub Actions caller, authorised by one token per source, with no GitHub App. | The product today: push route `src/plugin/index.ts:50-52`, reusable caller `.github/workflows/sync.yml:7-23,73-85`, per-source token `README.md:11,28`. A scheduled pull handler is not part of this direction (§1, §10 S3). |

**Engineering choices of the lane**

| # | Choice | Reason |
|---|---|---|
| O2 | A site depends on the package pinned to a commit (`pnpm add github:NevrLabs/strata#<sha>`); registry publication waits until it is authorised on purpose. | The pin is the version; no registry ceremony per change (RESEARCH-01 §1.1). |
| O3 | A reusable deploy workflow shipped by `NevrLabs/strata` builds and deploys a site. | The pinned-checkout pattern already exists for sync (`.github/workflows/sync.yml:60-65`); the owner's direction covers the reusable **sync** workflow, not a deploy workflow. |
| O6 | A site carries its own sign-in project id. | `OIDC_PROJECT_ID` is one configured value per install (`wrangler.jsonc:9`), which permits separate projects and mandates nothing; whether the example site shares a project or an issuer is Q1 (§11). |
| O7 | A site repository holds its own scoped Cloudflare deploy token as a repository secret. | This repository references such a secret today (`.github/workflows/deploy.yml:20-21`); that proves the secret name, not its owner or scope (U6). |

**Defaults taken after an owner question went unanswered**

| # | Default | Status |
|---|---|---|
| O1 | One deployment per site: its own Worker, D1, R2, domain and dashboard; no shared database; no cross-site manager in v0.7. | The orchestrator's recommended default on a prompt the owner did not answer. It is reversible (nothing multi-site is built) and it is the orchestrator's, not the owner's. §11 asks the owner to confirm it before any production commitment. |

**Open owner decision**

| # | Question | What is on record |
|---|---|---|
| O5 | Where does the personal wiki's site code live? | The owner chose `NevrLabs/strata-site` as the example site repository ("we'll keep NevrLabs/Strata as the source code and we'll have NevrLabs/strata-site for the example of a Strata repo") and called `wiki.entelechia.cloud` the owner's personal wiki. Nothing on record says where the wiki's site code goes. `sites/wiki/` in this repository is this document's proposal, not a decision. S3 (§10) stops at an approval gate on it; §11 asks it first. S1, S2 and the preparation of the example site do not wait for it. |

**Why not Cloudflare Workers Builds.** Its configuration API "requires requests to act on behalf of a Cloudflare user. An account-owned API token does not represent a user, so the Builds API returns `Invalid token`" (https://developers.cloudflare.com/workers/ci-cd/builds/api-reference/), and connecting a repository needs the Cloudflare GitHub App installed in a browser (same page). Both are about setting a build up; the build itself runs with its own "build API token" (https://developers.cloudflare.com/workers/ci-cd/builds/configuration/, the settings table). It has no dedicated migration phase, but its deploy command is customisable and "defaults to `npx wrangler deploy`" (same page), so a migration can run there. The choice of a reusable Actions workflow (O3) is therefore not forced; it keeps one pipeline, with the pin check of §4 step 4, in the source repository, and asks a site repository for no Cloudflare GitHub App. Revisit when a non-technical site owner must deploy without GitHub Actions.

**Why not Alchemy.** The current release is `2.0.0-beta.88` (https://registry.npmjs.org/alchemy, `dist-tags.latest`). Its Astro resource "injects" its own Cloudflare adapter and "Declaring an `adapter` in `astro.config.*` fails the build" (https://alchemy.run/cloudflare/frontend/astro/), while Strata needs the site's own adapter. Its D1 resource records applied files in `__alchemy_migrations`, and its documentation says "A database already migrated with wrangler or drizzle-kit is picked up where it left off" (https://alchemy.run/cloudflare/data/d1/, read 2026-12-11), so the second table is not by itself evidence that migrations would replay; that adoption would have to be checked in the installed version. Revisit when it leaves beta and accepts a declared adapter.

## 1. What a site repository is

`NevrLabs/strata-site` does not exist yet (`gh repo view NevrLabs/strata-site` answered "Could not resolve to a Repository", read 2026-12-11). It holds these files, all committed:

```
strata-site/
  package.json                   dependencies, packageManager pin
  pnpm-lock.yaml                 required: the deploy installs with --frozen-lockfile (§4)
  tsconfig.json                  the site's own type-check root
  .gitignore                     node_modules/ dist/ .astro/ .wrangler/ .worker-snapshot/ worker-configuration.d.ts .dev.vars
  astro.config.mjs
  wrangler.jsonc                 real D1 id, committed before the first deploy (§5)
  src/worker.ts                  one-line Worker entry, re-exporting the package's (§2.5)
  src/env.d.ts                   Astro's generated types plus the package's ambient types
  src/content.config.ts          the empty collection Starlight requires
  src/pages/index.astro          the landing page (this site uses home: 'site')
  src/components/Landing/*.astro the landing page's parts
  src/styles/site.css            the site's look (Starlight customCss)
  public/_headers                headers for static assets under /_astro/* (K5, §9)
  docs/**/*.md                   the site's documentation, pushed by sync (§5, step 9)
  .github/workflows/deploy.yml   caller of NevrLabs/strata site-deploy.yml (added in stages, §5)
  .github/workflows/sync.yml     caller of NevrLabs/strata sync.yml (added last, §5)
```

There is no `pnpm-workspace.yaml`: the package has no install script, so pnpm's build allowance never applies to it (U1, §12).

`package.json`:

```json
{
  "name": "strata-site",
  "private": true,
  "type": "module",
  "packageManager": "pnpm@10.34.10",
  "scripts": { "dev": "astro dev", "build": "astro build", "check": "astro sync && astro check", "types": "wrangler types" },
  "dependencies": {
    "@nevrlabs/strata": "github:NevrLabs/strata#<40-hex sha>",
    "@astrojs/cloudflare": "^14.4.10",
    "@astrojs/starlight": "^0.43.2",
    "astro": "^7.4.14"
  },
  "devDependencies": { "@astrojs/check": "^0.9.12", "typescript": "^6.0.3", "wrangler": "^4.172.0" }
}
```

The ranges copy today's (`package.json:15-30`); the lockfile fixes what is installed.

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
      // `signIn: false` only if Q3 is answered "public only" (§5, §11).
      plugins: [strata({ levels: ['Public', 'Internal', 'Confidential', 'Restricted'], home: 'site' })],
    }),
  ],
});
```

A bare specifier in `components` works: Starlight turns each entry into `export { default } from <id>` and only resolves ids starting with `.` against the root (`@astrojs/starlight@0.43.2` `dist/integrations/vite-virtual-modules.js:21,38`). `StrataOptions` accepts `levels` today (`src/plugin/index.ts:6-9`); `home` (S2) and `signIn` (Q3) are the only options this document adds. The `idp: {...}` in `docs/design.md:21` is not an accepted option; S1 corrects that snippet with the one of §2.7.

`wrangler.jsonc` (the shape of `wrangler.jsonc:1-23`; push-only, so no `triggers`):

```jsonc
{
  "name": "strata-nevrlabs",
  "main": "./src/worker.ts",
  "compatibility_date": "2026-12-01",
  "compatibility_flags": ["nodejs_compat"],
  "vars": {
    "OIDC_ISSUER": "https://<the org's issuer>",
    "OIDC_CLIENT_ID": "<from §5 step 3>",
    "OIDC_PROJECT_ID": "<from §5 step 3>",
    "OIDC_AGENT_CLIENT_IDS": ""
  },
  "d1_databases": [{
    "binding": "DB", "database_name": "strata-nevrlabs", "database_id": "<from §5 step 5>",
    "migrations_dir": "node_modules/@nevrlabs/strata/migrations"
  }],
  "r2_buckets": [{ "binding": "FILES", "bucket_name": "strata-nevrlabs-files" }],
  "version_metadata": { "binding": "CF_VERSION_METADATA" },
  "routes": [{ "pattern": "strata.nevrlabs.com", "custom_domain": true }],
  "secrets": { "required": ["OIDC_CLIENT_SECRET", "SESSION_SECRET", "OPERATOR_TOKEN"] }
}
```

That is the signed-in branch of Q3. On the public-only branch the `OIDC_*` vars are absent and `secrets.required` is `["OPERATOR_TOKEN"]` (§5). `secrets.required` makes `wrangler deploy` "fail with a clear error if any required secrets are not configured" (https://developers.cloudflare.com/workers/configuration/secrets/).

`src/worker.ts` — the site's own Worker entry, one line (§2.5):

```ts
export { default } from '@nevrlabs/strata/worker';
```

`tsconfig.json` — `{ "extends": "astro/tsconfigs/strict", "include": [".astro/types.d.ts", "**/*"], "exclude": ["dist", ".worker-snapshot"] }`, the shape of `tsconfig.json:1-8`. `src/env.d.ts` is two lines: `/// <reference path="../.astro/types.d.ts" />` and `/// <reference types="@nevrlabs/strata/env" />` (§2.4).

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

The landing page, its CSS and its assets are public by design: they render no D1 content and sit outside the page pipeline, so a reader's clearance changes nothing on them. Their look comes from the site mockup (`/home/rpw/.cache/strata-lanes/site-mockup/`, lane M1), which is **still under review**; S5 depends on its approval and this document approves nothing. The response-header rule of `docs/design.md` §8 applies to the page: an inline script needs its hash in the package's fixed list (`src/csp.ts:8-20`), which the policy enforces (`src/csp.ts:22-31`, set by `src/middleware.ts:36`). Astro may inline a small processed script (https://docs.astro.build/en/guides/client-side-scripts/, "Automatic inlining"), so a site that needs a script serves it as a file.

`docs/` — Markdown with `title`, `level`, `order` frontmatter, the three fields the sync reads (`src/sync/reconcile.ts:148-153`). A file without `level:` publishes at the top level (`README.md:32`).

`.github/workflows/deploy.yml` and `.github/workflows/sync.yml` are added in the stages of §5, not in the first commit. Their final form:

```yaml
# deploy.yml
on:
  pull_request:
  push: { branches: [main] }
  workflow_dispatch:
    inputs:
      recovery: { type: boolean, default: false, description: Redeploy a commit that is not the head of main }
jobs:
  site:
    uses: NevrLabs/strata/.github/workflows/site-deploy.yml@<S>
    with:
      strata-commit: <S>          # the same 40-hex sha as package.json
      deploy: ${{ github.event_name != 'pull_request' }}
      recovery: ${{ github.event_name == 'workflow_dispatch' && inputs.recovery }}
    secrets:
      CLOUDFLARE_API_TOKEN: ${{ secrets.CLOUDFLARE_API_TOKEN }}
      CLOUDFLARE_ACCOUNT_ID: ${{ secrets.CLOUDFLARE_ACCOUNT_ID }}
      OIDC_CLIENT_SECRET: ${{ secrets.OIDC_CLIENT_SECRET }}   # signed-in branch only
      SESSION_SECRET: ${{ secrets.SESSION_SECRET }}           # signed-in branch only
      OPERATOR_TOKEN: ${{ secrets.OPERATOR_TOKEN }}
```

```yaml
# sync.yml (the README's caller, README.md:13-26)
on: { push: { branches: [main] } }
jobs:
  sync:
    uses: NevrLabs/strata/.github/workflows/sync.yml@<S>
    with: { docs-dir: docs/, path-prefix: strata/ }
    secrets:
      STRATA_URL: ${{ secrets.STRATA_URL }}
      STRATA_SYNC_TOKEN: ${{ secrets.STRATA_SYNC_TOKEN }}
```

Secrets are named, never `inherit`: the called deploy workflow sees only these, not the sync token. `deploy` true from the caller is a request; the called workflow decides (§4).

**A new site is push-only.** Its Worker entry has no `scheduled` handler (§2.5), its Wrangler config has no `triggers`, and it holds no GitHub App credential. Push needs none of them (O8). Pull sync is a compatibility path of the existing wiki alone (§10, S3).

## 2. The package

### 2.1 Layout after S3

The repository root is the package `@nevrlabs/strata` and the pnpm workspace root; `src/` stays where it is. Through S1 and S2 the root is also still the wiki's install (§10).

```
package.json                 name @nevrlabs/strata, exports, files, peers, packageManager
pnpm-lock.yaml               committed from S1 on
pnpm-workspace.yaml          packages: [sites/*] (S3)
src/                         the product, shipped as source (unchanged paths)
  plugin/index.js            config-time entry, JavaScript (was index.ts)
  plugin/config.js           (was config.ts)
  plugin/middleware.ts       the request middleware (was src/middleware.ts, S1)
  auth/routes/index.js       (was index.ts)
  worker.ts                  Worker entry with the pull handler, exported as ./worker/pull
  push-worker.ts             Worker entry without it, exported as ./worker
  components/*.astro         exported as ./components/*
migrations/                  shipped
sites/wiki/                  the personal wiki, an ordinary site, if Q-W (§11) keeps it here
test/, scripts/, eslint.config.mjs, vitest.config.ts, tsconfig.json   product tooling
.github/workflows/ci.yml, sync.yml, site-deploy.yml (new), deploy.yml (now a caller)
```

### 2.2 The modules Node loads at config time must load natively — and they are written as JavaScript

Astro loads a `.js`/`.mjs` config with a native `import()` first and, when that throws, loads it again through Vite (`astro@7.4.14` `dist/core/config/vite-load.js:8-23`, then `:24-38`). The fallback is not something to rely on: Node "refuses to handle TypeScript files inside folders under a `node_modules` path" (https://nodejs.org/docs/latest-v22.x/api/typescript.html, "Type stripping in dependencies"), and a config that loads only through the fallback is a config no test of ours proves. **The requirement is native-import compatibility of the config-time graph.** That graph is three files: `src/plugin/index.ts` imports `../auth/routes` and `./config` (`src/plugin/index.ts:1-4`); `config.ts` and `auth/routes/index.ts` import nothing.

**Decision: those three files become `.js` with `// @ts-check` and JSDoc types, and their relative imports get explicit extensions (`'../auth/routes/index.js'`, `'./config.js'`).** "Renamed" is not enough: `src/auth/routes/index.ts:7` and `:9` carry TypeScript annotations (`(file: string): string`, `: { pattern: string; entrypoint: string }[]`), which are not JavaScript. Both become JSDoc (`/** @param {string} file @returns {string} */`, `/** @type {{ pattern: string; entrypoint: string }[]} */`); the same is done to every annotation, interface and `import type` in `src/plugin/index.ts` and `src/plugin/config.ts`. RESEARCH-01 §1.5 proposed an esbuild bundle produced by a `prepare` script. I take the smaller path:

1. No build step, no `dist/`, no `esbuild` dependency, no `prepare`. The research's own risk 1 ("forgetting `prepare` breaks every site's config load") disappears.
2. A git dependency with no lifecycle script never reaches pnpm's build allowance (U1).
3. `import.meta.url` keeps pointing at the real file, so the route bases at `src/plugin/index.ts:14` and `src/auth/routes/index.ts:7` stay correct. **The `authRoutes(base)` change the research names (RESEARCH-01 §1.3) is therefore not needed**: it was only needed because a bundle moves the file.

The `.js` files are type-checked: Astro's base tsconfig sets `allowJs` (`astro@7.4.14` `tsconfigs/base.json:27`), the repository extends it (`tsconfig.json:2`), and `// @ts-check` turns on checking per file (https://www.typescriptlang.org/docs/handbook/intro-to-js-ts.html). That the JSDoc passes the strict check is U7, a gate in S1. ESLint already lints `.js` under `src/` (`eslint.config.mjs:16,52`).

### 2.3 What ships as source, and the middleware

Everything else stays `.ts`/`.astro` and is compiled by Vite inside the site's build: routes are injected as file paths (`src/plugin/index.ts:43-62`), and the Cloudflare adapter sets `ssr.noExternal = true` for the server build, so package sources are bundled into the Worker (`@astrojs/cloudflare@14.4.10` `dist/index.js:403-407`). Starlight ships the same way: its `exports` maps `./components` to `./dist/components.ts` and `./routes/*` to its route files (https://unpkg.com/@astrojs/starlight@0.43.2/package.json).

**The middleware is registered by the plugin.** Today it is found only because it sits at the project's own `src/middleware.ts`: Astro resolves `<srcDir>/middleware` and nothing else as the project's middleware (`astro@7.4.14` `dist/core/middleware/vite-plugin.js:41-52`). Inside `node_modules` it would never run, and `Page.astro`, `SignIn.astro` and every route assume `locals.reader` exists (`src/plugin/routes/Page.astro:11`, `src/components/SignIn.astro:11`). So:

- **S1 moves `src/middleware.ts` to `src/plugin/middleware.ts`** (unchanged body) and, in the same commit, the plugin's `astro:config:setup` hook registers it with `addMiddleware({ entrypoint: new URL('./middleware.ts', import.meta.url), order: 'pre' })`. Astro 7.4.14 names the hook `addMiddleware` (`dist/integrations/hooks.js:199-205`; `dist/types/public/integrations.d.ts:319,335`); there is no `injectMiddleware`. The entrypoint may be a URL (`hooks.js:204`).
- **No site carries its own copy**, and the root drops its own file in that same commit, so nothing runs twice: once `src/middleware.ts` is gone, the project's middleware slot is empty and only the registered one runs (`vite-plugin.js:47-48`).
- **Order.** Astro composes `sequence(pre…, the project's own middleware, post…)` (`vite-plugin.js:69-78`). Starlight registers its own `@astrojs/starlight/locals` as `pre` in its `astro:config:setup` (`@astrojs/starlight@0.43.2` `dist/index.js:33-36`) and inserts the plugin's `strata-routes` integration after itself (`dist/index.js:65`); Astro runs integrations pushed during the loop in order (`hooks.js:124-125`). So the order is Starlight's locals, then Strata's, then a site's own `src/middleware.ts` if it has one — the order of today, where Starlight's `pre` runs before the project's file. A site's own middleware therefore sees `locals.reader` and its responses still pass through Strata's header defaults.
- The K1 lint exception that lets the middleware import `env` moves with the file (`eslint.config.mjs:68`), and `test/plugin/config.test.ts:34` gives the hook an `addMiddleware` stub and asserts one registration with `order: 'pre'`.

### 2.4 `package.json`, staged

`files` decides what is packed and `exports` what can be imported (https://docs.npmjs.com/cli/v11/configuring-npm/package-json). The manifest changes in two steps; the root stays a runnable install until S3.

**S1** — the root keeps every script and dependency it has today (`package.json:6-30`) and gains:

```json
{
  "name": "@nevrlabs/strata",
  "private": true,
  "packageManager": "pnpm@10.34.10",
  "exports": {
    ".": "./src/plugin/index.js",
    "./worker": "./src/push-worker.ts",
    "./worker/pull": "./src/worker.ts",
    "./components/*": "./src/components/*",
    "./env": { "types": "./src/env.d.ts" },
    "./package.json": "./package.json"
  },
  "files": ["src", "migrations"],
  "peerDependencies": { "astro": "^7.4.14", "@astrojs/starlight": "^0.43.2", "@astrojs/cloudflare": "^14.4.10" }
}
```

`dependencies` and `devDependencies` stay as they are (`package.json:15-30`); `astro`, Starlight and the adapter remain dependencies of the root while it is an install, and also become peers. **`"private": true` stays** (`package.json:4`): it is npm's guard against publication ("npm will refuse to publish it", same page), it does not stop a git install (U2), and it is dropped only when publication is authorised on purpose. `src/env.d.ts` loses its first line (`src/env.d.ts:1`, a reference to the repository's own `.astro/types.d.ts`, which does not exist inside `node_modules`) and gains `/// <reference path="./virtual.d.ts" />`, so the one `./env` entry carries the ambient `App.Locals`, `Cloudflare.Env` and `virtual:strata/config` types (`src/env.d.ts:4-24`, `src/virtual.d.ts:2-7`); the root install keeps its generated types through `tsconfig.json:3`, which includes `.astro/types.d.ts` itself.

**Toolchain pin (S1).** `packageManager` pins pnpm; `pnpm/action-setup` reads it when its `version` input is omitted (https://raw.githubusercontent.com/pnpm/action-setup/v4/README.md, `version`), so `ci.yml:18-20` and `deploy.yml:25-27` drop `version: 10`. Node is pinned to `22.23.5`, the version the live deploy ran (run 48420863744, `setup-node` log), in `ci.yml:22-24` and `deploy.yml:29-31`. S1 commits `pnpm-lock.yaml` and both workflows install with `--frozen-lockfile` instead of `--no-frozen-lockfile` (`ci.yml:26-27`, `deploy.yml:33`).

**S3** — the wiki's scripts and Astro dependencies move to `sites/wiki/package.json`; the root keeps `test`, `lint`, `guards` and the dev dependencies those need, and its `build`, `dev`, `check` and `types` scripts are removed in the same commit that moves the install (§3).

### 2.5 The Worker entry

**Default: a one-line local re-export.** A site's Wrangler `main` is `./src/worker.ts`, whose one line re-exports the package's entry (§1). Package-subpath support in `main` belongs to the Cloudflare Vite plugin that the adapter uses (workers-sdk commit `0837a8d`, https://github.com/cloudflare/workers-sdk/commit/0837a8d4e406809e388dc06ad0b26a77b350f7b4; the adapter "relies on the Cloudflare Vite plugin", https://docs.astro.build/en/guides/integrations-guide/cloudflare/), not to Wrangler: standalone Wrangler resolves `main` as a file path, `path.resolve(entryRoot, main)` (`wrangler@4.172.1 wrangler/src/deployment-bundle/resolve-entry.ts:14-29`), and `wrangler types` emits `mainModule: typeof import("<main>")` from it (`wrangler/src/type-generation/index.ts:2219`). A local file satisfies both. Putting the package subpath straight into `main` stays a gate (U3): it is used only after a pinned end-to-end fixture passes `wrangler types`, `astro build` and `wrangler deploy --dry-run` with the emitted config.

**Two entries.** `./worker` (`src/push-worker.ts`, new in S1) exports `fetch` only, the adapter's `handle` (`src/worker.ts:1-8`): what every new site uses. `./worker/pull` is today's `src/worker.ts:1-19`, which adds the `scheduled` pull handler (`:11-18`): only the existing wiki uses it, as its compatibility path (§10, S3).

**Which config each command reads.** D1 commands get the user config explicitly (`--config wrangler.jsonc`): an explicit config is used as is, with no redirect (`wrangler@4.172.1 workers-utils/src/config/config-helpers.ts:41-47`). `wrangler deploy` runs after `astro build` with no `--config`, so it follows the adapter's redirect file `.wrangler/deploy/config.json` (`workers-utils/src/constants.ts:9`, `config-helpers.ts:102`) to the emitted config, as today's deploy does ("Using redirected Wrangler configuration", run 48420863744).

### 2.6 Migrations reach the site's database

`migrations_dir` is resolved from the directory of the user config and its files are enumerated there (`wrangler@4.172.1 workers-utils/src/d1-migrations.ts:38-53`), so `node_modules/@nevrlabs/strata/migrations` is an ordinary directory to Wrangler, through pnpm's symlink (U4). **Decision: `"migrations_dir": "node_modules/@nevrlabs/strata/migrations"`**, no copy step. Applied migrations are tracked by file name in the database's `d1_migrations` table (`packages/wrangler/src/d1/migrations/helpers.ts:238-251` at workers-sdk `8ec5f3dd`), so moving the folder re-runs nothing while names stay the same.

**The rule for the package from v0.7.**

1. The migration history is immutable and named: an applied file is never edited, renamed or removed.
2. A release's migrations must let the **previous running release read and write** through every prefix of them, and after the new release has written. Every prefix, because a deploy applies migrations before the new Worker is live (§4) and Wrangler applies them one by one, so a failure leaves the earlier ones applied (`wrangler@4.172.1 wrangler/src/d1/migrations/apply.ts:165`, `:229-234`). After the new release has written, because a rollback (§4.4) runs old code on the new release's rows.
3. Additive DDL is necessary, not sufficient: a new constraint, a trigger, a backfill or a new meaning for existing rows can break the old code while only adding.
4. Incompatible work is done as expand and contract across releases, or in a coordinated maintenance window with the old code stopped and a rehearsed restore.
5. The set a release adds is derived at implementation time from `migrations/`, not from this document (A2 adds `0009` and `0010` before S3, §10).

The history is not uniformly additive today. `0008_push_sync.sql:15-49` rebuilds `sync_sources`, makes the pull fields `repo` and `branch` nullable and adds push rows; the pull code before push sync typed both as always present and listed every row (`git show b2bc1b2^:src/store/sync.ts`, lines 36-38 and 80-85). Rolling back to that code once push rows exist is a hazard. Its receipt — "No migrations to apply" in run 48420863744 — is for the one database it ran on, `strata-wiki`.

### 2.7 Correction to `docs/design.md`

`docs/design.md:16` shows `cloudflare({ workerEntryPoint: { path: 'src/worker.ts' } })`, which the adapter removed ("If you were using a custom `workerEntryPoint` configuration in the adapter options, this has been removed", https://docs.astro.build/en/guides/integrations-guide/cloudflare/), and `:21` shows an `idp` option `StrataOptions` does not accept (`src/plugin/index.ts:6-9`). The code already does the entry the current way (`astro.config.mjs:14`, `wrangler.jsonc:3`). S1 corrects the snippet to `adapter: cloudflare()` plus `"main"` in Wrangler and drops `idp`; this lane does not edit `docs/design.md`.

## 3. Every file that moves, is added or is deleted

Paths: the repository root is `./`; the wiki site, if Q-W keeps it here, is `sites/wiki/`. Generated files: the unanchored patterns of `.gitignore:1-17` (`node_modules/`, `dist/`, `.astro/`, `.wrangler/`, `.worker-snapshot/`, `worker-configuration.d.ts`, `.dev.vars`, the smoke's outputs) already match under `sites/wiki/`; ESLint's ignores are rooted (`eslint.config.mjs:25-34`) and need `sites/*/` copies (S3).

**S1 — package shape (the root stays the wiki's install)**

| Path at `65024ec` | After | Its tests and guards |
|---|---|---|
| `src/plugin/index.ts`, `src/plugin/config.ts`, `src/auth/routes/index.ts` | `.js`, `// @ts-check`, JSDoc for every annotation (§2.2), explicit `.js` imports | `test/plugin/config.test.ts:5-6` and `vitest.config.ts:4` import extensionless; Vite resolves `.js` (https://vite.dev/config/shared-options `resolve.extensions`). ESLint's `src/auth/routes/**` override (`eslint.config.mjs:68`) still matches |
| `src/middleware.ts` | `src/plugin/middleware.ts`, registered by the plugin (§2.3) | ESLint override `:68` and the K1 guard's view of it follow the path; `test/plugin/config.test.ts` asserts the registration |
| new `src/push-worker.ts` | the fetch-only entry (§2.5) | — |
| `src/env.d.ts` | minus line 1, plus a reference to `./virtual.d.ts` (§2.4) | root `pnpm check` still passes (it includes `.astro/types.d.ts`, `tsconfig.json:3`) |
| `package.json` | the S1 delta of §2.4 | — |
| new `pnpm-lock.yaml` | committed; `ci.yml` and `deploy.yml` install frozen | — |
| `.github/workflows/ci.yml`, `deploy.yml` | pnpm from `packageManager`, Node `22.23.5`, frozen install | — |
| `astro.config.mjs` | `:6` imports `./src/plugin/index.js` | — |
| new `test/fixtures/consumer/` and a CI step "package installs into a clean site" | §10, S1 | the proof that a packed tarball works outside the workspace |

**S2 — home rule (the root is still the install)**

| Path | After | Its tests and guards |
|---|---|---|
| `src/pages/index.astro` | deleted, in the same commit that sets `home: 'docs'` | — |
| new `src/plugin/routes/home.ts` | the redirect endpoint the plugin injects at `/` under `home: 'docs'` (§6) | `scripts/smoke.sh` gains the `/` checks of §6 |
| `src/plugin/index.js` | `home` option and its guard (§6); `signIn` only if Q3 is answered "public only" by then (§5) | new `test/plugin/home.test.ts`, new fixture builds under `test/fixtures/home/` |

**S3 — the wiki moves into `sites/wiki/` (gated on Q-W; lands on A1, A2 and A5, §10)**

| Path | After | Its tests and guards |
|---|---|---|
| `package.json` | the S3 delta of §2.4 | — |
| new `pnpm-workspace.yaml` | `packages: [sites/*]`; the root package "is always included" (https://pnpm.io/settings) | — |
| `astro.config.mjs` | `sites/wiki/astro.config.mjs`, importing `@nevrlabs/strata`, components by package specifier, `home: 'docs'`, and A1's `persistState` from `STRATA_LOCAL_STATE` (admin §12.11, the A1 row) | `scripts/guards.mjs:24` lists `sites/wiki/astro.config.mjs` |
| `wrangler.jsonc` | `sites/wiki/wrangler.jsonc`: `name`, D1 name and id, R2 bucket, route and the cron of `wrangler.jsonc:2-22` copied byte for byte; `main` `./src/worker.ts`; `migrations_dir` per §2.6; `secrets.required` | the S3 release checks of §10 |
| new `sites/wiki/src/worker.ts` | `export { default } from '@nevrlabs/strata/worker/pull';` — the pull compatibility path (§10) | — |
| `src/content.config.ts`, `src/content/docs/.gitkeep`, `public/_headers` | `sites/wiki/src/…`, `sites/wiki/public/_headers` | — |
| new `sites/wiki/src/env.d.ts`, `sites/wiki/tsconfig.json` | the two references of §1; the tsconfig of §1 whose `include` also lists `../../src/**/*` and `../../test/**/*`, so the wiki's `astro check` type-checks the package's `.ts`, `.js` and `.astro` sources and the tests against the wiki's generated types | `astro check` in `sites/wiki` (below) |
| new `sites/wiki/package.json` | `"@nevrlabs/strata": "workspace:*"`, the three peers, `wrangler`, `@astrojs/check`, `typescript`; scripts `dev`, `build`, `check`, `types` | — |
| `.github/workflows/deploy.yml` | the wiki's caller: `uses: ./.github/workflows/site-deploy.yml`, `working-directory: sites/wiki`, `strata-commit: ${{ github.sha }}`, the five secrets and the three `STRATA_GH_*` by name; a local reference runs "from the same commit as the caller" (https://docs.github.com/en/actions/how-tos/reuse-automations/reuse-workflows) | guard 5 (`scripts/guards.mjs:85-91`) reads `site-deploy.yml`, and also checks that the caller passes the three `STRATA_GH_*` names |
| new `.github/workflows/site-deploy.yml` | §4 | — |
| `.github/workflows/ci.yml` | below | — |
| `scripts/smoke.sh` | addresses its inputs from its own location: `ROOT=$(cd "$(dirname "$0")/.." && pwd)`, then `$ROOT/test/fixtures/seed.sql` and `$ROOT/scripts/csp-hashes.mjs` (`scripts/smoke.sh:15,213`); D1 and R2 by binding name `DB` and `${BUCKET:-strata-wiki-files}` (`:15,19,194`); every Wrangler command keeps A1's `--persist-to` | every existing assertion is kept; CI calls `bash ../../scripts/smoke.sh` from `sites/wiki` |
| `scripts/guards.mjs` | `sources` (`:24`) adds every file under `sites/*/src` and `sites/*/astro.config.mjs`; the K1 scan's path predicate (`:73`, `path.startsWith('src/')`) becomes `/^(src\|sites\/[^/]+\/src)\//`, with the exceptions of `:72` kept for `src/` only; the K12 scan's extension filter (`:39`, `ts\|mjs\|astro`) becomes every script extension of `eslint.config.mjs:16` plus `astro`; a new self-check runs both predicates over two fixtures read as site paths (`test/fixtures/site-k1.astro` as `sites/wiki/src/pages/k1.astro`, `test/fixtures/site-k12.js` as `sites/wiki/src/k12.js`) and fails unless both are reported | the K1 fixture proof (`:47-69`) unchanged; the new self-check is the negative fixture for site code |
| `eslint.config.mjs` | `files` (`:52`) adds `sites/*/src/**/*.${EXT}` and `sites/*/*.${EXT}`; ignores (`:25-34`) add `sites/*/dist/**`, `sites/*/.astro/**`, `sites/*/.wrangler/**`, `sites/*/.worker-snapshot/**`, `sites/*/worker-configuration.d.ts` | K1's lint rules then apply to site code |
| `AGENTS.md` | layout block (`AGENTS.md:15-27`) updated; `src/pages/_strata/` (`:24`) was already wrong (routes live in `src/plugin/routes/`) | — |
| `README.md` | adds "Make a site" pointing at `NevrLabs/strata-site` | — |

**Which command runs where after S3.** Root: `pnpm test` (Vitest builds its Workers environment inline, `vitest.config.ts:17-28`, and needs no Wrangler config or generated types), `pnpm lint`, `pnpm guards`. `sites/wiki`: `pnpm types` (`wrangler types`), `pnpm check` (`astro sync && astro check`, covering the package sources and tests through the wiki's `tsconfig.json`), `pnpm build`, the local migrations with `--config wrangler.jsonc`, the smoke, a **required** `wrangler deploy --dry-run` that must succeed, and, as a separate step that never fails the job, the bundle-size report (today's step swallows a failed dry run, `ci.yml:57`). CI runs A1's `prepare` before the build and its always-run `clean` after the smoke (admin §12.11, the A1 row), both with `working-directory: sites/wiki`. The package's clean-install job of S1 keeps running on every pull request.

Deleted across S1–S3: `src/pages/index.astro` (S2) and the root `src/middleware.ts` (moved, S1). Nothing else.

## 4. Build and deploy

### 4.1 `site-deploy.yml`

```yaml
on:
  workflow_call:
    inputs:
      working-directory: { type: string, default: '.' }
      strata-commit: { type: string, required: true }   # 40-hex; the commit the package is pinned to
      deploy: { type: boolean, default: false }          # fail closed: a caller must ask
      recovery: { type: boolean, default: false }        # redeploy a commit that is not main's head
    secrets:
      CLOUDFLARE_API_TOKEN: { required: false }   # absent on fork PRs
      CLOUDFLARE_ACCOUNT_ID: { required: false }
      OIDC_CLIENT_SECRET: { required: false }
      SESSION_SECRET: { required: false }
      OPERATOR_TOKEN: { required: false }
      STRATA_GH_APP_ID: { required: false }        # the wiki's pull compatibility path only
      STRATA_GH_APP_PRIVATE_KEY: { required: false }
      STRATA_GH_INSTALLATION_ID: { required: false }
permissions: { contents: read }
jobs:
  site:
    runs-on: ubuntu-latest
    timeout-minutes: 20
    concurrency:
      group: strata-deploy-${{ github.repository }}-${{ inputs.deploy && 'main' || format('pr-{0}', github.event.pull_request.number || github.run_id) }}
      cancel-in-progress: false
    defaults: { run: { working-directory: '${{ inputs.working-directory }}' } }
```

No job-level `env`: the Cloudflare credential is wired by name to steps 9–11 only.

Steps, in order:

1. **Gate (no secret in scope).** `strata-commit` must be 40 lowercase hex; `working-directory` must not contain `..`. If `deploy` is true: the event must be `push` or `workflow_dispatch`, `github.ref` must be `refs/heads/main` and `github.ref_protected` must be `true` (https://docs.github.com/en/actions/reference/workflows-and-actions/contexts, `github` context); and `GITHUB_SHA` must equal the current head of `main` (`git ls-remote origin refs/heads/main`) unless `recovery` is true, which the caller sets only on a manual dispatch. A re-run uses "the same `GITHUB_SHA`" (https://docs.github.com/en/actions/how-tos/manage-workflow-runs/re-run-workflows-and-jobs), so a stale re-run fails here instead of deploying an old commit over a newer one. Any failure ends the job with nothing installed and nothing remote touched.
2. `actions/checkout` the site with `persist-credentials: false`; `pnpm/action-setup` with no `version` (it reads the site's `packageManager`); `actions/setup-node` with `node-version: 22.23.5`.
3. `pnpm install --frozen-lockfile`.
4. **Pin check.** If `job.workflow_repository` is not `github.repository` (another repository's caller): `job.workflow_sha` must equal `strata-commit`, and the frozen lockfile's resolution of `@nevrlabs/strata` must name the same commit — the full sha in its hosted tarball URL or in `resolution.commit` (U9) — or the job fails, also when the entry or the field is missing. If it is the caller's own repository (the wiki): `job.workflow_sha` and `strata-commit` must both equal `github.sha`, and the lockfile entry must be `workspace:*`; the local `uses: ./…` reference already runs the caller's commit. "Deploy site X at Strata Y" is then one sha.
5. `pnpm exec wrangler types`, `pnpm exec astro sync && pnpm exec astro check`, `pnpm exec astro build`.
6. **Dry run, required.** `pnpm exec wrangler deploy --dry-run --outdir .worker-snapshot 2>&1 | tee deploy.log` with `pipefail`; a failure fails the job. The bundle-size report reads `deploy.log` in its own step, `if: always()`, and never changes the result. **A pull request stops here** (`deploy` false): nothing on Cloudflare changes and no Cloudflare secret is needed, which matters because "secrets are not passed to the runner when a workflow is triggered from a forked repository" (https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows).
7. **Preflight, before anything remote.** With the five Worker and App secrets in this step's `env` and nothing else: every name in the site's `secrets.required` (read from `wrangler.jsonc` with the pinned Wrangler's config reader) must be non-empty; the optional trio is a policy checked whole — none set means no pull secrets, all three set means they are written, any other count is an error and the job stops with nothing mutated (the rule of `deploy.yml:60-85`). `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` are checked non-empty in the same step.
8. **Secrets file.** Under `umask 077`, Node writes `$RUNNER_TEMP/secrets.json` with `JSON.stringify` from the step's `env` (no shell interpolation of a value), with exact target names: `OIDC_CLIENT_SECRET`, `SESSION_SECRET`, `OPERATOR_TOKEN`, and, when the trio is set, `STRATA_GH_APP_ID` → `GITHUB_APP_ID`, `STRATA_GH_APP_PRIVATE_KEY` → `GITHUB_APP_PRIVATE_KEY`, `STRATA_GH_INSTALLATION_ID` → `GITHUB_INSTALLATION_ID` (the mapping of `deploy.yml:83-85`; GitHub refuses repository secrets named `GITHUB_*`, `scripts/guards.mjs:82-84`).
9. `pnpm exec wrangler d1 migrations apply DB --remote --config wrangler.jsonc` (Cloudflare credential in this step's `env`).
10. `pnpm exec wrangler deploy --secrets-file "$RUNNER_TEMP/secrets.json" --tag "strata-${SITE_SHA:0:12}-${STRATA_SHA:0:12}" --message "site ${SITE_SHA} strata ${STRATA_SHA}"`, with `SITE_SHA` = `github.sha` and `STRATA_SHA` = `strata-commit`, output teed to a log. The tag is letters, digits and hyphens, 32 characters. `--secrets-file` uploads the secrets with the version; "Existing secrets not included in the file are preserved", so leaving a name out never removes it (https://developers.cloudflare.com/workers/wrangler/commands/workers/, `deploy`): a removal is its own operator step (§10). Wrangler adds the file's values as `secret_text` bindings before it checks `secrets.required` (`wrangler@4.172.1 deploy-helpers/src/deploy/deploy.ts:399-422`), so the first deploy of a new Worker can carry them (U10).
11. **Receipt.** Read `Current Version ID` from the deploy log (`deploy.ts:1018`), read the serving deployment back with `pnpm exec wrangler deployments status` (`wrangler/src/versions/deployments/status.ts:15-17`), fail if it does not show that version at 100 percent, and write to the run summary: the version id, the tag, the full site sha and the full Strata sha.
12. `if: always()`: delete `$RUNNER_TEMP/secrets.json`.

Step 10 replaces today's `wrangler secret put` calls (`deploy.yml:53-55,83-85`). Each of those "creates a new version of the Worker and deploys it immediately" (https://developers.cloudflare.com/workers/configuration/secrets/), so today a secret change goes live on the *old* code before the new code is deployed; with the secrets file, code and secrets land as one version.

### 4.2 Pull request versus push to main

| Event | Runs | Cloudflare state |
|---|---|---|
| `pull_request` | steps 1–6, in the group `strata-deploy-<repo>-pr-<n>` | unchanged |
| `push` to protected `main` at its head | steps 1–12, in the group `strata-deploy-<repo>-main` | new version at 100% |
| `workflow_dispatch` on protected `main` | the same; a commit that is not the head only with `recovery` | new version at 100% |

Each pull request has its own group, so a third queued dry run never displaces the second of another pull request; deploys share one group and none is cancelled in progress.

Preview deployments (Cloudflare Worker Previews, https://developers.cloudflare.com/workers/previews/) are **later**: a preview "do[es] not inherit production settings", so each needs its own D1 and R2 bindings and its own secrets (https://developers.cloudflare.com/workers/previews/configuration/), and a preview against the production D1 would let unreviewed code read classified pages.

### 4.3 What a failure leaves serving

- Steps 1–8 change nothing remote. A failed build, check or dry run leaves the live site untouched.
- A failure in step 9 can leave some of the release's migrations applied (§2.6, rule 2); the old version keeps serving, and the rule of §2.6 is what keeps it working.
- **A failed deploy proves nothing about what serves.** Wrangler uploads the version and moves it to 100 percent (`deploy.ts:615-633`, `:647`) before it reconciles routes, custom domains and cron triggers (`deploy.ts:991`). A step 10 or step 11 that ends red may have the new version already serving.
- After any ambiguous deploy, the operator checks the serving deployment and version (`wrangler deployments status`), the custom domain, the `private, no-store` header on an HTML page, and sign-in (on a signed-in site, the login route's 302; on the wiki, a real sign-in), then decides: forward fix, or rollback by §4.4.

### 4.4 Rollback

- **Before a risky deploy** (S3, and a site's first deploy after a package update) the operator records the deployment and the version that serve at 100 percent, with the Worker name, the account id and the config file it was read with (`wrangler deployments status --name <worker>`). Competing deploys and re-runs are frozen for the window: no other merge to `main`, no manual dispatch, no re-run of an older Deploy run.
- **Rollback is by explicit version id** with that context: `wrangler rollback <version-id> --name <worker> --message "…"`, with the account in `CLOUDFLARE_ACCOUNT_ID`, run from the site's directory. Never the form without an id: Wrangler then skips the current deployment and takes the newest older deployment that has a version at 100 percent (`wrangler@4.172.1 wrangler/src/versions/rollback/index.ts:170-196`), which can be a secret-only deployment or another intervening one rather than the recorded baseline. Never a historical id from a document as the default target: the target is the id recorded just before the window.
- A rollback creates a new deployment at 100 percent of the chosen version and keeps the bindings: "Rolling back to a previous deployment will not rollback any of the bound resources (Durable Object, D1, R2, KV, etc)" (`rollback/index.ts:90`; https://developers.cloudflare.com/workers/configuration/versions-and-deployments/rollbacks/, which also limits it to the 100 most recent versions and to unchanged bindings). Existing bindings are therefore kept as they are; a rollback never removes one.
- **Changed secrets** are confirmed separately: when a secret changed since the target version, Cloudflare refuses and Wrangler lists the changed names and asks again (`rollback/index.ts:119-152`). The operator reads that list and confirms deliberately, never with `--yes` blind.
- After the rollback the operator verifies the serving version, the domain, the headers and sign-in as in §4.3, lands the reviewed `git revert` while deploys are still frozen, and only then reopens deploys.
- **D1 Time Travel is a different recovery.** It restores the database to a point in time, "a *destructive* operation, and overwrites the database in place" (https://developers.cloudflare.com/d1/reference/time-travel/), discarding every write after that point. It is never part of a code rollback and needs its own decision (`docs/design.md:164` names it as the backup).

## 5. First site checklist: `strata.nevrlabs.com`

`nevrlabs.com` is served by Cloudflare name servers (`dig NS nevrlabs.com` → `melinda`/`sterling.ns.cloudflare.com`, the same pair as `entelechia.cloud`, 2026-12-10); name servers do not identify an account (U5). `strata.nevrlabs.com` has no record yet. The NevrLabs organisation allows all actions and reusable workflows (`gh api orgs/NevrLabs/actions/permissions`: `allowed_actions: all`) and `NevrLabs/strata` is public, so a caller needs no access setting (`gh api repos/NevrLabs/strata/actions/permissions/access`).

**Q3 decides the shape of this checklist and is asked before it. Until Q3 is answered, no production resource is provisioned.** Both branches keep the operator token, the push path and K15.

- **Signed in.** A Web application in a Zitadel-compatible identity provider: Authorization Code with PKCE S256 (the login route sends an S256 challenge, `src/auth/routes/login.ts:11,20`), token endpoint authentication `client_secret_basic` (the code posts HTTP Basic, `src/auth/oidc.ts:80-81`), redirect URI `https://strata.nevrlabs.com/_strata/callback` and post-logout URI `https://strata.nevrlabs.com/` (`src/auth/routes/logout.ts:45`). A project with the roles of the Zitadel preset — `strata:space:manage` for managers and the `strata:clearance:*` levels — asserted in the claim `urn:zitadel:iam:org:project:roles` (`src/auth/claims.ts:71-91`), and the manager role granted to named people. The issuer is the organisation's, never the personal `auth.entelechia.cloud` (`wrangler.jsonc:7`); which one is Q1. Acceptance adds: a sign-in shows the reader's name, a sign-out ends the session, a signed-in reader without `strata:space:manage` gets the one 404 on `/_strata/admin/data/settings` and a manager gets 200.
- **Public only.** The product cannot do this today: without OIDC configuration `authConfig` returns null (`src/auth/config.ts:33-37`), the login route answers 503 (`src/auth/routes/login.ts:13-14`), the Sign in link is still drawn (`src/components/SignIn.astro:19-20`), and a session secret is still expected. So this branch needs a package option, `strata({ signIn: false })`, a small product addition that lands in S2 if Q3 is answered by then and otherwise as the package half of S5: no Sign in link is drawn; the login, callback and logout routes are not injected, so they answer the one 404 (K2); no session or OIDC secret is required (`secrets.required` is `["OPERATOR_TOKEN"]`); every reader is anonymous, agents included; the admin panel and the web editor are not injected, so the dashboard and web editing are absent on that site. Its tests: those four routes return the 404 bytes, no page carries the Sign in link, and a deploy with only `OPERATOR_TOKEN` set passes the preflight of §4 step 7.

In order (👤 = a person in a browser or a console):

1. 👤 **Account and zone.** The zone's operator reads back which Cloudflare account holds the active `nevrlabs.com` zone (U5, Q2). Every later resource is created in that account, whatever account holds the wiki.
2. 👤 **Cloudflare tokens.** In that account: a bootstrap credential for creating D1, R2 and the custom domain, held by the operator; and the recurring account API token for the deploy workflow, which "act[s] as [a] service principal" suited to CI (https://developers.cloudflare.com/fundamentals/api/get-started/account-owned-tokens/), limited to what the deploy calls (U6). Each is read back on the chosen account before use.
3. 👤 **Sign-in (signed-in branch only).** The application and project above; client id and project id go into `wrangler.jsonc` vars.
4. **Repository.** The owner creates `NevrLabs/strata-site` and turns on branch protection for `main` (Q-B); this lane creates nothing.
5. **D1 and R2.** In a checkout of the site with its dependencies installed, so the pinned Wrangler runs, the operator, authenticated to the account of step 1, runs `pnpm exec wrangler d1 create strata-nevrlabs` — it "provides the binding and UUID that you will put in your config file" (https://developers.cloudflare.com/d1/wrangler-commands/) — and `pnpm exec wrangler r2 bucket create strata-nevrlabs-files` (https://developers.cloudflare.com/r2/buckets/create-buckets/).
6. **First commit: only what runs.** `package.json`, `pnpm-lock.yaml`, `tsconfig.json`, `.gitignore`, `astro.config.mjs`, `wrangler.jsonc` with the real D1 id, `src/worker.ts`, `src/env.d.ts`, `src/content.config.ts`, `public/_headers`, the landing page and its CSS and assets once the mockup is approved, and `deploy.yml` with the `pull_request` trigger only. No `docs/` and no `sync.yml` yet. The pull request's dry run (§4 steps 1–6) must pass; `wrangler.jsonc` is committed and on `main` before any deploy.
7. **Repository secrets.** `gh secret set -R NevrLabs/strata-site` for `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `OPERATOR_TOKEN` and, on the signed-in branch, `OIDC_CLIENT_SECRET` and `SESSION_SECRET` (`openssl rand -base64 32`; at least 32 characters, `src/auth/config.ts:30,37`). Each value is piped from where it is made, never printed.
8. **Deploy.** A second commit adds the `push` and `workflow_dispatch` triggers to `deploy.yml`; its merge runs the first deploy. The log shows every package migration with ✅ (0002 seeds one public page at `/`, `migrations/0002_seed.sql:1-25`), the custom domain — custom domains "create DNS records and issue necessary certificates" (https://developers.cloudflare.com/workers/configuration/routing/custom-domains/) — and the run summary of §4 step 11. Then verify: `curl -sI https://strata.nevrlabs.com/` → 200 with the CSP of `src/csp.ts:22-31` and `private, no-store`; `/docs/` → 200; one admin data route byte-identical to an unmatched one; on the signed-in branch `/_strata/login` → 302 and the sign-in tests above, on the public-only branch `/_strata/login` → the one 404. A second run of `wrangler d1 migrations list DB --remote --config wrangler.jsonc` answers "No migrations to apply!" (`wrangler@4.172.1 wrangler/src/d1/migrations/list.ts:118`).
9. **Sync source, then sync.** With the operator token, `POST https://strata.nevrlabs.com/_strata/admin/sync-sources` with `{ "name": "strata-site", "path_prefix": "strata/" }` (`README.md:28`); the returned token goes straight into `gh secret set STRATA_SYNC_TOKEN`, and `STRATA_URL` = `https://strata.nevrlabs.com`. A third commit adds `sync.yml` (with `path-prefix: strata/`) and `docs/`. The prefix is not optional here: with an empty prefix `docs/index.md` is the page `/`, which the seeded Welcome page owns as a web page (`migrations/0002_seed.sql:2-3`), so the push would be a conflict. A dedicated prefix, or an explicit file list with no `index.md` at the top, avoids it.
10. **Sync acceptance.** The run log reads `N applied, 0 unchanged, 0 conflicts, 0 errors` with N the Markdown file count, then `finish: 0 archived, 0 remaining` (`scripts/strata-sync.mjs:102-103,138`); a re-run may report `unchanged` instead of `applied`. Then each page is fetched at its real path, `/docs/strata/<file>` with the file's case, with status and body checked at each clearance it is meant for (anonymous for level 1; a signed-in reader per level on the signed-in branch).

**Content.** The first `docs/` is written for the site and approved for public reading. Warden is excluded from the content inventory and from this acceptance. The product's own `docs/` tree is not pushed as public content until it is cleaned: at `65024ec`, `docs/design.md:129` still carries a Warden example.

Browser or console steps: 1, 2, 3 and 4.

## 6. The home rule

**Astro's behaviour.** When two routes define the same static path, Astro 7.4.14 warns "A static route cannot be defined more than once" and "A collision will result in a hard error in following versions of Astro" (`astro@7.4.14` `dist/core/routing/create-manifest.js:470-471`), and one of the two never matches. The routing guide says only that configured redirects lose to page files (https://docs.astro.build/en/guides/routing/, "Configured Redirects"). Starlight's own `[...slug]` (`@astrojs/starlight@0.43.2` `dist/index.js:42-45`) also matches `/`; today `src/pages/index.astro:3` redirects `/` to `/docs/` with `Astro.redirect`, and a static route sorts before a rest route (https://docs.astro.build/en/guides/routing/, "Route Priority Order").

**Rule.** One plugin option, `strata({ home })`, `'docs'` by default.

- `home: 'docs'`: the plugin injects `/` with the endpoint `src/plugin/routes/home.ts`, whose `GET` answers 302 to `/docs/`, the redirect of today. The site has no page, endpoint or redirect of its own at `/`.
- `home: 'site'`: the plugin injects nothing at `/`; the site's `src/pages/index.astro` is the landing page and must exist.

**The guard.** `strata()` throws at once when `home` is neither value. In `astro:routes:resolved` — which Astro runs, and awaits, during route discovery before `astro:config:done` (U8) — the plugin takes every resolved route whose `pathname` is exactly `/` (the route's `type`, `origin`, `entrypoint` and `pathname` are in the hook's data, `astro@7.4.14` `dist/integrations/hooks.js:448-462`). Starlight's rest route has no `pathname` and is ignored. Among those exact routes:

- there must be exactly one; a second one — a configured redirect (Astro gives it `type: 'redirect'` and `origin: 'project'`, `create-manifest.js:421,435`), a project endpoint, or a route another integration injects (`origin: 'external'`, `hooks.js:181-184`) — fails the build and names each competitor's origin, type and entrypoint. Nothing is staged: S2 removes the old page and sets `home: 'docs'` in one commit;
- under `'docs'` it must have `origin: 'external'`, `type: 'endpoint'` and the entrypoint `src/plugin/routes/home.ts` of this package;
- under `'site'` it must have `origin: 'project'`, `type: 'page'` and an entrypoint `src/pages/index.*`.

**Proof.** The predicate is a pure function tested in `test/plugin/home.test.ts` with valid and invalid route lists, and it is exercised in a real `astro build` of small fixture projects under `test/fixtures/home/` by a CI step: `docs` with no root (builds), `site` with `index.astro` (builds), and failing builds for `docs` plus `index.astro`, `site` with no root, `site` with only a configured redirect at `/`, `site` with only an endpoint `index.ts`, `docs` plus a configured redirect, a second integration injecting `/`, and `home: 'x'`. The smoke checks the rendered `/`: on the wiki a 302 with `Location: /docs/`, the CSP of `src/csp.ts:22-31` and `private, no-store`; on a landing site a 200 with the same CSP and cache header, and `scripts/csp-hashes.mjs` run on its HTML.

`sites/wiki` uses `'docs'`; `strata-site` uses `'site'`.

## 7. The dashboard

**Contract pin.** The admin panel is `docs/design.md` §12 on `NevrLabs/strata` pull request #25 at `48649eadb3adfacfa1f90e76889efc515df9e956`, its head when this revision was written; the pin is re-set to that pull request's merge commit before this document merges. References below are to its section and row identifiers.

In v0.7 the service's dashboard is **the admin panel of §12 on each site** (§12.1, its seven screens), at `/_strata/admin` of that site, gated by `space:manage`, built in the order of §12.11. Nothing of §12 is restated here. The admin data routes refuse a bearer (§12.11, the A1 row's test: "a bearer 404"), so a bearer token gives no view of the panel, and nothing in v0.7 reads the panel across sites.

What a Mintlify dashboard does that §12 does not:

| Mintlify | Source | v0.7? | Why |
|---|---|---|---|
| Deployment history ("Publishes"), manual redeploy, rollback to an earlier build | https://www.mintlify.com/docs/deploy/deployments, https://www.mintlify.com/docs/deploy/rollbacks | **Partly** (S4): one block in Settings (§12.7), the running version and the two commits it was built from. No deploy list or button. | The list lives in GitHub Actions and Cloudflare; reading it needs a credential in the Worker, which holds none for either (`docs/design.md:129`, "the wiki holds no git credentials"). Rollback stays the operator's command (§4.4). |
| Preview deployments for pull requests | https://www.mintlify.com/docs/deploy/preview-deployments | Later | Needs isolated D1/R2/secrets per preview (§4.2). |
| Analytics: traffic, search, feedback | https://www.mintlify.com/docs/analytics | Later | Per-page or per-reader counting is a privacy decision the owner has not made (Q4); K12's audit is not analytics. |
| Members: invite, change roles | https://www.mintlify.com/docs/dashboard/members | No, by design | Roles come from the IdP (`docs/design.md` §5); People (§12.6) lists signed-in sessions, not the IdP's members. Inviting belongs to the IdP's console. |
| Web editor with navigation editing and publish-to-git | https://www.mintlify.com/docs/editor, https://www.mintlify.com/docs/editor/pages | Editor: §8. Navigation: no separate editor | The sidebar is derived from page paths and `order` (`docs/design.md:76`). A web page's `order` changes when an edit to it is published; a repository page's `order` changes with a push. Publishing back to git is a non-goal (`docs/design.md:39`). |

**The version block (S4).** Each site's Wrangler config gets a `version_metadata` binding, `CF_VERSION_METADATA`. The binding exposes the version's `id`, `tag` and `timestamp`, and nothing else; `--message` is a deploy annotation, not part of it (https://developers.cloudflare.com/workers/runtime-apis/bindings/version-metadata/). So both commits travel in the tag: `strata-<site sha, 12>-<package sha, 12>` (§4 step 10).

- **Where it is read.** In the middleware, which may read `env` (§2.3), inside A7's secret-free view: `locals.adminConfig(reader)` (§12.7, "Where the route gets this"). The Settings route reads it there and never imports `env`; no Cloudflare API credential enters the Worker.
- **Payload delta to §12.7.** `"deployment": { "version_id": "<uuid>" | null, "site_commit": "<12 hex>" | null, "strata_commit": "<12 hex>" | null }`. `version_id` is `null` when the binding is absent; both commits are `null` when the binding is absent, the version is untagged, or the tag does not match `^strata-[0-9a-f]{12}-[0-9a-f]{12}$`. Same gate and same payload for every `space:manage` reader; it names no level.
- **Inventory delta to §12.9.** One new Settings row: "the running version and its two commits", source the `CF_VERSION_METADATA` binding through `locals.adminConfig`, `MISSING` until S4.
- **Gate delta to the A7 row.** `test/http/admin-settings.test.ts` gains: with the binding absent the block is the three `null`s; with an untagged or malformed tag the commits are `null` and `version_id` is kept; with a well-formed tag the two commits are its two halves; the block carries no other key from the binding (`timestamp` included); the route's existing denial and secret-free assertions are unchanged. The A1/A2 numeral sweep (§12.13, the level-ban row) treats the three fields as opaque identifiers, and its planted-edit cases still fail.
- **Which configuration exists when.** Before S4, and in every local run without the binding, Settings shows the three `null`s. The wiki has the binding from S4 (in `sites/wiki/wrangler.jsonc` if S3 has moved it, otherwise in the root `wrangler.jsonc`). The example site has it from its first commit in S5 (§1).

## 8. Editing

Constraint: **Markdown is the stored form and the interchange with git.** The sync pushes Markdown (`scripts/strata-sync.mjs`), the store keeps `body_md` (`docs/design.md:94`), and a synced page is read-only on the web (`src/store/write.ts:172`). Any editor is judged on its Markdown round trip first.

> **[SLOT — EDITOR]** The editor is chosen by the owner, from `RESEARCH-02-editor.md`. This section does not choose one, and neither does this lane. When the choice is made, this slot names the editor, its round-trip result on this repository's own docs, its bundle cost, and how it loads under the response-header policy of `docs/design.md` §8.

## 9. Controls

| ID | After this work |
|---|---|
| K1 | Unchanged rule. S1 moves the middleware to `src/plugin/middleware.ts` and the lint exception that lets it import `env` moves with it (`eslint.config.mjs:68`). S3 widens lint to site code (`eslint.config.mjs:52`) and the guard's path predicate (`scripts/guards.mjs:72-73`) to `sites/*/src`, with an injected negative fixture at a site path (§3). |
| K2 | Unchanged for pages. `/` is the redirect endpoint or the site's landing page (§6); with `signIn: false` the auth, editor and panel routes are not injected and answer the one 404. Smoke runs from `sites/wiki`. The landing page renders no D1 content. |
| K3 | Unchanged. |
| K4 | Unchanged for stored pages. A site's own `.astro` pages are code the site owner writes, reviewed in their repository. |
| K5 | Unchanged: the middleware sets `private, no-store` only when a response has no `Cache-Control` already, and only on responses that pass through it (`src/plugin/middleware.ts`, today `src/middleware.ts:27`), the landing page and the `/` redirect included. Static assets under `/_astro/*` do not pass through it; `public/_headers` gives them `public, max-age=31536000, immutable` (`public/_headers:1-5`), and each site owns that file. |
| K6 | Unchanged. |
| K7 | Unchanged. |
| K8 | Unchanged. With `signIn: false` the cookie POST routes are not injected. |
| K9 | Unchanged. |
| K10 | Unchanged: the attachment route sets its own headers on every attachment (`src/plugin/routes/files.ts:28-39`); `public/_headers` is not part of K10. |
| K11 | Unchanged. |
| K12 | Unchanged rule. S3 widens the guard's scan to `sites/*/src` and its extension filter (`scripts/guards.mjs:39`) to every script extension, with a negative fixture at a site path (§3). |
| K13 | Unchanged. |
| K14 | Unchanged. |
| K15 | Unchanged in code. `OPERATOR_TOKEN` lives per site, in that site's repository secrets and Worker; `secrets.required` lists it in both Q3 branches, so a deploy without it fails at §4 step 7. |

The response-header section, `docs/design.md` §8, gains one sentence: a site's own inline script needs its hash added to the package list, so sites ship scripts as files.

## 10. Build order

**Order: S1, S2, then A1, A2 and A5, then S3, then A8, A3, A4, A6 and A7, then S4, then S5.** Each is one pull request, one review, CI green as it stands. A8 keeps its place in §12.11's order (A3 needs its per-source counts); it touches none of the files S3 moves. A2 and A7 edit the middleware, which after S1 is `src/plugin/middleware.ts`; their §12.11 rows name `src/middleware.ts` and are read with that path.

| PR | Scope | Test that proves it |
|---|---|---|
| **S1** package shape | §2.2 JSDoc conversion; §2.3 middleware move and registration; §2.4 S1 delta, `pnpm-lock.yaml`, toolchain pin, frozen installs; `src/push-worker.ts`; `docs/design.md:16,21` correction. The root stays the wiki's install. | Existing CI unchanged and green. New job "package installs into a clean site": `pnpm pack`; a scratch project from `test/fixtures/consumer/` outside the workspace (its own `package.json` naming the tarball and the three peers, `astro.config.mjs`, `wrangler.jsonc` with local bindings, `src/worker.ts` shim, `src/env.d.ts`, `tsconfig.json`, `src/content.config.ts`); `pnpm install`; `node -e "import('@nevrlabs/strata').then(m => { if (typeof m.strata !== 'function') process.exit(1) })"`; `wrangler types`; `astro sync && astro check`; `astro build`; `wrangler d1 migrations apply DB --local --config wrangler.jsonc`; preview, then `/docs/` 200 with the seeded page, `Cache-Control: private, no-store` and the CSP (proof that the registered middleware ran and built a Reader). |
| **S2** home rule | §6: `home` option, `src/plugin/routes/home.ts`, the guard; `src/pages/index.astro` deleted with `home: 'docs'` in the same commit; `signIn: false` if Q3 is answered "public only" by then (§5) | `test/plugin/home.test.ts`; the fixture builds of §6; smoke: `/` → 302 `/docs/` with CSP and `private, no-store` |
| **A1, A2, A5** | §12.11 rows, unchanged | as §12.11 |
| **S3** move the wiki into `sites/wiki` (**risky; gated**) | every row of §3 under S3; `site-deploy.yml`; `deploy.yml` as caller | below |
| **A8, A3, A4, A6, A7** | §12.11 rows, unchanged | as §12.11 |
| **S4** version block | `CF_VERSION_METADATA` binding in the wiki's Wrangler config; the §7 deltas to §12.7, §12.9 and the A7 row | the A7 test additions of §7 |
| **S5** `strata-site` | the package half of Q3 if not in S2; then, in `NevrLabs/strata-site`, the checklist of §5 | §5 steps 6, 8 and 10 |

**S3 stops at an approval gate.** It is not started until the owner answers Q-W (§11): where the wiki's site code lives. If the answer is a repository of its own, S3 becomes "the wiki's own repository, built like `strata-site`" and this repository only gains `site-deploy.yml` and its guards; if the reusable workflow is needed before the answer, that half lands alone. The wiki's domain, Worker name, D1 database and R2 bucket stay the same either way.

**What S3 lands on.** S3 comes after A1, A2 and A5 and keeps what they add: A1's `prepare`, `run` and `clean` steps of the smoke, its marked-file cleanup and the `--persist-to` on every D1 and R2 operation and on the preview (§12.11, the A1 row), A2's K12 scan of the publication table and A5's whole-file `INSERT INTO audit` guard (A2 and A5 rows), and every existing smoke assertion. Its pull request runs the whole CI with the wiki in `sites/wiki`, including the smoke and the required dry run.

**What the wiki keeps (pull compatibility).** The wiki uses `./worker/pull` (§2.5) and keeps its `triggers.crons` (`wrangler.jsonc:22`), its D1 and R2 bindings, its three `GITHUB_*` Worker secrets and their `STRATA_GH_*` repository secrets, which the caller passes by name (§3, §4 step 8). When the owner retires pull (Q-P): the shim switches to `./worker`; `triggers` becomes `{ "crons": [] }`, because an absent `crons` leaves the deployed schedule in place and only an empty list removes it (`wrangler@4.172.1 deploy-helpers/src/triggers/deploy.ts:385-392`); the operator deletes the three Worker secrets with `wrangler secret delete` (a deploy's secrets file never removes them, §4 step 10) and the three repository secrets.

**S3 release.** Preconditions: the owner's answer to Q-W; branch protection on `main` (Q-B), which the deploy gate requires (§4 step 1) and which is off today (`gh api repos/NevrLabs/strata/branches/main` → `"protected": false`, no rulesets, read 2026-12-11); zero pending migrations on the live database (`wrangler d1 migrations list DB --remote --config sites/wiki/wrangler.jsonc` answers "No migrations to apply!"), so S3 is schema-neutral; the serving deployment and version recorded and deploys frozen (§4.4). After the merge: the deploy log shows "No migrations to apply", the custom domain `wiki.entelechia.cloud` and the run summary; `wrangler deployments status` shows that version at 100 percent; `curl` `/` 302 to `/docs/`, `/docs/` 200 with CSP and `private, no-store`, `/_strata/login` 302; a real sign-in; the cron trigger still listed. Failure modes: CI green but the deploy reads the wrong directory, a secret not passed by the new caller, or the pull secrets dropped. Recovery is §4.4, to the version recorded before the merge — at the time of writing the last recorded `main` deploy is run 48420863744, `Current Version ID: 8a4fb317-ad41-4cce-bb8b-73d35a067aa5`, which is a receipt for that run and not the target — then the reviewed revert, then deploys reopen. The database needs nothing, because S3 ships no migration.

## 11. Open questions for the owner

1. **Q-W.** Where does the personal wiki's site code live? Default: `sites/wiki/` in this repository, as S3 designs it. S3 waits for this answer (§10).
2. **Q-T.** One deployment per site, no shared database, no cross-site manager in v0.7 is the orchestrator's default on an unanswered question (O1). Confirm or change it? Default: confirm.
3. **Q3.** Should `strata.nevrlabs.com` have sign-in on day one, or serve public pages only? Default: public only, with the `signIn: false` option (§5): no identity provider needed, and no dashboard or web editing on that site until sign-in is turned on.
4. **Q1.** If Q3 is "signed in": which organisation-owned, Zitadel-compatible identity provider holds the site's sign-in project? Default: a NevrLabs-owned instance, never the personal `auth.entelechia.cloud`.
5. **Q2.** Which Cloudflare account owns `strata.nevrlabs.com`? Default: the account that holds the active `nevrlabs.com` zone, confirmed by its operator's readback (U5).
6. **Q-P.** Keep the wiki's legacy pull sync (cron and GitHub App secrets) or retire it? Default: keep it until you retire it; §10 says how.
7. **Q-B.** Turn on branch protection for `main` in `NevrLabs/strata` and `NevrLabs/strata-site` (pull request and a passing `build` check required)? The deploy workflow refuses an unprotected `main`. Default: yes.
8. **Q4.** Analytics (§7): is per-page traffic counting acceptable on a classified wiki, and at what granularity? Default: no per-page or per-reader counting in v0.7.

The editor (§8) and the landing mockup (§1, S5) are the owner's too; each has its own lane.

## 12. What is proven by reading, and what stays a gate

### 12.1 Verified by reading, within these bounds

- **U1 — A git dependency with no lifecycle script installs without a build allowance.** pnpm 10.34.10's git preparation returns before it consults the allowlist when the package has no relevant lifecycle script (https://unpkg.com/pnpm@10.34.10/dist/pnpm.cjs, lines 104751–104770, 104808–104818, 105822–105846, read by review R1). Bounds: the Strata package only; a transitive dependency's own scripts are a separate matter. Hence no `pnpm-workspace.yaml` in a site (§1).
- **U2 — `"private": true` does not block a git install.** The same file resolves, prepares and packs a GitHub dependency with no `private` check (lines 51067–51106, 104756–104770, 105794–105846); npm documents `private` as a publication guard (https://docs.npmjs.com/cli/v11/configuring-npm/package-json/#private). Bounds: install eligibility, not byte-identical tarballs. It is kept (§2.4).
- **U4 — `migrations_dir` inside `node_modules` is found, from the user config.** `d1 migrations apply` does not opt into the redirect (`wrangler@4.172.1 wrangler/src/d1/migrations/apply.ts:38-47,88-109`); config discovery returns the user config unless asked to redirect (`workers-utils/src/config/config-helpers.ts:37-78`); migrations are enumerated from `path.resolve(projectPath, migrationsDir)` (`workers-utils/src/d1-migrations.ts:38-53`), which follows pnpm's symlink. Bounds: the stated layout and this Wrangler; the SQL files must be in the packed `files` and the command run from the site with the user config passed explicitly (§2.5).
- **U8 — `astro:routes:resolved` can fail `astro build`.** The build awaits route discovery before `astro:config:done` (`astro@7.4.14` `dist/core/build/index.js:95-102`); the hook is awaited and a throw propagates (`dist/integrations/hooks.js:30-43,438-446`). Bounds: the interception point; the predicate itself is proven by the fixture builds of §6.
- **U9 — `job.workflow_sha` and the lockfile's commit are comparable.** GitHub defines `job.workflow_sha` and `job.workflow_repository` as those of the workflow defining the current job (https://docs.github.com/en/actions/reference/workflows-and-actions/contexts#job-context); pnpm 10.34.10 puts the full commit in the hosted tarball resolution or in `resolution.commit` (`pnpm.cjs` lines 51067–51106, 51127–51129). Bounds: not a guarantee of one literal lockfile key, and no cross-organisation run has executed it; §4 step 4 therefore fails on an absent field or a mismatch.
- **U10 — `secrets.required` and `--secrets-file` work together on a first deploy.** Deploy adds the file's values as `secret_text` bindings (`wrangler@4.172.1 deploy-helpers/src/deploy/deploy.ts:399-422`) before the required-secret check, which skips supplied names and recommends the file for a Worker that does not exist yet (`deploy-helpers/src/deploy/helpers/secrets-validation.ts:31-58`). Bounds: this Wrangler's CLI validation, not an account, a domain or the adapter's emitted config; the canary of §5 step 8 rehearses it.

### 12.2 Named gates

| # | Claim | Settled by | Fallback |
|---|---|---|---|
| U3 | `"main": "@nevrlabs/strata/worker"` (a package subpath) works through `wrangler types`, `astro build` and a deploy with the emitted config. | A pinned end-to-end fixture in CI, run by the S1 author if anyone proposes using it. | The default: the site's one-line `src/worker.ts` (§2.5). |
| U5 | Which Cloudflare account holds the active `nevrlabs.com` zone (name servers do not say). | The zone's operator, by a readback, before §5 step 2. | No resource is created until it is known. |
| U6 | The least-privilege permissions of the bootstrap credential and of the recurring deploy token (Workers Scripts, D1, R2, Zone and the custom-domain calls `wrangler@4.172.1 deploy-helpers/src/triggers/publish-routes.ts:257-292,384` makes). | The operator, by creating the tokens and exercising each call on the chosen account (§5 step 2). | A broader bootstrap credential held by the operator only, never by the repository. |
| U7 | The JSDoc `.js` files pass the strict `astro check` in the root and in a clean consumer. | The S1 author, by CI (§10, S1). | Keep the type in a `.d.ts` beside the `.js` file. |
| U11 | A landing page through `StarlightPage` with `template: 'splash'` renders under `prerender: false` with Strata's middleware, its headers and its CSP. Starlight supports the splash template there (`@astrojs/starlight@0.43.2` `dist/utils/starlight-page.js:54-66,92-108`), which does not prove this site's page. | The S5 author, by the rendered `/` checks of §6 against the packed site. | An ordinary Astro page with the same header and CSP gates. |
