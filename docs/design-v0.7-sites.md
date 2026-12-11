# Strata v0.7 — Sites and the service

**Status:** designed, not built. Nothing in this document exists in code at `65024ec`.
**Base:** `main` at `65024ec` (product). The admin panel contract is `docs/design.md` §12 on pull request #25 (pin in §7).
**Evidence:** every repository claim names file:line at `65024ec`. Tool claims name the source read on 2026-12-10 or 2026-12-11 UTC; behaviour that decides a design choice was read in the pinned package or tag that the live deploy installs (run 48420863744: Astro 7.4.14, Starlight 0.43.2, `@astrojs/cloudflare` 14.4.10, Wrangler 4.172.1): `https://unpkg.com/<pkg>@<ver>/<path>` for published packages, `https://raw.githubusercontent.com/cloudflare/workers-sdk/wrangler@4.172.1/packages/<path>` for Wrangler (written `wrangler@4.172.1 <path>` below). §12 lists what is proven by reading, within stated bounds, and what stays a gate.
**Research used:** `RESEARCH-01-package-build-deploy.md` (its recommendations are the starting point; where I changed one, the section says why).
**Revision:** fix round 2 after review R2 (REVISE). Every change answers a finding R2-01–R2-11 of that review; round 1 answered F01–F14 of R1.

## 0. Where each decision comes from

Nothing below is reopened by this document; each item says whose it is.

**Owner decisions**

| # | Decision | Source |
|---|---|---|
| O4 | The landing page is a designed page in the site repository's code; each deployment serves either it or the redirect to `/docs/`, chosen with one setting. The setting's name and values (`home: 'docs' \| 'site'`, §6) are an implementation choice. | The owner's native prompt for the page itself ("Strata itself should have the ability to build the frontend"; `strata.nevrlabs.com` "with good landing page"), and the owner-direction record (`owner-direction.md`, kept with this lane) for the either/or: that record is the provenance, not the prompt alone, which does not contain the choice. |

**Standing owner direction**

| # | Direction | Source |
|---|---|---|
| O8 | Git sync is the Markdown push endpoint, called by a reusable GitHub Actions caller, authorised by one token per source, with no GitHub App. | Provenance: the owner-direction record (push workflow, one token per source, no GitHub App). The product implements it today — push route `src/plugin/index.ts:50-52`, reusable caller `.github/workflows/sync.yml:7-23,73-85`, per-source token `README.md:11,28` — which evidences the implementation, not the decision. A scheduled pull handler is not part of this direction (§1, §10 S3). |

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

The ranges copy today's ranges (`package.json:15-30`); which releases they resolve to is the committed lockfile's answer, not this manifest's, and the exact set the live deploy ran is the run receipt's (§4 step 4).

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
      // Q3's public-only branch; the signed-in form omits `signIn` (default true).
      plugins: [strata({ levels: ['Public', 'Internal', 'Confidential', 'Restricted'], home: 'site', signIn: false })],
    }),
  ],
});
```

A bare specifier in `components` works: Starlight turns each entry into `export { default } from <id>` and only resolves ids starting with `.` against the root (`@astrojs/starlight@0.43.2` `dist/integrations/vite-virtual-modules.js:21,38`). `StrataOptions` accepts `levels` today (`src/plugin/index.ts:6-9`); `home` (S2) and `signIn` (Q3) are the only options this document adds. The sample above is Q3's public-only branch, which this document recommends; the signed-in branch omits `signIn` (its default is `true`) and adds the four `OIDC_*` vars to `wrangler.jsonc` below. Until Q3 is answered, nothing is provisioned (§5). The `idp: {...}` in `docs/design.md:21` is not an accepted option; S1 corrects that snippet with the one of §2.7.

`wrangler.jsonc` (the shape of `wrangler.jsonc:1-23`; push-only, so no `triggers`):

```jsonc
{
  "name": "strata-nevrlabs",
  "main": "./src/worker.ts",
  "compatibility_date": "2026-12-01",
  "compatibility_flags": ["nodejs_compat"],
  "d1_databases": [{
    "binding": "DB", "database_name": "strata-nevrlabs", "database_id": "<from §5 step 5>",
    "migrations_dir": "node_modules/@nevrlabs/strata/migrations"
  }],
  "r2_buckets": [{ "binding": "FILES", "bucket_name": "strata-nevrlabs-files" }],
  "version_metadata": { "binding": "CF_VERSION_METADATA" },
  "routes": [{ "pattern": "strata.nevrlabs.com", "custom_domain": true }],
  "secrets": { "required": ["OPERATOR_TOKEN"] }
}
```

That is Q3's public-only branch, which this document recommends: one Worker secret and no identity-provider vars. The signed-in branch adds four vars — `OIDC_ISSUER`, `OIDC_CLIENT_ID`, `OIDC_PROJECT_ID`, `OIDC_AGENT_CLIENT_IDS` — extends `secrets.required` to `["OIDC_CLIENT_SECRET", "SESSION_SECRET", "OPERATOR_TOKEN"]`, and omits `signIn: false` from the plugin options. `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` are the pipeline's Cloudflare credentials, not Worker secrets, and never appear in this file (§4, §5). `secrets.required` makes `wrangler deploy` "fail with a clear error if any required secrets are not configured" (https://developers.cloudflare.com/workers/configuration/secrets/).

`src/worker.ts` — the site's own Worker entry, one line (§2.5):

```ts
export { default } from '@nevrlabs/strata/worker';
```

`tsconfig.json` — `{ "extends": "astro/tsconfigs/strict", "include": [".astro/types.d.ts", "**/*"], "exclude": ["dist", ".worker-snapshot"], "compilerOptions": { "skipLibCheck": true } }`, the shape of `tsconfig.json:1-8`. `skipLibCheck` is kept, as the root keeps it (`tsconfig.json:6`): the site's check is about its own sources, not about third-party declarations it cannot fix. `src/env.d.ts` is two lines: `/// <reference path="../.astro/types.d.ts" />` and `/// <reference types="@nevrlabs/strata/env" />` (§2.4, §2.8).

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

The landing page, its CSS and its assets are public by design: they render no D1 content and sit outside the page pipeline, so a reader's clearance changes nothing on them. Their look comes from the site mockup (`/home/rpw/.cache/strata-lanes/site-mockup/`, lane M1), which is **still under review**; S5 depends on its approval and this document approves nothing. The response-header rule of `docs/design.md` §8 applies to the page: an inline script needs its hash in the package's fixed list (`src/csp.ts:8-20`), which the policy carries (`src/csp.ts:22-31`); the middleware sets it only on a response that has no `Content-Security-Policy` of its own (`src/middleware.ts:36`), so a page or route that sets one keeps its own policy and is the site's responsibility. Astro may inline a small processed script (https://docs.astro.build/en/guides/client-side-scripts/, "Automatic inlining"), so a site that needs a script serves it as a file.

`docs/` — Markdown with `title`, `level`, `order` frontmatter, the three fields the sync reads (`src/sync/reconcile.ts:148-153`). A file without `level:` publishes at the top level (`README.md:32`).

`.github/workflows/deploy.yml` and `.github/workflows/sync.yml` are added in the stages of §5, not in the first commit. Their final form:

```yaml
# deploy.yml
on:
  pull_request:
  push: { branches: [main] }
  workflow_dispatch:
permissions: { contents: read, pull-requests: read }
jobs:
  site:
    uses: NevrLabs/strata/.github/workflows/site-deploy.yml@<S>
    with:
      site: '.'                   # this repository's root
      strata-commit: <S>          # the same 40-hex sha as package.json
      deploy: ${{ github.event_name == 'push' || github.event_name == 'workflow_dispatch' }}
      migrate: true            # a permission step 9 checks against the release's own files
    secrets:
      CLOUDFLARE_API_TOKEN: ${{ secrets.CLOUDFLARE_API_TOKEN }}
      CLOUDFLARE_ACCOUNT_ID: ${{ secrets.CLOUDFLARE_ACCOUNT_ID }}
      OPERATOR_TOKEN: ${{ secrets.OPERATOR_TOKEN }}
      # signed-in branch only: OIDC_CLIENT_SECRET, SESSION_SECRET
  site-checks:                # pull requests only: the product's own gates, run in this site (§5.1)
    if: github.event_name == 'pull_request'
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with: { path: site }
      - uses: actions/checkout@v4
        with: { repository: NevrLabs/strata, ref: <S>, path: strata }
      - uses: pnpm/action-setup@v4
        with: { package_json_file: site/package.json }
      - uses: actions/setup-node@v4
        with: { node-version: 22.23.5 }
      - run: pnpm install --frozen-lockfile
        working-directory: site
      - run: pnpm exec astro build
        working-directory: site
      - run: node strata/scripts/check-site.mjs site
```

There is no `recovery` input and no commit input, so neither a dispatch nor a re-run can select history: a dispatch takes the head of `main`, and a re-run keeps its original commit, which the gate refuses unless it is still that head (§4.2). `deploy` and `migrate` are required inputs with no default; the caller computes them from named facts — this event and this branch for `deploy`; whether the release may migrate at all for `migrate` — and the called workflow decides the rest itself: its gate applies the freeze (§4.1 step 2), and step 9 decides what a release applies from the files that release adds, never from the flag. A caller that folds the freeze into `deploy` would turn a frozen push into a green dry run and a re-run of it into a dry run for ever; the freeze belongs to the gate. The second job, `site-checks`, is the pull request's path through the product's own gates (§5.1): it runs on its own runner, so it does for itself what the `site` job did on another: it checks out this repository and `NevrLabs/strata` at `strata-commit`, installs the pinned toolchain, reading pnpm's version from the site's own manifest because the site is checked out under a directory, installs the site from its lockfile, builds the site, and only then runs the runner that checkout carries, which needs both the installed package and the built Worker. The called workflow still refuses what its own gate rejects (§4.1).

```yaml
# sync.yml (the README's caller, README.md:13-26)
on: { push: { branches: [main] } }
permissions: { contents: read }
jobs:
  sync:
    uses: NevrLabs/strata/.github/workflows/sync.yml@<S>
    with: { docs-dir: docs/, path-prefix: strata/ }
    secrets:
      STRATA_URL: ${{ secrets.STRATA_URL }}
      STRATA_SYNC_TOKEN: ${{ secrets.STRATA_SYNC_TOKEN }}
```

Secrets are named, never `inherit`: the called deploy workflow sees only these, not the sync token. A caller's `deploy: true` is a request; the called workflow decides (§4).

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

