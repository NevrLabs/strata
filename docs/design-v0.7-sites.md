# Strata v0.7 — Sites and the service

**Status:** designed, not built. Nothing in this document exists in code at `65024ec`.
**Base:** `main` at `65024ec` (product). The admin panel contract is `docs/design.md` §12 on `main`, merged from pull request #25 (pin in §7).
**Evidence:** every repository claim names file:line at `65024ec`. Tool claims name the source read on 2026-12-10 or 2026-12-11 UTC; behaviour that decides a design choice was read in the pinned package or tag that the live deploy installs (run 48420863744: Astro 7.4.14, Starlight 0.43.2, `@astrojs/cloudflare` 14.4.10, Wrangler 4.172.1): `https://unpkg.com/<pkg>@<ver>/<path>` for published packages, `https://raw.githubusercontent.com/cloudflare/workers-sdk/wrangler@4.172.1/packages/<path>` for Wrangler (written `wrangler@4.172.1 <path>` below). §12 lists what is proven by reading, within stated bounds, and what stays a gate.
**Research used:** `RESEARCH-01-package-build-deploy.md` (its recommendations are the starting point; where I changed one, the section says why).
**Revision:** fix round 3 after closure review R3 (REVISE). Every change answers an item of that
review (A–K, its citation tables and the two architecture notes it carries as D and J); round 2
answered R2-01–R2-11, round 1 F01–F14 of R1. Fix round 4 answers the automated reviewer's pass on
`658080a` — the merged-pull-request identity is a deploy-arm check, and a retry of a release needs
no ledger file — and moves §7's pin to pull request #25's merge commit. Fix round 5 carries closure
review R4 (its items O2b–O6) and answers the automated reviewer's passes on `793c88b` to `321141a`.
Rounds 6 (`8349d19`) and 7 (`3c37944`) answer the passes on `321141a` and `8349d19`; fix round 8
carries closure review R5 — its six clauses and its notes — and specifies the site's K1 lint for
TypeScript. The fix rounds after it, 8b to 8ax, answer the automated reviewer's passes on `8ca8f6f`
through `624382e`.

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
| O7 | A site repository holds its own scoped Cloudflare deploy token in that repository's protected `production` environment (§4.1), not as a repository-wide secret. | This repository references such a secret today (`.github/workflows/deploy.yml:20-21`); that proves the secret name, not its owner, scope or exposure (U6), and the environment is the storage the credential boundary of D requires. |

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

`NevrLabs/strata-site` was not visible to the lookup on 2026-12-11
(`gh repo view NevrLabs/strata-site` answered "Could not resolve to a Repository"); that is a 404,
not proof the repository does not exist. It is designed to hold these files, all committed:

```
strata-site/
  package.json                   dependencies, packageManager pin
  pnpm-lock.yaml                 required: the deploy installs with --frozen-lockfile (§4)
  tsconfig.json                  the site's own type-check root
  eslint.config.mjs              applies the package's K1 block to the site's scripts (§5.1)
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
  deploy/first-install           first deploy's target (§4.1 step 9); gone after its first receipt
  deploy/upgrade-from            the serving tags a release may start from (§4.1 step 9)
  deploy/ledger.expected         only for a release whose ledger differs (§4.1 step 9)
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
  "devDependencies": { "@astrojs/check": "^0.9.12", "typescript": "^6.0.3", "wrangler": "^4.172.0", "eslint": "^10.16.0", "typescript-eslint": "^8.75.0" }
}
```

The ranges copy base's ranges (`package.json:15-30`); the committed lockfile, not this manifest,
decides what they resolve to, and the exact set a past deploy ran is recorded in that run, not
produced by step 4: a release summary that cites resolved versions must write them out.

`astro.config.mjs` (the shape of `astro.config.mjs:1-29`, importing the package instead of `./src/plugin/index.ts`, and A1's `persistState` line):

```js
// @ts-check
import cloudflare from '@astrojs/cloudflare';
import starlight from '@astrojs/starlight';
import { defineConfig } from 'astro/config';
import { strata } from '@nevrlabs/strata';

// A local smoke points the adapter at its own state (§5.1); a deploy build sets nothing.
const LOCAL_STATE = process.env.STRATA_LOCAL_STATE;

export default defineConfig({
  output: 'server',
  adapter: cloudflare({ persistState: LOCAL_STATE ? { path: LOCAL_STATE } : undefined }),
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

The sample passes the adapter `persistState` from `STRATA_LOCAL_STATE` when it is set and nothing when it is not, as A1's row has the root config do (`docs/design.md:295-297` at the pin): the local smoke of §5.1 seeds that path and its `astro preview` must read it. A deploy build sets the variable nowhere, so it changes nothing there.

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
permissions: { contents: read, pull-requests: read, actions: read, deployments: read }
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
      OIDC_CLIENT_SECRET: ${{ secrets.OIDC_CLIENT_SECRET }}   # the signed-in branch (§5.1)
      SESSION_SECRET: ${{ secrets.SESSION_SECRET }}
      # every mapped value is this repository's `production` environment secret, which the
      # called job resolves through its environment (§4.1); on the deploy arm a name resolves
      # from that environment whether or not the caller maps it, and arrives empty only where
      # no environment holds it, as on the pull-request arm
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

There is no `recovery` input and no commit input, so neither a dispatch nor a re-run can select
history: a dispatch takes the tip of the ref it selects — only admission to deploy requires `main` —
and a re-run keeps its original commit, which the gate refuses on the deploy arm unless it is still
that head (§4.2). `deploy` and `migrate` are required inputs with no default; the caller computes
them from named facts — this event and this branch for `deploy`; whether the release may migrate at
all for `migrate` — and the called workflow decides the rest itself: its gate applies the freeze
(§4.1 step 2), and step 9 decides what a release applies from the files that release adds, never
from the flag. A caller that folds the freeze into `deploy` would turn a frozen push into a green
dry run and a re-run of it into a dry run for ever; the freeze belongs to the gate. The second job,
`site-checks`, is the pull request's path through the product's own gates (§5.1) and the producer of
that required context: it runs on its own runner, so it does for itself what the `site` job did on
another: it checks out this repository and `NevrLabs/strata` at `strata-commit`, installs the pinned
toolchain, reading pnpm's version from the site's own manifest because the site is checked out under
a directory, installs the site from its lockfile, builds the site, and only then runs the runner
that checkout carries, which needs both the installed package and the built Worker. The called
workflow still refuses what its own gate rejects (§4.1). The deploy credentials are the caller
repository's `production` environment secrets; no caller job can set an environment, so the called
job names it and the caller only maps the names (§4.1). The sync token is the `sync` environment's
on the same terms (§5 step 9).

```yaml
# sync.yml (the README's caller, README.md:13-26)
on: { push: { branches: [main] } }
permissions: { contents: read }
concurrency: { group: strata-sync, cancel-in-progress: false, queue: max }
jobs:
  sync:
    uses: NevrLabs/strata/.github/workflows/sync.yml@<S>
    with: { docs-dir: docs/, path-prefix: strata/, environment: sync }
    secrets:
      STRATA_URL: ${{ secrets.STRATA_URL }}
      STRATA_SYNC_TOKEN: ${{ secrets.STRATA_SYNC_TOKEN }}
```

A sync runs only for `main`'s head. The called workflow's publishing job reads the caller's `main`
head, as §4.1 step 2 does, as its first step and on every attempt, and ends before its first write
unless it equals `github.sha`. The check cannot be a caller's prerequisite job: re-running a failed
job does not re-run one that passed, and an older attempt would then publish after a newer sync. So
a re-run of an older push cannot restore an earlier body or clearance, and `concurrency` holds the repository's syncs to one at a time, so two jobs never write at once; a request of a job that ended without a reply is ordered by the attempt fence of §3's A2 block from the source's move on, so two revisions are never applied out of order there; and `concurrency` keeps the waiting sync: GitHub replaces a group's pending run whenever another run is queued in it, a
re-run included, so a stale re-run would otherwise leave the current content unpublished after its
refusal. `queue: max` lets the waiting runs queue instead, first-in-first-out by the time each
started waiting, an order GitHub does not guarantee — which is why the head check stays
(https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax,
`concurrency.queue`; `actionlint` 1.7.12 does not know the key yet, `rhysd/actionlint#657`, so the
lint ignores that one key until it does). The push route's contract is unchanged: the refusal of an old caller is the called workflow's, the one change §3 makes to `sync.yml` besides its `environment` input. Two routes take changes of their own, listed in §3, on which the move depends: the operator's source route, where a revoke and a re-issue name the generation, and the push route, whose writes become conditional on the credential a request authenticated with and on the publication attempt it belongs to. That refusal
changes the contract for every caller, with or without the input: the workflow as it stands
publishes whichever ref it runs on, a push to any branch or a manual dispatch of one, and the pinned
one publishes `main`'s head only. So a caller takes this pin only with a trigger on `main`'s head;
one that syncs from another ref keeps the previous pin until its trigger moves, because with this
one its syncs end before the first write and the served copy stays as it was. And before a source
moves, the new pin is made to publish once from `main`'s head with the source's own token, and what
it published is read back against that head (§12.1). The readback is not the move. The old workflow
has no head check and its caller holds the source's token, so an attempt of it that starts after the
readback, a new push or a re-run, which keeps its original commit, can still publish an older body
or clearance, which a corrective sync can replace but not undisclose. Disabling the caller stops
both, and draining only orders jobs: it does not make the verified job the last writer. So an
existing source is moved in five steps, each recorded before the next. A new source needs none of
them; its first sync of step 9 is the publishing call.