Astro loads a `.js`/`.mjs` config with a native `import()` first and, when that throws a load error, loads it again through Vite (`astro@7.4.14` `dist/core/config/vite-load.js:8-38`). The fallback is not universal — `ERR_DLOPEN_DISABLED` is rethrown rather than retried (`:24-38`) — and that is the point: the config graph must load natively. Node "refuses to handle TypeScript files inside folders under a `node_modules` path" (https://nodejs.org/docs/latest-v22.x/api/typescript.html, "Type stripping in dependencies"), and a config that loads only through the fallback is a config no test of ours proves. **The requirement is native-import compatibility of the config-time graph.** That graph is three files: `src/plugin/index.ts` imports `../auth/routes` and `./config` (`src/plugin/index.ts:1-4`); `config.ts` and `auth/routes/index.ts` import nothing.

**Decision: those three files become `.js` with `// @ts-check` and JSDoc types, and their relative imports get explicit extensions (`'../auth/routes/index.js'`, `'./config.js'`).** "Renamed" is not enough: `src/auth/routes/index.ts:7` and `:9` carry TypeScript annotations (`(file: string): string`, `: { pattern: string; entrypoint: string }[]`), which are not JavaScript. Both become JSDoc (`/** @param {string} file @returns {string} */`, `/** @type {{ pattern: string; entrypoint: string }[]} */`); the same is done to every annotation, interface and `import type` in `src/plugin/index.ts` and `src/plugin/config.ts`. RESEARCH-01 §1.5 proposed an esbuild bundle produced by a `prepare` script. I take the smaller path:

1. No build step, no `dist/`, no `esbuild` dependency, no `prepare`. The research's own risk 1 ("forgetting `prepare` breaks every site's config load") disappears.
2. A git dependency with no lifecycle script never reaches pnpm's build allowance (U1).
3. `import.meta.url` keeps pointing at the real file, so the route bases at `src/plugin/index.ts:14` and `src/auth/routes/index.ts:7` stay correct. **The `authRoutes(base)` change the research names (RESEARCH-01 §1.3) is therefore not needed**: it was only needed because a bundle moves the file.

The `.js` files are type-checked: Astro's base tsconfig sets `allowJs` (`astro@7.4.14` `tsconfigs/base.json:27`), the repository extends it (`tsconfig.json:2`), and `// @ts-check` turns on checking per file (https://www.typescriptlang.org/docs/handbook/intro-to-js-ts.html). That the JSDoc passes the strict check is U7, a gate in S1. ESLint already lints `.js` under `src/` (`eslint.config.mjs:16,52`).

### 2.3 What ships as source, and the middleware

Everything else stays `.ts`/`.astro` and is compiled by Vite inside the site's build: routes are injected as file paths (`src/plugin/index.ts:43-62`), and the Cloudflare adapter sets `ssr.noExternal = true` for the server build (`@astrojs/cloudflare@14.4.10` `dist/index.js:403-410`, with an explicit exception for `sharp`), so package sources are bundled into the Worker. That bounds the claim: `noExternal` covers the server bundle, not every virtual or runtime import this package might make, which the S1 fixture's build and request prove. Starlight ships the same way: its `exports` maps `./components` to `./dist/components.ts` and `./routes/*` to its route files (https://unpkg.com/@astrojs/starlight@0.43.2/package.json).

**The middleware is registered by the plugin.** Today it is found only because it sits at the project's own `src/middleware.ts`: Astro resolves `<srcDir>/middleware` and nothing else as the project's middleware (`astro@7.4.14` `dist/core/middleware/vite-plugin.js:41-52`). Inside `node_modules` it would never run, and `Page.astro`, `SignIn.astro` and every route assume `locals.reader` exists (`src/plugin/routes/Page.astro:11`, `src/components/SignIn.astro:11`). So:

- **S1 moves `src/middleware.ts` to `src/plugin/middleware.ts`** — *moved, imports rewritten*, not "unchanged": its three relative imports become `../auth`, `../csp` and `../store/levels` (`src/middleware.ts:4-6`), which is the only change to the body. In the same commit the plugin's `astro:config:setup` hook registers it with `addMiddleware({ entrypoint: new URL('./middleware.ts', import.meta.url), order: 'pre' })`. Astro 7.4.14 names the hook `addMiddleware` (`dist/integrations/hooks.js:199-205`; `dist/types/public/integrations.d.ts:319,335`); there is no `injectMiddleware`. The entrypoint may be a URL (`hooks.js:204`).
- **No site carries its own copy**, and the root drops its own file in that same commit, so nothing runs twice: once `src/middleware.ts` is gone, the project's middleware slot is empty and only the registered one runs (`vite-plugin.js:47-48`).
- **Order.** Astro composes `sequence(pre…, the project's own middleware, post…)` (`vite-plugin.js:69-78`). Starlight registers its own `@astrojs/starlight/locals` as `pre` in its `astro:config:setup` (`@astrojs/starlight@0.43.2` `dist/index.js:33-36`) and inserts the plugin's `strata-routes` integration after itself (`dist/index.js:65`); Astro runs integrations pushed during the loop in order (`hooks.js:124-125`). So the order is Starlight's locals, then Strata's, then a site's own `src/middleware.ts` if it has one — the order of today, where Starlight's `pre` runs before the project's file. A site's own middleware therefore sees `locals.reader` and its responses still pass through Strata's header defaults.
- The K1 lint exception that lets the middleware import `env` moves with the file (`eslint.config.mjs:68`). S1 updates `test/plugin/config.test.ts` too: its `Setup` type (`:9-18`) has only `injectRoute` and `updateConfig` today and gains `addMiddleware`, and the test asserts one registration with `order: 'pre'` and an `entrypoint` URL ending `src/plugin/middleware.ts`. The test's imports (`@astrojs/starlight/types` at `:1`, `../../src/plugin/index` at `:6`) and `vitest.config.ts:4` keep resolving because the root keeps `astro`, `@astrojs/starlight` and the adapter as its own dependencies while it is an install (§2.4, §2.8).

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
    "files": ["src", "migrations", "scripts/csp-hashes.mjs", "scripts/deploy-preflight.mjs"],
  "peerDependencies": { "astro": "^7.4.14", "@astrojs/starlight": "^0.43.2", "@astrojs/cloudflare": "^14.4.10" }
}
```

`dependencies` and `devDependencies` stay as they are (`package.json:15-30`); `astro`, Starlight and the adapter remain dependencies of the root while it is an install, and also become peers. `files` gains `scripts/csp-hashes.mjs`, because a consumer's own check needs the same hash comparison the smoke runs and cannot import it, and `scripts/deploy-preflight.mjs`, because the deploy's preflight runs from the installed package (§4.1 step 7) and cannot import it from a checkout it does not have. **`"private": true` stays** (`package.json:4`): it is npm's guard against publication ("npm will refuse to publish it", same page), it does not stop a git install (U2), and it is dropped only when publication is authorised on purpose. `src/env.d.ts` loses its first line (`src/env.d.ts:1`, a reference to the repository's own `.astro/types.d.ts`, which does not exist inside `node_modules`) and gains `/// <reference path="./virtual.d.ts" />`, so the one `./env` entry carries the ambient types: `src/env.d.ts:4-24` declares `App.Locals` and the optional `OPERATOR_TOKEN` on `Cloudflare.Env`, which is not a complete site or Workers binding declaration — the site's bindings come from its own `wrangler types` output — and `src/virtual.d.ts:2-7` declares `virtual:strata/config`. The root install keeps its generated types through `tsconfig.json:3`, which includes `.astro/types.d.ts` itself.

**Toolchain pin (S1).** `packageManager` pins pnpm; `pnpm/action-setup` reads it when its `version` input is omitted (https://raw.githubusercontent.com/pnpm/action-setup/v4/README.md, `version`), so `ci.yml:18-20` and `deploy.yml:25-27` drop `version: 10`. Node is pinned to `22.23.5`, the version the live deploy ran (run 48420863744, `setup-node` log), in `ci.yml:22-24` and `deploy.yml:29-31`. S1 commits `pnpm-lock.yaml` and both workflows install with `--frozen-lockfile` instead of `--no-frozen-lockfile` (`ci.yml:26-27`, `deploy.yml:33`).

**S3** — the wiki's scripts and Astro dependencies move to `sites/wiki/package.json`; the root keeps `test`, `lint`, `guards` and the dev dependencies those need, and its `build`, `dev`, `check` and `types` scripts are removed in the same commit that moves the install (§3).

### 2.5 The Worker entry

**Default: a one-line local re-export.** A site's Wrangler `main` is `./src/worker.ts`, whose one line re-exports the package's entry (§1). Package-subpath support in `main` belongs to the Cloudflare Vite plugin that the adapter uses (workers-sdk commit `0837a8d`, https://github.com/cloudflare/workers-sdk/commit/0837a8d4e406809e388dc06ad0b26a77b350f7b4; the adapter "relies on the Cloudflare Vite plugin", https://docs.astro.build/en/guides/integrations-guide/cloudflare/), not to Wrangler: standalone Wrangler resolves `main` as a file path, `path.resolve(entryRoot, main)` (`wrangler@4.172.1 wrangler/src/deployment-bundle/resolve-entry.ts:14-29`), and `wrangler types` emits `mainModule: typeof import("<main>")` from it (`wrangler/src/type-generation/index.ts:2219`). A local file satisfies both. Putting the package subpath straight into `main` stays a gate (U3): it may be used only after a pinned end-to-end fixture passes `wrangler types`, `astro build` and `wrangler deploy --dry-run` with the adapter's emitted config. The proof is the dry run and nothing more: a dry run performs Wrangler's own entry resolution and bundle with the emitted config, which is the whole question, while a live deployment would add an account and a domain to the experiment and prove nothing further about `main` (§12.2, U3).

**Two entries.** `./worker` (`src/push-worker.ts`, new in S1) exports `fetch` only, the adapter's `handle` (`src/worker.ts:1-8`): what every new site uses. `./worker/pull` is today's `src/worker.ts:1-19`, which adds the `scheduled` pull handler (`:11-18`): only the existing wiki uses it, as its compatibility path (§10, S3).

**Which config each command reads.** D1 commands get the user config explicitly (`--config wrangler.jsonc`): an explicit config is used as is, with no redirect (`wrangler@4.172.1 workers-utils/src/config/config-helpers.ts:41-47`). `wrangler deploy` runs after `astro build` with no `--config`, so it follows the adapter's redirect file `.wrangler/deploy/config.json` (`workers-utils/src/constants.ts:9`, `config-helpers.ts:102`) to the emitted config, as today's deploy does ("Using redirected Wrangler configuration", run 48420863744).

### 2.6 Migrations reach the site's database

`migrations_dir` is resolved from the directory of the user config and its files are enumerated there (`wrangler@4.172.1 workers-utils/src/d1-migrations.ts:38-53`), so `node_modules/@nevrlabs/strata/migrations` is an ordinary directory to Wrangler, through pnpm's symlink (U4). **Decision: `"migrations_dir": "node_modules/@nevrlabs/strata/migrations"`**, no copy step. Applied migrations are tracked by file name in the database's `d1_migrations` table (`packages/wrangler/src/d1/migrations/helpers.ts:238-251` at workers-sdk `8ec5f3dd`), so a moved folder re-runs nothing while the names stay the same. Name tracking is all it is: it assumes the same file names, the same ledger table, the same migrations directory and the same database, so every release reads the ledger of the exact database it deploys to (§4 step 9).

**The rules for the package from v0.7.**

1. The migration history is immutable and named: an applied file is never edited, renamed or removed.
2. **A migration-bearing release is compatible with the actual running release**, not merely with N−1, and that is proved on one database migrated to the running release's schema: the old release reads and writes through every prefix, the new release writes, the old release reads again. Every prefix matters because the deploy applies the files before the new Worker is live and Wrangler applies them one at a time, so a failure leaves the earlier ones applied (`wrangler@4.172.1 wrangler/src/d1/migrations/apply.ts:165-177`, `:222-241`).
3. **The supported upgrade edges are named.** A deploy from a running release on that list proceeds; a direct upgrade from any other release is refused, and goes either through the supported intermediate release or through a separately approved maintenance window with traffic stopped and a rehearsed restore.
4. **Additive DDL is a technique, not the criterion.** Expand and contract across releases is sound and is preferred. A new constraint, a trigger, a backfill or a new meaning for an existing column can break the old code while only adding.
5. **A release that adds no migration applies none.** It verifies the ledger instead and fails on any pending file (`migrate: false`, §4 step 9) — Wrangler's `apply` is never its path.
6. The set a release adds is derived at implementation time from `migrations/`, not from this document (A2 adds `0009` and `0010` before S3, §10).

The history is not uniformly additive today. `0008_push_sync.sql:15-49` rebuilds `sync_sources` and makes the pull fields `repo` and `branch` nullable — the capacity for push rows, not the rows themselves, which the push path inserts — and the pull code before push sync typed both as always present and listed every row (`git show b2bc1b2^:src/store/sync.ts`, lines 36-38 and 80-85). Rolling back to that code once push rows exist is a hazard. Its receipt — "No migrations to apply" in run 48420863744 — is for the one database it ran on, `strata-wiki`.

### 2.7 Correction to `docs/design.md`

`docs/design.md:16` shows `cloudflare({ workerEntryPoint: { path: 'src/worker.ts' } })`, which the adapter removed ("If you were using a custom `workerEntryPoint` configuration in the adapter options, this has been removed", https://docs.astro.build/en/guides/integrations-guide/cloudflare/), and `:21` shows an `idp` option `StrataOptions` does not accept (`src/plugin/index.ts:6-9`). The code already does the entry the current way (`astro.config.mjs:14`, `wrangler.jsonc:3`). S1 corrects the snippet to `adapter: cloudflare()` plus `"main"` in Wrangler and drops `idp`; this lane does not edit `docs/design.md`.

### 2.8 The type projects, and what each check proves

Three type projects, three different jobs, and no check stands in for another.

- **The root project** is `tsconfig.json:1-8`: `astro/tsconfigs/strict`, `include` of `.astro/types.d.ts` and `**/*`, `exclude` of `dist` and `.worker-snapshot`, `skipLibCheck` (`:6`). It covers `src`, `test` and `scripts` — the package's sources, its tests and its guards — and the root keeps `astro`, `@astrojs/starlight` and `@astrojs/cloudflare` as its own dependencies while it is an install (§2.4), so `test/plugin/config.test.ts:1` and `vitest.config.ts:4` resolve Starlight, Astro and the plugin directly, with no peer indirection. `pnpm check` (`astro sync && astro check`) is this project's gate, and it is U7: the JSDoc `.js` files pass it.
- **A site project** is what `astro sync` generates in that site: `.astro/types.d.ts` for its routes and content, included by the site's own `tsconfig.json` (§1) with the site's `src`. It does not include the package's sources or tests; the site checks its own code against the types the package exports, which is what a consumer actually experiences.
- **What a consumer sees** of the package is its declarations, not its sources: `./env` resolves to `src/env.d.ts` for `App.Locals` and `Cloudflare.Env`, and that file references `src/virtual.d.ts` for `virtual:strata/config` (§2.4). The package's runtime files ship as JavaScript with JSDoc (§2.2) plus the `.ts`/`.astro` sources Vite compiles (§2.3); their own type-correctness is the root project's business, not a site's.

Two gates, named separately: **the package's sources pass the root check** (U7, S1), and **a clean consumer passes `astro check` and a rendered request** — the S1 tarball fixture, and after S3 the wiki in its own directory — which proves the exported declarations and the runtime together. Including site types in a check has never proved the package's sources, and this document stops implying it.

## 3. Every file that moves, is added or is deleted

Paths: the repository root is `./`; the wiki site, if Q-W keeps it here, is `sites/wiki/`. Generated files: `.gitignore:1-17` lists `node_modules/`, `dist/`, `.astro/`, `.wrangler/`, `.worker-snapshot/`, `worker-configuration.d.ts`, `.dev.vars`, `preview.log`, `page.html`, `body404.html`, `deploy.log`, `seed.log`, `object.bin`, `*.hdr`, `*.out`, `dist.log` and `public.html`; the patterns are unanchored, so they match under `sites/wiki/` too. They do not cover the smoke script's other outputs — `page404.html`, `import404.html`, `push404.html` and `flip.log` (`scripts/smoke.sh:161-162,172,195,213`) — which S3 adds. ESLint's ignores are rooted (`eslint.config.mjs:25-34`) and need `sites/*/` copies (S3).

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
| `astro.config.mjs` | `sites/wiki/astro.config.mjs`, importing `@nevrlabs/strata`, components by package specifier, `home: 'docs'`, and A1's `persistState` from `STRATA_LOCAL_STATE` (admin §12.11, the A1 row) | S3 adds `sites/wiki/astro.config.mjs` to `scripts/guards.mjs:24`; at `65024ec` that list holds only the root's files and the two configs |
| `wrangler.jsonc` | `sites/wiki/wrangler.jsonc`: `name`, D1 name and id, R2 bucket, route and the cron of `wrangler.jsonc:2-22` copied byte for byte; `main` `./src/worker.ts`; `migrations_dir` per §2.6; `secrets.required` | the S3 release checks of §10 |
| new `sites/wiki/src/worker.ts` | `export { default } from '@nevrlabs/strata/worker/pull';` — the pull compatibility path (§10) | — |
| `src/content.config.ts`, `src/content/docs/.gitkeep`, `public/_headers` | `sites/wiki/src/…`, `sites/wiki/public/_headers` | — |
| new `sites/wiki/src/env.d.ts`, `sites/wiki/tsconfig.json` | the two references of §1; the tsconfig of §1 as it stands — it includes the wiki's own sources and its generated `.astro/types.d.ts` only (§2.8). The package's `.ts`, `.js` and `.astro` sources and the tests stay the root project's; including them here would have made one check stand in for the other | `astro check` in `sites/wiki` (below), and separately the root `pnpm check` |
| new `sites/wiki/package.json` | `"@nevrlabs/strata": "workspace:*"`, the three peers, `wrangler`, `@astrojs/check`, `typescript`; scripts `dev`, `build`, `check`, `types` | — |
| `.github/workflows/deploy.yml` | the wiki's caller: `uses: ./.github/workflows/site-deploy.yml`, `site: sites/wiki`, `strata-commit: ${{ github.sha }}`, `deploy` from the named facts, `migrate: false` (§2.6 rule 5), the three required secrets and the three `STRATA_GH_*` by name. A local reference runs "from the same commit as the caller" (https://docs.github.com/en/actions/how-tos/reuse-automations/reuse-workflows), which is not a reason to deploy: the caller passes `deploy: true` explicitly and the called workflow still gates it (§4.1) | guard 5 (`scripts/guards.mjs:85-91`) reads `deploy.yml`, and S3 extends it to check that the caller passes the three `STRATA_GH_*` names |
| new `.github/workflows/site-deploy.yml` | §4 | — |
| `.github/workflows/ci.yml` | below | — |
| `scripts/smoke.sh` | addresses its inputs from its own location: `ROOT=$(cd "$(dirname "$0")/.." && pwd)`, then `$ROOT/test/fixtures/seed.sql` and `$ROOT/scripts/csp-hashes.mjs` (`scripts/smoke.sh:15,213`); its Wrangler commands name the D1 database `strata-wiki` and the R2 bucket `strata-wiki-files` (`:15,19,194`), which are the names behind the Worker's `DB` and `FILES` bindings (`wrangler.jsonc`), so the move keeps both names in one place; every Wrangler command keeps A1's `--persist-to` | every existing assertion is kept; CI calls `bash ../../scripts/smoke.sh` from `sites/wiki` |
| `scripts/guards.mjs` | `sources` (`:24`) adds every file under `sites/*/src` and `sites/*/astro.config.mjs`; the K1 scan's path predicate (`:73`, `path.startsWith('src/')`) becomes `/^(src\|sites\/[^/]+\/src)\//`, with the exceptions of `:72` kept for `src/` only; the K12 scan's extension filter (`:39`, `ts\|mjs\|astro`) becomes every script extension of `eslint.config.mjs:16` plus `astro`; a new self-check runs both predicates over two fixtures read as site paths (`test/fixtures/site-k1.astro` as `sites/wiki/src/pages/k1.astro`, `test/fixtures/site-k12.js` as `sites/wiki/src/k12.js`) and fails unless both are reported | the K1 fixture proof (`:47-69`) unchanged; the new self-check is the negative fixture for site code |
| `eslint.config.mjs` | `files` (`:52`) adds `sites/*/src/**/*.${EXT}` and `sites/*/*.${EXT}`; ignores (`:25-34`) add `sites/*/dist/**`, `sites/*/.astro/**`, `sites/*/.wrangler/**`, `sites/*/.worker-snapshot/**`, `sites/*/worker-configuration.d.ts` | K1's lint rules then apply to site code |
| `AGENTS.md` | layout block (`AGENTS.md:15-27`) updated; `src/pages/_strata/` (`:24`) was already wrong (routes live in `src/plugin/routes/`) | — |
| `README.md` | adds "Make a site" pointing at `NevrLabs/strata-site` | — |

**Which command runs where after S3.** Root: `pnpm test` — Vitest builds its Workers runtime inline with miniflare, the `DB` and `FILES` bindings and migrations read from `./migrations` (`vitest.config.ts:17-28`), so it needs no Wrangler config; it proves runtime state, not independent TypeScript or peer resolution, which §2.8 assigns to the checks themselves —, `pnpm lint`, `pnpm guards` and `pnpm check`. `sites/wiki`: `pnpm types` (`wrangler types`), `pnpm check` (`astro sync && astro check` over the wiki's own sources and generated types, §2.8), `pnpm build`, the local migrations with `--config wrangler.jsonc`, the smoke, a **required** `wrangler deploy --dry-run` that must succeed, and, as a separate step that never fails the job, the bundle-size report (today's step swallows a failed dry run, `ci.yml:57`). CI runs A1's `prepare` before the build and its always-run `clean` after the smoke (admin §12.11, the A1 row), both with `working-directory: sites/wiki`. The package's clean-install job of S1 keeps running on every pull request.

Deleted across S1–S3: `src/pages/index.astro` (S2) and the root `src/middleware.ts` (moved, S1). Nothing else.

## 4. Build and deploy

### 4.1 `site-deploy.yml`

```yaml
on:
  workflow_call:
    inputs:
      site: { type: string, required: true }            # repository-root-relative: '.' or sites/<name>
      strata-commit: { type: string, required: true }   # 40-hex; the commit the package is pinned to
      deploy: { type: boolean, required: true }         # no default: the caller names the fact
      migrate: { type: boolean, required: true }        # no default: false is a no-migrate site (§2.6)
    secrets:
      CLOUDFLARE_API_TOKEN: { required: false }   # absent on fork PRs
      CLOUDFLARE_ACCOUNT_ID: { required: false }
      OIDC_CLIENT_SECRET: { required: false }     # the signed-in branch only
      SESSION_SECRET: { required: false }
      OPERATOR_TOKEN: { required: false }
      STRATA_GH_APP_ID: { required: false }       # the wiki's pull compatibility path only
      STRATA_GH_APP_PRIVATE_KEY: { required: false }
      STRATA_GH_INSTALLATION_ID: { required: false }
permissions: { contents: read, pull-requests: read }   # the gate's two reads (step 2); a called workflow can only narrow the caller's grant
jobs:
  site:
    runs-on: ubuntu-latest
    timeout-minutes: 20
    concurrency:
      group: strata-deploy-${{ github.repository }}-${{ inputs.deploy && 'main' || format('pr-{0}', github.event.pull_request.number || github.run_id) }}
      cancel-in-progress: false
```

No job-level `defaults` and no job-level `env`. The gate runs at the runner root, where `sites/<name>` may not exist yet; every step that runs a site command names `working-directory: ${{ inputs.site }}` itself. A job-level default would also have to exist before the shell starts (https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax#jobsjob_iddefaultsrunworking-directory).

Steps, in order:

1. **Checkout at the root.** `actions/checkout@v4` with `persist-credentials: false` and `fetch-depth: 1`. Nothing else runs before it: the gate needs the tree, and `git ls-files` needs a checkout.

2. **Gate — no secret in scope, nothing remote touched.** At the runner root, with only `inputs`, `github`, `vars` and the run's own `GITHUB_TOKEN` (never a Cloudflare value):
   - `site` is a repository-root-relative directory with no `..`, no leading `/`; `git ls-files --error-unmatch "${SITE%/}/wrangler.jsonc"` must succeed, so only a tracked site can deploy.
   - `strata-commit` matches `^[0-9a-f]{40}$`.
   - If `deploy` is `true`: the event is `push` or `workflow_dispatch`; `github.ref` is `refs/heads/main`; `github.ref_protected` is `true`; `vars.STRATA_DEPLOY_FREEZE` is empty.
   - **Branch policy, read from GitHub, not from the ref bit.** `gh api "repos/${GITHUB_REPOSITORY}/rules/branches/main"` must return a rule with `type: required_status_checks` whose `parameters.required_status_checks[].context` contains `site / site` and `site-checks`, and a rule with `type: pull_request` whose `parameters.required_approving_review_count` is at least 1. That endpoint lists rules, not the rulesets' bypass lists (https://docs.github.com/en/rest/repos/rules, "Get rules for a branch"), and no token a workflow may hold can read the list: GitHub returns a ruleset's `bypass_actors` only to a caller with write access to that ruleset (https://docs.github.com/en/rest/repos/rules, "Get a ruleset for a repository"), which is a repository administration permission the run's token has no scope for. So the gate does not read the list and does not take a missing field for an empty one. It refuses what a bypass would produce. On the deploy arm, `gh api "repos/${GITHUB_REPOSITORY}/commits/${GITHUB_SHA}/pulls"` must return exactly one pull request and it must be merged, and GraphQL must show that pull request with `reviewDecision: APPROVED`: a direct push returns none, and a merge an administrator forced without a review returns `REVIEW_REQUIRED`; each stops the release. Both reads need `contents: read` and `pull-requests: read`: the caller grants both (§1) and the called workflow keeps both for its job's token (below), because a called workflow's `permissions` can only narrow what the caller gave, and a token without the second would fail the gate on every deploy. A merge forced past a failing check is not caught by these reads: its deploy builds the same commit again, so a failure in the build stops there, and a failure in `site-checks` alone would reach this gate. Q-B asks the owner for no bypass actor at all; that rule, not a read, is what closes it. `site / site` is what a caller job named `site` reports for the reusable workflow's job of that name; a site repository's pull requests report no check called `build`, so a rule that waits for one never passes. `ref_protected` alone is not accepted: it reports that some rule exists, not that a pull request, a review and the two checks are required (https://docs.github.com/en/actions/reference/workflows-and-actions/contexts). The `pull_request` rule is read on every run, not only when Q-B is granted: a `main` that can be pushed to without a review gives the gate nothing to stand on, and an empty `bypass_actors` is what makes that true for administrators too.
   - **Main's head, read without a credential.** The repository is public, so `git ls-remote "https://github.com/${GITHUB_REPOSITORY}.git" refs/heads/main` works as an anonymous read; the result must equal `github.sha`. The comparison is made only when `deploy` is `true`: on a pull request `github.sha` is the merge commit of that pull request, not the head of `main`, and a dry run does not need to be the head of anything (https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows, `pull_request`). A private repository would need a read-only token, which Q-B decides.
   - Any failure ends the job with nothing installed and nothing remote touched. `github.repository` is the site's repository: for the wiki that is this repository, for `strata-site` it is that one.

3. **Toolchain.** `pnpm/action-setup` with no `version` (it reads the site's `packageManager`), `actions/setup-node` with `node-version: 22.23.5`, then `pnpm install --frozen-lockfile` with `working-directory: ${{ inputs.site }}`.

4. **Pin check.** If `job.workflow_repository` is not `github.repository` (another repository's caller): `job.workflow_sha` must equal `strata-commit`, and the frozen lockfile's resolution of `@nevrlabs/strata` must name the same commit — the full sha in its hosted tarball URL or in `resolution.commit` (U9) — or the job fails, also when the entry or the field is missing. If it is the caller's own repository (the wiki): `job.workflow_sha` and `strata-commit` must both equal `github.sha`, and the importer's specifier must be `workspace:*`; that specifier is what a workspace install records, it is not a resolved version, and the resolved link is local, so the proof is the commit identity of the run itself. "Deploy site X at Strata Y" is then one sha.

5. **Types, check, build.** `pnpm exec wrangler types`, `pnpm exec astro sync && pnpm exec astro check`, `pnpm exec astro build` — all with the site's working directory. The build writes the adapter's redirect file, `.wrangler/deploy/config.json`, which step 7 reads.

6. **Dry run, required.** `set -o pipefail` first, then `pnpm exec wrangler deploy --dry-run --outdir .worker-snapshot 2>&1 | tee deploy.log`; a failure fails the job, and `pipefail` makes Wrangler's exit status the step's rather than `tee`'s. The bundle-size report reads `deploy.log` in its own step, `if: always()`, and never changes the result. **A pull request stops here** (`deploy` false): nothing on Cloudflare changes and no Cloudflare secret is needed, which matters because "secrets are not passed to the runner when a workflow is triggered from a forked repository" (https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows); the same page notes configurable private-fork behaviour, which is why no secret is in scope before this point and why the deploy arm exists only behind step 2's gate. On a pull request the step then runs the preflight's entry point once, in its `--plan` mode (step 7), with no secret in scope: the parity check, the required names and the mode are printed, so the first deploy is not the first time that entry point runs.

7. **Preflight and config parity, before any remote work.** Only on the deploy arm. This step's `env` holds exactly the six Worker/App names and the two Cloudflare names; nothing else. It runs `node node_modules/@nevrlabs/strata/scripts/deploy-preflight.mjs`: the script is shipped in the package's `files` (§2.4), and a site directory holds no copy of it. For the wiki, whose package is the checkout's root, the same file is `scripts/deploy-preflight.mjs`. With `--plan` it makes every check below that needs no secret value and prints the rest as names; the deploy arm's run, without the flag, adds the value checks. It:
   - reads `.wrangler/deploy/config.json` for the config path the adapter emitted, and calls Wrangler's own config reader on both files: `unstable_readConfig({ config: 'wrangler.jsonc' })` and `unstable_readConfig({ config: emittedPath })` (exported as `readConfig as unstable_readConfig`, `wrangler@4.172.1 src/api/integrations/platform/index.ts:64`; synchronous, returns the validated `Config`). A raw text read or a fallback config is forbidden: the comparison is between validated configs.
   - requires `name`, every `d1_databases` entry's `binding`, `database_name` and `database_id`, and every `r2_buckets` entry's `binding` and `bucket_name` to be equal in both, and the account to be the one the deploy will use — the user config's `account_id` when it sets one, otherwise `CLOUDFLARE_ACCOUNT_ID`. A difference fails the job with both values named.
   - reads `secrets.required` from the **emitted** config (that is what `wrangler deploy` checks) and requires every named variable to be non-empty.
   - states the mode: the signed-in branch's three names are `OIDC_CLIENT_SECRET`, `SESSION_SECRET` and `OPERATOR_TOKEN`; the public-only branch's one is `OPERATOR_TOKEN`. A config that requires the sign-in pair must have both, a config that does not must have neither, and a partial pair fails either way. Independently: a site whose Worker entry re-exports `./worker/pull` needs all three App names, a push-only site must have none of them, and any other count fails.
   - checks `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` non-empty.

   The rule this replaces, `deploy.yml:60-85`, proves the App count and the mapping; it also runs *after* the code deploy (`:57-58`) and after the three required `secret put` calls (`:53-55`), so a partial set failed after production had moved. Here the same judgement happens before the first mutation.

8. **Secrets file.** Under `umask 077`, Node writes `$RUNNER_TEMP/secrets.json` with `JSON.stringify` from the step's `env` (no shell interpolation of a value), with exact target names: `OIDC_CLIENT_SECRET`, `SESSION_SECRET`, `OPERATOR_TOKEN`, and, when the trio is set, `STRATA_GH_APP_ID` → `GITHUB_APP_ID`, `STRATA_GH_APP_PRIVATE_KEY` → `GITHUB_APP_PRIVATE_KEY`, `STRATA_GH_INSTALLATION_ID` → `GITHUB_INSTALLATION_ID` (the mapping of `deploy.yml:83-85`). GitHub refuses repository secrets whose names start with `GITHUB_` (https://docs.github.com/en/actions/how-tos/write-workflows/choose-what-workflows-do/use-secrets, naming); `scripts/guards.mjs:82-84` is our own check of that mapping, not the authority for the rule.

9. **Head re-read, then the database.** Still on the deploy arm, with the two Cloudflare names in scope and nothing else. First, re-read `refs/heads/main` as in step 2 (the comparison is the deploy arm's) and require `github.sha` again: another push may have landed since the gate, and this is the last point before a mutation. Then, before anything is applied:
   - **The running release is read.** `pnpm exec wrangler deployments status --json --name <worker> --config wrangler.jsonc` gives the serving deployment and the version at 100 percent, and `pnpm exec wrangler versions view <version-id> --json` gives that version's tag, whose last 12 hex are the Strata commit it was built from (the tag of step 10). A version deployed before this design has no such tag; its commit is the one in the last deploy's run summary, and the operator records it in the release's pull request. A first deploy has no serving version, and `deployments status` does not answer an empty result for one: it exits with an error saying the Worker has no deployments. The step captures that command's exit status and its error text, and takes the empty baseline only on that message; any other failure, an authentication error included, stops the release before any migration is applied. On the empty baseline `added` is every file in the package's `migrations/` at this release's commit, and the upgrade-edge check does not apply.
   - **What this release adds is computed, not declared.** `added` is the set of files present in the package's `migrations/` at this release's Strata commit and absent at the running release's, or every file at this release's commit when there is no running release. Both lists come from `gh api repos/{owner}/{repo}/contents/migrations?ref=<sha>`, the prefix resolved to a full sha by `repos/{owner}/{repo}/commits/<prefix>`: for the wiki the repository is this one, for an installed site it is `NevrLabs/strata`. Rule 1 of §2.6 makes the history immutable, so a changed file is a new name and a comparison of names is enough.
      - **The ledger is read, and the release is compared with it.** `pnpm exec wrangler d1 migrations list DB --remote --config wrangler.jsonc` runs first: on a new database it creates the ledger table (`wrangler@4.172.1 wrangler/src/d1/migrations/list.ts:91-99`), and it prints pending files without failing (`:121-122`), so the step reads the names and fails on anything else. Then `pnpm exec wrangler d1 execute DB --remote --config wrangler.jsonc --command "SELECT name FROM d1_migrations ORDER BY id" --json` gives `applied`, the names in the ledger in the order they were applied. `to-apply` is `added` minus `applied`, and the names `list` reports pending must equal `to-apply` exactly. A pending file outside `added` was left by another release or by a failed run of a release this one does not carry, and fails here. `applied` may hold files this release's directory lacks: that is the state a failed deploy leaves, when its files were applied and its Worker never served, and the state a reviewed revert to an older package pin leaves. It is accepted, because §2.6 rule 2 held when those files were applied and the code that runs has not changed since; a revert's pull request cites that evidence. Nothing is un-applied: the history is immutable and no step of this workflow reverses a migration.
      - **The upgrade edge is checked when the pin changes.** Two files in the site carry what a release's review established, and both are read from this release's commit, because both are in its pull request's diff: nothing repository-wide is consulted, so no other release can change what a reviewed one is allowed. `deploy/upgrade-from` holds the space-separated Strata commit prefixes this release may start from, the supported edges of §2.6 rule 3; the running release's 12 hex must be in it. `deploy/ledger.expected` holds the applied names the release's compatibility evidence was proved against, one per line, as step 9 reads them; the live applied set must equal it exactly, so a deploy that applies a file after that review stops the release until the evidence covers the new ledger. A release whose Strata commit differs from the running release's and which adds a migration file needs the first; one whose directory lacks a file the ledger holds, which is a revert to an older pin while a newer release's files are applied, needs both. There the evidence is the pair itself, that the older code reads and writes on the ledger as it stands (§2.6 rule 2), recorded in the release's pull request: the evidence of the release that applied those files covers the code that was serving then, not the revert target. Such a release without a file it needs fails. The ledger file is required whenever the ledger is ahead, whatever the pin, and the evidence it stands for is for one site configuration: a release that changes which paths run, by turning sign-in on or off, on a ledger that is ahead records its own evidence in its pull request, because the release that first applied those files was proved for its configuration, not for this one. A release that keeps the running release's Strata commit on a ledger that is not ahead needs neither: it is not an upgrade, and what the step checks for it is what it checks for every release, that every pending file is one it carries and nothing is un-applied.
      - **Only then `apply`, and only what the database lacks.** With `migrate: true` and `to-apply` non-empty: `pnpm exec wrangler d1 migrations apply DB --remote --config wrangler.jsonc`, which applies the pending files in their order; then `list` again, which must report no pending file. With `migrate: false`, `to-apply` must be empty and nothing is applied: a release that carries a file the database lacks fails here, because its code would run on the old schema. A retry of a release whose files were applied before its deploy failed finds `to-apply` empty, applies nothing and deploys; a revert to an older pin does the same; neither reapplies a file nor skips one it carries and the database lacks. `migrate` is therefore a permission the caller grants a release, never a statement of what the release contains: a site-only release that passes `migrate: true` applies nothing, and a pending file it does not carry fails it.
   - The compatibility sequence of §2.6 rule 2 is review evidence on the release's pull request, on one migrated fixture database; no command in this step can prove it, and the step does not pretend to. What the step proves is narrower and mechanical: that every file the database lacks is one this release carries, that every pending file is one it carries, and, when it adds a migration file, that the running release is a start this release names.

10. **Deploy.** `pnpm exec wrangler deploy --secrets-file "$RUNNER_TEMP/secrets.json" --tag "strata-${GITHUB_SHA:0:12}-${STRATA_SHA:0:12}" --message "site ${GITHUB_SHA} strata ${STRATA_SHA}"`, output teed to `deploy.log` under `pipefail`. The tag is letters, digits and hyphens, 32 characters. `--secrets-file` uploads the secrets with the version; "Existing secrets not included in the file are preserved", so leaving a name out never removes it (https://developers.cloudflare.com/workers/wrangler/commands/workers/, `deploy`): a removal is its own operator step (§10). Wrangler adds the file's values as `secret_text` bindings before it checks `secrets.required` (`wrangler@4.172.1 deploy-helpers/src/deploy/deploy.ts:399-422`), so the first deploy of a new Worker can carry them (U10). Which internal branch runs depends on the Worker: a re-deploy takes the versioned upload (`deploy.ts:615-655`), a first deploy the PUT upload (`:506-515,683-715`), and both order secrets and code before activation and triggers, so the ordering claim does not depend on which one runs.

11. **Receipt.** Read `Current Version ID` from `deploy.log` (`deploy.ts:1018`). Read the serving deployment back with `pnpm exec wrangler deployments status --json --name <worker> --config wrangler.jsonc`: the JSON form prints the deployment object (`wrangler/src/versions/deployments/status.ts:67-69`), while the normal output deliberately omits the deployment id (`:104-110`). Require the object's `id` and a version at 100 percent equal to the version just uploaded. Read the tag back from the version, not from the intent: `pnpm exec wrangler versions view <version-id> --json` returns the version with `annotations['workers/tag']` (`wrangler/src/versions/view.ts`). Write to the run summary, then read it back once into the step's log: the version id, the deployment id, the tag, the config path the receipt was read with, the account, and the two full shas. `deploy.ts:1018` is a log line, not a receipt; a green deploy step alone proves that Wrangler returned, not what serves.

12. `if: always()`: delete `$RUNNER_TEMP/secrets.json`.

**What carries a secret, step by step.** Steps 1–6 carry none: the gate uses the run's own `GITHUB_TOKEN` for the rules read and an anonymous `git ls-remote` for the head. Step 7 carries the six Worker/App names and the two Cloudflare names, because it checks exactly those. Step 8 carries the six Worker/App names and neither Cloudflare name — it never calls the API. Step 9 carries the two Cloudflare names and no Worker secret. Step 10 carries the two Cloudflare names and reads the secrets file from disk; the Worker secrets travel in the uploaded version, not in the step's environment. Step 11 carries the two Cloudflare names. Step 12 carries nothing.

Step 10 replaces today's `wrangler secret put` calls (`deploy.yml:53-55,83-85`). Each of those "creates a new version of the Worker and deploys it immediately" (https://developers.cloudflare.com/workers/configuration/secrets/), so today a secret change goes live on the *old* code before the new code is deployed; with the secrets file, code and secrets land as one version.

### 4.2 Pull request versus push to main

| Event | Runs | Cloudflare state |
|---|---|---|
| `pull_request` | steps 1–6: gate, install, pin check, build, required dry run | unchanged |
| `push` to protected `main` at its head | steps 1–12, in the group `strata-deploy-<repo>-main` | new version at 100% |
| `workflow_dispatch` on `main` | steps 1–12; it takes the head of `main` exactly as a push does, and step 2 refuses it while the freeze variable is set | new version at 100% |
| a re-run of an older run | fails at step 2: a re-run keeps "the same `GITHUB_SHA`" (https://docs.github.com/en/actions/how-tos/manage-workflow-runs/re-run-workflows-and-jobs), which is no longer the head, and a re-run is never a recovery | unchanged |

Each pull request has its own group, so a third queued dry run never displaces the second of another pull request; deploys share one group and none is cancelled in progress. A deploy that starts after the freeze is set is refused at step 2; one already running keeps the group until it ends.

Preview deployments (Cloudflare Worker Previews, https://developers.cloudflare.com/workers/previews/) are **later**: a preview "do[es] not inherit production settings", so each needs its own D1 and R2 bindings and its own secrets (https://developers.cloudflare.com/workers/previews/configuration/), and a preview against the production D1 would let unreviewed code read classified pages.

### 4.3 What a failure leaves serving

- Steps 1–8 change nothing remote. A failed gate, build, check or dry run leaves the live site untouched.
- A failure in step 9 can leave some of the release's migrations applied, when `migrate: true` (§2.6 rule 2); the old version keeps serving, and the rule of §2.6 is what keeps it working. On a `migrate: false` site step 9 applies nothing, so a failure there leaves the database as it was.
- **A failed deploy proves nothing about what serves.** Wrangler uploads the version and moves it to 100 percent (`deploy.ts:615-633`, `:647`) before it reconciles routes, custom domains and cron triggers (`deploy.ts:991`). A step 10 or step 11 that ends red may have the new version already serving.
- After any ambiguous deploy, or after a rollback, the operator reads back, in this order: the serving deployment and version with `wrangler deployments status --json --name <worker> --config <config>` (deployment id and the version at 100 percent), then the routes the Worker answers, then its cron triggers, then the custom domain, then the `private, no-store` header on an HTML page, then sign-in (on a signed-in site, the login route's 302; on the wiki, a real sign-in). A code version switch does not undo a trigger or a resource change, so those are read, not assumed. Then the operator decides: forward fix, or rollback by §4.4.

### 4.4 Rollback

- **Before a risky deploy** (S3, and a site's first deploy after a package update) the operator records what serves at 100 percent: `wrangler deployments status --json --name <worker> --config <config>` gives the deployment id and its versions, and the version id is the rollback target. The record also keeps the config path it was read with and the account it was read in, because the later command needs both. Competing deploys and re-runs are frozen for the window: `STRATA_DEPLOY_FREEZE` is set, so step 2 refuses every deploy arm, and no manual dispatch or re-run is started either. The freeze stops what has not started; a deploy that passed the gate before it was set runs on. So the operator first asks for the active runs by status, for the site's repository: `gh run list --workflow deploy.yml --status <status> --json databaseId` for each of `queued`, `in_progress`, `waiting` and `pending`, and waits until all four answer `[]`. A plain list with a limit would not do: it returns only the newest runs, so an older deploy could be omitted behind newer pull-request runs. Only then is the baseline recorded, and the same four reads come before path (a). Without it a deploy could land after the baseline was recorded, or after a rollback, and deploy again over it.
- **Recovery path (a): an operator's version rollback.** `wrangler rollback <version-id> --name <worker> --config <config> --message "…"`, with the account in `CLOUDFLARE_ACCOUNT_ID`, run from the site's directory by a person, outside the workflow, using the version id the run receipt records (§4 step 11). The receipt is then annotated with the rollback and its own readback. Never the form without an id: Wrangler then skips the current deployment and takes the newest older deployment with a version at 100 percent (`wrangler@4.172.1 wrangler/src/versions/rollback/index.ts:170-196`), which can be a secret-only deployment or another intervening one rather than the recorded baseline. Never a historical id from a document as the default target.
- **Recovery path (b): a reviewed revert pull request**, merged through the same gate once the operator lifts the freeze. There is no other path: the called workflow has no input that selects a commit, a dispatch takes the head of `main`, a re-run keeps its original commit and inputs, and a re-run is therefore never a recovery.
- A rollback creates a new deployment at 100 percent of the chosen version and keeps the bindings: "Rolling back to a previous deployment will not rollback any of the bound resources (Durable Object, D1, R2, KV, etc)" (`rollback/index.ts:90`; https://developers.cloudflare.com/workers/configuration/versions-and-deployments/rollbacks/, which also limits rollback to the 100 most recent versions and to unchanged bindings). The same documentation does not promise that a rollback reverts a trigger or a resource change — the reason §4.3's readback follows every rollback — and existing bindings are therefore kept as they are; a rollback never removes one.
- **Changed secrets** are confirmed separately: when a secret changed since the target version, Cloudflare refuses and Wrangler lists the changed names and asks again (`rollback/index.ts:119-152`). The operator reads that list and confirms deliberately, never with `--yes` blind.
- After the rollback: the readback of §4.3 (status, routes, cron, domain, headers, sign-in); the reviewed `git revert` lands while the freeze is still set; the freeze is lifted only after the revert is merged, and the revert's deploy is then the first run the gate lets through. The push that fired while the freeze was set failed at step 2 by design, and is re-run — or dispatched — once the freeze is empty and the revert's merge commit is the head of `main`. Those are the only conditions under which the revert deploys. They hold for a revert that keeps the reusable workflow. A revert that restores a workflow without the gate is stopped another way: S3 replaces the legacy `deploy.yml`, so a revert of S3 brings that file back, and the legacy workflow knows no freeze. Its push run would deploy over the version the operator has just restored, and waiting for active runs does not cover it, because that run is a new one. Before such a revert is merged, the operator disables the workflow at the repository level, `gh workflow disable deploy.yml -R <repo>`, a state the file's content does not change; merges under it; reads back what serves; and re-enables the workflow only when the forward fix is the head of `main`. A revert of S3 has a second gap: it restores a workflow with no pull-request trigger and removes the reusable workflow that produces `site / site`, so the revert's own pull request could never satisfy the required check. What serves is restored first by path (a), by hand. The repository revert then merges under a protection change the owner approves for that one merge: both `site / site` and `site-checks` come off the `required_status_checks` rule, because the reverted workflow produces neither; the review requirement stays, the change is recorded in the revert's pull request, and the rule is put back with the forward fix.
- **D1 Time Travel is a different recovery.** It restores the database to a point in time, "a *destructive* operation, and overwrites the database in place" (https://developers.cloudflare.com/d1/reference/time-travel/), discarding every write after that point. It is never part of a code rollback and needs its own decision (`docs/design.md:164` names it as the backup).

## 5. First site checklist: `strata.nevrlabs.com`

`nevrlabs.com` is served by Cloudflare name servers (`dig NS nevrlabs.com` → `melinda`/`sterling.ns.cloudflare.com`, the same pair as `entelechia.cloud`, 2026-12-10); name servers do not identify an account (U5). `strata.nevrlabs.com` has no record yet. The NevrLabs organisation allows all actions and reusable workflows (`gh api orgs/NevrLabs/actions/permissions`: `allowed_actions: all`) and `NevrLabs/strata` is public, so a caller needs no access setting (`gh api repos/NevrLabs/strata/actions/permissions/access`).

**Q3 decides the shape of this checklist and is asked before it. Until Q3 is answered, no production resource is provisioned.** Both branches keep the operator token, the push path and K15.

- **Signed in.** A Web application in a Zitadel-compatible identity provider: Authorization Code with PKCE S256 — the login route builds the S256 challenge (`src/auth/routes/login.ts:20`), sends `response_type=code` (`:40`) and the redirect URI `https://strata.nevrlabs.com/_strata/callback` (`:39`) — and token endpoint authentication `client_secret_basic`: `src/auth/oidc.ts:80-81` builds the Basic header and `:84-91` posts the token request with it. Post-logout URI `https://strata.nevrlabs.com/` (`src/auth/routes/logout.ts:45`). A project with the roles of the Zitadel preset — `strata:space:manage` for managers and the `strata:clearance:*` levels — asserted in the claim `urn:zitadel:iam:org:project:roles` (`src/auth/claims.ts:71-91`), and the manager role granted to named people. The issuer is the organisation's, never the personal `auth.entelechia.cloud` (`wrangler.jsonc:7`); which one is Q1. Acceptance adds: a sign-in shows the reader's name, a sign-out ends the session, and a signed-in reader without `strata:space:manage` gets the one 404 on `/_strata/admin/data/settings` while a manager gets 200.
- **Public only** (recommended, Q3). The product cannot do this today: without OIDC configuration `authConfig` returns null (`src/auth/config.ts:33-37`), the login route answers 503 (`src/auth/routes/login.ts:13-14`), the Sign in link is still drawn (`src/components/SignIn.astro:19-20`), and a session secret is still expected. So this branch needs one package option, `strata({ signIn: false })`, a small product addition that lands in S2 if Q3 is answered by then and otherwise as the package half of S5.
  - **The mode is enforced at the one Reader boundary.** `resolveReader` (`src/auth/index.ts:153-165`) returns `anonymousReader` before it looks at a cookie or a bearer, so both paths — a signed-in session cookie and an agent's bearer token — resolve to the anonymous reader on a public-only site. No route above that boundary derives a reader of its own.
  - **Routes on**, as today (`src/plugin/index.ts:43-52`): the home route of §6, `/docs/[...slug]`, `/404`, `/_strata/search`, `/_strata/files/[id]`, `/_strata/api/[...rest]`, the operator import `/_strata/admin/import`, source management `/_strata/admin/sync-sources/[...id]`, and push `/_strata/sync/push`.
  - **Routes off** — not injected, so each answers the one 404: login, callback and logout (`src/auth/routes/index.ts:9-13`); the editor page, preview, write and client script, history and diff (`src/plugin/index.ts:56-61`); and every admin HTML and data route of `docs/design.md` §12, A1's `/_strata/admin/data/[...rest]` catch-all included.
  - **Secrets.** `secrets.required` is `["OPERATOR_TOKEN"]`: that is the only Worker secret the site holds, and the two Cloudflare credentials are the pipeline's, not the Worker's. Session-secret length validation (`src/auth/config.ts:30,37`) is unchanged and applies to the signed-in branch, which still needs `SESSION_SECRET`.
  - **Acceptance, both modes.** A signed-in session cookie and an agent bearer token, presented to a public-only site, get nothing they could not get anonymously. Every old auth, editor and admin HTML and data path answers the one 404 body, byte-identical to an unmatched path. Operator authorisation on the import route, the push route's token check and K15's 404-when-unset hold on both branches; the signed-in branch adds the sign-in round trip, the reader's name, sign-out, and a manager's 200 against a non-manager's 404 on the settings data route.

In order (👤 = a person in a browser or a console):

1. 👤 **Account and zone.** The zone's operator reads back which Cloudflare account holds the active `nevrlabs.com` zone (U5, Q2). Every later resource is created in that account, whatever account holds the wiki.
2. 👤 **Cloudflare tokens.** In that account: a bootstrap credential for creating D1, R2 and the custom domain, held by the operator; and the recurring account API token for the deploy workflow, which "act[s] as [a] service principal" suited to CI (https://developers.cloudflare.com/fundamentals/api/get-started/account-owned-tokens/), limited to what the deploy calls (U6). Each is read back on the chosen account before use.
3. 👤 **Sign-in (signed-in branch only).** The application and project above; client id and project id go into `wrangler.jsonc` vars.
4. **Repository.** The owner creates `NevrLabs/strata-site` and turns on branch protection for `main` (Q-B); this lane creates nothing. Before the deploy arm is turned on, the operator reads back for both repositories — `NevrLabs/strata` and `NevrLabs/strata-site` — three things and records them in the site's first pull request: the caller's Actions access (`repos/{owner}/{repo}/actions/permissions/access`), the required check's actual context name, and the rules that apply to `main` (`repos/{owner}/{repo}/rules/branches/main`). None of the three is inferred from today's settings, from an org-wide default, or from `ref_protected`.
5. **D1 and R2.** In a checkout of the site with its dependencies installed, so the pinned Wrangler runs, the operator, authenticated to the account of step 1, runs `pnpm exec wrangler d1 create strata-nevrlabs` — it "provides the binding and UUID that you will put in your config file" (https://developers.cloudflare.com/d1/wrangler-commands/) — and `pnpm exec wrangler r2 bucket create strata-nevrlabs-files` (https://developers.cloudflare.com/r2/buckets/create-buckets/).
6. **First commit: only what runs.** `package.json`, `pnpm-lock.yaml`, `tsconfig.json`, `.gitignore`, `astro.config.mjs`, `wrangler.jsonc` with the real D1 id, `src/worker.ts`, `src/env.d.ts`, `src/content.config.ts`, `public/_headers`, the landing page and its CSS and assets once the mockup is approved, and `deploy.yml` with the `pull_request` trigger only. No `docs/` and no `sync.yml` yet. The pull request's dry run (§4 steps 1–6) must pass; `wrangler.jsonc` is committed and on `main` before any deploy.
7. **Repository secrets.** `gh secret set -R NevrLabs/strata-site` for `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `OPERATOR_TOKEN` and, on the signed-in branch, `OIDC_CLIENT_SECRET` and `SESSION_SECRET` (`openssl rand -base64 32`; at least 32 characters, `src/auth/config.ts:30,37`). Each value is piped from where it is made, never printed.
8. **Deploy.** A second commit adds the `push` and `workflow_dispatch` triggers to `deploy.yml`; its merge runs the first deploy. The log shows every package migration with ✅ (0002 seeds one public page at `/`, `migrations/0002_seed.sql:1-25`), the custom domain — custom domains "create DNS records and issue necessary certificates" (https://developers.cloudflare.com/workers/configuration/routing/custom-domains/) — and the run summary of §4 step 11 with its version id, deployment id and tag read back. Then verify, in §4.3's order: `curl -sI https://strata.nevrlabs.com/` → 200 with the CSP of `src/csp.ts:22-31` and `private, no-store`; `/docs/` → 200; one admin data route byte-identical to an unmatched one; on the signed-in branch `/_strata/login` → 302 and the sign-in tests above, on the public-only branch `/_strata/login` → the one 404; the routes the Worker answers, then its cron triggers (none on a new site), then the custom domain. Finally `wrangler d1 migrations list DB --remote --config wrangler.jsonc` must print `✅ No migrations to apply!` (`wrangler@4.172.1 wrangler/src/d1/migrations/list.ts:118`); `list` exits normally whether or not files are pending (`:91-99` initialises the ledger, `:121-122` prints pending), so the operator reads the string, and the workflow parses it rather than trusting the exit status.
9. **Sync source, then sync — the inventory is approved first.** With the operator token, `POST https://strata.nevrlabs.com/_strata/admin/sync-sources` with `{ "name": "strata-site", "path_prefix": "strata/" }` (`README.md:28`); the returned token goes straight into `gh secret set STRATA_SYNC_TOKEN`, and `STRATA_URL` = `https://strata.nevrlabs.com`. A third commit adds `sync.yml` (with `path-prefix: strata/`) and `docs/`. The prefix is not optional here: with an empty prefix `docs/index.md` is the page `/`, which the seeded Welcome page owns as a web page (`migrations/0002_seed.sql:2-3`), so the push would be a conflict. A dedicated prefix, or an explicit file list with no `index.md` at the top, avoids it.

    Before that commit is pushed, the inventory is approved, not assumed: an itemised list of every file intended for public reading, each with an explicit `level: 1` in its frontmatter, its canonical URL, and the body the reviewer expects at that URL. A file with no `level:` would publish at the top level, so the approval is over the list and not over whatever the directory happens to contain. Warden is not in the list.

10. **Sync acceptance.** The client prints one line per chunk — `strata-sync: <n> files: <a> applied, <u> unchanged, <c> conflicts, <e> errors` (`scripts/strata-sync.mjs:102-103`) — and one per finish round (`:138`). There is no overall N-file line, so the acceptance sums the chunk lines and compares the total with the approved inventory's file count. **The first sync requires 0 conflicts, 0 errors and 0 archived across all batches, with `finish: 0 archived, 0 remaining`.** An identical rerun may report `unchanged` instead of `applied` and must still end at 0 conflicts, 0 errors and 0 archived.

    Then each page is fetched at the path the sync derives, not at the file's name: `strata/index.md` → `/docs/strata`, `strata/guide/intro.md` → `/docs/strata/guide/intro`, with the file's case (`src/sync/reconcile.ts:72-78`: the extension drops and `index.md` maps to its directory). Status and body are checked at each clearance the page is meant for — anonymous for level 1, a signed-in reader per level on the signed-in branch.

**Content.** The first `docs/` is written for the site and approved for public reading at `level: 1` explicitly, against the inventory above. Warden is excluded from the content inventory and from this acceptance. The product's own `docs/` tree is not pushed as public content until it is cleaned: at `65024ec`, `docs/design.md:129` still carries a Warden example.

Browser or console steps: 1, 2, 3 and 4.

### 5.1 The example site's checks are the product's own (S5)

The pull-request path in `strata-site` does not re-implement the product's gates and does not trust a tarball fixture: the caller's `site-checks` job (§1's `deploy.yml`; a required check beside `site / site`, §4.1 step 2) checks out the site and `NevrLabs/strata` at `strata-commit`, installs the pinned toolchain and the site from its lockfile, builds the site, and then runs the runner that checkout carries — `node scripts/check-site.mjs <site-dir>` — which needs the installed package and the built Worker (below). Runner and package are therefore the same commit by construction, and the runner reads the site's installed copy of the package to confirm it (below).

`scripts/check-site.mjs <site-dir>`, its contract:

- **Resolution.** Reads `<site-dir>`'s installed `@nevrlabs/strata` and refuses anything but the checked-out commit — a `link:` into this checkout or a git resolution naming `strata-commit`; a registry tarball or another commit fails, so the checks cannot silently run against a different package.
- **Guards.** Runs `scripts/guards.mjs` with `<site-dir>/src` as a source root, so K1's `.astro` scan and K12's audit-write scan apply to the site's own code exactly as they apply here (§3, §9).
- **CSP.** Runs `scripts/csp-hashes.mjs` on the rendered pages against the header the built Worker sends. The script gains one explicit allowance: a page declared scriptless on the command line passes with no inline script, because a landing page may legitimately have none. Every page expected to carry a script keeps the non-vacuity failure it has today (`scripts/csp-hashes.mjs:21-27`), which is what Starlight's own pages need.
- **Database and request smoke.** Applies the package's migrations to a local D1, boots the built Worker through `astro preview` against it, and makes one request per critical path: `/` (200 on a landing site, 302 to `/docs/` on a docs site), `/docs/` (200 with the seeded page), an unmatched path (the one 404), and `POST /_strata/sync/push` with no token (the same 404 bytes). Each HTML response must carry the CSP and `private, no-store`.
- **State.** It writes only under the site's gitignored directories and takes `--persist-to`-style state from an environment variable, so two runs never share a database; it exits non-zero on the first failed check and prints the failing check's name.

The first deployment stays a separate, separately authorised step (§5 step 8, behind Q-T's confirmation); the runner is what makes the pull-request path equivalent to the product's CI, not a substitute for the canary.

## 6. The home rule

**Astro's behaviour.** When two routes define the same static path, Astro 7.4.14 warns "A static route cannot be defined more than once" and "A collision will result in a hard error in following versions of Astro" (`astro@7.4.14` `dist/core/routing/create-manifest.js:470-471`), and one of the two never matches. The routing guide says that configured redirects yield to page files (https://docs.astro.build/en/guides/routing/, "Configured Redirects"); the pinned manifest is more specific than the guide: it removes a file route that a configured redirect shadows **before** the resolved-routes hook runs (`create-manifest.js:333-365,421,435`). Starlight's own `[...slug]` (`@astrojs/starlight@0.43.2` `dist/index.js:42-45`) also matches `/`; today `src/pages/index.astro:3` redirects `/` to `/docs/` with `Astro.redirect`, and a static route sorts before a rest route (https://docs.astro.build/en/guides/routing/, "Route Priority Order").

**Rule.** One plugin option, `strata({ home })`, `'docs'` by default.

- `home: 'docs'`: the plugin injects `/` with the endpoint `src/plugin/routes/home.ts`, whose `GET` answers 302 to `/docs/`, the redirect of today. The site has no page, endpoint or redirect of its own at `/`.
- `home: 'site'`: the plugin injects nothing at `/`; the site's `src/pages/index.astro` is the landing page and must exist.

**The guard.** `strata()` throws at once when `home` is neither value. Two checks, because the hook alone cannot see everything:

1. **Configured redirects, read from Astro's config.** In `astro:config:setup`, `config.redirects` must have no entry for `/` — in either mode. A redirect at `/` and a route at `/` cannot both be the route, and Astro resolves that by silently dropping one; so the guard rejects the declaration itself, before it can displace anything. This is the only check that can name a displaced competitor, because Astro removes a file route shadowed by a configured redirect before `astro:routes:resolved` (`create-manifest.js:333-365`).
2. **The resolved routes, at `astro:routes:resolved`.** Astro runs and awaits this hook during route discovery, before `astro:config:done` (U8); the plugin takes every resolved route whose `pathname` is exactly `/` (`astro@7.4.14` `dist/integrations/hooks.js:448-462`; Starlight's rest route has no `pathname` and is ignored). Among those:
   - there must be exactly one; a second one — a project endpoint, or a route another integration injects (`origin: 'external'`, `hooks.js:181-184`) — fails the build and names each competitor's `origin`, `type` and `entrypoint`. The guard reports only the candidates the hook can see; check 1 is what covers the rest.
   - **ownership is file identity, not a path string.** The route's `entrypoint` is resolved against Astro's own base and normalised to an absolute identity with symlinks resolved, and compared with the module this plugin registered, normalised the same way: `new URL('./routes/home.ts', import.meta.url)` for `home: 'docs'`. `entrypoint` is cwd- or root-relative, so `src/plugin/routes/home.ts` is only the root-install spelling; in a workspace or a packed install it is a parent-relative or `node_modules` path, and a suffix comparison would accept a competitor in one shape and reject the plugin in another.
   - under `'docs'` the one route must have `origin: 'external'`, `type: 'endpoint'`, and that identity;
   - under `'site'` it must have `origin: 'project'`, `type: 'page'`, and an identity equal to `<root>/src/pages/index.astro` exactly. `index.*` is withdrawn: the contract is that file, and a site that wants a landing page writes it there.

**Proof.** The predicate is a pure function tested in `test/plugin/home.test.ts` with valid and invalid route lists, and it is exercised in a real `astro build` of small fixture projects under `test/fixtures/home/`, **in both install shapes**: the root install and a packed install of the package. In each shape, the landing alone (`site`, builds); the landing plus a configured `/` redirect (fails, and names the redirect); the landing plus a competitor another integration injects at `/` (fails, and names its origin); `docs` with no root (builds); `docs` plus `src/pages/index.astro` (fails); `docs` plus a configured `/` redirect (fails); `site` with only a configured redirect at `/` (fails); `site` with only an endpoint `index.ts` (fails); `site` with no root (fails); and `home: 'x'` (throws). The packed shape is what proves the identity comparison: the same file, a different relative spelling. The smoke checks the rendered `/`: on the wiki a 302 with `Location: /docs/`, the CSP of `src/csp.ts:22-31` and `private, no-store`; on a landing site a 200 with the same CSP and cache header, and `scripts/csp-hashes.mjs` run on its HTML.

`sites/wiki` uses `'docs'`; `strata-site` uses `'site'`.

## 7. The dashboard

**Contract pin.** The admin panel is `docs/design.md` §12 on `NevrLabs/strata` pull request #25 at `8fcc4b6ec8772935e3b1f4f96d4ee78be0ff3dbe`, its head when this revision was written; the pin is re-set to that pull request's merge commit before this document merges. References below are to its section and row identifiers, and every `§12.x` named here exists at that pin with the title given: §12.1 The gate, §12.6 People, §12.7 Settings, §12.9 Endpoint and query inventory, §12.11 Build order, §12.13 Carried from issue #24.

In v0.7 the service's dashboard is **the admin panel of §12 on each site** (§12.1, its seven screens), at `/_strata/admin` of that site, gated by `space:manage`, built in the order of §12.11. Nothing of §12 is restated here. The admin data routes refuse a bearer (§12.11, the A1 row's test: "a bearer 404"), so a bearer token gives no view of the panel, and nothing in v0.7 reads the panel across sites.

What a Mintlify dashboard does that §12 does not:

| Mintlify | Source | v0.7? | Why |
|---|---|---|---|
| Deployment history ("Publishes"), manual redeploy, rollback to an earlier build | https://www.mintlify.com/docs/deploy/deployments, https://www.mintlify.com/docs/deploy/rollbacks | **Partly** (S4): one block in Settings (§12.7), the running version and the two commits it was built from. No deploy list or button. | The list lives in GitHub Actions and Cloudflare, and reading it would need a deployment-history or management credential in the Worker. The Worker holds none: `docs/design.md:129` says the push path holds no git credentials and says nothing about a Cloudflare credential, so the narrower statement — no deployment-history and no management credential — is this document's, not a quote from the product. The wiki's pull credential is a different secret and is never reused for the panel. Rollback stays the operator's command (§4.4). |
| Preview deployments for pull requests | https://www.mintlify.com/docs/deploy/preview-deployments | Later | Needs isolated D1/R2/secrets per preview (§4.2). |
| Analytics: traffic, search, feedback | https://www.mintlify.com/docs/analytics | Later | Per-page or per-reader counting is a privacy decision the owner has not made (Q4); K12's audit is not analytics. |
| Members: invite, change roles | https://www.mintlify.com/docs/dashboard/members | No, by design | Roles come from the IdP (`docs/design.md` §5); People (§12.6) lists signed-in sessions, not the IdP's members. Inviting belongs to the IdP's console. |
| Web editor with navigation editing and publish-to-git | https://www.mintlify.com/docs/editor, https://www.mintlify.com/docs/editor/pages | Editor: §8. Navigation: no separate editor | The sidebar is derived from page paths and `order` (`docs/design.md:76`). A web page's `order` changes when an edit to it is published; a repository page's `order` changes with a push. Publishing back to git is a non-goal (`docs/design.md:39`). |

**The version block (S4).** Each site's Wrangler config gets a `version_metadata` binding, `CF_VERSION_METADATA`. The binding exposes the version's `id`, `tag` and `timestamp`, and nothing else; `--message` is a deploy annotation, not part of it (https://developers.cloudflare.com/workers/runtime-apis/bindings/version-metadata/). So both commits travel in the tag: `strata-<site sha, 12>-<package sha, 12>` (§4 step 10).

- **Where it is read.** In the middleware, which may read `env` (§2.3), inside A7's secret-free view: `locals.adminConfig(reader)` (§12.7, "Where the route gets this"). The Settings route reads it there and never imports `env`; no Cloudflare API credential enters the Worker.
- **Payload delta to §12.7.** `"deployment": { "version_id": "<uuid>" | null, "site_commit": "<12 hex>" | null, "strata_commit": "<12 hex>" | null }`. `version_id` is `null` when the binding is absent; both commits are `null` when the binding is absent, the version is untagged, or the tag does not match `^strata-[0-9a-f]{12}-[0-9a-f]{12}$`. Same gate and same payload for every `space:manage` reader; it names no level.
- **Inventory delta to §12.9.** Not a new endpoint and not a new row: the version fields go into the existing **Settings** row of §12.9's endpoint and query inventory — "the running version and its two commits", source the `CF_VERSION_METADATA` binding through `locals.adminConfig`, `MISSING` until S4.
- **Gate delta to the A7 row.** `test/http/admin-settings.test.ts` gains: with the binding absent the block is the three `null`s; with an untagged or malformed tag the commits are `null` and `version_id` is kept; with a well-formed tag the two commits are its two halves; the block carries no other key from the binding (`timestamp` included); the route's existing denial and secret-free assertions are unchanged. The A1/A2 numeral sweep (§12.13, the level-ban row) treats the three fields as opaque identifiers, and its planted-edit cases still fail.
- **Which configuration exists when.** Before S4, and in every local run without the binding, Settings shows the three `null`s. The wiki has the binding from S4 (in `sites/wiki/wrangler.jsonc` if S3 has moved it, otherwise in the root `wrangler.jsonc`). The example site has it from its first commit in S5 (§1).

## 8. Editing

Constraint: **Markdown is the stored form and the interchange with git.** The sync pushes Markdown (`scripts/strata-sync.mjs`), the store keeps `body_md` (`docs/design.md:94`), and a synced page is read-only on the web (`src/store/write.ts:172`). Any editor is judged on its Markdown round trip first.

> **[SLOT — EDITOR]** The editor is chosen by the owner, from `RESEARCH-02-editor.md`. This section does not choose one, and neither does this lane. When the choice is made, this slot names the editor, its round-trip result on this repository's own docs, its bundle cost, and how it loads under the response-header policy of `docs/design.md` §8.

## 9. Controls

| ID | After this work |
|---|---|
| K1 | Unchanged rule. S1 moves the middleware to `src/plugin/middleware.ts` and the lint exception that lets it import `env` moves with it (`eslint.config.mjs:68`). S3 widens lint to site code (`eslint.config.mjs:52`) and the guard's path predicate (`scripts/guards.mjs:72-73`) to `sites/*/src`, with an injected negative fixture at a site path (§3). |
| K2 | Unchanged for pages. `/` is the redirect endpoint or the site's landing page (§6); with `signIn: false` every route §5 lists as off is not injected and answers the one 404 body, byte-identical to an unmatched path, while every route §5 lists as on answers as today. Smoke runs from `sites/wiki`. The landing page renders no D1 content. |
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

**Order: S1, S2, then A1, A2 and A5, then S3, then A8, A3, A4, A6 and A7, then S4, then S5.** Each is one pull request, one review, CI green as it stands. A8 keeps its place in §12.11's order — A8 ahead of A3, because A3 needs its per-source counts — and the sites order keeps that; A8 touches none of the files S3 moves. A2 and A7 edit the middleware, which after S1 is `src/plugin/middleware.ts`; their §12.11 rows name `src/middleware.ts` and are read with that path.

| PR | Scope | Test that proves it |
|---|---|---|
| **S1** package shape | §2.2 JSDoc conversion; §2.3 middleware move and registration; §2.4 S1 delta, `pnpm-lock.yaml`, toolchain pin, frozen installs; `src/push-worker.ts`; `docs/design.md:16,21` correction. The root stays the wiki's install. | Existing CI unchanged and green. New job "package installs into a clean site": `pnpm pack`; a scratch project from `test/fixtures/consumer/` outside the workspace (its own `package.json` naming the tarball and the three peers, `astro.config.mjs`, `wrangler.jsonc` with local bindings, `src/worker.ts` shim, `src/env.d.ts`, `tsconfig.json`, `src/content.config.ts`); `pnpm install`; `node -e "import('@nevrlabs/strata').then(m => { if (typeof m.strata !== 'function') process.exit(1) })"`; `wrangler types`; `astro sync && astro check`; `astro build`; `wrangler d1 migrations apply DB --local --config wrangler.jsonc`; preview, then `/docs/` 200 with the seeded page, `Cache-Control: private, no-store` and the CSP (proof that the registered middleware ran and built a Reader), then `node_modules/@nevrlabs/strata/scripts/csp-hashes.mjs` over that page's HTML and the header it received. |
| **S2** home rule | §6: `home` option, `src/plugin/routes/home.ts`, the guard; `src/pages/index.astro` deleted with `home: 'docs'` in the same commit; `signIn: false` if Q3 is answered "public only" by then (§5) | `test/plugin/home.test.ts`; the fixture builds of §6; smoke: `/` → 302 `/docs/` with CSP and `private, no-store` |
| **A1, A2, A5** | §12.11 rows, unchanged | as §12.11 |
| **S3** move the wiki into `sites/wiki` (**risky; gated on Q-W and Q-T**) | every row of §3 under S3; `site-deploy.yml`; `deploy.yml` as caller with `migrate: false` | below, plus A2's run receipt |
| **A8, A3, A4, A6, A7** | §12.11 rows, unchanged | as §12.11 |
| **S4** version block | `CF_VERSION_METADATA` binding in the Wrangler config of whatever deploys the wiki — `sites/wiki/wrangler.jsonc` if S3 kept it here, otherwise that repository's; the §7 deltas to §12.7, §12.9 and the A7 row | the A7 test additions of §7 |
| **S5** `strata-site` | the package half of Q3 if not in S2; then, in `NevrLabs/strata-site`, the checklist of §5, whose production steps wait for Q-T's confirmation | §5 steps 6, 8 and 10 |

**S3 stops at two approval gates.** Q-W chooses where the wiki's site code lives; it does not authorise a cutover, and the external-repository branch of this design is **unwritten** until that location is chosen — no workflow layout, no handover, no cutover for it. If a repository of its own is chosen, that branch gets the same guard, the same single deployer, the same rollback and the same config ownership as the workspace route, and it is written before S3 starts; the route designed here is what S3 implements when the answer is `sites/wiki/`. Q-T confirms one independent deployment, database and dashboard per site with no shared database and no cross-site manager, and both S3's and S5's production steps wait for that confirmation. If the reusable workflow is needed before Q-W is answered, that half lands alone. The wiki's domain, Worker name, D1 database and R2 bucket stay the same either way.

**What S3 lands on.** S3 comes after A1, A2 and A5 and keeps what they add: A1's `prepare`, `run` and `clean` steps of the smoke, its marked-file cleanup and the `--persist-to` on every D1 and R2 operation and on the preview (§12.11, the A1 row), A2's K12 scan of the publication table and A5's whole-file `INSERT INTO audit` guard (A2 and A5 rows), and every existing smoke assertion. It also requires A2's **deployed** ledger, evidenced by A2's own run receipt rather than by A2's merge: `0009` and `0010` are applied on the live database, and the receipt shows the deploy that applied them. Its pull request runs the whole CI with the wiki in `sites/wiki`, including the smoke and the required dry run.

**What the wiki keeps (pull compatibility).** The wiki uses `./worker/pull` (§2.5) and keeps its `triggers.crons` (`wrangler.jsonc:22`), its D1 and R2 bindings, its three `GITHUB_*` Worker secrets and their `STRATA_GH_*` repository secrets, which the caller passes by name (§3, §4 step 8). When the owner retires pull (Q-P): one reviewed change does all of it, because the preflight refuses a push-only site that still passes the App names: the shim switches to `./worker`; `triggers` becomes `{ "crons": [] }`, because an absent `crons` leaves the deployed schedule in place and only an empty list removes it (`wrangler@4.172.1 deploy-helpers/src/triggers/deploy.ts:385-392`); and the caller's three `STRATA_GH_*` mappings go in that same pull request. Until that release has deployed and been read back, the older Worker can still run its scheduled pull with the secrets it holds. Then the operator deletes the three Worker secrets with `wrangler secret delete` (a deploy's secrets file never removes them, §4 step 10) and the three repository secrets.

**S3 release.** Preconditions: the owner's answer to Q-W and Q-T's confirmation; branch protection on `main` (Q-B) with a `required_status_checks` rule that names `site / site` and `site-checks` and a `pull_request` rule with a required review and no bypass actor: the rule read back from `repos/{owner}/{repo}/rules/branches/main` (§4 step 2), and its ruleset's bypass list read back by hand, by an administrator, on the repository's ruleset settings page or with `gh api repos/{owner}/{repo}/rulesets/{id}` under an administrator's own login, because no workflow token can read it (§4 step 2); and a deploy only from a merged pull request that an approval covers, which the gate reads on every deploy — the repository is unprotected today (`gh api repos/NevrLabs/strata/branches/main` → `"protected": false`, no rulesets, read 2026-12-11); A2's deployed ledger, evidenced by its run receipt; **no pending migration and no `apply`** — S3's caller passes `migrate: false`, and step 9 lists the live ledger and requires the string `✅ No migrations to apply!` (`wrangler@4.172.1 wrangler/src/d1/migrations/list.ts:118`), failing on any pending file instead of applying it, which is what makes S3 schema-neutral; and the serving deployment and version recorded with `deployments status --json --name <worker> --config <config>` together with that config path and the account, with deploys frozen (§4.4). The freeze does not reach the legacy workflow: before S3 it knows no gate, so a reviewed merge to `main` after the baseline was recorded could still start a legacy deploy, with its own concurrency group and its own secret writes, and make the recorded baseline stale. The cutover therefore stops that workflow itself. The operator first disables the legacy workflow at the repository level, `gh workflow disable deploy.yml -R NevrLabs/strata`, so that no new legacy run can start; then waits for the runs already started to end, with the four active-status reads of §4.4, because disabling a workflow does not cancel a run in progress; and only then records the baseline, sets the freeze, and merges. GitHub keeps a disabled workflow disabled across a change to its file, so the merge starts nothing. The operator then reads back that `main` holds the caller, lifts the freeze, re-enables the workflow, and dispatches `deploy.yml` on `main`: that run passes step 2 because the freeze is empty and `github.sha` is the head, and only that approved head deploys. After the merge: the deploy log shows "No migrations to apply", the custom domain `wiki.entelechia.cloud` and the run summary; `wrangler deployments status --json` shows that version at 100 percent and its deployment id; routes, cron trigger, domain, headers and sign-in are read back in §4.3's order; and a real sign-in. Failure modes: CI green but the deploy reads the wrong directory, a secret not passed by the new caller, or the pull secrets dropped. Recovery is §4.4 path (a), to the version recorded before the merge, and a revert of S3 is merged only with the legacy workflow disabled, as §4.4's last bullet says — at the time of writing the last recorded `main` deploy is run 48420863744, `Current Version ID: 8a4fb317-ad41-4cce-bb8b-73d35a067aa5`, which is a receipt for that run and not the target — then path (b), the reviewed revert, then the freeze lifts. The database needs nothing, because S3 ships no migration and applies none.

## 11. Open questions for the owner

1. **Q-W.** Where should the personal wiki's site code live, and may its cutover proceed after the release gates pass? Recommend `sites/wiki/` for the design, and keeping the current install until you expressly authorise the move; reversible package and workflow preparation can proceed separately (§10).
2. **Q-T.** Confirm one independent deployment, database and dashboard per site, with no shared database and no cross-site manager in v0.7? Recommend yes for planning; the confirmation is required before S3's and S5's production steps, not before their preparation (§10).
3. **Q3.** Must `strata.nevrlabs.com` demonstrate sign-in, the admin panel and editing at launch, or serve the public landing page and docs? Recommend public only, with the explicit `signIn: false` option and every public-mode test of §5; provision nothing before this is answered. If the dashboard is the launch goal, choose signed-in rather than advertise it on a public-only site.
4. **Q1.** If Q3 is "signed in": which organisation-owned, Zitadel-compatible identity provider holds the site's sign-in project? Default: a NevrLabs-owned instance, never the personal `auth.entelechia.cloud`.
5. **Q2.** Which Cloudflare account owns `strata.nevrlabs.com`? Default: the account that holds the active `nevrlabs.com` zone, confirmed by its operator's readback (U5).
6. **Q-P.** Keep the wiki's legacy pull sync (cron and GitHub App secrets) or retire it? Default: keep it until you retire it; §10 says how.
7. **Q-B.** Approve enforcing pull requests, a required review with no bypass actor, and the two checks the gate reads, `site / site` and `site-checks`, on the branch that deploys, `main`, in both `NevrLabs/strata` and `NevrLabs/strata-site`? Recommend yes, and holding deployments until the required check's context is read back from `repos/{owner}/{repo}/rules/branches/main` and the ruleset's bypass list is read back by hand, by an administrator, from the ruleset settings page or with `gh api repos/{owner}/{repo}/rulesets/{id}` under an administrator's own login, which is the only reader GitHub shows it to. This is infrastructure authorisation, not a reason to relax the workflow gate: the gate reads the same endpoint, refuses `ref_protected` on its own, and refuses a deploy of anything but an approved merge.
8. **Q4.** Analytics (§7): is per-page traffic counting acceptable on a classified wiki, and at what granularity? Default: no per-page or per-reader counting in v0.7.

The editor (§8) and the landing mockup (§1, S5) are the owner's too; each has its own lane.

## 12. What is proven by reading, and what stays a gate

### 12.1 Verified by reading, within these bounds

- **U1 — A git dependency with no lifecycle script installs without a build allowance.** pnpm 10.34.10's git preparation returns before it consults the allowlist when the package has no relevant lifecycle script (https://unpkg.com/pnpm@10.34.10/dist/pnpm.cjs, lines 104751–104770, 104808–104818, 105822–105846, read by review R1). Bounds: the Strata package only, because it is the one whose `scripts` this document controls; every transitive dependency's own lifecycle script is still pnpm's business and still needs its own allowance, which is why a site's `pnpm-workspace.yaml` is not needed for Strata but is not a claim that no dependency anywhere has a postinstall. Hence no `pnpm-workspace.yaml` in a site (§1).
- **U2 — `"private": true` does not block a git install.** The same file resolves, prepares and packs a GitHub dependency with no `private` check (lines 51067–51106, 104756–104770, 105794–105846); npm documents `private` as a publication guard (https://docs.npmjs.com/cli/v11/configuring-npm/package-json/#private). Bounds: install eligibility, not byte-identical tarballs, and a workspace importer's `workspace:*` is a specifier, not a resolved version — which is why §4 step 4 compares commits, not version strings. It is kept (§2.4).
- **U4 — `migrations_dir` inside `node_modules` is found, from the user config.** `d1 migrations apply` does not opt into the redirect (`wrangler@4.172.1 wrangler/src/d1/migrations/apply.ts:38-47,88-109`); config discovery returns the user config unless asked to redirect (`workers-utils/src/config/config-helpers.ts:37-78`); migrations are enumerated from `path.resolve(projectPath, migrationsDir)` (`workers-utils/src/d1-migrations.ts:38-53`), which follows pnpm's symlink. `apply` applies one file at a time and reports a failed file without undoing the ones before it (`apply.ts:222-241`), which is why every prefix must be old-code-compatible; it is not a compatibility probe. Bounds: the stated layout and this Wrangler; the SQL files must be in the packed `files` and the command run from the site with the user config passed explicitly (§2.5).
- **U8 — `astro:routes:resolved` can fail `astro build`.** The build awaits route discovery before `astro:config:done` (`astro@7.4.14` `dist/core/build/index.js:95-102`); the hook is awaited and a throw propagates (`dist/integrations/hooks.js:30-43,438-446`). Bounds: the interception point; the predicate itself is proven by the fixture builds of §6, and the hook cannot report a route Astro has already removed (`create-manifest.js:333-365`), which is why §6 reads configured redirects separately.
- **U9 — `job.workflow_sha` and the lockfile's commit are comparable.** GitHub defines `job.workflow_sha` and `job.workflow_repository` as those of the workflow defining the current job (https://docs.github.com/en/actions/reference/workflows-and-actions/contexts#job-context); pnpm 10.34.10 puts the full commit in the hosted tarball resolution or in `resolution.commit` (`pnpm.cjs` lines 51067–51106, 51127–51129). Bounds: the contexts prove the identities, not the protection policy, and no cross-organisation run has executed the comparison; §4 step 4 therefore fails on an absent field or a mismatch, and §4 step 2 reads the policy from the rules endpoint instead of inferring it from `ref_protected`.
- **U10 — `secrets.required` and `--secrets-file` work together on a first deploy.** Deploy adds the file's values as `secret_text` bindings (`wrangler@4.172.1 deploy-helpers/src/deploy/deploy.ts:399-422`) before the required-secret check, which skips supplied names and recommends the file for a Worker that does not exist yet (`deploy-helpers/src/deploy/helpers/secrets-validation.ts:31-58`). Bounds: this Wrangler's CLI validation, not an account, a domain or the adapter's emitted config; the canary of §5 step 8 rehearses it.

### 12.2 Named gates

| # | Claim | Settled by | Fallback |
|---|---|---|---|
| U3 | `"main": "@nevrlabs/strata/worker"` (a package subpath) works through `wrangler types`, `astro build` and `wrangler deploy --dry-run` with the adapter's emitted config. That is the whole proof, and it is a dry run: a dry run resolves and bundles the entry Wrangler will upload, while a live deployment would add an account and a domain without testing anything more about `main`. A deployment without the site's one-line shim is permitted only for a site whose fixture passes all three on the pinned package and the pinned Wrangler; until then the shim is the default. | A pinned end-to-end fixture in CI, run by the S1 author if anyone proposes using it. | The default: the site's one-line `src/worker.ts` (§2.5). |
| U5 | Which Cloudflare account holds the active `nevrlabs.com` zone (name servers do not say). | The zone's operator, by a readback, before §5 step 2. | No resource is created until it is known. |
| U6 | The least-privilege permissions of the bootstrap credential and of the recurring deploy token (Workers Scripts, D1, R2, Zone and the custom-domain calls `wrangler@4.172.1 deploy-helpers/src/triggers/publish-routes.ts:257-292,384` makes). | The operator, by creating the tokens and exercising each call on the chosen account (§5 step 2). | A broader bootstrap credential held by the operator only, never by the repository. |
| U7 | The JSDoc `.js` files pass the strict `astro check` in the root project — the package sources' own check (§2.8); the clean consumer's `astro check` and rendered request are a separate gate, not evidence for it. | The S1 author, by CI (§10, S1). | Keep the type in a `.d.ts` beside the `.js` file. |
| U11 | A landing page through `StarlightPage` with `template: 'splash'` renders under `prerender: false` with Strata's middleware, its headers and its CSP. Starlight's splash source supports the route data and the layout without a sidebar (`@astrojs/starlight@0.43.2` `dist/utils/starlight-page.js:54-66,92-108`), which says nothing about this packed site's render, its headers or its inline-hash acceptance. | The S5 author, by the rendered `/` checks of §6 and the `check-site.mjs` run of §5.1 against the packed site. | An ordinary Astro page with the same header and CSP gates. |