- **Disable the old caller before anything else.** `gh workflow disable sync.yml -R <the source's
  repository>`, read back as `disabled_manually`: a disabled workflow is triggered by nothing, and
  none of its runs can be re-run while it is disabled
  (https://docs.github.com/en/actions/how-tos/manage-workflow-runs/disable-and-enable-workflows).
  This comes before any drain, and the temporary caller's dispatch of §12.1 comes after the drain. A
  move is one operator's: the pull request that adds the temporary caller (§12.1) is its record, it
  names the operator before this step, and names the site the source publishes to, the host of its
  `STRATA_URL`: a workflow file cannot show it, since two callers can read one secret name from two
  environments, so the site travels in every environment name a move writes, as below. Each step is
  written on the record as it completes, and only that operator issues the disable, the `DELETE` or
  the `POST` for that source until the pull request records the move finished or abandoned. A move
  is not abandoned while a revoke of the source's credential is unanswered: that credential is not
  trusted again and the caller does not run on it again; the revoke is repeated until it answers, or
  the source is issued anew. Nor is a move put back on the old pin after the temporary caller's
  publication: that publication switches on the attempt fence (§3, the A2 block), and only the new
  pin's client sends a run. A takeover is recorded there first, before whoever takes it over touches
  anything. Every request the move sends, to the server and to GitHub alike, is sent with a
  sixty-second client timeout and written on the record when it is sent and again with its answer; a
  timeout is written as a timeout, not as an answer.
- **Drain.** No run of that workflow is in a nonterminal state, read across its revisions as §4.4
  reads a workflow file; disabling does not cancel a run already started, and a run in flight
  already holds the old token. One that is waiting is cancelled, not waited for. Only then does the
  temporary caller of §12.1 publish once and read back, naming the environment the real caller names
  at the disable, `sync` before a first move and `sync-<site>-<id>-<n>` before a later one: a legacy
  run started before the disable can still hold the old token and publish later, so the verified
  publication must follow the drain, not precede it, or it would not be the last write before the
  token changes.
- **Revoke and re-issue.** `DELETE /_strata/admin/sync-sources/<id>?generation=<n>`, `<n>` being the
  generation `GET /_strata/admin/sync-sources` lists for the source, then the `POST` of step 9 with
  the same name and prefix and the generation just read, which keeps the id, answers `rotated` and
  carries the next generation (`src/plugin/routes/sync-sources.ts:49-55`, `:60-63`, `:65-69`). A
  revoke names the generation it means: one that lands after a later `POST` finds another, changes
  nothing and records nothing, whatever the delay (`src/store/sync.ts:376-400`). A re-issue names it
  too: one that lands after a later rotation finds another and issues nothing, so a request from a
  finished move is not satisfied by a later revocation. Before each move the serving release is read
  to carry the change: `DELETE /_strata/admin/sync-sources/0` with the operator token answers 400 on
  a release that does, and 404 on one that does not, where the route ignores the generation as it
  stands at `65024ec` (`src/plugin/routes/sync-sources.ts:65-69`) and its revoke is refused by the
  database; `0` is a miss on both (`src/plugin/http.ts:15-17`), so the probe revokes nothing. A
  rollback does not undo the fence: it is in the database, not in a release (§3, the A2 block), so
  on a release without the change a revoke or a rotation is refused instead of fenced, a source A2
  has issued cannot publish there, and a move whose requests begin to fail there is resumed after
  the next deploy, not worked around. The new value is installed with `gh secret set
  STRATA_SYNC_TOKEN --env <environment> -R <the source's repository>` before anything reads it,
  `<environment>` being `sync` for a repository's first source and its first install only; every
  other issuance installs into `sync-<site>-<id>-<n>`, `<site>` the host of the source's
  `STRATA_URL`, lower-cased, `<id>` the source's id, which a rotation keeps, and `<n>` its
  generation, as below. Until the next step nothing can publish for the source and its pages stay as
  they were. A move interrupted here is resumed here, not restarted, with one branch of its own: if
  the `POST` answered and its token was lost before GitHub stored it, the old credential is already
  invalid, the new plaintext is not recoverable from the server, which keeps only its hash, and a
  repeat of the `POST` is refused with 409 because the source is live
  (`src/plugin/routes/sync-sources.ts:49-55`). So the caller stays disabled, the inaccessible
  replacement is revoked with the same `DELETE`, naming the generation that `POST` answered, and the
  `POST` is made again. A `DELETE` that answers 404 is ambiguous, since an already-revoked source,
  one of another generation and a wrong operator token all answer it, so the state is read by the
  `POST` that follows: `rotated` says the revocation held and the move goes on; 404 says the
  operator token is wrong, and nothing has changed; 409 says the source is not as the `POST` named
  it: live, at a generation `GET /_strata/admin/sync-sources` names, or revoked at another. The list
  is read; a revoked source is `POST`ed again with the generation just read, and a live one is
  decided by the record, generation by generation. The credential the move started with is the
  move's to revoke: its `DELETE` did not land, and is repeated. A generation issued during the move
  belongs to the operator whose entry on the record says its value was installed: another operator
  neither revokes it nor re-issues, and the move goes on from it, naming the environment that entry
  names. Every other live generation is unclaimed, its plaintext having reached nobody, since the
  server keeps only its hash and the reply that carried it was lost, and whoever the record then
  names revokes it and repeats the `POST` (`src/plugin/routes/sync-sources.ts:21`, `:40-58`,
  `:65-69`). A takeover does not wait for an answer that will not come: the two fences of this step
  hold whatever the delay. Before it changes anything the successor reads the source's `revoked`
  state and generation from `GET /_strata/admin/sync-sources` (`src/store/sync.ts:360-374`) and the
  `updatedAt` of the `STRATA_SYNC_TOKEN` entry from `gh secret list --env <the environment the
  unanswered install named> --json name,updatedAt -R <the source's repository>`
  (https://cli.github.com/manual/gh_secret_list), the environment holding `STRATA_URL` too; a
  `DELETE` that went unanswered is repeated with the generation it named. A `POST` of the outgoing
  operator that was not answered may land after that read and before the successor's own: the
  successor's `POST` then answers 409, the list is read again, and the rule above retires the
  unclaimed generation, so a late `POST` cannot stall the move; landing after a `POST` of the
  successor's, it answers 409 itself and issues nothing (`src/store/sync.ts:305-310`), as it does
  after any later rotation: a re-issue names the generation it read, and one that has been replaced
  cannot satisfy it. An install whose request time is not in that answer is treated as lost: its
  generation is revoked and a new value issued, and neither pending write of the outgoing operator
  can then do harm. Without the fences they would undo a finished move: a `DELETE` that reached the
  server and is slow cleared a token issued after it, because the server revoked by the source's id
  and not by the token it read, and a `gh secret set` still in flight overwrote the installed value
  with one the server has already refused. GitHub has no condition a secret write can carry, so the
  name is the fence there: an environment is written by one issuance only. A repository's first
  source goes to `sync` for its first install; every other issuance, a later one of that source or
  any of a second source in the same repository, by the same operator or a successor and answered or
  not, goes to an environment of its own, `sync-<site>-<id>-<n>`: its site, its source id and the
  generation the `POST` answered together, so neither two sources of one site nor two sites of one
  repository share a name. A source's id is unique to one database and an environment to one
  repository; an environment's name is not case sensitive and may not exceed 255 characters
  (https://docs.github.com/en/actions/how-tos/deploy/configure-and-manage-deployments/manage-environments).
  No destination is therefore reused while an earlier write to it can still land, and a write that
  lands late reaches only a value the caller no longer names. Each such environment is given what
  the caller reads from `sync`: the deployment branch rule, and `STRATA_URL` with the source's own
  value, the site the record names and never another site's, `gh secret set STRATA_URL --env
  sync-<site>-<id>-<n> -R <the source's repository>`, without which the client exits before its
  first write (`scripts/strata-sync.mjs:25-28`). The rule is read back from it first: without the
  read the move stops, because an environment that does not exist yet is created without protection
  rules when a workflow first names it
  (https://docs.github.com/en/actions/how-tos/deploy/configure-and-manage-deployments/manage-environments;
  https://docs.github.com/en/rest/deployments/environments#create-or-update-an-environment;
  https://docs.github.com/en/rest/deployments/branch-policies#create-a-deployment-branch-policy). It
  is named by the pin change of step 4. The new value is installed, and the move returns to the
  fourth step, the pin change, as if nothing had happened. It is not complete until the fifth step's
  proof, whatever was recorded before.
- **Change the pin.** The pull request of §12.1 merges, its caller passing `environment: <the
environment of the third step>`, and in the same commit it gives the caller's workflow file a new
name and deletes the old one. The merge's own push is what runs the real caller, under its new name.
The disabled workflow is never enabled again: a toggle has no condition and no answer, and a
`disable` that went unanswered may still land, which would stop a caller already verified; under a
new name it reaches a workflow that no longer exists. A re-run of the old pin cannot start, and the
old value is gone.
- **Prove the move.** That run must succeed, and it must be of the head `main` has when the proof is
read: its `headSha` (`gh run list --json headSha`, https://cli.github.com/manual/gh_run_list) equals
that head. `main` may have moved since the run's first step checked it, and the run then published
the head as it stood, where equal file counts and an unchanged sampled page would still pass while
another page is stale. So when the heads differ, the run of the newer head is the proof under this
same rule, and the move is not recorded until it has succeeded. A page's body and its clearance must
be read back against that head. The earlier readback used the pre-rotation credential and proves
nothing about this one. A green run is not the proof by itself: the client exits non-zero on an
error but reports a conflict, a page whose web copy it kept, without failing
(`scripts/strata-sync.mjs:6-7`, `:105`, `:146`). So the proof holds the move to the rule the first
sync is held to, §5 item 10: every chunk line at `0 conflicts, 0 errors`, the chunk counts summing
to the `*.md` files that head has under the synced directory, and `finish: <k> archived, 0
remaining`, `<k>` being 0 unless pages were deleted since the source last published: a deletion is
the one thing that may archive, and it archives only this source's pages
(`src/store/sync.ts:212-226`). A conflict on a page nobody sampled leaves that page and its
clearance as they were, whatever the sampled page says. Both are read with every request of the move
answered on the record or made harmless by the third step's fences; a request that went unanswered
is closed by that evidence, never by elapsed time. Only when both are recorded is the source moved.

Secrets are named, never `inherit`: the called deploy workflow sees only these, not the sync token.
A caller's `deploy: true` is a request; the called workflow decides (§4). In the wiki's caller, the
`site-checks` job runs the full wiki CI path (§3) under that name, so the two repositories register
one producer of each required context, not two.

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
test/, scripts/, eslint.config.mjs, eslint.k1.mjs, vitest.config.ts, tsconfig.json   product tooling
.github/workflows/ci.yml, sync.yml, site-deploy.yml (new), deploy.yml (now a caller)
```

### 2.2 The modules Node loads at config time must load natively — and they are written as JavaScript

Astro loads a `.js`/`.mjs` config with a native `import()` first and, when that throws a load error,
loads it again through Vite (`astro@7.4.14` `dist/core/config/vite-load.js:8-38`). The fallback is
not universal — `ERR_DLOPEN_DISABLED` is rethrown rather than retried (`:17-20`) — and that is the
point: the config graph must load natively. Node "refuses to handle TypeScript files inside folders
under a `node_modules` path" (https://nodejs.org/docs/latest-v22.x/api/typescript.html, "Type
stripping in dependencies"), and a config that loads only through the fallback is a config no test
of ours proves. **The requirement is native-import compatibility of the config-time graph.** That
graph is three files: `src/plugin/index.ts` imports `../auth/routes` and `./config`
(`src/plugin/index.ts:1-4`); `config.ts` and `auth/routes/index.ts` import nothing.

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
- The K1 lint exception that lets the middleware import `env` moves with the file
  (`eslint.config.mjs:68`). S1 updates `test/plugin/config.test.ts` too: the inner `AstroSetup`
  type (`:9-12`) has only `injectRoute` and `updateConfig` today and gains `addMiddleware`; the
  outer `Setup` (`:14-18`) holds the Starlight wrapper parameters. The test asserts one
  registration with `order: 'pre'` and an `entrypoint` URL ending `src/plugin/middleware.ts`. The
  test's imports (`@astrojs/starlight/types` at `:1`, `../../src/plugin/index` at `:6`) and
  `vitest.config.ts:4` keep resolving because the root keeps `astro`, `@astrojs/starlight` and the
  adapter as its own dependencies while it is an install (§2.4, §2.8).

### 2.4 `package.json`, staged

`files` decides what is packed and `exports` what can be imported (https://docs.npmjs.com/cli/v11/configuring-npm/package-json). The manifest changes in two steps; the root stays a runnable install until S3.

**S1** — the root keeps every script and dependency it has today (`package.json:6-30`) and gains:

```json
{
  "name": "@nevrlabs/strata",
  "private": true,
  "packageManager": "pnpm@10.34.10",
  "exports": {
    ".": { "types": "./src/plugin/index.d.ts", "default": "./src/plugin/index.js" },
    "./worker": "./src/push-worker.ts",
    "./worker/pull": "./src/worker.ts",
    "./components/*": "./src/components/*",
    "./env": { "types": "./src/env.d.ts" },
    "./eslint/k1": "./eslint.k1.mjs",
    "./package.json": "./package.json"
  },
    "files": ["src", "migrations", "scripts/csp-hashes.mjs", "scripts/deploy-preflight.mjs", "eslint.k1.mjs"],
  "peerDependencies": { "astro": "^7.4.14", "@astrojs/starlight": "^0.43.2", "@astrojs/cloudflare": "^14.4.10" }
}
```

`dependencies` and `devDependencies` stay as they are (`package.json:15-30`); `astro`, Starlight and the adapter remain dependencies of the root while it is an install, and also become peers. `files` gains `scripts/csp-hashes.mjs`, because a consumer's own check needs the same hash comparison the smoke runs and cannot import it, and `scripts/deploy-preflight.mjs`, because the deploy's preflight runs from the installed package (§4.1 step 7) and cannot import it from a checkout it does not have. `eslint.k1.mjs` is packed too, because a site's own ESLint config imports the K1 block from the installed package (§3, §5.1). **`"private": true` stays** (`package.json:4`): it is npm's guard against publication ("npm will refuse to publish it", same page), it does not stop a git install (U2), and it is dropped only when publication is authorised on purpose. `src/env.d.ts` loses its first line (`src/env.d.ts:1`, a reference to the repository's own `.astro/types.d.ts`, which does not exist inside `node_modules`) and gains `/// <reference path="./virtual.d.ts" />`, so the one `./env` entry carries the ambient types: `src/env.d.ts:4-24` declares `App.Locals` and the optional `OPERATOR_TOKEN` on `Cloudflare.Env`, which is not a complete site or Workers binding declaration — the site's bindings come from its own `wrangler types` output — and `src/virtual.d.ts:2-7` declares `virtual:strata/config`. The root install keeps its generated types through `tsconfig.json:3`, which includes `.astro/types.d.ts` itself.

**Toolchain pin (S1).** `packageManager` pins pnpm; `pnpm/action-setup` reads it when its `version` input is omitted (https://raw.githubusercontent.com/pnpm/action-setup/v4/README.md, `version`), so `ci.yml:18-20` and `deploy.yml:25-27` drop `version: 10`. Node is pinned to `22.23.5`, the version the live deploy ran (run 48420863744, `setup-node` log), in `ci.yml:22-24` and `deploy.yml:29-31`. S1 commits `pnpm-lock.yaml` and both workflows install with `--frozen-lockfile` instead of `--no-frozen-lockfile` (`ci.yml:26-27`, `deploy.yml:33`).

**S3** — the wiki's `build`, `dev` and `types` scripts and its Astro dependencies move to
`sites/wiki/package.json`. The root removes those three scripts, not its package-source check: it
keeps `test`, `lint`, `guards`, the dev dependencies those need, and a root package-only strict
check that directly installs the Astro, Starlight, check/TS and Cloudflare types and tooling the
root test and source graph actually import, with its own source, test and script includes, virtual
declarations and explicit binding and generated-type inputs, and `sites/**` and the consumer
fixtures excluded from that project. The wiki's Wrangler and Astro types are generated in the wiki
and only those are used in the site check. S3 runs both projects' checks before it removes the root
install (§2.8, §3, §10).

### 2.5 The Worker entry

**Default: a one-line local re-export.** A site's Wrangler `main` is `./src/worker.ts`, whose one line re-exports the package's entry (§1). Package-subpath support in `main` belongs to the Cloudflare Vite plugin that the adapter uses (workers-sdk commit `0837a8d`, https://github.com/cloudflare/workers-sdk/commit/0837a8d4e406809e388dc06ad0b26a77b350f7b4; the adapter "relies on the Cloudflare Vite plugin", https://docs.astro.build/en/guides/integrations-guide/cloudflare/), not to Wrangler: standalone Wrangler resolves `main` as a file path, `path.resolve(entryRoot, main)` (`wrangler@4.172.1 wrangler/src/deployment-bundle/resolve-entry.ts:14-29`), and `wrangler types` emits `mainModule: typeof import("<main>")` from it (`wrangler/src/type-generation/index.ts:2219`). A local file satisfies both. Putting the package subpath straight into `main` stays a gate (U3): it may be used only after a pinned end-to-end fixture passes `wrangler types`, `astro build` and `wrangler deploy --dry-run` with the adapter's emitted config. The proof is the dry run and nothing more: a dry run performs Wrangler's own entry resolution and bundle with the emitted config, which is the whole question, while a live deployment would add an account and a domain to the experiment and prove nothing further about `main` (§12.2, U3).

**Two entries.** `./worker` (`src/push-worker.ts`, new in S1) exports `fetch` only, the adapter's `handle` (`src/worker.ts:1-8`): what every new site uses. `./worker/pull` is today's `src/worker.ts:1-19`, which adds the `scheduled` pull handler (`:11-18`): only the existing wiki uses it, as its compatibility path (§10, S3).

**Which config each command reads.** D1 commands get the user config explicitly (`--config wrangler.jsonc`): an explicit config is used as is, with no redirect (`wrangler@4.172.1 workers-utils/src/config/config-helpers.ts:41-47`). `wrangler deploy` runs after `astro build` with no `--config`, so it follows the adapter's redirect file `.wrangler/deploy/config.json` (`workers-utils/src/constants.ts:9`, `config-helpers.ts:102`) to the emitted config, as today's deploy does ("Using redirected Wrangler configuration", run 48420863744).

### 2.6 Migrations reach the site's database

`migrations_dir` is resolved from the directory of the user config and its files are enumerated
there (`wrangler@4.172.1 workers-utils/src/d1-migrations.ts:38-53`), so
`node_modules/@nevrlabs/strata/migrations` is an ordinary directory to Wrangler, through pnpm's
symlink (U4). **Decision: `"migrations_dir": "node_modules/@nevrlabs/strata/migrations"`**, no copy
step. Applied migrations are tracked by file name in the database's `d1_migrations` table
(`wrangler@4.172.1 packages/wrangler/src/d1/migrations/helpers.ts:238-250` compares names; the table
is created at `:146-153`, its name taken at `:109-117`), so a moved folder re-runs nothing while the
names stay the same. Name tracking is all it is: it assumes the same set and order of immutable
files after resolving the effective directory/pattern
(`workers-utils/src/d1-migrations.ts:38-53,178-218`), the same ledger table and the same database,
so every release reads the ledger of the exact database it deploys to and `list` can initialize it
(§4 step 9, F).

**The rules for the package from v0.7.**

1. The migration history is immutable and named: a migration file is never edited, renamed or
   removed once the release that adds it has merged, applied or not, so one name is one SQL.
   S1 adds to `ci.yml` a check that fails a pull request whose diff against its merge base
   edits, renames or deletes a file under `migrations/`.
2. **A migration-bearing release is compatible with the actual running release**, not merely with
   N−1, and that is proved on one database migrated to the running release's schema: the old
   release reads and writes through every remaining prefix, the new release reads the rows the old
   release wrote there — the old release serves until activation and goes on writing — and writes,
   and the old release reads and writes again where a version rollback is promised. Every prefix
   matters
   because the deploy applies the files before the new Worker is live and Wrangler applies them
one at a time, so a failure leaves the earlier ones applied
(`wrangler@4.172.1 wrangler/src/d1/migrations/apply.ts:165-177`, `:222-241`).
3. **The supported upgrade edges are named.** A deploy from a running release on that list proceeds; a direct upgrade from any other release is refused, and goes either through the supported intermediate release or through a separately approved maintenance window with traffic stopped and a rehearsed restore.
4. **Additive DDL is a technique, not the criterion.** Expand and contract across releases is sound and is preferred. A new constraint, a trigger, a backfill or a new meaning for an existing column can break the old code while only adding. This document does that once, on purpose: the two triggers of §3's A2 block refuse a revoke that does not record its generation and a rotation that does not advance it, so a release before A2 can do neither against the new schema, and no release can revoke without a generation. A rollback below A2 still reads and serves; that is its price: it can neither revoke nor rotate, and a source A2 has issued cannot publish through it.
5. **A release that adds no migration applies none.** It verifies the ledger instead and fails on any pending file (`migrate: false`, §4 step 9) — Wrangler's `apply` is never its path.
6. The set a release adds is derived at implementation time from `migrations/`, not from this document (A2 adds `0009`, `0010` and `0011` before S3, §10).

The history is not uniformly additive today. `0008_push_sync.sql:15-49` rebuilds `sync_sources` and makes the pull fields `repo` and `branch` nullable — the capacity for push rows, not the rows themselves, which the push path inserts — and the pull code before push sync typed both as always present and listed every row (`git show b2bc1b2^:src/store/sync.ts`, lines 36-38 and 80-85). Rolling back to that code once push rows exist is a hazard. Its receipt — "No migrations to apply" in run 48420863744 — is for the one database it ran on, `strata-wiki`.

### 2.7 Correction to `docs/design.md`

`docs/design.md:16` shows `cloudflare({ workerEntryPoint: { path: 'src/worker.ts' } })`, which the adapter removed ("If you were using a custom `workerEntryPoint` configuration in the adapter options, this has been removed", https://docs.astro.build/en/guides/integrations-guide/cloudflare/), and `:21` shows an `idp` option `StrataOptions` does not accept (`src/plugin/index.ts:6-9`). The code already does the entry the current way (`astro.config.mjs:14`, `wrangler.jsonc:3`). S1 corrects the snippet to `adapter: cloudflare()` plus `"main"` in Wrangler and drops `idp`; this lane does not edit `docs/design.md`.

### 2.8 The type projects, and what each check proves

Three type projects, three different jobs, and no check stands in for another.

- **The root project** is `tsconfig.json:1-8`: `astro/tsconfigs/strict`, `include` of
  `.astro/types.d.ts` and `**/*`, `exclude` of `dist` and `.worker-snapshot`, `skipLibCheck`
  (`:6`). It covers `src`, `test` and `scripts` — the package's sources, its tests and its guards
  — and the root keeps `astro`, `@astrojs/starlight` and `@astrojs/cloudflare` as its own
  dependencies while it is an install (§2.4), so `test/plugin/config.test.ts:1` resolves Starlight
  and the plugin directly and `vitest.config.ts:4` imports the config plugin directly, with no
peer indirection; Vitest's own tool imports are `:1-2`. `pnpm check` (`astro sync && astro check`)
is this project's gate, and it is U7: the JSDoc `.js` files pass it. It also survives S3 as the
package-only check (§2.4): with the root install gone, its includes, virtual declarations and
generated-type inputs must name what the root test and source graph import, not what the wiki
happened to install.
- **A site project** is what `astro sync` generates in that site: `.astro/types.d.ts` for its routes and content, included by the site's own `tsconfig.json` (§1) with the site's `src`. It does not include the package's sources or tests; the site checks its own code against the types the package exports, which is what a consumer actually experiences.
- **What a consumer sees** of the package is its declarations, not its sources: `./env` resolves to `src/env.d.ts` for `App.Locals` and `Cloudflare.Env`, and that file references `src/virtual.d.ts` for `virtual:strata/config` (§2.4). The package's runtime files ship as JavaScript with JSDoc (§2.2) plus the `.ts`/`.astro` sources Vite compiles (§2.3); their own type-correctness is the root project's business, not a site's. The public entry is JavaScript, and a strict TypeScript consumer resolves a package's types from a declaration file, not from JSDoc in a JavaScript file it does not include, so importing `strata` is TS7016 there: `"."` therefore maps to a `types` condition, `./src/plugin/index.d.ts`, beside the `default`, and S1 writes that declaration by hand next to the file, describing the exports the file has; because nothing else checks a hand-written declaration, S1 adds one test assertion that its exported names equal the file's.

Two gates, named separately: **the package's sources pass the root check** (U7, S1), and **a clean
consumer passes `astro check` and a rendered request** — the S1 tarball fixture and the S2 fixture
builds, and after S3 the wiki in its own directory — which proves the exported declarations and the
runtime together. The git-installed site check of §5.1 is a third, different check, not this one.
Including site types in a check has never proved the package's sources, and this document stops
implying it.

## 3. Every file that moves, is added or is deleted

Paths: the repository root is `./`; the wiki site, if Q-W keeps it here, is `sites/wiki/`. Generated files: `.gitignore:1-17` lists `node_modules/`, `dist/`, `.astro/`, `.wrangler/`, `.worker-snapshot/`, `worker-configuration.d.ts`, `.dev.vars`, `preview.log`, `page.html`, `body404.html`, `deploy.log`, `seed.log`, `object.bin`, `*.hdr`, `*.out`, `dist.log` and `public.html`; the patterns are unanchored, so they match under `sites/wiki/` too. They do not cover the smoke script's other outputs — `page404.html`, `import404.html`, `push404.html` and `flip.log` (`scripts/smoke.sh:161-162,172,195,213`) — which S3 adds. ESLint's ignores are rooted (`eslint.config.mjs:25-34`) and need `sites/*/` copies (S3).

**A2 — a revoke, a re-issue and a push name what they mean (§12.1: the move of an existing source depends on them)**

| Path | After | Its tests and guards |
|---|---|---|
| new `migrations/0011_sync_source_generation.sql`; `src/store/sync.ts`; `src/plugin/routes/sync-sources.ts`; `src/plugin/routes/push.ts`; `scripts/strata-sync.mjs`; `.github/workflows/sync.yml`; `README.md` | `generation` on `sync_sources`, `INTEGER NOT NULL DEFAULT 0`, `revoked_generation`, `INTEGER NOT NULL DEFAULT -1`, and `last_run_id` and `last_run_attempt`, `INTEGER NOT NULL DEFAULT 0`; a rotation adds one and its answer carries it; the list carries it and an `attempted` flag; the `DELETE` requires `?generation=<n>`, answers 400 before it reads the id without it, and revokes only that generation, recording it in `revoked_generation`, its audit row under the same guard; a re-issue carries the generation it read, `generation` in the `POST` body, required where a revoked source of that name and prefix exists and absent otherwise, and the rotation's update and its audit row are conditional on it: a mismatch answers 409 and issues nothing, so a request from a finished move is not satisfied by a later revocation. Two triggers keep the fence in the database, as the audit triggers of `migrations/0001_init.sql:77-84` keep the audit append-only: a revoke that does not record its generation is refused, an update of `push_token_hash` from set to NULL whose `revoked_generation` is not the `generation` it revoked, and so is a rotation that does not advance the generation, from NULL to set without adding one. The revoke and the rotation as they stand at `65024ec` (`src/store/sync.ts:340-344`, `:395-397`) therefore fail against this schema on any release: a rollback below A2 can neither revoke nor rotate, and no release can revoke without a generation. A push's writes are conditional on the credential it authenticated with: `PushOwner` carries the hash `pushSourceByToken` resolved (`src/store/sync.ts:407-411`; authorisation is that one lookup, `src/plugin/routes/push.ts:35-50`), and every statement a push writes, `upsertRepoPage` (`:150-210`), `archiveRepoPages` (`:212-226`), `saveCursor` (`:229-231`) and `completeSource` (`:233-237`), matches nothing once the source's hash has changed; a request whose first write matches nothing is answered as an unknown source. A push is bound to its publication attempt as well. The workflow passes the caller's `github.run_id` and `github.run_attempt` to the client (`.github/workflows/sync.yml:76-80` at `65024ec`, the call it joins), and the client sends both, as `run` and `attempt`, in every request, page and finish alike. The first request of a run records the pair on the source when it is greater, run first and attempt second, and every write of a lower pair matches nothing; a rerun is a later attempt of the same run and fences the earlier one. So a request of a job that ended without a reply cannot write an earlier body or clearance, or archive pages, after a later job has begun. The field is adopted per source, and a source on the old pin sends none: such a request is admitted until the first request of the source that carries a run, and refused after it, the list showing `attempted` for the source from then on, which is how an operator sees the fence is active. The condition is in each statement, not only at the route's door: a write of a request that carries no run matches nothing once a run is recorded, so a request admitted before the latch cannot write after it. The move is what switches it on: the old pin's runs are disabled and drained first, the temporary caller's publication is the first to carry a run, the old file is deleted at the pin change, and every request from the proof on carries its run. Before a source moves it has the credential fence only. The push fence is kept by the data as well, so it holds on a release without the change: a hash A2 issues is stored with the prefix `a2:`, as a password hash carries its algorithm's name, and A2's lookup accepts either form, the bare digest for a source it has not issued. The release before A2 compares the bare digest alone (`src/store/sync.ts:407-411` at `65024ec`, the writer at `:329-331` and `:341-344`) and cannot authenticate a source A2 has issued. After a rollback below A2 a moved source's pushes are therefore refused, and nothing is written for it, whatever request arrives. A run that authenticated before a rotation cannot publish an older body or clearance, or archive pages, after it. A revoke that lands late must not clear a token issued after it, and a write that lands late must not follow a rotation. `README.md:40` is rewritten with this: a revoke names the generation and the re-issue carries it. It rides with A2, the release that applies migrations before S3: S3 adds no file, or the zero-pending condition its `migrate: false` gate requires would stop on it (§4 step 9, §10) | `test/http/push.test.ts` gains: a revoke of a stale generation changes nothing and records nothing; a `DELETE` without a generation is 400 and revokes nothing; a rotation carries the generation forward; a `POST` naming a stale generation issues nothing and records nothing; a push that authenticated before its source was rotated writes nothing and answers 404; a push of a run and attempt lower than those recorded writes nothing, a rerun fencing the earlier attempt; a request without a run is admitted until the source's first that carries one and refused after it, the list showing `attempted`; a request without a run, paused after admission, writes nothing once a run is recorded; a token A2 issued is not found by the bare-digest lookup of `65024ec`. The existing `revoke` helper (`test/http/push.test.ts:63-71`) sends the generation the list or the create answer gave: without it the assertions at `:227`, `:309` and `:312` would answer 400, and they keep their statuses under the new contract. `test/sync/migration.test.ts` gains the defaults on existing rows, and that the revoke and the rotation as they stand at `65024ec` are refused |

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
| `astro.config.mjs` | `sites/wiki/astro.config.mjs`, importing `@nevrlabs/strata`, components by package specifier, `home: 'docs'`, and A1's `persistState` from `STRATA_LOCAL_STATE` (admin §12.11, the A1 row) | S3 adds `sites/wiki/astro.config.mjs` to `scripts/guards.mjs:24`; at `65024ec` that list is `walk('src')`, `scripts/guards.mjs`, `astro.config.mjs` and `vitest.config.ts` — the root's sources and the two configs |
| `wrangler.jsonc` | `sites/wiki/wrangler.jsonc`: `name`, D1 name and id, R2 bucket, route and the cron of `wrangler.jsonc:2-22` copied byte for byte; `main` `./src/worker.ts`; `migrations_dir` per §2.6; `secrets.required` | the S3 release checks of §10 |
| new `sites/wiki/src/worker.ts` | `export { default } from '@nevrlabs/strata/worker/pull';` — the pull compatibility path (§10) | — |
| `src/content.config.ts`, `src/content/docs/.gitkeep`, `public/_headers` | `sites/wiki/src/…`, `sites/wiki/public/_headers` | — |
| new `sites/wiki/src/env.d.ts`, `sites/wiki/tsconfig.json` | the two references of §1; the tsconfig of §1 as it stands — it includes the wiki's own sources and its generated `.astro/types.d.ts` only (§2.8). The package's `.ts`, `.js` and `.astro` sources and the tests stay the root project's; including them here would have made one check stand in for the other | `astro check` in `sites/wiki` (below), and separately the root `pnpm check` |
| new `sites/wiki/package.json` | `"@nevrlabs/strata": "workspace:*"`, the three peers, `wrangler`, `@astrojs/check`, `typescript`; scripts `dev`, `build`, `check`, `types` | — |
| `.github/workflows/deploy.yml` | the wiki's caller: `uses: ./.github/workflows/site-deploy.yml`, `site: sites/wiki`, `strata-commit: ${{ github.sha }}`, `deploy` from the named facts, `migrate: false` (§2.6 rule 5), the three required names — their values from the repository's `production` environment (§4.1) — and the three `STRATA_GH_*` by name; with `permissions: { contents: read, pull-requests: read, actions: read, deployments: read }`, the four the called workflow states, since a called workflow can only narrow its caller's grant and a caller that grants fewer blocks its own deploy, and a pull-request-only `site-checks` job running the wiki's full CI path under that name (B). A local reference runs "from the same commit as the caller" (https://docs.github.com/en/actions/how-tos/reuse-automations/reuse-workflows), which is not a reason to deploy: the caller passes `deploy: true` explicitly and the called workflow still gates it (§4.1) | guard 5 (`scripts/guards.mjs:85-91`) reads `deploy.yml` and requires the three `STRATA_GH_*` mappings now; S3 extends it to verify both the caller mappings and the callee's named translation, and Q-P retires the expectation with the feature |
| new `.github/workflows/site-deploy.yml` | §4 | — |
| `.github/workflows/sync.yml` | gains an optional `environment` input (string, default empty); its job sets `environment: ${{ inputs.environment }}`. A caller that passes nothing must be unaffected — U11, proved by a disposable probe before S3 ships it (§12.1). Its publishing job also gains, as its first step and on every attempt, the head check of §2.1: the caller's `main` head must equal `github.sha`, or the job ends before its first write. A caller takes the pin only with a trigger on `main`'s head, and a source moves only after the pin has published once from that head and it was read back (§5) | the example site's sync token sits behind a `main`-restricted environment (§5 step 9): a repository secret is readable by any same-repository pull-request run |
| `.github/workflows/ci.yml` | below, and the rule 1 check (§2.6): a pull request whose diff against its merge base edits, renames or deletes a file under `migrations/` fails | — |
| `scripts/smoke.sh` | addresses its inputs from its own location: `ROOT=$(cd "$(dirname "$0")/.." && pwd)`, then `$ROOT/test/fixtures/seed.sql` and `$ROOT/scripts/csp-hashes.mjs` (`scripts/smoke.sh:15,213` are relative paths today); A1's `--persist-to` isolation stays; its Wrangler commands name the D1 database `strata-wiki` and the R2 bucket `strata-wiki-files` (`:15,19,194`), which are the names behind the Worker's `DB` and `FILES` bindings (`wrangler.jsonc`), so the move keeps both names in one place; every Wrangler command keeps A1's `--persist-to` | every existing assertion is kept; CI calls `bash ../../scripts/smoke.sh` from `sites/wiki`; and A1's two later checks, a port taken from `STRATA_SMOKE_PORT` and a who-answers probe before any check (`docs/design.md:311-322` at the pin), which A1 adds to the script before S3 (§10's order) and S3 carries; the script at `65024ec` has neither (`scripts/smoke.sh:8`, `:29-32`) |
| `scripts/guards.mjs` | `sources` (`:24`) adds every script file under `sites/<name>/` — the whole site, because a page can import a module from anywhere in it (`src/pages/x.astro` from `../../lib/db.ts`) — except `node_modules`, `dist`, `.astro`, `.wrangler`, `.worker-snapshot` and `public`, and `sites/*/astro.config.mjs`; the K1 scan's path predicate (`:73`, `path.startsWith('src/')`) becomes `/^(src\|sites\/[^/]+)\//`, with the exceptions of `:72` kept for `src/` only; the K12 scan's extension filter (`:39`, `ts\|mjs\|astro`) becomes every script extension of `eslint.config.mjs:16` plus `astro`; a new self-check runs both predicates over two fixtures read as site paths (`test/fixtures/site-k1.astro` as `sites/wiki/src/pages/k1.astro`, `test/fixtures/site-k12.js` as `sites/wiki/src/k12.js`, `test/fixtures/site-k1-outside.ts` as `sites/wiki/lib/db.ts` — a module outside `src` that reads `env.DB`) and fails unless all are reported; the K1 frontmatter scan gains a predicate that fails any import from `cloudflare:workers`, with `test/fixtures/site-k1-alias.astro` as its negative | the K1 fixture proof (`:47-69`) unchanged; the new self-check is the negative fixture for site code |
| `eslint.config.mjs` | `files` (`:52`) adds `sites/**/*.${EXT}` — the whole site tree, not `src/**` alone, because a page can import a module from anywhere in the site; ignores (`:25-34`) add `sites/*/public/**`, `sites/*/dist/**`, `sites/*/.astro/**`, `sites/*/.wrangler/**`, `sites/*/.worker-snapshot/**`, `sites/*/worker-configuration.d.ts`; its K1 block (`K1`, `D1_SYNTAX`, `ENV_IMPORT`, `:4-21`) moves to `eslint.k1.mjs` — a file S1 creates, which the root config imports and the package exports and packs as `./eslint/k1` — `@nevrlabs/strata/eslint/k1` to a site (§2.1, §2.4) | K1's lint rules then apply to all of a site's code, wherever a page imports it from (§5.1) |
| new `scripts/check-site.mjs`, `scripts/deploy-preflight.mjs` | `scripts/deploy-preflight.mjs` is packed (`files`, §2.4), because the deploy's preflight runs from the installed package (§4.1 step 7); `scripts/check-site.mjs` is not packed, because it runs from the Strata checkout that the `site-checks` job makes (§1, §5.1) | the S5 canary runs both end to end on a fresh install; neither runs in the root's `test` |
| `AGENTS.md` | layout block (`AGENTS.md:15-27`) updated; `src/pages/_strata/` (`:24`) was already wrong (routes live in `src/plugin/routes/`) | — |
| `README.md` | adds "Make a site" pointing at `NevrLabs/strata-site` | — |

**Which command runs where after S3.** Root: `pnpm test` — Vitest builds its Workers runtime inline
with miniflare, the `DB` and `FILES` bindings and migrations read from `./migrations`
(`vitest.config.ts:17-28`), so it needs no Wrangler config; it proves runtime state, not independent
TypeScript or peer resolution, which §2.8 assigns to the checks themselves —, `pnpm lint`,
`pnpm guards` and `pnpm check` — the last a package-only strict check that keeps working after the
wiki's install leaves the root (§2.4, §2.8). `sites/wiki`: `pnpm types` (`wrangler types`),
`pnpm check` (`astro sync && astro check` over the wiki's own sources and generated types, §2.8),
`pnpm build`, the local migrations with `--config wrangler.jsonc`, the smoke, a **required**
`wrangler deploy --dry-run` that must succeed, and, as a separate step that never fails the job, the
bundle-size report (today's step swallows a failed dry run, `ci.yml:57`). CI runs A1's `prepare`
before the build and its always-run `clean` after the smoke (admin §12.11, the A1 row), both with
`working-directory: sites/wiki`. The package's clean-install job of S1 keeps running on every pull
request.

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
      CLOUDFLARE_API_TOKEN: { required: false }   # absent on fork PRs; the value is an environment secret
      CLOUDFLARE_ACCOUNT_ID: { required: false }
      OPERATOR_TOKEN: { required: false }         # from the caller's production environment (§4.1 below)
      OIDC_CLIENT_SECRET: { required: false }     # the signed-in branch only
      SESSION_SECRET: { required: false }
      STRATA_GH_APP_ID: { required: false }       # the wiki's pull compatibility path only
      STRATA_GH_APP_PRIVATE_KEY: { required: false }
      STRATA_GH_INSTALLATION_ID: { required: false }
permissions: { contents: read, pull-requests: read, actions: read, deployments: read }   # the gate's two reads (step 2), step 9's run read and its deployment read; a called workflow can only narrow the caller's grant
jobs:
  site:
    runs-on: ubuntu-latest
    timeout-minutes: 20
    environment:
      # the caller repository's environments: the caller's own job cannot set one
      name: ${{ inputs.deploy && 'production' || 'pull-request' }}
    concurrency:
      group: strata-deploy-${{ github.repository }}-${{ inputs.deploy && 'main' || format('pr-{0}', github.event.pull_request.number || github.run_id) }}
      cancel-in-progress: false
      queue: max
```

No job-level `defaults` and no job-level `env`. The gate runs at the runner root, where
`sites/<name>` may not exist yet; every step that runs a site command names
`working-directory: ${{ inputs.site }}` itself. A job-level default would also have to exist before
the shell starts
(https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax#jobsjob_iddefaultsrunworking-directory).

The `environment` is the caller repository's, and only `production` is protected: restricted to
`main`, a required approval with self-review prevented (§5 step 7), no admin bypass. It holds the
deploy credentials and the Worker secrets as environment secrets. GitHub resolves an environment
secret only for a job that references the environment, and the caller's own job cannot set one, so
the caller maps the secret names into `workflow_call` and the callee's job supplies the environment
the values resolve from
(https://docs.github.com/en/actions/how-tos/reuse-automations/reuse-workflows, environment secrets
in a reusable workflow). `pull-request` holds none, and no repository or organisation secret of a
mapped name may exist: on the pull-request arm the called job's environment has none, so a
same-named repository or organisation secret is what the caller's `${{ secrets.NAME }}` resolves and
the job receives (same page: precedence belongs to the job that sets the environment). This is §11
Q-B's default; if the owner instead designates every workflow author a production operator, the
security claim changes with the storage, not only the storage. The environment does not bind its
secrets to this workflow: any job on `main` that names `production` and receives the approval can
read them, with none of the pin, freeze, migration or binding checks of this gate; a
credential-retirement hold therefore has to cover them all (§5), not this workflow's freeze alone.
Workflow identity is therefore the reviewers' to enforce, and this design says so rather than
implying a control GitHub does not offer: a change under `.github/workflows/` that adds or edits a
job naming `production` is a deploy change and is reviewed as one, and the repository's ruleset
requires the Code Owners' review for that path and for what else runs on the runner with the
Cloudflare token: `scripts/deploy-preflight.mjs` on the wiki's own deploy (§4.1 step 7),
`package.json` and `pnpm-lock.yaml`, which select the Wrangler the steps call — a script-only change
can alter credential handling or a binding check as surely as a new job can. An administrator's read
again, named beside the bypass-list read in step 2. The token's least privilege (U6) bounds what
such a change could do; it does not make that change this workflow. The code that is deployed
receives the Worker secrets at run time whatever the path rule says; it is trusted by the review
every change to `main` receives, as all deployed code is. Cloudflare bootstrap credentials stay
separate (§5 step 2).

**One job, and what that does not buy.** The build (steps 3–6) and the steps that hold the
production credentials (7–11) run on one runner. Step-local secret scope keeps a value out of a
build step's environment; it is not a build-to-deploy boundary, because a dependency that runs
code during `pnpm install` or `astro build` shares the filesystem and the later steps with it.
What narrows it here: a frozen lockfile, dependency builds only for packages pnpm's allowlist
admits and that need one (U1), and a preflight that re-reads the release's own config. What would
close it — a second job that deploys an uploaded artifact on a fresh runner — is not in v0.7; it
is Q-B's third decision (§11).

Steps, in order:

1. **Checkout at the root.** `actions/checkout@v4` with `persist-credentials: false` and
   `fetch-depth: 1`, at the repository root, checking out the exact `github.sha`. Nothing else runs
   before it: the gate needs the tree, and `git ls-files` needs a checkout. Step inputs and `env`
   carry contexts — `site` as `SITE`, `strata-commit` as `STRATA_COMMIT`, `github.sha`,
   `github.repository` — into the commands; no context is interpolated into shell source. Every step
   that calls GitHub sets `GH_TOKEN: ${{ github.token }}` explicitly, step 9's commit and contents
   reads included; the build, Worker and Cloudflare steps never carry it.

2. **Gate — no production secret in scope, no Cloudflare mutation.** At the runner root, with only
   `inputs`, `github`, `vars` and the run's own `GITHUB_TOKEN` (never a Cloudflare value):
   - `site` is `.` or `sites/<one literal directory name>`: no `..`, no leading `/`, no glob
     character; the selected directory and its `wrangler.jsonc` must resolve inside the
     checkout. `git ls-files --error-unmatch "${SITE%/}/wrangler.jsonc"` must succeed and
     `git ls-files --stage -- "${SITE%/}/wrangler.jsonc"` must show mode `100644` or `100755`: a
     tracked symlink is `120000`, and `test -f` follows a symlink, so it is not the test. The
     file's resolved path must be inside the checkout, so only a tracked regular file is a site
     config.
   - `strata-commit` matches `^[0-9a-f]{40}$`.
   - `strata-commit` is a merged commit of `NevrLabs/strata`: `gh api
     repos/NevrLabs/strata/compare/main...${STRATA_COMMIT} --jq .status` answers `behind` or
     `identical`; `ahead` or `diverged` is a pin from an unmerged branch and fails here, whatever it
     agrees with, because only a merged commit's migration files are in the immutable history of
     §2.6 rule 1. Merged is not enough on its own: a merge commit or a rebase merge keeps a branch's
     intermediate commits in that history, and a later commit of the same branch may have changed a
     file an earlier one added. So every migration file at the pin must also be `main`'s file of
     that name: the entries of `contents/migrations?ref=${STRATA_COMMIT}` and of
     `contents/migrations?ref=main` carry each file's blob `sha`, and every name at the pin must
     appear at `main` with the same `sha`. A pin to such an intermediate commit is refused here, so
     a site never records SQL that the merged release does not carry. Another repository's caller
     checks it on both arms; the wiki checks it under `deploy: true` only, because on a pull request
     its `github.sha` is the unmerged merge commit.
   - Under `deploy: true` (the rule read is quoted under that condition, not by bullet proximity):
     the event is `push` or `workflow_dispatch`; `github.ref` is `refs/heads/main`;
     `vars.STRATA_DEPLOY_FREEZE` is empty. `github.ref_protected` is not accepted on its own.
   - Under `deploy: true`, **branch policy, read from GitHub**: `gh api
     "repos/${GITHUB_REPOSITORY}/rules/branches/main"` must return active `main` rules with a
     `required_status_checks` rule whose `parameters.required_status_checks[].context` contains
     `site / site` and `site-checks`, and a `pull_request` rule whose
     `parameters.required_approving_review_count` is at least 1. The endpoint lists active rules,
     not bypass lists (https://docs.github.com/en/rest/repos/rules, "Get rules for a branch"); it
     needs Metadata (read), which the run token has. `contents: read` is for checkout and the
     commit/tree reads; `pull-requests: read` is for the association and review lookup; `actions:
     read` is for step 9's reads of runs, the handoff's `gh api` too; `deployments: read` is for its
     read of `production`'s deployments, which the REST reference puts under the Deployments
     permission (https://docs.github.com/en/rest/deployments/deployments, "List deployments"); both
     deploy callers state all four scopes (§1), because a called workflow can only narrow what its
     caller granted, and a caller that grants fewer blocks its own deploy.
   - The two contexts must be the ones the GitHub Actions integration actually records, not merely
     names in a rule. The example caller produces `site / site` and `site-checks`; in the wiki
     caller a pull-request-only job explicitly named `site-checks` runs the full wiki CI path
     of §3 (or that path takes this name), so one repository registers one producer of each
     context. Before requiring either, the operator records its actual PR check name, source
     and a successful run on a test merge commit in each repository; deploy is not armed if
     either is missing. A bare name is not proof of a check's source.
   - The caller repository's own Actions permissions and allowed-workflow policy are what permit the
     call: prove that the public reusable workflow runs from it.
     `repos/{owner}/{repo}/actions/permissions/access` is producer exposure for internal and
     private repositories, not caller permission, and it answered 422 for this public one.
   - Under `deploy: true`, **PR identity.**
     `gh api "repos/${GITHUB_REPOSITORY}/commits/${GITHUB_SHA}/pulls"` must return exactly one
     pull request, merged into this repository's `main`, whose recorded merge commit equals
     `github.sha`, and GraphQL must show that pull request with `reviewDecision: APPROVED`.
     The approval must also cover the revision that merged: among that pull request's reviews
     (`gh api --paginate "repos/${GITHUB_REPOSITORY}/pulls/<number>/reviews"`), at least one
     `APPROVED` review has a `commit_id` equal to the pull request's `head.sha`, the last revision
     before it merged. `reviewDecision` alone is the pull request's aggregate state: where the ruleset
     keeps stale approvals, a push made after an approval leaves it `APPROVED` for a revision nobody
     reviewed, and the production environment's approval does not establish review of the change
     either.
     Errors, null, a wrong base or an ambiguous association fail closed. Use a merge method for
     which a disposable reviewed PR proves that identity and the approvable post-merge state.
     A pull request does not make this check: its `github.sha` is its own merge commit, tied to a
     pull request that is open and merged into nothing, so the check could not pass there. That
     arm's proof is the build and the dry run that follow; the identity is read when the merge
     commit is deployed.
   - `reviewDecision` alone is not a bypass detector. An administrator with write access to **each
     applicable ruleset** verifies a present empty bypass list in its UI or with the
     ruleset-detail endpoint, inspecting parent rulesets as applicable; no run token can read
     it (https://docs.github.com/en/rest/repos/rules, "Get a repository ruleset"), and a
     missing field is never read as an empty list. Q-B holds rollout until this and the real
     required checks are verified; GitHub's enforced policy, not this lookup, is what prevents
     a bypass of `site-checks`.
   - **Main's head, read without a credential.** The repository is public, so
     `git ls-remote "https://github.com/${GITHUB_REPOSITORY}.git" refs/heads/main` works as an
     anonymous read; the result must equal `github.sha`. The comparison is made only when `deploy`
     is `true`: on a pull request `github.sha` is the merge commit of that pull request, and a dry
     run does not need to be the head of anything
(https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows,
     `pull_request`). A private repository would need a read-only token, which Q-B decides.
   - Any failure ends the job with nothing installed, no production secret read and no Cloudflare
     mutation. `github.repository` is the site's repository: for the wiki that is this
     repository, for `strata-site` it is that one.

3. **Toolchain.** `pnpm/action-setup` with no `version` and
   `package_json_file: ${{ inputs.site }}/package.json` (it reads that manifest's
   `packageManager`), `actions/setup-node` with `node-version: 22.23.5`, then
   `pnpm install --frozen-lockfile` with
   `working-directory: ${{ inputs.site }}`.

4. **Pin check and the importer.** If `job.workflow_repository` is not `github.repository` (another
   repository's caller): `job.workflow_sha` must equal `strata-commit`, and the frozen lockfile's
   resolution of `@nevrlabs/strata` must name that same full commit — in its hosted tarball URL
   or in `resolution.commit` (U9) — or the job fails, also when the entry or the field is
   missing. If it is the caller's own repository (the wiki): `job.workflow_sha` and
   `strata-commit` must both equal `github.sha`, and the importer's specifier must be
   `workspace:*`; that specifier is not a resolved version, so the proof is the commit identity
   of the run itself. Read the actual site importer in the frozen lockfile, not a string
   somewhere in YAML: a Git install needs the expected repository and the full commit, and the
   workspace install needs the resolved `link:` to this checkout root as well as `workspace:*`.
   Then set `STRATA_SHA` from the verified full commit on both arms.

5. **Types, check, build.** `pnpm exec wrangler types`,
   `pnpm exec astro sync && pnpm exec astro check`, `pnpm exec astro build` — all with the site's
   working directory. The build writes the adapter's redirect file, `.wrangler/deploy/config.json`,
   which step 7 reads.

6. **Dry run, required.** `set -o pipefail` first, then
   `pnpm exec wrangler deploy --dry-run --outdir .worker-snapshot 2>&1 | tee deploy.log`; a failure
   fails the job, and `pipefail` makes Wrangler's exit status the step's rather than `tee`'s. The
   bundle-size report reads `deploy.log` in its own step, `if: always()`, and never changes the
   result. **A pull request stops here** (`deploy` false): after this run it executes step 7 once
   with `--plan` and no Cloudflare value in scope, so the preflight is not first run by a deploy;
   nothing on Cloudflare changes and no production secret is needed, which matters because "secrets
   are not passed to the runner when a workflow is triggered from a forked repository"
(https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows);
   the same page notes configurable private-fork behaviour, which is why no production secret is in
   scope before this point and why the deploy arm exists only behind step 2's gate.

7. **Preflight and config parity, before any remote work.** Only on the deploy arm, and on the
   pull-request arm in `--plan` mode. This step's `env` holds exactly the six Worker/App names
   and the two Cloudflare names; nothing else. It runs the packaged preflight from the selected
   site, including its workspace link, resolving Wrangler from that site's pinned installation:
   `node node_modules/@nevrlabs/strata/scripts/deploy-preflight.mjs`, a file shipped in the
   package's `files` (§2.4) and never copied into a site. For the wiki, whose package is the
   checkout's root, the same file is `scripts/deploy-preflight.mjs`. It:
   - reads `.wrangler/deploy/config.json` for the config path the adapter emitted and resolves the
     emitted `configPath` relative to the redirect file's directory
     (`workers-utils/src/config/config-helpers.ts:102-115`); a missing, invalid,
     redirected-to-user/raw or out-of-build path is refused.
   - calls the pinned Wrangler reader on both files —
     `unstable_readConfig({ config: 'wrangler.jsonc' })` and
     `unstable_readConfig({ config: emittedPath })`, exported as `readConfig as unstable_readConfig`
     at `packages/wrangler/src/api/integrations/platform/index.ts:64`, with the validated signature
     at `packages/wrangler/src/config/index.ts:156-165`. A raw text read or a fallback config is
     forbidden.
   - compares Worker `name`, every `d1_databases` entry's `binding`, `database_name` and
     `database_id`, every `r2_buckets` entry's `binding`, `bucket_name` and `jurisdiction` — absent
     is the default (`workers-utils/src/config/environment.ts:1293-1294`), and one account may hold
     two buckets of one name, one per jurisdiction — the resolved deploy account for each file (the
     file's `account_id` when it sets one, otherwise the supplied account, in that order at
     `user/user.ts:325-355`), the exact `secrets.required` set in both, and `migrations_table`: in
     both files it must be `d1_migrations`, the one table step 9 reads by name. Wrangler lists and
     applies against the table the config names (`wrangler/src/d1/migrations/helpers.ts:109-110`)
     and creates it when it is missing (`:146-153`), so a config that named another table would
     create that one on an existing database before the pending-file check refused the release. A
     difference fails the job with both values named.
   - requires the independently derived effective `signIn` mode of the built configuration to match
     that set: `[OPERATOR_TOKEN]`, or exactly `[OIDC_CLIENT_SECRET, SESSION_SECRET,
     OPERATOR_TOKEN]`. `signIn` is never inferred from which secrets happen to be present, and a
     one-name half of the sign-in pair fails either way. Before production it requires the operator
     value and every applicable sign-in value, and validates the session secret's minimum length
     (`src/auth/config.ts:30,37`); a public-only site takes neither sign-in value.
   - verifies pull/push mode and the all-or-none App rule separately, on what the candidate takes: a
     site whose Worker entry re-exports `./worker/pull` takes all three App names, a push-only site
     none, and the file never holds any other count. A value the environment retains for a name the
     candidate does not take is not counted.
   - names exactly the applicable Worker secrets for the file, omitting absent keys and never
     emitting an empty or undefined value. `--plan` verifies every predicate that needs no
     value, including that the emitted asset and entry files exist, and prints only the names
     it checked; on the deploy arm, without the flag, the same run adds the value and account
     predicates and fails before any Cloudflare write.
   - Steps 9–11 use this same account, name and config.

8. **Secrets file.** Under `umask 077`, Node writes `$RUNNER_TEMP/secrets.json` with
   `JSON.stringify` from the step's `env` (no shell interpolation of a value), with exact target
   names: `OPERATOR_TOKEN`, and, when the sign-in pair is set, `OIDC_CLIENT_SECRET` and
   `SESSION_SECRET`; and, when the App trio is set, `STRATA_GH_APP_ID` → `GITHUB_APP_ID`,
   `STRATA_GH_APP_PRIVATE_KEY` → `GITHUB_APP_PRIVATE_KEY`, `STRATA_GH_INSTALLATION_ID` →
   `GITHUB_INSTALLATION_ID` (the mapping of `deploy.yml:83-85`). Names not applicable are omitted
   from the file, never written empty. Applicable is what step 7 named for this candidate: the names
   its `secrets.required` lists, and the App trio of a pull site. A value the environment holds for
   a name the candidate does not take — the sign-in pair on a site's first public-only release, for
   instance — is neither read nor written, and stays where the serving version uses it. Which names
   the environment holds is not which names the candidate takes. GitHub refuses repository secret
   names that start with `GITHUB_` (https://docs.github.com/en/actions/reference/security/secrets,
   naming); `scripts/guards.mjs:82-84` explains our own mapping and `:85-91` checks it, which is not
   the authority for the rule.

9. **Head re-read, then the database.** Still on the deploy arm, with the two Cloudflare names in
   scope and `GH_TOKEN` set only on the reads that call GitHub. Re-read `refs/heads/main` as in step
   2 and require `github.sha` again: another push may have landed since the gate. A re-run cannot
   evict the release waiting for that head: GitHub replaces a group's pending run whenever another
   run is queued in it, a re-run included, so the group takes `queue: max` and the waiting release
   stays queued; runs then start first-in-first-out by the time each began waiting, an order GitHub
   does not guarantee, and this check refuses the stale one. Then, before anything is applied:
   - **The running release is read.**
     `pnpm exec wrangler deployments status --json --name <worker> --config <config>` gives the
     serving deployment and the version at 100 percent, and
     `pnpm exec wrangler versions view <version-id> --name <worker> --config <config> --json` gives
     that version's tag, `strata-<site 12 hex>-<strata 12 hex>`: its last 12 hex are the Strata
     commit it was built from and its first 12 hex the site commit (the tag of step 10). The read
     must be in the same account and config step 7 resolved. A version deployed before
     this design has no such tag: the operator identifies the actual serving version ID and matches
     it to that deployment's evidence and full source commit; the latest CI summary alone is not
     identity. A first deploy has no serving version, and `deployments status` answers "The Worker
     <name> has no deployments." only after a successful deployments query returns an empty array
     (`versions/deployments/status.ts:55-69`,
     `deploy-helpers/src/deploy/helpers/versions-api.ts:58-83`). A truly nonexistent Worker's API
     response is not proven by that branch, so the empty baseline is accepted only from that
     documented outcome on a disposable first install; any other status or authentication error
     stops the release before any migration is applied, and stays fail-closed until the S5 canary
     verifies a documented, scoped no-Worker result on a fresh install. **A production first
     deploy is authorized in the release itself:** its pull request adds `deploy/first-install`,
     read from this release's commit like the two files below and naming the Worker, the account,
     the D1 id, the attachment bucket and its jurisdiction step 7 resolves, which must equal them;
     without that file no release is a first deploy. With it the baseline is accepted from the
     `deployments status` read only, and only as the documented no-deployments message after a
     successful query or the not-found result the canary recorded verbatim, code and text. An
     authentication or permission error, a timeout or any other status stops the release and is
     never read as an empty baseline; provisioned D1 and R2 then wait, as they are, for the cause to
     be fixed. The operator may create the Worker beforehand with a version and no deployment —
     `pnpm exec wrangler versions upload` with the site's `--config`, unexecuted at the time of
     writing — so that the first read is the documented message. Which run may resume an authorized
     first install that stopped after applying some or all of its files is decided by one record the
     gate can read, `main`'s own history. After `git fetch --unshallow origin main` — step 1's clone
     is one commit deep, and a private repository authenticates the fetch with the run token — `git
     log --first-parent --diff-filter=AM --format=%H origin/main -- <the site's path to it>` lists,
     oldest last, every commit that added or modified `deploy/first-install` on the `main` it landed
     on; the oldest added it, and that commit is the release that owns the install. That record is
     kept for as long as the repository is, where a workflow's run records are deleted after their
     retention, and no merge method distorts it: the first-parent line is what landed on `main`.
     Such a run is a retry of that release only when `github.sha` is that commit — a re-run, or a
     second dispatch of it: `deploy/first-install` present and no serving version, the live ledger
     must be an ordered prefix of the package's `migrations/` at `strata-commit` and hold nothing
     else — the empty baseline then admits exactly that ledger, not only an empty one — and the
     release applies what is left. A ledger holding any other name is not this install's database
     and stops it. Any other commit is a successor, and a successor writes only when its own commit
     is the newest entry of that listing, the one that last modified the file, and the file carries
     a reviewed handoff: that modification was reviewed as a first install. A commit that merely
     carries the file into `main` — below a handoff it did not add, or beside a pin it alone changes
     — was reviewed as no first install and stops, whether the ledger is empty or not; it may write
     nothing to the database, not even the first file of an empty one. A revert that removed the
     file and a later pull request that added it again change nothing: both are younger than the
     owner's commit, which stays the oldest entry. If `main` moved before that release served — the
     freshness check below stops it, and a stopped release can no longer retry — that handoff is the
     only way on, written where the authorization is: its `deploy/first-install` — four `Key: value`
     lines, `Worker: <name>`, `Account: <account id>`, `D1: <database id>` and `Bucket: <the
     attachment bucket's name> @ <its jurisdiction>`, `default` when the config sets none, to which
     a handoff adds two — also holds `Resumes: <full SHA of the interrupted release> at <its Strata
     commit>` — one SHA twice on the wiki — and `Ledger: <the applied names, comma-separated, in
     Wrangler's order>`, the observed ledger, with nothing after the colon when it is empty. The run
     requires that list to equal the live ledger's names in order, and no run of the named release's
     commit to be in a nonterminal state (`gh api --paginate
     "repos/${GITHUB_REPOSITORY}/actions/runs?head_sha=<SHA>&status=<status>&per_page=100"` answers
     `total_count: 0` with an empty `workflow_runs` on every page, for each of `requested`,
     `queued`, `in_progress`, `waiting` and `pending`; a page that cannot be read, or that lacks
     either field, ends the run), so that nothing applies after the snapshot was taken. The named
     release's own file, read at its SHA (`gh api "repos/${GITHUB_REPOSITORY}/contents/<the site's
     path to it>?ref=<SHA>"`), and this release's, must each declare the same `Worker:`, `Account:`,
     `D1:` and `Bucket:` as the file of the release that owns the install, the oldest entry of the
     listing: authority over the target comes from that one authorization and from nothing since. A
     handoff that changes any of the four is refused, and a later handoff that carries or repeats
     the change is refused with it, so a handoff cannot move the install to another Worker, account,
     database or bucket. Its Strata commit is not the successor's to choose: on the wiki it is the
     named SHA itself, and on an installed site it is the commit the named release's own lockfile
     records for `@nevrlabs/strata` — the selected site's own directory:
     `sites/<name>/pnpm-lock.yaml`, or the repository root's when the site is installed there, read
     as `contents/<site>/pnpm-lock.yaml?ref=<SHA>` (`pnpm-lock.yaml` for a root install) — which the
     `Resumes:` line must repeat. The named release must be the last one that could have left the
     ledger the database holds: the newest entry of that listing older than this release that passes
     three tests, and an entry that fails any of them is passed over, whatever it was refused for.
     Its file declares the owner's four values; a handoff that changed the target never acquired
     authority. For a handoff, its own `Ledger:` line is an ordered prefix of the live ledger: one
     refused because that line did not match could not have left what the database holds, and naming
     it would force the next release to carry a pin that never wrote. And its own migration list
     holds the live ledger as an ordered prefix. An entry that passes is indistinguishable from one
     that was adopted and stopped before applying anything, so it is named. Any other name stops the
     gate, so that a new handoff cannot pass over the one that last touched the ledger. Every
     release that may write to the database is in that listing by that rule: a successor writes only
     as the commit that last modified the file, so no writer is missing when the next handoff looks
     for its predecessor. That list is read at the named Strata commit, as every list is, and the
     live ledger must be an ordered prefix of the package's `migrations/` at that commit and at this
     release's: a ledger the named release's own list cannot contain was not left by it. The named
     Strata commit must be contained in this release's (`gh api
     repos/NevrLabs/strata/compare/<named>...<this release's>` answering `ahead` or `identical`), so
     that by rule 1 the interrupted release's files are an ordered prefix of the target's; then the
     empty baseline admits the live ledger as above and the release applies what is left. A handoff
     is adopted once, on that exact ledger; one that itself stopped after applying files is not
     retried, because nothing can tell its progress from another release's — it is named by a new
     handoff, with the ledger it left, and the gate checks that it is named. The file is deleted in
     the first release after a receipt shows a serving version: a release that carries it afterwards
     finds a Worker with deployments and is an ordinary one. On the empty baseline `added` is every
     file in the package's `migrations/` at this release's commit, and the upgrade-edge check does
     not apply.
   - **Two comparisons, named.** *Live ledger ahead of the serving release* is an interrupted
     upgrade. *Live ledger containing a file outside the target* is a revert or a deployment on
     an older pin. They are checked differently, and neither is a set comparison.
   - **What this release adds is computed, not declared.** `added` is the set of files present in
     the package's `migrations/` at this release's Strata commit and absent at the running
     release's, or every file at this release's commit when there is no running release. Both lists
     come from `gh api repos/{owner}/{repo}/contents/migrations?ref=<sha>`, the prefix resolved to a
     full sha by `repos/{owner}/{repo}/commits/<prefix>`: for the wiki the repository is this one,
     for an installed site it is `NevrLabs/strata`. §2.6 rule 1 makes the history immutable, so a
     changed file is a new name — and that is read back here, not assumed: every name present at
     both commits must answer the same blob `sha` in both listings, and one that differs stops the
     release, because the ledger holds the name and the new code would expect the other body. A name
     the target does not carry is not compared here: a reviewed revert to an older pin is left to
     the ledger check and the upgrade edge below.
   - **The database and the attachment bucket are the serving version's.** `pnpm exec wrangler
     versions view <the serving version id read above> --name <worker> --config <config> --json`
     prints the serving version (`wrangler@4.172.1 wrangler/src/versions/view.ts:67-70`), whose
     `resources.bindings` (`:99`) hold each resource binding — the `d1` binding's `id`, and the `r2`
     binding's `bucket_name` and `jurisdiction`
     (`deploy-helpers/src/deploy/helpers/create-worker-upload-form.ts:315-321`; absent is the
     default); those are the API's field names, which the canary reads back once before S5 relies on
     them. Wrangler itself takes an R2 binding for the same one only when name and jurisdiction
     match (`deploy-helpers/src/deploy/helpers/provision-bindings.ts:230-243`), and so does this
     gate. Each must equal what step 7 resolved from the config, or the release stops before any
     ledger is read. That comparison belongs to a release that has a serving version. A first
     install has none, so the `versions view` read is not made: its source is the file that
     authorized it, and there the `d1` binding's `id` must equal the `D1:` line of
     `deploy/first-install` and the `FILES` binding's `bucket_name` and `jurisdiction` its `Bucket:`
     line, or the release stops before any ledger is read. The same two values, from the one place
     reviewed with the owner. A config that pointed at another database, or at another bucket the
     token can reach, would otherwise pass every check above against that resource: attachments are
     authorised by rows in D1 and served by key from `FILES`, so a new bucket would make authorised
     downloads vanish or serve bytes no row covers. Either change would leave the serving version
     unavailable as a rollback target as well. Changing a site's database, bucket or the bucket's
     jurisdiction is therefore a separate, reviewed transfer of the paired data, outside this
     workflow, never a release.
  - **The ledger is read and preserved.**
`pnpm exec wrangler d1 execute DB --remote --config <config> --command "SELECT name FROM d1_migrations ORDER BY id" --json`
     against the account and database ID step 7 validated gives `applied`, the complete ordered
     ledger. On an existing database the absence of that ledger is a stop, not an opportunity to
     initialize it. Only for an expressly authorized new database may `d1 migrations list`
     initialize it (`wrangler/src/d1/migrations/list.ts:91-99`), only after the empty baseline above
     proves the database is the newly provisioned target, and only under `migrate: true`. On the
     empty baseline a release without that permission stops before `list` is called: `list` would
     create the ledger table, a write to D1 the release may not make, and every file the package
     carries would be pending in any case. Migration authority is therefore read before any command
     that can create the ledger, not at the `apply` step alone. `list` is parsed as ordered names,
     never by exit status: it exits normally with pending files and prints them (`:117-122`).
     `to-apply` is `added` minus `applied`, and the names `list` reports pending must equal
     `to-apply` exactly, **in Wrangler's order**.
   - **The ordered-prefix rule.** On the normal migration path the live ledger must be an ordered
     prefix of the tested target history; an out-of-order history fails, whatever its set of
     names. A pending file outside `added` was left by another release or by a failed run of a
     release this one does not carry, and fails here.
   - **When the ledger differs.** Whenever the live ledger differs from the serving release's
     expected ledger, or contains names outside the target, the release needs
     `deploy/ledger.expected` to equal the exact ordered live state, and reviewed evidence for
     the actual serving release, the target site configuration and that ledger. A revert leaves
     D1 unchanged and needs that evidence even when it is an operator rollback and the data or
     schema changed. A release that changes which paths run — sign-in turned on or off — on a
     ledger that differs records its own evidence, because the release that applied those files
     was proved for its configuration, not for this one.
   - **A retry is not such a release.** When the live ledger holds every file of the serving
     release's list and, after them in Wrangler's order, only files this release adds — part of
     `added` or all of it — the difference is what an interrupted run of this release leaves: its
     files, some or all, applied before activation. The ledger records names, not bytes; the
     gate's merged-pin check (step 2) and §2.6 rule 1 are what make a name this release's SQL — a
     file a merged predecessor introduced is never edited after that merge — so a file this
     release carries is a retry too, and a pin from an unmerged branch never reaches this step.
     Each such state is a prefix this release's pull request tested, the new release reading what
     the old one wrote at it (§2.6 rule 2), so the release needs neither `deploy/ledger.expected`
     nor new evidence: it keeps the upgrade edge and the evidence it was reviewed with, computes
     `to-apply` as above, and applies only what is left. The run that left the ledger may have been
     another release's, and the exemption does not rest on that release's review: a name binds
     bytes, so the database stands at a prefix this release's own rehearsal covered with this
     release's own configuration while the serving release ran against it. The evidence kept is
     that one, and it must be attributable to this release's reviewed change, as the upgrade edge
     below requires; a release that changed its effective configuration after that rehearsal is
     not covered and fails there. A ledger that lacks a file of the
     serving release, or holds a name this release does not carry, is not a retry and stops as
     above.
   - **The upgrade edge.** Two files carry the upgrade evidence, and `deploy/first-install` the
     first-install target; all are read from this release's commit, because all are in its pull
     request's diff; nothing repository-wide is consulted. `deploy/upgrade-from` holds the
     space-separated tags of the releases this one may start from, in the form step 10 writes them,
     `strata-<site 12 hex>-<strata 12 hex>`; the running release's tag, read above, must be in it.
     An entry binds both halves of the serving release: its Strata half carries the supported edges
     of §2.6 rule 3, and its site half is the site commit the rehearsal ran against, because a
     site-only release on the same pin can change the live configuration or what the Worker writes
     without changing the pin or the ledger. A serving release whose tag is not listed is a
     predecessor this release was not rehearsed against: it holds and is reviewed again. A serving
     version from before this design has no tag; the operator's identification of its two commits,
     made above, is written in that form and cited in the evidence. The file is required when the
     Strata pin differs and the release adds a migration file, and for a different-pin revert whose
     target already carries files the ledger holds. A same-pin release needs no synthetic upgrade
     edge, and a same-pin caught-up release needs neither file. Evidence must be attributable to
     this release's reviewed change: inherited files alone are not approval when the evidence tuple
     or the active paths changed. Changes to migration history, to the effective directory or
     pattern, or to order that invalidate the tested prefix fail.
   - **Only then `apply`, and only what the database lacks.** With `migrate: true` and `to-apply`
     non-empty: `pnpm exec wrangler d1 migrations apply DB --remote --config <config>`, which
     applies the pending files in their order; then `list` again, which must report no pending
     file. With `migrate: false`, `to-apply` must be empty and nothing is applied: a release
     that carries a file the database lacks fails here. A retry of a release whose files were
     applied before its deploy failed is the retry case above: it finds `to-apply` empty,
     applies nothing and deploys; a revert to an older pin does the same; neither reapplies a
     file nor skips one it carries and the database lacks. `migrate` is a permission the caller
     grants a release, never a statement of what it contains.
   - **The compatibility evidence is review evidence.** The sequence of §2.6 rule 2 — old reads and
     writes at each remaining prefix, new reads of what the old release wrote there and new
     writes, old reads and writes again where a version rollback is promised — is proved on one
     migrated fixture database in the release's pull request; no command in this step proves it.
     If it is incompatible or the evidence is missing, the release holds, forward-fixes, or uses a
     separately authorized and rehearsed maintenance window with a restore; it never switches code
     blindly.
   - **Freshness at each first write.** After the intervening reads, recheck current `main` against
     `github.sha` before each first write boundary: before any authorized ledger
     initialization, before `apply` if it is used, and before the upload when no migration runs
     or after migration finishes. A mismatch stops further writes; D1 changes already applied
     remain. This is a freshness check, not an atomic lock on GitHub merges.
   - **A `main` recheck does not see a change of the Worker.** Another writer with the account's
     credentials, an operator's own `wrangler deploy` or an approved job outside the release group,
     can activate a different version against the same database and bucket after step 9's read, and
     `apply` would then run against a Worker this release was never rehearsed with. So the
     boundaries above each re-read the serving version id as step 9 did, and it must be the id step
     9 recorded; a different one, or a Worker with no serving version where step 9 read one, ends
     the release before that write: nothing is applied at the first boundary, and at the last, after
     `apply`, the D1 changes already made remain, as the freshness check above says. A read cannot
     see what starts after it, so from step 9's read to step 11's receipt the release is under the
     all-writer hold of §5: the run reads, with its own token and completely, `production`'s
     deployments and the repository's nonterminal runs, judges each as §5 judges it, by the workflow
     files at its own SHAs, and goes on only while every nonterminal deployment of `production`
     carries the `sha` of this run or of a run so judged, and no job that can resolve to
     `production` is in flight or waiting outside this run's own concurrency group,
     `strata-deploy-<repository>-main`, where it cannot start until this run ends. The judgement is
     by job, not by run, and this run's own jobs are read the same way: a run is left alone only
     when it cannot write or every job of it that can resolve to `production` sits in that group,
     and a second such job of this run, or of a queued one, outside the group is a writer like any
     other. A run that cannot write, a pull-request check or a dry run, is left alone; a writer in
     another group is waited for, and one waiting for approval is refused. An unreadable page, or a
     run whose files cannot be read, ends the release before the write. The writers no list shows
     are held by an acknowledged hold with a start and an end. Its start is the approval that lets
     this job run: it precedes every step of the release, these reads included, and the required
     reviewers approve no other deployment of `production` from it while this release's own shows
     `in_progress` on the environment's page. Its end is the terminal state of that deployment, step
     11's receipt or a failure. Whoever holds an account token deploys nothing in the same window.
   - **With `migrate: false` there is a second condition.** Zero pending files, and for S3
     additionally A2's deployed receipt for this same database and its exact frozen ordered
     ledger, before the upload; S3 must not initialize or apply on it (§10).

10. **Deploy.**
`pnpm exec wrangler deploy --secrets-file "$RUNNER_TEMP/secrets.json" --tag "strata-${GITHUB_SHA:0:12}-${STRATA_SHA:0:12}" --message "site ${GITHUB_SHA} strata ${STRATA_SHA}"`,
    output teed to `deploy.log` under `pipefail`. The tag is letters, digits and hyphens, 32
    characters. `--secrets-file` uploads the secrets with the version; "Existing secrets not
    included in the file are preserved", so leaving a name out never removes it
    (https://developers.cloudflare.com/workers/wrangler/commands/workers/, `deploy`): a removal is
    its own operator step (§10). Wrangler adds the file's values as `secret_text` bindings before it
    checks `secrets.required` (`deploy-helpers/src/deploy/deploy.ts:399-422`), so the first deploy
    of a new Worker can carry them (U10). Which upload runs depends on the Worker, not on whether it
    is the first: an eligible existing Worker takes the versioned path
    (`deploy.ts:506-515,615-655`); a new Worker and an ineligible update take the PUT path
    (`:683-715`). Both order secrets and code before activation and triggers, so the ordering claim
    does not depend on which one runs.

11. **Receipt, before anything calls the release finished.** Read `Current Version ID` from
    `deploy.log` (`deploy.ts:1018`). Record the exact version, deployment, tag, Worker name,
    effective account, D1 ID, the site and package full SHAs, and a retrievable clean config
    reference — the commit plus path, or a non-secret retained config artifact — and verify it
    before release. Query both `deployments status --json --name <worker> --config <config>`
    (`wrangler/src/versions/deployments/status.ts:67-69`; the normal output deliberately omits the
    deployment id, `:104-110`) and
    `versions view <version-id> --name <worker> --config <config> --json`
    (`wrangler/src/versions/view.ts:50-69`, tag at `:78-79`) in that same target. Require one
    version at 100 percent and a readback tag equal to the intended tag; a missing or unexpected
    value is a failed receipt, not proof that the old version serves. Write to the run summary, then
    read it back once into the step's log. `deploy.ts:1018` is a log line; a green deploy step alone
    proves that Wrangler returned, not what serves. A rollback is reported in a separate operator
    record linked to this receipt: the finished run summary is not an appendable operator ledger.

12. `if: always()`: delete `$RUNNER_TEMP/secrets.json`.

**What carries a secret, step by step.** Steps 1–6 carry none: the gate uses the run's own
`GITHUB_TOKEN` for the rules and identity reads and an anonymous `git ls-remote` for the head, and
the pull-request arm's `--plan` run holds no Cloudflare value. Step 7 carries the six Worker/App
names and the two Cloudflare names, because it checks exactly those. Step 8 carries the six
Worker/App names and neither Cloudflare name — it never calls the API. Step 9 carries the two
Cloudflare names and no Worker secret. Step 10 carries the two Cloudflare names and reads the
secrets file from disk; the Worker secrets travel in the uploaded version, not in the step's
environment. Step 11 carries the two Cloudflare names. Step 12 carries nothing.

Step 10 replaces today's `wrangler secret put` calls (`deploy.yml:53-55,83-85`). Each of those
"creates a new version of the Worker and deploys it immediately"
(https://developers.cloudflare.com/workers/configuration/secrets/), so today a secret change goes
live on the *old* code before the new code is deployed; the three required puts deploy new versions
of the previous code before the upload, and the optional App puts deploy new versions after the code
upload (`deploy.yml:53-55,83-85`). With the secrets file, code and secrets land as one version.

### 4.2 Pull request versus push to main

| Event | Runs | Cloudflare state |
|---|---|---|
| `pull_request` | steps 1–6: gate, install, pin check, build, required dry run; then step 7 once in `--plan` mode | no Cloudflare mutation |
| `push` to protected `main` at its head | steps 1–12, in the group `strata-deploy-<repo>-main` | new version at 100% |
| `workflow_dispatch` on `main` | steps 1–12; it takes the tip of the ref it selects, and step 2 admits it only when that ref is `main` and the freeze variable is unset | new version at 100% |
| a re-run of an older run | on the deploy arm, fails at step 2 unless the run's original `GITHUB_SHA` — a re-run keeps "the same `GITHUB_SHA`" (https://docs.github.com/en/actions/how-tos/manage-workflow-runs/re-run-workflows-and-jobs) — is still the head of `main`; a re-run is never a recovery. A pull-request re-run retains and tests its original merge ref/SHA, without the main comparison | unchanged |

Each pull request has its own group, so a third queued dry run never displaces the second of another
pull request; deploys share one group and none is cancelled in progress. A deploy that starts after
the freeze is set is refused at step 2; one already running keeps the group until it ends.

Preview deployments (Cloudflare Worker Previews,
https://developers.cloudflare.com/workers/previews/) are **later**: a preview "do[es] not inherit
production settings", so each needs its own D1 and R2 bindings and its own secrets
(https://developers.cloudflare.com/workers/previews/configuration/), and a preview against the
production D1 would let unreviewed code read classified pages.

### 4.3 What a failure leaves serving

- Steps 1–8 make no Cloudflare mutation. A failed gate, build, check, dry run or preflight leaves
  the live site untouched.
- A failure in step 9 can leave some of the release's migrations applied, when `migrate: true` (§2.6
  rule 2); the old version keeps serving, and the rule of §2.6 is what keeps it working. On a
  `migrate: false` site step 9 applies nothing, so a failure there leaves the database as it was.
- **A failed deploy proves nothing about what serves.** Wrangler uploads the version and moves it to
  100 percent (`deploy.ts:615-633`, `:647`) before it reconciles routes, custom domains and cron
  triggers (`deploy.ts:991`). A step 10 or step 11 that ends red may have the new version already
  serving.
- After any ambiguous deploy, or after a rollback, the operator reads back, in this order: the
serving deployment and version with
`wrangler deployments status --json --name <worker> --config <config>` (deployment id and the
version at 100 percent), then the routes, then the cron triggers, then the custom domain, then the
`private, no-store` header on an HTML page, then the selected auth mode — the login route's 302 on a
signed-in site, the one 404 on a public-only one, and on the wiki a real sign-in. A code version
switch does not undo a trigger or a resource change, so the operator reports separately when trigger
or resource reconciliation is still outstanding. Then the operator decides: forward fix, or rollback
by §4.4.

### 4.4 Rollback

- **Before a risky deploy** (S3, and a site's first deploy after a package update) the operator
  records what serves at 100 percent, with the receipt fields of §4 step 11: the exact version,
  deployment and tag, the Worker name, the effective account, the D1 ID, the site and package full
  SHAs, and the config path and account the rollback command will need, plus a retrievable clean
  config reference. The version id is the rollback target. Competing deploys and re-runs are frozen
  for the window: `STRATA_DEPLOY_FREEZE` is set, so step 2 refuses every deploy arm, and no manual
  dispatch or re-run is started either. The freeze stops what has not started; a deploy that passed
  the gate before it was set runs on. The hold is taken before any read: from the moment the freeze
  is set the environment's required reviewers approve no other run, and whoever holds an account
  token deploys nothing, until the end of the rollback's verification. The operator then asks for
  the active runs, for the site's repository: `gh api --paginate
  "repos/{owner}/{repo}/actions/workflows/deploy.yml/runs?status=<status>&per_page=100"` for each of
  `requested`, `queued`, `in_progress`, `waiting` and `pending`, every page read, and waits until
  all five answer `total_count: 0` with an empty `workflow_runs` on every page; a page that cannot
  be read, or that lacks either field, is not an empty answer. A run already waiting for approval
  would never empty that list while the hold stands, since no reviewer may approve it, so each one
  is cancelled first, `gh run cancel <run id> -R <site repo>`, or its deployment review rejected; a
  deployment of `production` in `waiting` is treated the same. The API's nonterminal set includes
  `requested`, which the four older names miss. A plain list would not do: `gh run list` returns
  twenty runs at most by default, and a limit returns the newest, so an older deploy could be
  omitted behind newer pull-request runs. Only then is the baseline recorded, and the same five
  reads come before path (a). Without them a deploy could land after the baseline was recorded, or
  after a rollback, and deploy again over it. The window also holds every other writer for the
  Worker, as §5's rule does: `production`'s deployments are drained to a terminal state and every
  nonterminal run in the repository is read, before the baseline is recorded and again before path
  (a), so that no writer is approved or in flight between a drain and the capture, because a
  separately approved production job could otherwise replace the recorded baseline or supersede the
  restored version after its readback.
- **Recovery path (a): an operator's version rollback.**
  `wrangler rollback <version-id> --name <worker> --config <config> --message "…"`, with the account
  in `CLOUDFLARE_ACCOUNT_ID`, run from the site's directory by a person, outside the workflow, using
  the version id the run receipt records (§4 step 11) and only after the ledger and data check of
  step 9 (F): a rollback restores code, and the older code must be able to read and write the ledger
  as it stands. The target must also be of the site's current mode and path: a version from
  before a completed public-only transition signs in with bindings that no longer exist, and a
  version from before a completed pull retirement expects the cron and the App secrets that
  retirement removed, so neither is one (§5, §10) — even if Cloudflare accepts the switch.
  Returning to pull is a reviewed restoration, not a rollback: a change that re-establishes the
  trigger and the credentials, merges through the gate, and whose first pull run is verified.
  The receipt's separate operator record is then annotated with the rollback and its
  own readback. Never the form without an id: Wrangler then skips the current deployment and takes
  the newest older deployment with a version at 100 percent
  (`wrangler@4.172.1 wrangler/src/versions/rollback/index.ts:170-196`), which can be a secret-only
  deployment or another intervening one rather than the recorded baseline. Never a historical id
  from a document as the default target.
- **Recovery path (b): a reviewed revert pull request**, merged through the same gate. There is no
  other path: the called workflow has no input that selects a commit, a dispatch takes the tip of
  the ref it selects, a re-run keeps its original commit and inputs, and a re-run is therefore
  never a recovery. The revert merges while the deployment hold stays in force; once it is the
  exact verified head of `main`, the operator lifts the hold and uses a fresh dispatch. A re-run
  keeps its original commit and ref; whether it re-reads a changed variable is not stated by the
  documentation, so the procedure never relies on one: use a fresh dispatch.
- A rollback creates a new deployment at 100 percent of the chosen version and keeps the bindings:
  "Rolling back to a previous deployment will not rollback any of the bound resources (Durable
  Object, D1, R2, KV, etc)" (`rollback/index.ts:90`;
  https://developers.cloudflare.com/workers/configuration/versions-and-deployments/rollbacks/, which
  also limits rollback to the 100 most recent versions and to unchanged bindings). The same
  documentation does not promise that a rollback reverts a trigger or a resource change — the reason
  §4.3's readback follows every rollback — and existing bindings are therefore kept as they are; a
  rollback never removes one.
- **Changed secrets** are confirmed separately: when a secret changed since the target version,
  Cloudflare refuses and Wrangler lists the changed names and asks again
  (`rollback/index.ts:119-152`). The operator reads that list and confirms deliberately, never with
  `--yes` blind.
- For S3's legacy restore the sequence is §10's S3 control, not this generic release path. A revert
  that restores a workflow without the gate is stopped another way: S3 replaces the legacy
  `deploy.yml`, so a revert of S3 brings that file back, and the legacy workflow knows no freeze and
  produces no `site / site`. Its push run would deploy over the version the operator has just
  restored, and waiting for active runs does not cover it, because that run is a new one. Before
  such a revert is merged, the operator disables the legacy workflow at the repository level, `gh
  workflow disable deploy.yml -R <repo>`, a state the file's content does not change; merges under
  it; reads back what serves; and re-enables the workflow only for the forward-fix pull request,
  under the merge hold and with the freeze set, as §10's exception paragraph orders — no dispatch is
  run while the ungated file is the one on `main`. What serves is restored first by path (a), by
  hand.
- **D1 Time Travel is a different recovery.** It restores the database to a point in time, "a
  *destructive* operation, and overwrites the database in place"
  (https://developers.cloudflare.com/d1/reference/time-travel/), discarding every write after that
  point. It is never part of a code rollback and needs its own decision (`docs/design.md:165` names
  it as the backup).

## 5. First site checklist: `strata.nevrlabs.com`

`nevrlabs.com` is served by Cloudflare name servers (`dig NS nevrlabs.com` →
`melinda`/`sterling.ns.cloudflare.com`, the same pair as `entelechia.cloud`, 2026-12-10); name
servers do not identify an account (U5). `strata.nevrlabs.com` has no record yet. The NevrLabs
organisation allows all actions (`gh api orgs/NevrLabs/actions/permissions`:
`enabled_repositories: all`, `allowed_actions: all`) and product Actions are enabled;
`NevrLabs/strata` is public, and `repos/NevrLabs/strata/actions/permissions/access` answered 422 for
it — that endpoint is producer exposure for internal and private repositories, not caller
permission, so it proves nothing about whether the call is allowed. What the caller needs is proven
by running it: step 4 records the actual check names and source, and the first pull request runs the
reusable workflow. `main` is unprotected today (`gh api repos/NevrLabs/strata/branches/main` →
`"protected": false`, no active rules, read 2026-12-11).

**Q3 decides the shape of this checklist and is asked before it. Until Q3 is answered, no production resource is provisioned.** Both branches keep the operator token, the push path and K15.

- **Signed in.** A Web application in a Zitadel-compatible identity provider: Authorization Code
  with PKCE S256 — the login route builds the challenge (`src/auth/routes/login.ts:20`), and
  `:39-45` set the redirect URI, `response_type=code`, the challenge and the explicit `S256`
  method — and token endpoint authentication `client_secret_basic`: `src/auth/oidc.ts:80-81`
  builds the Basic header and `:84-91` posts the token request with it. Post-logout URI
  `https://strata.nevrlabs.com/` (`src/auth/routes/logout.ts:45`). A project with the roles of the
  Zitadel preset — `strata:space:manage` for managers and the `strata:clearance:*` levels —
  asserted in the claim `urn:zitadel:iam:org:project:roles` (`src/auth/claims.ts:71-91`), and the
  manager role granted to named people. The issuer is the organisation's, never the personal
  `auth.entelechia.cloud` (`wrangler.jsonc:7`); which one is Q1. Acceptance adds: a sign-in shows
  the reader's name, a sign-out ends the session, and a signed-in reader without
  `strata:space:manage` gets the one 404 on `/_strata/admin/data/settings` while a manager gets
  200.
- **Public only** (recommended, Q3). The product cannot do this today: without OIDC configuration `authConfig` returns null (`src/auth/config.ts:33-37`), the login route answers 503 (`src/auth/routes/login.ts:13-14`), the Sign in link is still drawn (`src/components/SignIn.astro:19-20`), and a session secret is still expected. So this branch needs one package option, `strata({ signIn: false })`, a small product addition that lands in S2 if Q3 is answered by then and otherwise as the package half of S5.
  - **The mode is enforced at the one Reader boundary.** With `signIn: false`, both `resolveReader`
    (`src/auth/index.ts:153-165`) and the middleware's exposed `refreshNow` capability
    (`:193-207`) return the anonymous reader before any credential read — before a bearer is
    verified and before a cookie, a session row or the identity provider is touched. No route
    above that boundary derives a reader of its own.
  - **Routes on**, as today (`src/plugin/index.ts:43-52`): the home route of §6, `/docs/[...slug]`,
    `/404`, `/_strata/search`, `/_strata/files/[id]`, `/_strata/api/[...rest]`, the operator
    import `/_strata/admin/import`, source management `/_strata/admin/sync-sources/[...id]`, and
    push `/_strata/sync/push`. The retained operator prefix is not the admin panel.
  - **Routes off** — not injected, so each answers the one 404: login, callback and logout
    (`src/auth/routes/index.ts:9-13`); the editor page, preview, write and client script,
    history and diff (`src/plugin/index.ts:56-61`); and every admin HTML and data route of
    `docs/design.md` §12 — A1's `/_strata/admin/data/[...rest]` catch-all included, together
    with the panel's writes, its client endpoint and the rest of its HTML and data routes. The
    `SocialIcons` override renders no Sign in or Sign out control
    (`src/components/SignIn.astro:11-25`, omitted or made to render nothing under this option).
  - **Secrets.** `secrets.required` is `["OPERATOR_TOKEN"]`: that is the only Worker secret the site holds, and the two Cloudflare credentials are the pipeline's, not the Worker's. Session-secret length validation (`src/auth/config.ts:30,37`) is unchanged and applies to the signed-in branch, which still needs `SESSION_SECRET`.
  - **Acceptance, both modes.** A signed-in session cookie and an agent bearer token, presented to a
    public-only site, get nothing they could not get anonymously. Probe every former HTML,
    script, data and write URL with the methods it accepted, against an equally unmatched URL,
    and require the one 404 body byte-identical; test the separately gated signed-in data-route
    JSON miss against a data-path miss, which is a different comparison from unmatched HTML.
    Test the absence of sign-in UI as well as the disabled routes. Operator authorisation on the
    import route, the push route's token check and K15's 404-when-unset hold on both branches;
    the signed-in branch adds the sign-in round trip, the reader's name, sign-out, and a
    manager's 200 against a non-manager's 404 on the settings data route.
  - **Signed-in to public-only is a transition, not a switch.** The new code must be proven to serve
    public mode on the site before the operator revokes or removes the OIDC client and the session
    bindings and their deployment mappings. The order is fixed, because a deploy that already passed
    the gate can activate after any single read: deploy the public-only version first; then set
    `STRATA_DEPLOY_FREEZE`; then drain the site's `deploy.yml` runs by the five nonterminal statuses
    of §4.4; and only then run the public-mode check. That first release supplies its candidate with
    `OPERATOR_TOKEN` alone: step 8 writes only the names step 7 named for that candidate, so no
    sign-in value is read or written for it. Deploy preserves the previous version's secret bindings
    on the candidate (§4 step 10): the candidate still carries the sign-in bindings, unused, until
    the cleanup deletes them, after the public-only version is verified serving. From that check to
    the end of the cleanup the hold stays in force: the freeze is set and no rollback is run,
    because a reviewed release or an authorized rollback can put a signed-in version back at 100
    percent, and the cleanup would then revoke the client or remove bindings that version needs. The
    hold covers every writer the trust model of §4.1 admits, not this workflow alone. Before the
    first destructive step the operator lists `environment:` in every workflow file on `main` and in
    each reusable workflow those files call, read at its pinned revision, and names every job that
    can resolve to `production`: a caller without an `environment:` key can still select it through
    its callee. That record is for whoever reads the hold; the drain does not depend on it, because
    a workflow file that `main` no longer names, or that has lost its key, can still have an
    approved run. The drain is by environment, read completely: `gh api --paginate
    "repos/{owner}/{repo}/deployments?environment=production&per_page=100"` names every deployment
    `production` has, whatever file and revision created it and however many pages that takes, and
    each one's `statuses_url` must show a terminal state — `success`, `failure`, `error` or
    `inactive` — before the cleanup goes on; `queued`, `in_progress`, `waiting` and `pending` are
    writers not yet done. The deployment list is not every production job's trace, though: a job can
    take an environment's secrets and variables and create no deployment
    (`jobs.<job_id>.environment.deployment: false`;
    https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax, "Example:
    Using an environment without creating a deployment"), so an approved run of such a job is in no
    deployment list. The drain therefore also asks for every nonterminal run in the repository,
    whatever its file and revision — `gh api --paginate
    "repos/{owner}/{repo}/actions/runs?status=<status>&per_page=100"` for each of `requested`,
    `queued`, `in_progress`, `waiting` and `pending`, every page read — and for each run listed
    reads its workflow file at the run's own `head_sha` and each workflow it calls at the `sha` the
    run's `referenced_workflows` names. A run with a job that can resolve to `production`, with a
    deployment or without, is a writer not yet done: the cleanup waits for its terminal state, and a
    run waiting for approval is refused rather than waited for. A run whose files cannot be read at
    those SHAs is taken for a writer. And for the whole window the environment's required reviewers
    approve no other run — the gate every production job that deploys passes, so a withheld approval
    holds every such writer, and the run read covers the rest. A deployment or a run that does not
    reach a terminal state, or a page or a status that cannot be read, ends the cleanup before
    anything is revoked. Before each destructive step the operator reads what serves and continues
    only while it is the public-only version; a different version ends the cleanup, and the removal
    is planned again. One exception is expected and proved: a `wrangler secret delete` makes and
    deploys a new version of its own and prints no id (`wrangler@4.172.1
    wrangler/src/secret/index.ts:295-308`) — the freeze stops workflow deploys, not that. Before
    each deletion the operator records the serving version; after it, the version now serving is
    adopted as that step's successor only when it is proved to be that deletion's product. `wrangler
    versions view <it> --name <worker> --config <config> --json`
    (`wrangler/src/versions/view.ts:67-70`) shows it created after the recorded one, by the
    operator's own account (`metadata.created_on`, `metadata.author_email`), with
    `resources.bindings` equal to the recorded version's except that the deleted name is gone; and
    `wrangler deployments list` shows it as the only deployment since the recorded one. A resumed
    cleanup adopts an unrecorded serving version by the same test — never for being what serves —
    and goes on with the names `wrangler secret list` still shows. A version that fails the test
    ends the cleanup, which is planned again. The operator then reads back the actual binding-name
    set and re-runs this acceptance before calling the site public-only complete. From then on a
    version older than the public-only release is not a rollback target (§4.4 path (a)): it signs in
    with the client and session bindings just removed. The receipt marks those versions
    signed-in-retired; rolling back to one is a new transition that first restores the client and
    those bindings and reads them back, and after any rollback the readback of §4.3 tests the mode
    the target serves. Omitting a name from `--secrets-file` is not deletion (§4 step 10), and
    removal first would break code that is still serving signed-in. If the removal and its readback
    cannot be done under the approved transition, the site is not claimed "only `OPERATOR_TOKEN`"
    and the rollout is not completed silently.

In order (👤 = a person in a browser or a console):

1. 👤 **Account and zone.** The zone's operator reads back which Cloudflare account holds the active `nevrlabs.com` zone (U5, Q2). Every later resource is created in that account, whatever account holds the wiki.
2. 👤 **Cloudflare tokens.** In that account: a bootstrap credential for creating D1, R2 and the
   custom domain, held by the operator; and the recurring account API token for the deploy
   workflow, which "act[s] as [a] service principal" suited to CI
   (https://developers.cloudflare.com/fundamentals/api/get-started/account-owned-tokens/),
   limited to what the deploy calls (U6). Each is read back on the chosen account before use. No
   recurring token that passes on the minimum scope means stop; the broader bootstrap credential
   stays operator-only and is never a fallback deploy credential.
3. 👤 **Sign-in (signed-in branch only).** The application and project above; client id and project id go into `wrangler.jsonc` vars.
4. **Repository.** The owner creates `NevrLabs/strata-site`, public as `NevrLabs/strata` is — the
   anonymous `ls-remote` of §4.1 step 2 depends on that; a private one needs the read-only token Q-B
   decides and, on the Free, Pro and Team plans, loses the required reviewers of step 7, which exist
   there for public repositories only — and turns on branch protection for `main` (Q-B); this lane
   creates nothing. Before the deploy arm is turned on, the operator reads back for both
   repositories — `NevrLabs/strata` and `NevrLabs/strata-site` — and records in the site's first
   pull request: the caller's own Actions policy (`repos/{owner}/{repo}/actions/permissions`, not
   the producer's `/access` endpoint), the required checks' actual context names, source and a
   successful run on a test merge commit, and the active rules on `main`
   (`repos/{owner}/{repo}/rules/branches/main`) with the applicable rulesets' bypass lists read by
   an administrator. None of it is inferred from today's settings, from an org-wide default, or from
   `ref_protected`.
5. **D1 and R2.** In a checkout of the site with its dependencies installed, so the pinned Wrangler runs, the operator, authenticated to the account of step 1, runs `pnpm exec wrangler d1 create strata-nevrlabs` — it "provides the binding and UUID that you will put in your config file" (https://developers.cloudflare.com/d1/wrangler-commands/) — and `pnpm exec wrangler r2 bucket create strata-nevrlabs-files` (https://developers.cloudflare.com/r2/buckets/create-buckets/).
6. **First commit: only what runs.** `package.json`, `pnpm-lock.yaml`, `tsconfig.json`, `eslint.config.mjs`, `.gitignore`, `astro.config.mjs`, `wrangler.jsonc` with the real D1 id, `src/worker.ts`, `src/env.d.ts`, `src/content.config.ts`, `public/_headers`, the landing page and its CSS and assets once the mockup is approved, and `deploy.yml` with the `pull_request` trigger only. No `docs/` and no `sync.yml` yet. The pull request's dry run (§4 steps 1–6) must pass; `wrangler.jsonc` is committed and on `main` before any deploy.
7. **Environment secrets.** `gh secret set --env production -R NevrLabs/strata-site` for
   `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `OPERATOR_TOKEN` and, on the signed-in branch,
   `OIDC_CLIENT_SECRET` and `SESSION_SECRET` (`openssl rand -base64 32`; at least 32 characters,
   `src/auth/config.ts:30,37`). Each value is piped from where it is made, never printed. The
   `production` environment is restricted to `main`, requires an approval with **Prevent
   self-review** selected — without it a required reviewer may approve a run they triggered; the
   page is
   https://docs.github.com/en/actions/reference/workflows-and-actions/deployments-and-environments,
   "Required reviewers" — and has no admin bypass; "independent approval" below means that setting
   on; `pull-request` holds no secret (§4.1, Q-B). Then read back that none of the mapped names
   exists at repository or organisation level (`gh secret list -R NevrLabs/strata-site`, and the
   organisation's list under an administrator); one that does reaches the pull-request arm.
8. **Deploy.** A second commit adds the `push` and `workflow_dispatch` triggers to `deploy.yml`,
   `deploy/first-install` (§4.1 step 9) among them; its merge runs the first deploy. The log shows
   every package migration with ✅ (0002 seeds one
   public page at `/`, `migrations/0002_seed.sql:1-25`), the custom domain — custom domains
   "create DNS records and issue necessary certificates"
   (https://developers.cloudflare.com/workers/configuration/routing/custom-domains/) — and the
   run summary of §4 step 11 with its version id, deployment id and tag read back. Then verify,
   in §4.3's order: `curl -sI https://strata.nevrlabs.com/` → 200 with the CSP of
   `src/csp.ts:22-31` and `private, no-store`; `/docs/` → 200; one admin data route
   byte-identical to an unmatched one; on the signed-in branch `/_strata/login` → 302 and the
   sign-in tests above, on the public-only branch `/_strata/login` → the one 404; the routes the
   Worker answers, then its cron triggers (none on a new site), then the custom domain. Finally
`wrangler d1 migrations list DB --remote --config wrangler.jsonc` must print
`✅ No migrations to apply!` (`wrangler@4.172.1 wrangler/src/d1/migrations/list.ts:118`); `list`
exits normally whether or not files are pending (`:91-99` initialises the ledger, `:117-122` prints
pending), so the operator reads the string, and the workflow parses it rather than trusting the exit
status.
9. **Sync source, then sync — the inventory is approved first.** With the operator token, `POST https://strata.nevrlabs.com/_strata/admin/sync-sources` with `{ "name": "strata-site", "path_prefix": "strata/" }` (`README.md:28`); the returned token goes straight into `gh secret set STRATA_SYNC_TOKEN --env sync -R NevrLabs/strata-site`, and `STRATA_URL` = `https://strata.nevrlabs.com` the same way. The token is not a repository secret: any workflow that a same-repository pull request runs can read one of those before its merge, and the push endpoint authenticates the token, not the reviewed merge. It is the `sync` environment's, restricted to `main` by its deployment branches rule, which no pull-request run reaches; the product's `sync.yml` gains an `environment` input for it (§3), and the caller passes `environment: sync`. A third commit adds `sync.yml` (with `path-prefix: strata/`) and `docs/`. The prefix is not optional here: with an empty prefix `docs/index.md` is the page `/`, which the seeded Welcome page owns as a web page (`migrations/0002_seed.sql:2-3`), so the push would be a conflict. A dedicated prefix, or an explicit file list with no `index.md` at the top, avoids it.

    Before that commit is merged, the actual Markdown tree the caller will scan is compared with the
owner-approved inventory exactly: any unlisted file, or any intended public file without an explicit
`level: 1`, is refused — not just a count discrepancy after publication. The inventory is an
itemised list of every file intended for public reading, each with its canonical URL and the body
the reviewer expects at that URL. A file with no `level:` would publish at the top level, so the
approval is over the list and not over whatever the directory happens to contain. Warden is not in
the list.

10. **Sync acceptance.** The client prints one line per chunk — `strata-sync: <n> files: <a> applied, <u> unchanged, <c> conflicts, <e> errors` (`scripts/strata-sync.mjs:102-103`) — and one per finish round (`:138`). There is no overall N-file line, so the acceptance sums the chunk lines and compares the total with the approved inventory's file count. **The first sync requires 0 conflicts, 0 errors and 0 archived across all batches, with `finish: 0 archived, 0 remaining`.** An identical rerun may report `unchanged` instead of `applied` and must still end at 0 conflicts, 0 errors and 0 archived.

    Then each page is fetched at the path the sync derives, not at the file's name: `strata/index.md` → `/docs/strata`, `strata/guide/intro.md` → `/docs/strata/guide/intro`, with the file's case (`src/sync/reconcile.ts:72-78`: the extension drops and `index.md` maps to its directory). Status and body are checked at each clearance the page is meant for — anonymous for level 1, a signed-in reader per level on the signed-in branch.

**Content.** The first `docs/` is written for the site and approved for public reading at `level: 1` explicitly, against the inventory above. Warden is excluded from the content inventory and from this acceptance. The product's own `docs/` tree is not pushed as public content until it is cleaned: at `65024ec`, `docs/design.md:129` still carries a Warden example. The inventory is not re-checked by the sync: `level: 1` is read from frontmatter on every later push, and the push endpoint takes it. What stands behind it is the docs repository's own rule: the sync runs from a push to its `main`, and Q-B's branch protection is asked for that repository too, with its stale approvals dismissed on push, so that every later file and every replacement body arrives through a pull request reviewed on the revision that merged: an approval given to an earlier revision is dismissed by the next push and carries nothing, where a ruleset that keeps stale approvals would let a later, unreviewed body publish under it. The sync does not check that itself, because no run token can read a ruleset: an administrator's read of that setting is a precondition of registering the source, as the bypass-list read is of arming deploy (§4.1 step 2). A repository without that rule gets no sync source.

Browser or console steps: 1, 2, 3 and 4.

### 5.1 The example site's checks are the product's own (S5)

The pull-request path in `strata-site` does not re-implement the product's gates and does not trust
a tarball fixture: the caller's `site-checks` job (§1's `deploy.yml`; a required check beside
`site / site`, §4.1 step 2) checks out Strata at the same commit as the installed package, installs
and builds the site, and then runs the same K1 and K12 scanners against the site's source root plus
its applicable config files — the runner `node scripts/check-site.mjs <site-dir>` that checkout
carries, which needs the installed package and the built Worker. Runner and package are therefore
the same commit by construction, and the runner reads the site's installed copy of the package to
confirm it (below).

The source checks are factored out of the root-only guard entry point; the example caller is not
required to have the wiki's three optional mappings. If the job runs the existing root guard fixture
or ESLint path instead of the factored scanner, it installs its own pinned dependencies in that
checkout as well and uses its working directory explicitly. Plant `.astro`, site-JS and audit-write
negatives and require them to fail.

`scripts/check-site.mjs <site-dir>`, its contract:

- **Resolution.** Reads `<site-dir>`'s installed `@nevrlabs/strata` and refuses anything but the checked-out commit — a `link:` into this checkout or a git resolution naming `strata-commit`; a registry tarball or another commit fails, so the checks cannot silently run against a different package.
- **Guards.** Runs `scripts/guards.mjs` with `<site-dir>` as a source root — the whole site, `node_modules`, `dist`, `.astro`, `.wrangler`, `.worker-snapshot` and `public` excepted — so K1's `.astro` scan and K12's audit-write scan apply to the site's own code exactly as they apply here (§3, §9). No scan is limited to `src/**`: a page can import a module from anywhere in the site (`src/pages/x.astro` from `../../lib/db.ts`), so both cover the whole site tree, `node_modules`, `dist`, `.astro`, `.wrangler`, `.worker-snapshot` and `public` excepted, and so does the site's lint below; the runner still refuses a site whose `astro.config.mjs` sets `srcDir` — Astro lets a site name another source directory — because a page there would escape every K1 scan. The scanners are line predicates and miss an alias — `import { env as runtime } from 'cloudflare:workers'`, then `runtime.DB` — so the runner also lints the site's own scripts with the package's two K1 ESLint rules (`eslint.config.mjs:5-21`, applied at `:54-55`: `no-restricted-syntax` and `no-restricted-imports`, which see the imported name, alias or not). The site's own manifest therefore carries `eslint` and `typescript-eslint` at the package's ranges (`package.json:25,27`), because the site's scripts are `.ts`, which ESLint's default parser cannot read. Its `eslint.config.mjs` has four entries: the site's ignores, `...tseslint.configs.recommended` — which gives `.ts` files the TypeScript parser, as `eslint.config.mjs:36` does here — the root's `**/*.d.ts` exception (`eslint.config.mjs:43-48`: `@typescript-eslint/triple-slash-reference` is off, because the site's `src/env.d.ts` hands types over by a reference directive and the recommended preset reports it), and the two K1 rules over every script file of the site tree, the same six directories excepted, `no-restricted-syntax` with the package's `D1_SYNTAX` and `no-restricted-imports` with its `ENV_IMPORT` (`eslint.config.mjs:49-57`), both imported from `@nevrlabs/strata/eslint/k1`, the package's export (§3). The lint runs from the site's install — the one the `site-checks` job already makes (§1) — with the site as its working directory. Its proof is the package's own TypeScript negative: the runner passes `test/fixtures/k1-violation.ts` to that ESLint as the site path `<site-dir>/src/k1-violation.ts` and `test/fixtures/site-k1-outside.ts` as `<site-dir>/lib/db.ts` (the API's `lintText`, so the site's config applies), and every `// expect:` line of both must be reported, as `scripts/guards.mjs:47-69` requires here; the fixture gains one such line, `import { env as runtime } from 'cloudflare:workers'` tagged `// expect: no-restricted-imports`, the alias a line predicate misses. The `.astro` frontmatter scan gains a second predicate for the same rule: a frontmatter that imports from `cloudflare:workers` at all fails, alias or not — no `.astro` file of the package imports it at `65024ec` — and `test/fixtures/site-k1-alias.astro` (`import { env as runtime } from 'cloudflare:workers'`, `const db = runtime.DB`, `db[method](…)`) is its negative.
- **CSP.** Runs `scripts/csp-hashes.mjs` on the rendered pages against the header the built Worker sends. The script gains one explicit allowance: a page declared scriptless on the command line passes with no inline script, because a landing page may legitimately have none. Every page expected to carry a script keeps the non-vacuity failure it has today (`scripts/csp-hashes.mjs:21-27`), which is what Starlight's own pages need.
- **Database and request smoke.** Applies the package's migrations to a local D1, boots the built
  Worker through `astro preview` against it, and makes one request per critical path: `/` (200 on a
  landing site, 302 to `/docs/` on a docs site), `/docs/` (200 with the seeded page), an unmatched
  path (the one 404), and `POST /_strata/sync/push` with no token (the same 404 bytes). Every HTML
  response is fetched with `GET` and checked for its HTML, its CSP and `private, no-store`; HEAD
  alone proves neither the body nor the hash list. Mode-dependent responses are checked too: the
  route list of the mode under test.
- **State.** It writes only under the site's gitignored directories, and the adapter's
  `persistState` and every local Wrangler operation point at one unique state path taken from an
  environment variable, so two runs never share a database and neither falls back to a default
  shared one. A signed-in fixture config, if that mode is tested, is staged under a marked name
  and always removed. It exits non-zero on the first failed check and prints the failing check's
  name.

**The canary is separate and comes first.** Before any production trigger is added, the S5 author
and the operator prove a fresh, disposable, git-installed site end to end: the same deploy and
preflight configuration, the token boundary and environment, the approved merge and check reads, an
authenticated first-deploy detection (the no-deployments outcome of §4 step 9), the initial
migrations and secret upload, the actual serving status, headers and auth mode, and a subsequent
no-op migration. `d1 migrations list` has no `--json` at the pin
(`wrangler@4.172.1 packages/wrangler/src/d1/migrations/list.ts:24-50`, its options), so the
workflow parses what it prints, and the canary exercises that parse. No successful canary
receipt means production is not armed, and the first
deployment stays the separately authorised step of §5 step 8, behind Q-T's confirmation (§10). The
canary is not the production rollout.

## 6. The home rule

**Astro's behaviour.** When two routes define the same static path, Astro 7.4.14 warns "A static
route cannot be defined more than once" and "A collision will result in a hard error in following
versions of Astro" (`astro@7.4.14` `dist/core/routing/create-manifest.js:470-471`), and one of the
two never matches. The routing guide says that configured redirects yield to page files
(https://docs.astro.build/en/guides/routing/, "Configured Redirects"); the pinned manifest is more
specific than the guide: inside `createRoutesList` it removes a file route that a configured
redirect shadows, before the resolved-routes hook runs (`create-manifest.js:507-525`;
`dist/core/build/index.js:95-102` runs route discovery before `astro:config:done`). Starlight's own
`[...slug]` (`@astrojs/starlight@0.43.2` `dist/index.js:42-45`) also matches `/`; today
`src/pages/index.astro:3` redirects `/` to `/docs/` with `Astro.redirect`, and a static route sorts
before a rest route (https://docs.astro.build/en/guides/routing/, "Route Priority Order").

**Rule.** One plugin option, `strata({ home })`, `'docs'` by default.

- `home: 'docs'`: the plugin injects `/` with the endpoint `src/plugin/routes/home.ts`, whose `GET` answers 302 to `/docs/`, the redirect of today. The site has no page, endpoint or redirect of its own at `/`.
- `home: 'site'`: the plugin injects nothing at `/`; the site's `src/pages/index.astro` is the landing page and must exist.

**The guard.** `strata()` throws at once when `home` is neither value. Two checks, because the hook alone cannot see everything:

1. **Configured redirects, read from Astro's config.** In `astro:config:setup`, `config.redirects`
   must have no entry for `/` — in either mode. A redirect at `/` and a route at `/` cannot both
   be the route, and Astro resolves that by silently dropping one; so the guard rejects the
   declaration itself, before it can displace anything. This is the only check that can name a
   displaced competitor, because Astro removes a file route shadowed by a configured redirect
   before `astro:routes:resolved` (`create-manifest.js:507-525`).
2. **The resolved routes, at `astro:routes:resolved`.** Astro runs and awaits this hook during route discovery, before `astro:config:done` (U8); the plugin takes every resolved route whose `pathname` is exactly `/` (`astro@7.4.14` `dist/integrations/hooks.js:448-462`; Starlight's rest route has no `pathname` and is ignored). Among those:
   - there must be exactly one; a second one — a project endpoint, or a route another integration injects (`origin: 'external'`, `hooks.js:181-184`) — fails the build and names each competitor's `origin`, `type` and `entrypoint`. The guard reports only the candidates the hook can see; check 1 is what covers the rest.
   - **ownership is file identity, not a path string.** The route's `entrypoint` is resolved against
     the base Astro resolved it from — the passed cwd, or the configured root when none is passed —
     and normalised to an absolute identity with symlinks resolved, and compared with the module
     this plugin registered, normalised the same way: `new URL('./routes/home.ts', import.meta.url)`
     for `home: 'docs'`. `entrypoint` is resolved to a path relative to the passed cwd, or to the
     configured root when none is passed (`create-manifest.js:104,729-739`; `hooks.js:448-462`), so
     `src/plugin/routes/home.ts` is only the root-install spelling; in a workspace or a packed
     install it is a parent-relative or `node_modules` path, and a suffix comparison would accept a
     competitor in one shape and reject the plugin in another.
   - under `'docs'` the one route must have `origin: 'external'`, `type: 'endpoint'`, and that identity;
   - under `'site'` it must have `origin: 'project'`, `type: 'page'`, and an identity equal to `<root>/src/pages/index.astro` exactly. `index.*` is withdrawn: the contract is that file, and a site that wants a landing page writes it there.

**Proof.** The predicate is a pure function tested in `test/plugin/home.test.ts` with valid and invalid route lists, and it is exercised in a real `astro build` of small fixture projects under `test/fixtures/home/`, **in both install shapes**: the root install and a packed install of the package. In each shape, the landing alone (`site`, builds); the landing plus a configured `/` redirect (fails, and names the redirect); the landing plus a competitor another integration injects at `/` (fails, and names its origin); `docs` with no root (builds); `docs` plus `src/pages/index.astro` (fails); `docs` plus a configured `/` redirect (fails); `site` with only a configured redirect at `/` (fails); `site` with only an endpoint `index.ts` (fails); `site` with no root (fails); and `home: 'x'` (throws). The packed shape is what proves the identity comparison: the same file, a different relative spelling. The smoke checks the rendered `/`: on the wiki a 302 with `Location: /docs/`, the CSP of `src/csp.ts:22-31` and `private, no-store`; on a landing site a 200 with the same CSP and cache header, and `scripts/csp-hashes.mjs` run on its HTML.

`sites/wiki` uses `'docs'`; `strata-site` uses `'site'`.

## 7. The dashboard

**Contract pin.** The admin panel is `docs/design.md` §12 on `NevrLabs/strata` `main`, merged from
pull request #25 as `8c46b9c6744b4c0a52e869889ddccda2ffd9baf0` (2026-12-11). Every
`docs/design.md:N` and `§12.x` reference in this document is read at that commit; each was opened
there before this pin moved from the reviewed snapshot `8fcc4b6`. Every `§12.x` named here exists
there with the title given: §12.1 The gate, §12.6 People, §12.7 Settings, §12.9 Endpoint and
query inventory, §12.11 Build order, §12.13 Carried from issue #24.

In v0.7 the service's dashboard is **the admin panel of §12 on each site** (§12.1, its seven screens), at `/_strata/admin` of that site, gated by `space:manage`, built in the order of §12.11. Nothing of §12 is restated here. The admin data routes refuse a bearer (§12.11, the A1 row's test: "a bearer 404"), so a bearer token gives no view of the panel, and nothing in v0.7 reads the panel across sites.

What a Mintlify dashboard does that §12 does not:

| Mintlify | Source | v0.7? | Why |
|---|---|---|---|
| Deployment history ("Publishes"), manual redeploy, rollback to an earlier build | https://www.mintlify.com/docs/deploy/deployments, https://www.mintlify.com/docs/deploy/rollbacks | **Partly** (S4): one block in Settings (§12.7), the running version and the two commits it was built from. No deploy list or button. | The list lives in GitHub Actions and Cloudflare, and reading it would need a deployment-history or management credential in the Worker. The Worker holds none: `docs/design.md:130` says the push path holds no git credentials and says nothing about a Cloudflare credential, so the narrower statement — no deployment-history and no management credential — is this document's, not a quote from the product. The wiki's pull credential is a different secret and is never reused for the panel. Rollback stays the operator's command (§4.4). |
| Preview deployments for pull requests | https://www.mintlify.com/docs/deploy/preview-deployments | Later | Needs isolated D1/R2/secrets per preview (§4.2). |
| Analytics: traffic, search, feedback | https://www.mintlify.com/docs/analytics | Later | Per-page or per-reader counting is a privacy decision the owner has not made (Q4); K12's audit is not analytics. |
| Members: invite, change roles | https://www.mintlify.com/docs/dashboard/members | No, by design | Roles come from the IdP (`docs/design.md` §5); People (§12.6) lists signed-in sessions, not the IdP's members. Inviting belongs to the IdP's console. |
| Web editor with navigation editing and publish-to-git | https://www.mintlify.com/docs/editor, https://www.mintlify.com/docs/editor/pages | Editor: §8. Navigation: no separate editor | The sidebar is derived from page paths and `order` (`docs/design.md:77`). A web page's `order` changes when an edit to it is published; a repository page's `order` changes with a push. Publishing back to git is a non-goal (`docs/design.md:39`). |

**The version block (S4).** Each site's Wrangler config gets a `version_metadata` binding, `CF_VERSION_METADATA`. The binding exposes the version's `id`, `tag` and `timestamp`, and nothing else; `--message` is a deploy annotation, not part of it (https://developers.cloudflare.com/workers/runtime-apis/bindings/version-metadata/). So both commits travel in the tag: `strata-<site sha, 12>-<package sha, 12>` (§4 step 10).

- **Where it is read.** In the middleware, which may read `env` (§2.3), inside A7's secret-free view: `locals.adminConfig(reader)` (§12.7, "Where the route gets this"). The Settings route reads it there and never imports `env`; no Cloudflare API credential enters the Worker.
- **Payload delta to §12.7.** `"deployment": { "version_id": "<uuid>" | null, "site_commit": "<12 hex>" | null, "strata_commit": "<12 hex>" | null }`. `version_id` is `null` when the binding is absent; both commits are `null` when the binding is absent, the version is untagged, or the tag does not match `^strata-[0-9a-f]{12}-[0-9a-f]{12}$`. Same gate and same payload for every `space:manage` reader; it names no level.
- **Inventory delta to §12.9.** Not a new endpoint: add a deployment datum to the Settings portion
  of the existing endpoint and query inventory — §12.9 carries five separate Settings rows at the
  pin, one per datum, so there is no single row to amend. The datum is the running version and its
  two commits, source the `CF_VERSION_METADATA` binding through `locals.adminConfig`, `MISSING`
  until S4.
- **Gate delta to the A7 row.** `test/http/admin-settings.test.ts` gains: with the binding absent the block is the three `null`s; with an untagged or malformed tag the commits are `null` and `version_id` is kept; with a well-formed tag the two commits are its two halves; the block carries no other key from the binding (`timestamp` included); the route's existing denial and secret-free assertions are unchanged. The A1/A2 numeral sweep (§12.13, the level-ban row) treats the three fields as opaque identifiers, and its planted-edit cases still fail.
- **Which configuration exists when.** Before S4, and in every local run without the binding,
  Settings shows the three `null`s. S4 binds the actual wiki deploy config selected by Q-W (§11) —
  `sites/wiki/wrangler.jsonc` if the site moved there, otherwise the repository's own
  `wrangler.jsonc`; no second config is presumed. The example site has it from its first commit in
  S5 (§1).

## 8. Editing

Constraint: **Markdown is the stored form and the interchange with git.** The sync pushes Markdown (`scripts/strata-sync.mjs`), the store keeps `body_md` (`docs/design.md:95`), and a synced page is read-only on the web (`src/store/write.ts:172`). Any editor is judged on its Markdown round trip first.

> **[SLOT — EDITOR]** The editor is chosen by the owner, from `RESEARCH-02-editor.md`. This section does not choose one, and neither does this lane. When the choice is made, this slot names the editor, its round-trip result on this repository's own docs, its bundle cost, and how it loads under the response-header policy of `docs/design.md` §8.

## 9. Controls

| ID | After this work |
|---|---|
| K1 | Unchanged rule. S1 moves the middleware to `src/plugin/middleware.ts` and the lint exception that lets it import `env` moves with it (`eslint.config.mjs:68`). S3 widens lint to site code (`eslint.config.mjs:52`) and the guard's path predicate (`scripts/guards.mjs:72-73`) to `sites/*/src`, with an injected negative fixture at a site path (§3). |
| K2 | Unchanged for pages. `/` is the redirect endpoint or the site's landing page (§6). With `signIn: false` every route §5 lists as off is not injected and answers the one 404 body, byte-identical to an unmatched path, every route §5 lists as on answers as today, and the `SocialIcons` override renders no Sign in or Sign out control (J). Smoke runs from `sites/wiki`. The landing page renders no D1 content. |
| K3 | Unchanged. |
| K4 | Unchanged for stored pages. A site's own `.astro` pages are code the site owner writes, reviewed in their repository. |
| K5 | Unchanged: the middleware sets `private, no-store` only when a response has no `Cache-Control` already, and only on responses that pass through it (`src/plugin/middleware.ts`, today `src/middleware.ts:27`), the landing page and the `/` redirect included. Static assets under `/_astro/*` do not pass through it; `public/_headers` gives them `public, max-age=31536000, immutable` (`public/_headers:1-5`), and each site owns that file. |
| K6 | Unchanged. |
| K7 | Unchanged. |
| K8 | Unchanged. With `signIn: false` the cookie POST routes are not injected, and `refreshNow`, the middleware's exposed refresh capability, returns the anonymous reader before any credential read — the same mode at the same boundary as `resolveReader` (J). |
| K9 | Unchanged. |
| K10 | Unchanged: the attachment route sets its own headers on every attachment (`src/plugin/routes/files.ts:28-39`); `public/_headers` is not part of K10. |
| K11 | Unchanged. |
| K12 | Unchanged rule. S3 widens the guard's scan to `sites/*/src` and its extension filter (`scripts/guards.mjs:39`) to every script extension, with a negative fixture at a site path (§3). |
| K13 | Unchanged. |
| K14 | Unchanged. |
| K15 | Unchanged in code. `OPERATOR_TOKEN` lives per site, in that site's `production` environment and its Worker; `secrets.required` lists it in both Q3 branches, so a deploy without it fails at §4 step 7. |

The response-header section, `docs/design.md` §8, gains one sentence: a site's own inline script needs its hash added to the package list, so sites ship scripts as files.

## 10. Build order

**Order: S1, S2, then A1, A2 and A5, then S3, then A8, A3, A4, A6 and A7, then S4, then S5.** Each is one pull request, one review, CI green as it stands. A8 keeps its place in §12.11's order — A8 ahead of A3, because A3 needs its per-source counts — and the sites order keeps that; A8 touches none of the files S3 moves. A2 and A7 edit the middleware, which after S1 is `src/plugin/middleware.ts`; their §12.11 rows name `src/middleware.ts` and are read with that path.

| PR | Scope | Test that proves it |
|---|---|---|
| **S1** package shape | §2.2 JSDoc conversion; §2.3 middleware move and registration; §2.4 S1 delta, `pnpm-lock.yaml`, toolchain pin, frozen installs; `src/push-worker.ts`; `docs/design.md:16,21` correction. The root stays the wiki's install. | Existing CI unchanged and green. New job "package installs into a clean site": `pnpm pack`; a scratch project from `test/fixtures/consumer/` outside the workspace (its own `package.json` naming the tarball and the three peers, `astro.config.mjs`, `wrangler.jsonc` with local bindings, `src/worker.ts` shim, `src/env.d.ts`, `tsconfig.json`, `src/content.config.ts`); `pnpm install`; `node -e "import('@nevrlabs/strata').then(m => { if (typeof m.strata !== 'function') process.exit(1) })"`; `wrangler types`; `astro sync && astro check`; `astro build`; `wrangler d1 migrations apply DB --local --config wrangler.jsonc`; preview, then `/docs/` 200 with the seeded page, `Cache-Control: private, no-store` and the CSP (proof that the registered middleware ran and built a Reader), then `node_modules/@nevrlabs/strata/scripts/csp-hashes.mjs` over that page's HTML and the header it received. The fixture installs the pinned pnpm and Node, `astro check`, TypeScript, Wrangler and all three peers; its migrations and its preview use one fixture-only state path, never the default shared state; and S1 is blocked on the package-source check, this clean-consumer check and the rendered request (H). |
| **S2** home rule | §6: `home` option, `src/plugin/routes/home.ts`, the guard; `src/pages/index.astro` deleted with `home: 'docs'` in the same commit; `signIn: false` if Q3 is answered "public only" by then (§5) | `test/plugin/home.test.ts`; the fixture builds of §6; smoke: `/` → 302 `/docs/` with CSP and `private, no-store` |
| **A1, A2, A5** | §12.11 rows, unchanged; A2 also carries the generation change (the A2 block of §3), which the move of §12.1 depends on | as §12.11, and the A2 block's tests |
| **S3** move the wiki into `sites/wiki` (**risky; gated on Q-W and Q-T**) | every row of §3 under S3; `site-deploy.yml`; `deploy.yml` as caller with `migrate: false` | below: both projects' checks pass before the root install is removed, A2's deployed run receipt for the same database and the exact frozen ordered ledger, and the cutover rehearsal G requires |
| **A8, A3, A4, A6, A7** | §12.11 rows, unchanged | as §12.11 |
| **S4** version block | `CF_VERSION_METADATA` binding in the Wrangler config of whatever deploys the wiki — `sites/wiki/wrangler.jsonc` if S3 kept it here, otherwise that repository's; the §7 deltas to §12.7, §12.9 and the A7 row | the A7 test additions of §7 |
| **S5** `strata-site` | the package half of Q3 if not in S2; then, in `NevrLabs/strata-site`, the checklist of §5, whose production steps wait for Q-T's confirmation and for the disposable canary's receipt | §5 steps 6, 8 and 10, and the canary of §5.1 before the production trigger |

**S3 stops at two approval gates.** Q-W chooses where the wiki's site code lives; it does not
authorise a cutover, and the external-repository branch of this design is **unwritten** until that
location is chosen — no workflow layout, no handover, no cutover for it. If a repository of its own
is chosen, that branch gets the same guard, the same single deployer, the same rollback and the same
config ownership as the workspace route, and it is written before S3 starts; the route designed here
is what S3 implements when the answer is `sites/wiki/`. Q-T confirms one independent deployment,
database and dashboard per site with no shared database and no cross-site manager, and both S3's and
S5's production steps wait for that confirmation. The S3 handoff states when the two new contexts
become required; a producer that is disabled during the window is never made a prerequisite for the
merge that introduces it (B). If the reusable workflow is needed before Q-W is answered, that half
lands alone. The wiki's domain, Worker name, D1 database and R2 bucket stay the same either way.

**What S3 lands on.** S3 comes after A1, A2 and A5 and keeps what they add: A1's `prepare`, `run`
and `clean` steps of the smoke, its marked-file cleanup and the `--persist-to` on every D1 and R2
operation and on the preview (§12.11, the A1 row), A2's K12 scan of the publication table, A2's generation-guarded revoke (the A2 block of §3) and A5's whole-file `INSERT INTO audit` guard (A2 and A5 rows), and every existing smoke assertion. It also
requires A2's **deployed** ledger, evidenced by A2's own run receipt rather than by A2's merge:
`0009`, `0010` and `0011` are applied on the live database, the receipt shows the deploy that applied them,
and the ledger it was applied to is the exact frozen ordered one step 9 reads. Its pull request runs
the whole CI with the wiki in `sites/wiki`, including the smoke and the required dry run.

**What the wiki keeps (pull compatibility).** The wiki uses `./worker/pull` (§2.5) and keeps its
`triggers.crons` (`wrangler.jsonc:22`), its D1 and R2 bindings, its three `GITHUB_*` Worker secrets
and their `STRATA_GH_*` names, which the caller maps by name and whose values live in the
repository's `production` environment (§3, §4 step 8). When the owner retires pull (Q-P): one
reviewed change does all of it; preflight counts what the candidate takes, not what the environment
retains (§4.1 steps 7–8), so the push-only release passes while the three values are still in the
environment: the shim switches to `./worker`; `triggers` becomes `{ "crons": [] }`, because an
absent `crons` leaves the deployed schedule in place and only an empty list removes it
(`wrangler@4.172.1 deploy-helpers/src/triggers/deploy.ts:385-392`); and the caller's three
`STRATA_GH_*` mappings go in that same pull request. Until that release has deployed and been read
back, the older Worker can still run its scheduled pull with the secrets it holds. Then the operator
deletes the three Worker secrets with `wrangler secret delete` (a deploy's secrets file never
removes them, §4 step 10) and the three environment secrets. That deletion follows the public-only
transition's discipline (§5, its hold covering every production writer): from the readback that
proves the push-only release to the end of the cleanup the deployment hold stays in force —
`STRATA_DEPLOY_FREEZE` set, the site's `deploy.yml` runs drained by the five statuses, no rollback —
and before each destructive step the operator reads the serving version, the cron trigger and the
bindings and continues only while they are the push-only release's, or the successor version a
`wrangler secret delete` made and the operator proved to be so (§5's rule); the hold is released
only after the cleanup's readback.

**S3 release.** Preconditions: the owner's answer to Q-W and Q-T's confirmation; branch protection
on `main` (Q-B) with a `required_status_checks` rule naming `site / site` and `site-checks` and a
`pull_request` rule with a required review and no bypass actor — the rules read back from
`repos/{owner}/{repo}/rules/branches/main` (§4 step 2), and each applicable ruleset's bypass list
read back by hand, by an administrator, on the ruleset settings page or with `gh api
repos/{owner}/{repo}/rulesets/{id}` under an administrator's own login, because no workflow token
can read it; and a deploy only from a merged pull request that an approval covers, which the gate
reads on every deploy — the repository is unprotected today (`gh api
repos/NevrLabs/strata/branches/main` → `"protected": false`, no rulesets, read 2026-12-11); A2's
deployed ledger, evidenced by its run receipt; **no pending migration and no `apply`** — S3's caller
passes `migrate: false`, and step 9 reads the exact frozen ordered ledger and requires zero pending,
failing instead of applying, which is what makes S3 schema-neutral; and the serving deployment and
version recorded with `deployments status --json --name <worker> --config <config>` together with
that config path, the account, the D1 ID and the two full SHAs, with deploys frozen (§4.4). The
wiki's production values are set in its `production` environment and the repository-level secrets of
those names are deleted (`gh secret delete`, which errors on a name that is not there — the App trio
was not there on 2026-12-11), both read back again afterwards and the organisation's list for the
wiki read as §5 step 7 has it, before the pull request that adds the mapping caller first runs: its
own check run maps the names on the pull-request arm, and a repository-level copy is what a
same-repository pull request's `${{ secrets.NAME }}` resolves there. Today's workflow reads its
Cloudflare credentials and the App trio as repository secrets (`.github/workflows/deploy.yml:20-21`,
`scripts/guards.mjs:86-87`), and until those copies are gone the pull-request arm receives them and
the boundary of §4.1 does not hold for the wiki. From that deletion until S3 merges — for as long as
that pull request stays open, so it is opened when its merge is planned — the legacy workflow cannot
deploy, its values being gone: nothing deploys in that interval, by design.

The window is controlled as one merge:

1. **Rehearse both transitions first.** The S3 author and the operator run them on disposable pull
   requests, including producing both checks before the legacy workflow is disabled and recording
   what it produces for a pull request once it is disabled. Exposing the two jobs separately is
   simpler than a second hidden exception.
2. **Enter the window.** Obtain both successful PR checks on the exact S3 test merge and record the
   protected base. Hold all other `main` merges and disable auto-merge and queue admission for
   the window. The freeze does not reach the legacy workflow, which knows no gate, so disable it
   at the repository level, `gh workflow disable deploy.yml -R NevrLabs/strata`, and confirm the
   disabled state; then drain outstanding runs by `requested`, `queued`, `in_progress`, `waiting`
   and `pending` status, failing closed on API errors, because disabling a workflow does not
   cancel a run already started, and the merge edits that very file: read the workflow back as
   `disabled_manually` after the disable and again after the merge, before the dispatch.
   The disabled workflow is treated as producing no pull-request check unless the rehearsal of
   step 1 showed otherwise and recorded it: both checks for the S3 merge are the ones obtained
   before the disable, on this exact merge commit, and for no other. If the head changes and
   they must be refreshed, the window is left and entered again: re-enable the workflow while
   every other `main` merge is still held, obtain both checks on the new test merge commit,
   disable it again and re-read the baseline at step 3. There is no producer independent of
   that file for `site / site`, which is why the window closes on any other merge.
3. **Hold, freeze, drain, then record.** The order is §4.4's, because a production job approved
   before the window, outside `deploy.yml`, could otherwise finish after the capture and leave a
   stale rollback target. So first the hold: the `production` environment's required reviewers
   approve no run from here until the checks of step 5 pass, except the dispatches of step 5, each
   by that step's exact merge SHA, the release this window exists for, sent afresh after a failure
   and never re-run; and whoever holds an account token deploys nothing in the same window, with one
   exception: when the dispatch of step 5 fails its checks, the window ends in the recovery §4.4
   path (a) gives, the operator's rollback to the baseline this step records, and nothing else is
   deployed by hand. Then `STRATA_DEPLOY_FREEZE` is set. Then the drain of §4.4: the legacy
   workflow's runs by the five statuses, read at step 2 and read again here; `production`'s
   deployments to a terminal state; every nonterminal run in the repository, judged by the files at
   its own SHAs; a run already waiting cancelled or denied first; failing closed on anything
   unreadable. Only when all of it is quiet is the serving baseline captured, with the receipt
   fields of §4.4. It is the rollback target that a failure after the merge uses.
4. **One merge.** Merge only the authorized S3 PR. Read back its exact merge SHA and verify it is
   still `main` and carries the caller; authorize no different SHA. If the head changes, stop; do
   not deploy a successor against the S3 baseline.
5. **Lift and dispatch.** Lift the freeze, verify the disabled legacy state, enable and dispatch
   that exact current head. Keep the merge hold until the serving receipt and the cron, route and
   auth checks pass. Use a fresh dispatch after the lift, never a re-run: whether it re-reads a
   changed variable is not documented.

After the merge: the deploy log shows "No migrations to apply", the custom domain
`wiki.entelechia.cloud` and the run summary; the receipt shows that version at 100 percent and its
deployment id; routes, cron trigger, domain, headers and auth are read back in §4.3's order; and a
real sign-in. Failure modes: CI green but the deploy reads the wrong directory, a secret not passed
by the new caller, or the pull secrets dropped. Recovery is §4.4 path (a), to the version recorded
before the merge, the one account-token deploy the window of step 3 allows; at the time of writing
the last recorded `main` deploy is run 48420863744, `Current Version ID:
8a4fb317-ad41-4cce-bb8b-73d35a067aa5`, which is a receipt for that run and not the target. The
database needs nothing, because S3 ships no migration and applies none.

**The one exception, and only the owner can grant it.** Restore the recorded compatible Worker first
and keep production Deploy disabled and the other `main` merges held. If and only if the owner
authorizes the named revert and this two-check exception, record and read back the temporary change
— the two contexts come off `required_status_checks`, required review stays — and merge only the
named revert. Close the exception in the same window. A pull request runs the workflow file of its
own merge commit, and the forward-fix pull request is the one that puts the gated workflow back on
`main`: the operator re-enables `deploy.yml` with the freeze set and every other merge still held,
that pull request then gets both contexts from its own tree, and both are required again **before**
it merges. Its merge is a push of the gated workflow, whose deploy arm the freeze refuses; the
freeze is lifted only after the exact forward-fix head and the release guard are read back, and no
dispatch is run while the file on `main` is the ungated one. After the named revert, no merge is
made without both checks; a second unchecked merge is not made silently. If the forward-fix pull
request produces neither context, deployment stays frozen and the operator asks for a new decision.
§11 carries this question with its default.

## 11. Open questions for the owner

1. **Q-W.** Where should the personal wiki's site code live, and may its cutover proceed after the
   release gates pass? Recommend `sites/wiki/` for the design, and keeping the current install
   until you expressly authorise the move; reversible package and workflow preparation can
   proceed separately. An answer to the location is not consent to move: the cutover is the
   second, separate authorisation (§10).
2. **Q-T.** Confirm one independent deployment, database and dashboard per site, with no shared database and no cross-site manager in v0.7? Recommend yes for planning; the confirmation is required before S3's and S5's production steps, not before their preparation (§10).
3. **Q3.** Must `strata.nevrlabs.com` demonstrate sign-in, the admin panel and editing at launch, or serve the public landing page and docs? Recommend public only, with the explicit `signIn: false` option and every public-mode test of §5; provision nothing before this is answered. If the dashboard is the launch goal, choose signed-in rather than advertise it on a public-only site.
4. **Q1.** If Q3 is "signed in": which organisation-owned, Zitadel-compatible identity provider
   holds the site's sign-in project? Default: a NevrLabs-owned instance, never the personal
   `auth.entelechia.cloud`; none provisioned until issuer, claim mapping and manager access are
   verified.
5. **Q2.** Which Cloudflare account owns `strata.nevrlabs.com`? Default: the account that holds the
   active `nevrlabs.com` zone, confirmed by its operator's readback (U5); no resource creation
   without that readback, and no inference from DNS or from the wiki's account.
6. **Q-P.** Keep the wiki's legacy pull sync (cron and GitHub App secrets) or retire it? Default: keep it until you retire it; §10 says how.
7. **Q-B.** Approve enforcing pull requests, a required review with no bypass actor, and the two
   checks the gate reads, `site / site` and `site-checks`, on the branch that deploys, `main`, in
   both `NevrLabs/strata` and `NevrLabs/strata-site`, and on `main` of each site's docs repository,
   which the sync runs from (§5)? And should each existing caller of `sync.yml` move its sync token
   behind a `main`-restricted environment, as §5 step 9 does for the example site — a caller taking
   the new pin only with a trigger on `main`'s head (§5)? Recommend yes to both, the second once the
   disposable probe of §12.1 has proved U11, and holding deployments until each context's actual
   name, source and a successful run are recorded on a test merge commit in each repository and each
   applicable ruleset's bypass list is read back by an administrator — the rules read is Metadata,
   `contents: read`, `pull-requests: read`, `actions: read` and `deployments: read` are the four
   grants both deploy callers need, and no run token can read a bypass list. A required approval
   with self-review prevented has a cost: every production deploy waits for a named person who did
   not trigger it, so agents that merge to `main` on their own cannot deploy unattended. **Second,
   separate decision:** should all workflow authors be treated as production operators? Recommend
   no: a caller-repository protected `production` environment, restricted to `main`, with a required
   approval, self-review prevented, and no admin bypass, holds the deploy credentials and Worker
   secrets, and the called job references it only on the validated deploy arm (§4.1). Default: no
   production credentials and no deploy until this policy and that boundary are proven. If your
   account or workflow arrangement cannot enforce the environment boundary, either hold the rollout
   or explicitly designate every workflow author production-trusted; choosing that changes the
   security claim, not just where the secret is stored. The same decision names the production trust
   model, and it is taken before any credential is installed: the environment gives its secrets to
   any approved job on `main`, while the pin, freeze, migration and binding checks run only inside
   `site-deploy.yml`, so an approved job outside it would deploy without them. Either every approved
   production-environment job is trusted to deploy, with the Code Owners' review of the workflow
   files and of what else runs on the runner with the token as the control, or credential release
   must be bound to the intended workflow, which a GitHub environment cannot do (§4.1) and which
   must therefore be built and proven first. The default is the first, stated as such. The second
   holds the rollout until that mechanism exists. Either way the owner's answer is recorded on this
   document before §5 step 7 installs anything. **Third, separate decision:** must a build-to-deploy
   boundary exist before the first production deploy — a second job that deploys an uploaded
   artifact on a fresh runner (§4.1)? Recommend no for the wiki in v0.7, whose allowlist is empty
   today (`package.json:1-31`, no `pnpm-workspace.yaml`, at `65024ec`), so pnpm runs no dependency
   build, and whose lockfile is reviewed, and yes, before any site whose lockfile admits one deploys
   through this caller. 8. **Q4.** Analytics (§7): is per-page traffic counting acceptable on a
   classified wiki, and at what granularity? Default: no per-page or per-reader counting in v0.7. 9.
   **S3's emergency exception.** After restoring and verifying the compatible Worker, may the
   operator temporarily remove **both** required check contexts for **one named, reviewed S3
   revert**, with every other merge held, the review requirement retained, and both checks restored
   before the forward-fix merge? Default: no standing waiver — leave Deploy disabled and ask at the
   event if this has not been explicitly approved (§10).

The editor (§8) and the landing mockup (§1, S5) are the owner's too; each has its own lane.

## 12. What is proven by reading, and what stays a gate

### 12.1 Verified by reading, within these bounds

- **U1 — A git dependency with no lifecycle script installs without a build allowance.** pnpm
  10.34.10's git preparation returns `{ shouldBeBuilt: false }` before it consults the allowlist
  when the package needs no build (https://unpkg.com/pnpm@10.34.10/dist/pnpm.cjs, lines
  104751–104818; 105822–105846, read by review R1). Bounds: the Strata package only, because it is
  the one whose `scripts` this document controls. A dependency that does need a build is
  separately subject to pnpm's policy — a `prepare` script, or a prepublish script with a
  missing `main` file, is what makes it need one (`:104808-104818`) — which is why a site's
  `pnpm-workspace.yaml` is not needed for Strata but is not a claim that no dependency anywhere
  has a build step. Hence no `pnpm-workspace.yaml` in a site (§1).
- **U2 — `"private": true` does not block a git install.** The same file resolves, prepares and
  packs a GitHub dependency with no `private` check (lines 51067–51107, 104756–104770,
  105822–105846); npm documents `private` as a publication guard
  (https://docs.npmjs.com/cli/v11/configuring-npm/package-json/#private). Bounds: install
  eligibility, not byte-identical tarballs, and a workspace importer's `workspace:*` is a
  specifier, not a resolved version — which is why §4 step 4 compares commits, not version
  strings. It is kept (§2.4).
- **U4 — `migrations_dir` inside `node_modules` is found, from the user config.** `d1 migrations apply` does not opt into the redirect (`wrangler@4.172.1 wrangler/src/d1/migrations/apply.ts:38-47,88-109`); config discovery returns the user config unless asked to redirect (`workers-utils/src/config/config-helpers.ts:37-78`); migrations are enumerated from `path.resolve(projectPath, migrationsDir)` (`workers-utils/src/d1-migrations.ts:38-53`), which follows pnpm's symlink. `apply` applies one file at a time and reports a failed file without undoing the ones before it (`apply.ts:222-241`), which is why every prefix must be old-code-compatible; it is not a compatibility probe. Bounds: the stated layout and this Wrangler; the SQL files must be in the packed `files` and the command run from the site with the user config passed explicitly (§2.5).
- **U8 — `astro:routes:resolved` can fail `astro build`.** The build awaits route discovery before
  `astro:config:done` (`astro@7.4.14` `dist/core/build/index.js:95-102`); the hook is awaited and
  a throw propagates (`dist/integrations/hooks.js:30-43,438-446`). Bounds: the interception point;
  the predicate itself is proven by the fixture builds of §6, and the hook cannot report a route
  Astro has already removed (`create-manifest.js:507-525`), which is why §6 reads configured
  redirects separately.
- **U9 — `job.workflow_sha` and the lockfile's commit are comparable.** GitHub defines
  `job.workflow_sha` and `job.workflow_repository` as those of the workflow defining the current
  job (https://docs.github.com/en/actions/reference/workflows-and-actions/contexts#job-context);
  pnpm 10.34.10 puts the full commit in the hosted tarball resolution or in `resolution.commit`
  (`pnpm.cjs` lines 51067–51129). Bounds: the contexts prove the identities, not the protection
  policy, and no cross-organisation run has executed the comparison; §4 step 4 therefore fails on
  an absent field or a mismatch, and §4 step 2 reads the policy from the rules endpoint instead of
  inferring it from `ref_protected`.
- **U10 — `secrets.required` and `--secrets-file` work together on a first deploy.** Deploy adds the
file's values as `secret_text` bindings
(`wrangler@4.172.1 deploy-helpers/src/deploy/deploy.ts:399-422`) before the required-secret check,
which skips supplied names and recommends the file for a Worker that does not exist yet
(`deploy-helpers/src/deploy/helpers/secrets-validation.ts:31-58`). Bounds: this Wrangler's CLI
validation, not an account, a domain or the adapter's emitted config; required-secret validation
establishes neither an actual account's scope nor a successful first install, and the canary of §5.1
settles both.
- **U11 — an empty `environment` input leaves a job without one.** `jobs.<job_id>.environment` takes
  the `inputs` context (https://docs.github.com/en/actions/reference/workflows-and-actions/contexts,
  "Context availability"), so `sync.yml` can pass its input through. Bounds: not verified — whether
  an empty string is taken as "no environment" was read on no page. The S5 canary cannot prove it:
  S5 follows S3 in §10 and runs on the deploy workflow S3 introduces. A disposable probe does,
  before S3 merges: on a scratch repository, a caller workflow that uses the S3 branch's `sync.yml`
  at its exact SHA is dispatched twice, with no `environment` input and with `environment: sync`,
  each passing a token the wiki refuses; each run's job page must show no environment, then `sync`,
  before it fails at the server. S3 does not merge until both runs are recorded in its pull request
  (§3). The probe exercises the input, not the head check, which is a second change to the same
  contract: no run there publishes. That one is exercised by a real call from the supported ref
  before a source moves (§5). A new source makes it with the first sync of step 9, which runs from
  `main`'s head. An existing source cannot: its only caller is push-triggered (§5's block), so no
  dispatch of it reaches the new pin. It adds a temporary caller instead, a second workflow file in
  its own repository, merged to `main` by a reviewed pull request: `on: workflow_dispatch` only; the
  real caller's `strata-sync` concurrency group with `cancel-in-progress: false` and `queue: max`, a
  group scoped to the repository
  (https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax,
  `concurrency`), so the probe queues behind a sync in progress and a push queued after it waits,
  and no revision is applied out of order; `uses: NevrLabs/strata/.github/workflows/sync.yml@<S>`
  with the source's own `docs-dir` and `path-prefix`; `environment:` as the real caller names it, `sync` while the source's token is that environment's and `sync-<site>-<id>-<n>` after a move (§5), and nothing while it is still a repository secret; and a job-level `if:
  github.ref == 'refs/heads/main'`, since a dispatch chooses its ref and the called workflow refuses
  any other. The operator dispatches it once, the run must succeed, and what it published is read
  back against `main`'s head. The pull request that changes the real caller's pin then renames the real caller's workflow file and removes the temporary caller, in the same commit, and records both the dispatch and the readback, so no second
  dispatch path outlives the move. The readback that pull request records is the probe's, made with
  the pre-rotation credential. The old pin's authority is ended and the move proved around this
  dispatch, in the five steps §5 gives: the old caller disabled, the legacy runs drained, and only
  then this dispatch and its readback; then the token revoked and re-issued, the pin changed, and
  one more sync of `main`'s head with the rotated token and a body-and-clearance readback. Until
  that last readback is recorded the source is not moved, whatever the probe showed.

### 12.2 Named gates

| # | Claim | Settled by | Fallback |
|---|---|---|---|
| U3 | `"main": "@nevrlabs/strata/worker"` (a package subpath) works through `wrangler types`, `astro build` and `wrangler deploy --dry-run` with the adapter's emitted config. That is the whole proof, and it is a dry run: a dry run resolves and bundles the entry Wrangler will upload, while a live deployment would add an account and a domain without testing anything more about `main`. A deployment without the site's one-line shim is permitted only for a site whose fixture passes all three on the pinned package and the pinned Wrangler; until then the shim is the default. | A pinned end-to-end fixture in CI, run by the S1 author if anyone proposes using it. | The default: the site's one-line `src/worker.ts` (§2.5). |
| U5 | Which Cloudflare account holds the active `nevrlabs.com` zone (name servers do not say). | The zone's operator, by a readback, before §5 step 2. | No resource is created until it is known. |
| U6 | The least-privilege permissions of the bootstrap credential and of the recurring deploy token (Workers Scripts, D1, R2, Zone and the custom-domain calls `wrangler@4.172.1 deploy-helpers/src/triggers/publish-routes.ts:257-292,384` makes). | The operator, by creating the tokens and exercising each call on the chosen account (§5 step 2). | No recurring token that passes on the minimum scope means stop; the broader bootstrap credential stays operator-only and is never a fallback deploy credential. |
| U7 | The JSDoc `.js` files pass the strict `astro check` in the root project — the package sources' own check (§2.8); the clean consumer's `astro check` and rendered request are a separate gate, not evidence for it. | The S1 author, by CI (§10, S1). | Keep the type in a `.d.ts` beside the `.js` file. |
| U11 | A landing page through `StarlightPage` with `template: 'splash'` renders under `prerender: false` with Strata's middleware, its headers and its CSP. Starlight's splash source supports the route data and the layout without a sidebar (`@astrojs/starlight@0.43.2` `dist/utils/starlight-page.js:54-66,92-108`), which says nothing about this packed site's render, its headers or its inline-hash acceptance. | The S5 author, by the rendered `/` checks of §6 and the `check-site.mjs` run of §5.1 against the git-installed site; the packed shape is the S1/S2 fixture's check, a different proof. | An ordinary Astro page with the same header and CSP gates. |
