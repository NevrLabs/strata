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
through `624382e`. Fix round 9 answers closure review R6 (REVISE) and the owner's decision on it: it
removes the move of an existing sync source and the server change that move needed from this
document, and corrects the rest of that review's list. A second commit of that round answers the
automated reviewer's pass on `f00a442`. Fix round 10 carries closure review R7 (REVISE): its nine
clause replacements, the one structure defect and the two defaults Q-B lacked. A later commit of
that round answers the automated reviewer's pass on `3d45024`.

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

`astro.config.mjs` (the shape of `astro.config.mjs:1-29`, importing the package instead of
`./src/plugin/index.ts`, and A1's `persistState` line):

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

The sample passes the adapter `persistState` from `STRATA_LOCAL_STATE` when it is set and nothing
when it is not, as A1's row has the root config do (`docs/design.md:295-297` at the pin): the local
smoke of §5.1 exports the variable, seeds that path, passes it to every Wrangler `--persist-to`, and
its `astro preview` must read it. A deploy build sets the variable nowhere, so it changes nothing
there.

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
      # Pass each name. The called job resolves its environment value; omitted optional
      # mappings supply no value. No repo/org fallback may exist.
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
    with: { docs-dir: docs/, path-prefix: strata/, environment: sync, main-head-only: true }
    secrets:
      STRATA_URL: ${{ secrets.STRATA_URL }}
      STRATA_SYNC_TOKEN: ${{ secrets.STRATA_SYNC_TOKEN }}
```

A new-source caller opts in to the protected `sync` path, and only a caller that does gets the head
check. The opt-in is one boolean input of the called workflow, `main-head-only`, default `false`: a
caller opts in by passing `main-head-only: true`, and a caller that passes nothing keeps the
workflow as it stands, head check and all. So only new-source callers opt in; existing caller paths,
selectors, pins, credentials and storage are not changed, a caller that follows a mutable ref and a
legacy direct dispatch of `sync.yml` included — `.github/workflows/sync.yml:7-33` at `65024ec` has
both entry points. Nothing incompatible is shipped at a ref an existing caller can select: the
change is the opt-in itself, on the same workflow, so no separately selectable workflow is needed;
and no server change is part of this lane.

On every attempt of an opted-in caller's publishing job, the job reads the caller's `main` head as
its first step, as §4.1 step 2 does: `git ls-remote --exit-code` of `refs/heads/main`, with a
caller-scoped read-only credential where the caller's repository is private, since the anonymous
read of step 2 needs a public one. It requires exactly one answer — one line whose ref is exactly
`refs/heads/main`, since another branch, a tag or a pull request can point at the same commit,
carrying one valid 40-hex SHA — and that SHA equal to `github.sha`; its own ref must be
`refs/heads/main` as well. A read that fails, no line at all (`--exit-code` exits 2 when no ref
matches, https://git-scm.com/docs/git-ls-remote), more than one line, a malformed SHA or a mismatch
refuses the job before its first write. The check cannot be a caller's prerequisite job: re-running
a failed job does not re-run one that passed, and an older attempt would then publish after a newer
sync. The opted-in gate refuses a stale or wrong-ref attempt before it sends anything; it does not
order already-sent requests, and no refusal recalls a request an earlier attempt of that job already
sent. Admission observes a moment: the comparison is made when the job starts, and it is not a
guarantee that `main` cannot advance while an admitted job runs or that any request already sent is
ordered.

`concurrency` holds the repository's syncs to one at a time, so two jobs never write at once — a
guarantee about jobs only: a request a job has already sent is not stopped when that job ends, and
the stock receiver orders no requests (below). Each concurrency group has its own limit, and neither
changes the other. The called workflow's own group stays as it stands, `strata-sync-<repository>`
with nothing cancelled (`.github/workflows/sync.yml:49-51` at `65024ec`), so a direct dispatch and a
caller that names no group are serialized too; it keeps its default single pending slot — at most
one run pending, and a run queued in it cancels and replaces the one waiting there, a direct
dispatch or a groupless caller included
(https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax,
`concurrency.queue`). The caller's group keeps the waiting sync: GitHub replaces a group's pending
run whenever another run is queued in it, a re-run included, so a stale re-run would otherwise leave
the current content unpublished after its refusal. `queue: max` lets the waiting runs queue instead,
first-in-first-out by the time each started waiting, an order GitHub does not guarantee, which is
why the head check stays. That queue holds at most one hundred waiting runs, and a run that finds it
full is cancelled. The caller group's max queue does not change the callee's existing single pending
slot: it does not promise that a run queued at the callee's group survives a direct dispatch or one
from a caller that names no group. A lost or cancelled head stays unpublished until a valid
current-head run succeeds: should the cancelled run be the current head's own, the current content
stays unpublished until that run is re-run or the next push comes. §5 item 10's acceptance verifies
the run that exists; it shows neither a queue overflow nor a stale-ref refusal. `actionlint` 1.7.7
rejects the `queue` key (`rhysd/actionlint#657`), so the lint allows that one key alone, by name —
the waiver suppresses only that exact unsupported-key diagnostic, and the linter neither understands
the key nor skips it on its own — and GitHub's own validation of the workflow is the check that
counts, made on the same YAML the lint read, unchanged.

The refusal changes the contract only for a caller that opts in: the workflow as it stands publishes
whichever ref it runs on, a push to any branch or a manual dispatch of one, and the opted-in one
publishes `main`'s head only. A caller that does not opt in — every existing one, by a mutable ref
or by a direct dispatch — is unaffected, and no existing source is moved by this design (below). The
push route is unchanged and so is the stock receiver: it enforces no order between two requests that
reach it, and this document does not claim it does. The head check orders jobs, which is what a
site's own syncs need; it is not an ordering protocol for requests already sent. An opted-in stale
or wrong-ref attempt is refused at admission. Concurrency bounds admitted jobs, not requests already
sent: a request of a job that ended — one that timed out or was cancelled after sending it — can
still write after a newer run has published; a delayed push or finish can replace body or clearance
from a newer run, or archive pages it added — the archive is decided by page, source and origin path
and not by revision (`src/store/sync.ts:212-226`), and the empty-source guard stops only a total
archive. Nor is a failed current-head run harmless: it can publish some chunks and stop before its
finish rounds, which archive the pages the reviewed revision removed
(`scripts/strata-sync.mjs:124-141`, `src/plugin/routes/push.ts:191-254`), so such a page stays
readable at its old clearance until a later current-head run completes. No elapsed-time bound or
request-order fence is established, and the next push is not a guarantee of repair. After known
outstanding work settles, a successful current-head rerun with the inventory and reader readback is
recovery evidence, not a fence. A sync that failed or was cancelled is therefore re-run from the
current head before anything else is published, and the rerun's own success line is not the proof:
the finish rounds and the reader readback of §5 item 10 are repeated for it, and a page the
inventory no longer lists may remain readable: a nonempty finish can archive it, and nothing else
this design runs withdraws it — the product has no operator withdrawal for a repo-owned page (below)
— and a completed job alone does not prove the archive, so where the rerun leaves such a page
readable the withdrawal stops, and the same withdrawal stop applies where a nonempty rerun leaves
pages still readable. The owner's acceptance of this residual is recorded before the first
production source is created, or that source is left off (§5 step 9, §11 Q-R).

**An empty inventory is a withdrawal the product has no operation for.** The source is created
without `allow_empty`, so it refuses an empty tree: the client's finish request carries an empty
paths list and is answered `400` (`src/plugin/routes/push.ts:205-209`), the client reports the
failure and exits non-zero (`scripts/strata-sync.mjs:6,130-141`), and no finish proof exists. There
is no supported way to archive those pages by hand either: `archivePage` answers `409 this page is
synced from git and read-only in Strata` for a repo-owned page (`src/store/write.ts:368`, the rule
stated at `:354-358`), reached by `POST` `/_strata/edit/write/<path>` with `action: 'archive'`
(`src/plugin/routes/edit-write.ts:81-83`), and this public-only design does not inject the editor
route at all (§5). The only supported withdrawal of a repo-owned page is a sync's finish round:
`archiveRepoPages` (`src/store/sync.ts:212-226`), driven by the paths list of a non-empty sync
(`src/plugin/routes/push.ts:191-254`), where an empty list is refused (`:205-209`). So for an empty
intended inventory, or a missing `docs/` directory confirmed to represent an authorized empty one,
there is no successful finish proof and no withdrawal this design can perform: acceptance is not
recorded and the pages stay readable until a non-empty current-head sync completes and its finish
archives them. A separately reviewed, audited, source-scoped operator withdrawal procedure is a
change of its own and is not in this design; do not set `allow_empty`. Proceed only under such a
procedure, after prior publishing work is proven settled; check the current head and the intended
inventory there and verify the withdrawn pages are absent with the applicable readers, and record
the per-page readback. Until those conditions hold, stop without recording acceptance: a revoke,
`archivePage`'s web archive and a green run are not proof. No fence is implied. A request of a job
that ended can republish an archived page of the same source — `upsertRepoPage` sets it `published`
again (`src/store/sync.ts:194-199`) and the unchanged-file skip applies only while the page is not
archived (`src/plugin/routes/push.ts:141-150`), the same source's upsert being no archival — so a
withdrawal is called complete only after the site's sync runs are read to a terminal state and no
sync is in flight (the census of §4.1 step 9, on the `sync` workflow), the pages are read back as
archived before the per-page record is written and again before any later publication, and, where
the inventory stays empty, the source's token is revoked first: a push request then fails
authentication (`src/store/sync.ts:380-400`). Content that returns is published by the same source,
never by a new key — a page belongs to the source that created it (`src/store/sync.ts:124-136`) — so
its token is restored by §5 step 9's recovery path, the repeat that rotates the revoked row (`200`,
`rotated: true`, the same id). Q-R (§11) names this residual; a source whose owner has not accepted
it is left off, as Q-R says. The source keeps `allow_empty` unset; an empty first inventory is
refused the same way before any source is created.

A new source opts in and needs nothing more. Its token is installed in a `main`-restricted
environment whose rule is read back first, its caller passes `main-head-only: true` beside
`environment: sync` (both §5 step 9), and its first sync, made from `main`'s head, is proved against
the approved inventory and read back (§5 item 10).

**An existing source is not moved by this design.** A caller already on the previous pin — the
wiki's own, and any other — keeps that pin, its token and its secret where they are, and its syncs
run as they do today. Existing reusable and direct callers keep their current selections,
credentials and behavior; moving one is a separate design, and no server change is in scope. That
change alters an installed route, the schema, its transactional writes, the client's wire format and
the emergency path at once, and has to be designed, reviewed and proven together, in a sync-source
lifecycle change of its own, before any existing source is moved — with a revoke and a re-issue that
name the generation they mean, and writes conditional on the credential a request authenticated
with; until then moving one is unsupported, and no procedure in this document moves one, because a
procedure is not a fence. A second site's source is a new source and needs none of this: each site
has its own database, so a source's id is unique to it, and each repository its own `sync`
environment.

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

`dependencies` and `devDependencies` stay as they are (`package.json:15-30`); `astro`, Starlight and
the adapter remain dependencies of the root while it is an install, and also become peers. `files`
gains `scripts/csp-hashes.mjs`, because a consumer's own check needs the same hash comparison the
smoke runs and cannot import it, and `scripts/deploy-preflight.mjs`, because the deploy's preflight
runs from the installed package (§4.1 step 7) and cannot import it from a checkout it does not have.
`eslint.k1.mjs` is packed too, because a site's own ESLint config imports the K1 block from the
installed package (§3, §5.1). **`"private": true` stays** (`package.json:4`): it is npm's guard
against publication ("npm will refuse to publish it", same page), it does not stop a git install
(U2), and it is dropped only when publication is authorised on purpose. `src/env.d.ts` loses its
first line (`src/env.d.ts:1`, a reference to the repository's own `.astro/types.d.ts`, which does
not exist inside `node_modules`) and gains `/// <reference path="./virtual.d.ts" />`, so the one
`./env` entry carries the ambient types: `src/env.d.ts:4-24` declares `App.Locals` and the optional
`OPERATOR_TOKEN` on `Cloudflare.Env`, which is not a complete site or Workers binding declaration —
the site's bindings come from its own `wrangler types` output — and `src/virtual.d.ts:2-7` declares
`virtual:strata/config`. The root install keeps its generated types through `tsconfig.json:3`, which
includes `.astro/types.d.ts` itself.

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
   removed once the release that adds it has merged, applied or not, so one name is one SQL. The
   rule starts at merge: a package that was installed from a tree before its final commit is not
   made immutable retroactively, because nothing merged ever carried that tree. S1 adds to `ci.yml`
   the check that enforces the rule, and no pin may rely on the rule until that check is required in
   CI. The check runs on the exact merge candidate — the tree the pull request would merge, not its
   branch tip — against the current protected base, and it is re-run whenever that base changes.
   Renames are detected first, in the unfiltered diff of the whole tree and before any path filter,
   with rename detection on — without it no renamed entry appears
   (https://git-scm.com/docs/git-diff, `--find-renames`, `--diff-filter`) — so a rename is seen and
   never filtered out. Then every pre-existing entry under `migrations/` is compared by path, blob
   and file type, and the only additions the check permits are new regular migration files — a path
   added and then modified inside the same pull request is one, since nothing merged carried it. A
   pre-existing path whose blob differs from the base's, a deleted path, a rename into the subtree,
   a rename out of it and a stale base — a base that moved under the candidate and would change an
   already merged path, as two pull requests adding the same path do — each fail it, and those five
   are its fixtures. It is a check on Git paths, blobs and file types and on nothing else:
   `migrations_dir` and its pattern, and the proof of which files the installed package carries, are
   read separately (below, §4 step 9, U4).
2. **A migration-bearing release is compatible with the actual running release**, not merely with
   N−1, and that is proved on one database migrated to the running release's schema: the old
   release reads and writes through every remaining prefix, the new release reads the rows the old
   release wrote there — the old release serves until activation and goes on writing — and writes,
   and the old release reads and writes again where a version rollback is promised. Every prefix
   matters
   because the deploy applies the files before the new Worker is live and Wrangler applies them
one at a time, so a failure leaves the earlier ones applied
(`wrangler@4.172.1 wrangler/src/d1/migrations/apply.ts:165-177`, `:222-241`).
3. **The supported upgrade edges are named.** A deploy from a running release on that list proceeds;
   a direct upgrade from any other release is refused, and goes either through the supported
   intermediate release or through a separately approved maintenance window with traffic stopped and
   a rehearsed restore.
4. **Additive DDL is a technique, not the criterion.** Expand and contract across releases is sound
   and is preferred. A new constraint, a trigger, a backfill or a new meaning for an existing column
   can break the old code while only adding. This document adds none: its slices add no migration of
   their own, and the two they depend on are the admin design's (`0009`, `0010`).
5. **A release that adds no migration applies none.** It verifies the ledger instead and fails on
   any pending file (`migrate: false`, §4 step 9) — Wrangler's `apply` is never its path.
6. The set a release adds is derived at implementation time from `migrations/`, not from this
   document (A2 adds `0009` and `0010` before S3, §10).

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
- **What a consumer sees** of the package is its declarations, not its sources: `./env` resolves to
  `src/env.d.ts` for `App.Locals` and `Cloudflare.Env`, and that file references `src/virtual.d.ts`
  for `virtual:strata/config` (§2.4). The package's runtime files ship as JavaScript with JSDoc
  (§2.2) plus the `.ts`/`.astro` sources Vite compiles (§2.3); their own type-correctness is the
  root project's business, not a site's. The public entry is JavaScript, and a strict TypeScript
  consumer resolves a package's types from a declaration file, not from JSDoc in a JavaScript file
  it does not include, so importing `strata` is TS7016 there: `"."` therefore maps to a `types`
  condition, `./src/plugin/index.d.ts`, beside the `default`, and that declaration is the compiler's
  own emit for the implementation: `scripts/declaration.mjs` asks it for the declarations of
  `src/plugin/index.js` alone — its JSDoc and its signatures, and nothing the modules it imports
  declare — and `scripts/guards.mjs` fails when the committed file is not byte for byte what it
  emits, so no name and no signature can drift and the rule reads as "regenerate and compare".

Two gates, named separately: **the package's sources pass the root check** (U7, S1), and **a clean
consumer passes `astro check` and a rendered request** — the S1 tarball fixture and the S2 fixture
builds, and after S3 the wiki in its own directory — which bound the proof of the declarations: the
root check reads the implementation through its JSDoc, and the clean consumer checks its own typed
usage of the declarations and the rendered request. Neither compares every public signature, and no
type-equality test is added. The git-installed site check of §5.1 is a third, different check, not
this one. Including site types in a check has never proved the package's sources, and this document
stops implying it.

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
| `.github/workflows/ci.yml`, `deploy.yml` | pnpm from `packageManager`, Node `22.23.5`, frozen install; `ci.yml` also gains §2.6 rule 1's check: the exact merge candidate is compared with the current protected base, renames detected in the unfiltered tree diff, then every pre-existing path, blob and file type under `migrations/`, with new regular files alone permitted | the check's five fixtures — a changed blob, a deleted path, a rename into the subtree, a rename out of it and a stale base that would change an already merged path — each fail it; it is required in CI before the first pin may rely on the rule |
| new `eslint.k1.mjs` | the root's K1 block (`K1`, `D1_SYNTAX`, `ENV_IMPORT`, `eslint.config.mjs:4-21`) moves into it; the root config imports it, and the package exports it as `./eslint/k1` and packs it in `files` (§2.4) | the K1 fixture proof (`scripts/guards.mjs:47-69`) is unchanged and runs through the imported block |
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
| `.github/workflows/sync.yml` | gains two optional inputs: `environment` (string, default empty), which its job sets as `environment: ${{ inputs.environment }}`, and `main-head-only` (boolean, default `false`), the opt-in of §1. A caller that passes neither must be unaffected, head check and all — U12, unverified before S3 and proved by a disposable probe before S3 ships it (§12.1). Only an opted-in caller's publishing job gains, as its first step and on every attempt, the check of §1: exactly one valid `refs/heads/main` SHA equal to `github.sha`, and its own ref `refs/heads/main`, or the job ends before its first write. An existing caller — by a mutable ref or by a direct dispatch — passes nothing and keeps the behaviour it has (§1) | the example site's sync token sits behind a `main`-restricted environment (§5 step 9): a repository secret is readable by any same-repository pull-request run |
| `.github/workflows/ci.yml` | below; §2.6 rule 1's check is already in it from S1 (the S1 table above) and is not changed here | — |
| `scripts/smoke.sh` | addresses its inputs from its own location: `ROOT=$(cd "$(dirname "$0")/.." && pwd)`, then `$ROOT/test/fixtures/seed.sql` and `$ROOT/scripts/csp-hashes.mjs` (`scripts/smoke.sh:15,213` are relative paths today); A1's `--persist-to` isolation stays; its Wrangler commands name the D1 database `strata-wiki` and the R2 bucket `strata-wiki-files` (`:15,19,194`), which are the names behind the Worker's `DB` and `FILES` bindings (`wrangler.jsonc`), so the move keeps both names in one place; every Wrangler command keeps A1's `--persist-to` | every existing assertion is kept; CI calls `bash ../../scripts/smoke.sh` from `sites/wiki`; and A1's two later checks, a port taken from `STRATA_SMOKE_PORT` and a who-answers probe before any check (`docs/design.md:311-322` at the pin), which A1 adds to the script before S3 (§10's order) and S3 carries; the script at `65024ec` has neither (`scripts/smoke.sh:8`, `:29-32`) |
| `scripts/guards.mjs` | `sources` (`:24`) becomes one site-owned scope when S3 gives the guard a site root as an argument (§5.1): every script file under that root, site-relative — the whole site, for the root install (`src/` under the repository root), the wiki (`sites/<name>/`) and a standalone site (`../site`) alike, because every path is normalized against the verified root before any predicate tests it — except the one named exclusion set, `node_modules`, `dist`, `.astro`, `.wrangler`, `.worker-snapshot`, `public` and the generated declarations (`worker-configuration.d.ts`), which the lint below reads as its ignores; the site's `astro.config.mjs` included as the root's is, its frontmatter scanned as every `.astro` file's is; the K1 scan's path predicate (`:73`, `path.startsWith('src/')`) stays for the root's own sources, with the exceptions of `:72`; a site has no such restriction — every site-owned script file inside the scanned scope is scanned, `src/pages/x.astro` and `lib/db.ts` alike, because a page can import a module from anywhere in it, and the exceptions are matched against the site-relative path; the K12 scan's extension filter (`:39`, `ts\|mjs\|astro`) becomes every script extension of `eslint.config.mjs:16` plus `astro`, and that scan carries A2's scan of the publication table and A5's whole-file `INSERT INTO audit` rule over the site scope, whole-file as they are here (admin §12.11, the A2 and A5 rows); a new self-check runs both predicates over three fixtures read as site paths (`test/fixtures/site-k1.astro` as `sites/wiki/src/pages/k1.astro`, `test/fixtures/site-k12.js` as `sites/wiki/src/k12.js`, `test/fixtures/site-k1-outside.ts` as `sites/wiki/lib/db.ts` — a module outside `src` that reads `env.DB`) and fails unless all are reported, the outside one by the guard for its own rule and by the site lint of §5.1 for `no-restricted-imports` — each fails it for its own rule, and neither is accepted as proof of the other; the K1 frontmatter scan gains a predicate that fails any import from `cloudflare:workers`, with `test/fixtures/site-k1-alias.astro` as its negative | the K1 fixture proof (`:47-69`) unchanged; the new self-check is the negative fixture for site code |
| `eslint.config.mjs` | `files` (`:52`) adds `sites/**/*.${EXT}` — the whole site tree, not `src/**` alone, because a page can import a module from anywhere in the site; ignores (`:25-34`) add the same named exclusion set, site-relative — `sites/*/public/**`, `sites/*/dist/**`, `sites/*/.astro/**`, `sites/*/.wrangler/**`, `sites/*/.worker-snapshot/**`, `sites/*/worker-configuration.d.ts`, `node_modules` being ESLint's own default — the one set the guard reads, so neither scans what the other excepts; its K1 block (`K1`, `D1_SYNTAX`, `ENV_IMPORT`, `:4-21`) is not in this file any more: S1 moved it to `eslint.k1.mjs` (the S1 table above), which this config imports and the package exports and packs as `./eslint/k1`, so a site imports `@nevrlabs/strata/eslint/k1` (§2.1, §2.4) | K1's lint rules then apply to every script file of that scope, wherever a page imports it from (§5.1) |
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
the caller maps each secret name into `workflow_call` and the callee's job supplies the environment
the values resolve from
(https://docs.github.com/en/actions/how-tos/reuse-automations/reuse-workflows, environment secrets
in a reusable workflow). The mapping's contract is the caller comment's of §1, in full: pass each
name, `X: ${{ secrets.X }}`, which a caller may do for a name that exists only as the called
environment's secret; the called job, which sets the environment, receives that environment's value,
and an environment secret takes precedence over a repository or organisation secret of the same
name; an optional mapping the caller omits supplies no value and the run shows no error for it, so
it is step 7's preflight, not the mapping, that fails a deploy lacking a value it needs; and no
repository or organisation secret of a mapped name may exist, because `pull-request` holds none, and
where the called job's environment has none — that arm — a same-named repository or organisation
secret is what the caller's `${{ secrets.NAME }}` passes and the job receives. A calling job cannot
itself select or read an environment's value. This is §11 Q-B's default; if the owner instead
designates every workflow author a production operator, the security claim changes with the storage,
not only the storage. The environment does not bind its secrets to this workflow: any job on `main`
that names `production` and receives the approval can read them, with none of the pin, freeze,
migration or binding checks of this gate; a credential-retirement hold therefore has to cover them
all (§5), not this workflow's freeze alone. Workflow identity is therefore the reviewers' to
enforce, and this design says so rather than implying a control GitHub does not offer: a change
under `.github/workflows/` that adds or edits a job naming `production` is a deploy change and is
reviewed as one, and the repository's ruleset requires the Code Owners' review for that path and for
everything else that executes or selects tooling under the Cloudflare token, as §5 step 4 lists it
before any credential is installed: the `CODEOWNERS` file itself, `scripts/deploy-preflight.mjs` and
`scripts/check-site.mjs` with the modules they import, the selected workspace and site manifests
(`package.json`, `pnpm-workspace.yaml`, `sites/*/package.json`) — the site-local configuration
included — the tool configuration (`astro.config.mjs`, `eslint.config.mjs`, `eslint.k1.mjs`) and the
lockfiles (`pnpm-lock.yaml`, `sites/*/pnpm-lock.yaml`), which select the Wrangler and the adapter
the steps call — a script-only change can alter credential handling or a binding check as surely as
a new job can, and so can a lockfile. An administrator's read again, named beside the bypass-list
read in step 2. The token's least privilege (U6) bounds what such a change could do; it does not
make that change this workflow. The code that is deployed receives the Worker secrets at run time
whatever the path rule says; it is trusted by the review every change to `main` receives, as all
deployed code is. Cloudflare bootstrap credentials stay separate (§5 step 2).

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
   `github.repository` — into the commands; no context is interpolated into shell source. Step 2 and
   only the GitHub reads in step 9 set `GH_TOKEN: ${{ github.token }}`; build and Cloudflare
   commands do not. The private-repo path authenticates its `git fetch` and head read without
   persisting a credential.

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
     `gh api "repos/${GITHUB_REPOSITORY}/commits/${GITHUB_SHA}/pulls"` must return exactly one pull
     request, merged into this repository's `main`, whose recorded merge commit equals `github.sha`,
     and GraphQL must show that pull request with `reviewDecision: APPROVED`. The approval must also
     cover the revision that merged: among that pull request's reviews
     (`gh api --paginate "repos/${GITHUB_REPOSITORY}/pulls/<number>/reviews"`, listed in
     chronological order: https://docs.github.com/en/rest/pulls/reviews), at least one `APPROVED`
     review has a `commit_id` equal to the pull request's `head.sha`, the last revision before it
     merged, and is a current decision: not dismissed after it was given, and not superseded by a
     later decision of its own reviewer — an approving review, or one that requests changes. The
     latest effective decision is what counts, per reviewer: a later informational comment
     (`COMMENTED`) or a review left pending is no decision, and neither cancels that approval nor
     adds one (https://docs.github.com/en/rest/pulls/reviews, "Create a review for a pull request":
     `APPROVE`, `REQUEST_CHANGES` or `COMMENT`, left blank for `PENDING`). So the gate requires a
     current, eligible, non-dismissed approving decision at the exact PR head as well as the
     aggregate `APPROVED`; only such an approval is evidence, and the branch rule remains what makes
     its author eligible. `reviewDecision` alone is the pull request's aggregate state: where the
     ruleset keeps stale approvals, a push made after an approval leaves it `APPROVED` for a
     revision nobody reviewed, and the production environment's approval does not establish review
     of the change either. Errors, null, a wrong base or an ambiguous association fail closed. Use a
     merge method for which a disposable reviewed PR proves that identity and the approvable
     post-merge state. A pull request does not make this check: its `github.sha` is its own merge
     commit, tied to a pull request that is open and merged into nothing, so the check could not
     pass there. That arm's proof is the build and the dry run that follow; the identity is read
     when the merge commit is deployed.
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
     `pull_request`). A private repository would need a read-only token, which Q-B decides; its
     default keeps a private deploy off until that token is approved and the environment controls
     are proven (§11).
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
   resolution of `@nevrlabs/strata` must name that same full commit — in its hosted tarball URL or
   in `resolution.commit` (U9) — or the job fails, also when the entry or the field is missing. If
   it is the caller's own repository (the wiki): `job.workflow_sha` and `strata-commit` must both
   equal `github.sha`, and the importer's specifier must be `workspace:*`; that specifier is not a
   resolved version, so the proof is the commit identity of the run itself. Read the actual site
   importer in the frozen lockfile, not a string somewhere in YAML: a Git install needs the expected
   repository and the full commit, and the workspace install needs the resolved `link:` to this
   checkout root as well as `workspace:*`. Then set `STRATA_SHA` from the verified full commit on
   both arms; it exists only from here on, and the steps before this one read the input
   `strata-commit`, which is not yet verified — `STRATA_SHA` is not the pre-install input.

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
   pull-request arm in `--plan` mode. This step's `env` holds exactly the six Worker/App names and
   the two Cloudflare names; nothing else. A value the environment retains for a name the candidate
   does not take is therefore present in this step's environment; the preflight evaluates only the
   names the candidate takes, and that — present, used by nothing — is what "not read" means
   throughout this section. It runs the packaged preflight from the selected site, including its
   workspace link, resolving Wrangler from that site's pinned installation:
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
   - compares Worker `name`, and, for every `d1_databases` and `r2_buckets` entry of both files, its
     `binding` with its `database_name` and `database_id`, or with its `bucket_name` and
     `jurisdiction` — `DB` and `FILES` being selected by binding name and each required to be named
     exactly once in each file: an absent name, or a second entry of that name, fails there — absent
     is the default (`workers-utils/src/config/environment.ts:1293-1294`), and one account may hold
     two buckets of one name, one per jurisdiction; and the selector the D1 commands of step 9 are
     given, `DB`, is resolved as Wrangler resolves it — the first entry of the raw config whose
     `binding` or whose `database_name` equals it
     (`wrangler@4.172.1 wrangler/src/d1/utils.ts:15-38`) — so every other entry that can match `DB`
     by either, a missing `database_id` and any lookup that falls back to the D1 API for an id
     (`:41-57`) are refused: a `DB` unique by binding is no proof that the command line's `DB`
     resolves to it — the resolved deploy account for each file (the file's `account_id` when it
     sets one, otherwise the supplied account, in that order at `user/user.ts:325-355`), the exact
     `secrets.required` set in both, and `migrations_table`: in both files it must be
     `d1_migrations`, the one table step 9 reads by name. Wrangler lists and applies against the
     table the config names (`wrangler/src/d1/migrations/helpers.ts:109-110`) and creates it when it
     is missing (`:146-153`), so a config that named another table would create that one on an
     existing database before the pending-file check refused the release. A difference fails the job
     with both values named. What the migration check compares is not a literal equality of the raw
     and the emitted path: it is the effective database — the account and the `database_id` of the
     `DB` binding — the effective directory and pattern that `list` and `apply` will enumerate
     (`workers-utils/src/d1-migrations.ts:38-53`), and the actual ordered list of files that
     enumeration yields, with their Git blob ids (`git hash-object --no-filters` of the installed
     files, hashed as they are, with no attribute filter and no end-of-line conversion:
     https://git-scm.com/docs/git-hash-object, `--no-filters`), which must equal the verified
     package inputs of steps 2 and 4 — the names and blob `sha`s read at the pin, Wrangler's own
     enumeration and order used on both sides; equal names and an equal pending list prove nothing
     about the bytes being applied. Any mismatch is rejected before any initialization, apply or
     upload, and each write boundary of step 9 repeats the check with its rechecks.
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
     emitting an empty or undefined value. `--plan` verifies every predicate that needs no value,
     including that the emitted asset and entry files exist, and prints only the names it checked;
     on the deploy arm, without the flag, the same run adds the value and account predicates and
     fails before any Cloudflare write. The value predicates — the App trio's and the sign-in
     pair's, the session secret's length included — are tested in the canary of §5.1 against
     populated environments on a disposable site, in both modes; a secret-free `--plan` run, a lint
     or a pull request exercises the name predicates alone and is never cited as their proof.
   - Steps 9–11 use this same account, name and config.

8. **Secrets file.** Under `umask 077`, Node writes `$RUNNER_TEMP/secrets.json` with
   `JSON.stringify` from the step's `env` (no shell interpolation of a value), with exact target
   names, and with what the candidate takes and nothing else — the list step 7 named, never which
   names the environment happens to hold: `OPERATOR_TOKEN`, and, when the candidate takes the
   sign-in pair, `OIDC_CLIENT_SECRET` and `SESSION_SECRET`; and, when it takes the App trio,
   `STRATA_GH_APP_ID` → `GITHUB_APP_ID`, `STRATA_GH_APP_PRIVATE_KEY` → `GITHUB_APP_PRIVATE_KEY`,
   `STRATA_GH_INSTALLATION_ID` → `GITHUB_INSTALLATION_ID` (the mapping of `deploy.yml:83-85`). A
   value set in the environment for a name the candidate does not take does not put that name in the
   file: retention of an existing value is allowed even while the value is present, and the file
   never carries it. Names not applicable are omitted from the file, never written empty. Applicable
   is what step 7 named for this candidate: the names its `secrets.required` lists, and the App trio
   of a pull site. This step's `env` holds the six Worker/App names, so a value the environment
   retains for a name the candidate does not take — the sign-in pair on a site's first public-only
   release, for instance — is present in the step's environment; the step does not use it and does
   not write it to the file, and it stays where the serving version uses it. Which names the
   environment holds is not which names the candidate takes. GitHub refuses repository secret names
   that start with `GITHUB_` (https://docs.github.com/en/actions/reference/security/secrets,
   naming); `scripts/guards.mjs:82-84` explains our own mapping and `:85-91` checks it, which is not
   the authority for the rule.

9. **Head re-read, then the database.** Still on the deploy arm, with the two Cloudflare names in
   scope and `GH_TOKEN` set only on the reads that call GitHub. Re-read `refs/heads/main` as in step
   2 and require `github.sha` again: another push may have landed since the gate. A re-run cannot
   evict the release waiting for that head: GitHub replaces a group's pending run whenever another
   run is queued in it, a re-run included, so the group takes `queue: max` and the waiting release
   stays queued; runs then start first-in-first-out by the time each began waiting, an order GitHub
   does not guarantee, and this check refuses the stale one. Then, before anything is applied. The
   reads of this step are ordered, and each comes before the next: under the reserved, drained
   writer hold — stated once below — the exact serving version, or the scoped no-serving baseline of
   a first install, is verified first; then the immutable owner/resource target, the serving
   version's database and attachment bucket or the file that authorized a first install; and only
   then is any ledger read. The handoff's listing and ledger rules inside the first bullet are
   applied in that order, never ahead of it:
   - **The running release is read.** `pnpm exec wrangler deployments status --json --name <worker>
     --config <config>` gives the serving deployment and the version at 100 percent, and `pnpm exec
     wrangler versions view <version-id> --name <worker> --config <config> --json` gives that
     version's tag, `strata-<site 12 hex>-<strata 12 hex>`: its last 12 hex are the Strata commit it
     was built from and its first 12 hex the site commit (the tag of step 10). The read must be in
     the same account and config step 7 resolved. A version deployed before this design has no such
     tag: the operator identifies the actual serving version ID and matches it to that deployment's
     evidence and full source commit; the latest CI summary alone is not identity. A first deploy
     has no serving version, and `deployments status` answers "The Worker <name> has no
     deployments." only after a successful deployments query returns an empty array
     (`versions/deployments/status.ts:55-69`,
     `deploy-helpers/src/deploy/helpers/versions-api.ts:58-83`). A truly nonexistent Worker's API
     response is not proven by that branch, so the empty baseline is accepted only from that
     documented outcome on a disposable first install; any other status or authentication error
     stops the release before any migration is applied, and stays fail-closed until the S5 canary
     verifies a documented, scoped no-Worker result on a fresh install. Those are two different
     reads, and neither stands for the other: a Worker that exists and has no deployment answers the
     documented message, and a Worker that does not exist answers what the canary recorded verbatim,
     code and text. Each write boundary of this step repeats the read its baseline needs — a first
     install its no-deployment or no-Worker read, an ordinary release its serving-version read, as
     the write-boundary bullet below says — and a deployment, or a Worker, where the baseline had
     none ends the release there. **A production first deploy is authorized in the release itself:**
     its pull request adds `deploy/first-install`, read from this release's commit like the two
     files below and naming the Worker, the account, the D1 id, the attachment bucket and its
     jurisdiction step 7 resolves, which must equal them; without that file no release is a first
     deploy. With it the baseline is accepted from the `deployments status` read only, and only as
     the documented no-deployments message after a successful query or the not-found result the
     canary recorded verbatim, code and text. An authentication or permission error, a timeout or
     any other status stops the release and is never read as an empty baseline; provisioned D1 and
     R2 then wait, as they are, for the cause to be fixed. The operator may create the Worker
     beforehand with a version and no deployment — `pnpm exec wrangler versions upload` with the
     site's `--config`, unexecuted at the time of writing — so that the first read is the documented
     message. Which run may resume an authorized first install that stopped after applying some or
     all of its files is decided by one record the gate can read: in the history arm, `main`'s
     verified append-only first-parent line; in the record arm, the separately authorized persistent
     record below; the pull-request arm's dry run does not enter this step. Step 1's clone is one
     commit deep, so the handoff first fetches the first-parent line whole under an explicit
     refspec, `git fetch --unshallow origin refs/heads/main:refs/remotes/origin/main`, with the
     credential passed to that one command and never persisted in the checkout, which step 1 keeps
     free of one: for a private repository that is the read-only token Q-B agrees — by Q-B's default
     a private deploy stays off until it is approved (§11) — and a public one needs none. It
     validates the ref before it traverses any history — the tip it fetched equals the `main` head
     this step re-read, and the repository is no longer shallow (`git rev-parse
     --is-shallow-repository` answers `false`) — and holds `refs/remotes/origin/main` immutable for
     the step; nothing fetches into it again. Before that history is used at all, `main` is verified
     to be append-only by rule: an enforced rule against force-pushes and deletion on `main`, read
     by an administrator together with its empty bypass list (§4.1 step 2), because a complete
     fetched ref proves neither that no rewrite happened before the fetch nor that an authorized
     marker was not replaced — or, where that cannot be verified, an expressly authorized,
     persistent recovery record naming the owner and the target. Then the fixed marker is looked for
     in the tree of every commit on the fetched first-parent line and in the tree of that commit's
     first parent, where `<path>` is the site's fixed path to the marker: `deploy/first-install` at
     a root install, `sites/<name>/deploy/first-install` in the workspace. Each tree is read as a
     tree — the entry's mode and blob, a symlink never followed — so an addition, a modification, a
     removal and a type change are each seen, where a path filter on added and modified entries
     alone (`git log --first-parent --diff-filter=AM -- <path>`) leaves removals and type changes
     out (https://git-scm.com/docs/git-diff, `--diff-filter`). In verified append-only history the
     oldest regular introducing marker supplies the owner SHA: the oldest commit whose tree
     carries the marker as a regular file where its parent's tree did not, added it, and that
     commit is the release that owns the install. That is the history arm. In the record arm the
     separately authorized, persistent record — and not the oldest entry of a history that could
     not be verified — alone supplies the owner's exact SHA, the target and the immutable evidence
     resolvable from it, for any identity the fetched history no longer contains; a record whose
     named identity or immutable evidence cannot be resolved stops the release. That
     record is kept for as long as the repository is, where a workflow's run records are deleted
     after their retention. The marker's path is fixed and normalized per site, never a second
     spelling of it; a path relocation of an active install is refused unless a separately
     authorized, persistent recovery record names the owner and the target, and a `main` history
     that is not append-only — a force-push, a rewrite — is refused unless the rule or the record
     above holds, because inspecting rewritten history cannot give a removed owner back. Identifying
     the owner and asking whether the owner's SHA can ever be run are two different questions, and
     the listing answers only the first. A two-parent merge or a squash that brings the marker makes
     the merge commit itself the first-parent addition, and that commit is `main`'s head, so the
     recognized deploy SHA is the marker-introducing commit. A rebase merge that leaves the marker's
     commit below `main`'s head makes the recognized deploy SHA a successor, which the rule below
     refuses, and the owner can never run as itself; a one-commit rebase, which leaves that commit
     as `main`'s head, is not excluded where the rehearsed identity holds. So the repository uses a
     rehearsed merge method with which the recognized deploy SHA — the merged pull request's merge
     commit that step 2 admits — is the marker-introducing first-parent commit, and the disposable
     reviewed pull request of step 2 proves it on a marker of its own before the first install.
     Use the owner's SHA for the original-owner retry test in either arm — the oldest regular
     introducing marker of a verified history, or the record's — and that SHA must itself be
     admissible in the rehearsed merge. If it is not admissible as itself, require an exact
     reviewed handoff before writing: nothing is written until that handoff names the owner, and
     the oldest surviving marker does not become owner. Such a run is a retry of that release only
     when `github.sha` is the owner's SHA — a re-run, or a second dispatch of it:
     `deploy/first-install` present and no serving version, the live ledger must be an ordered
     prefix of the package's `migrations/` at `strata-commit` and hold nothing else — the empty
     baseline then admits exactly that ledger, not only an empty one — and the release applies what
     is left. A ledger holding any other name is not this install's database and stops it. Any other
     commit is a successor, and a successor writes only when its own commit is the newest entry of
     that listing, the one that last modified the file, and the file carries a reviewed handoff:
     that modification was reviewed as a first install. A commit that merely carries the file into
     `main` — below a handoff it did not add, or beside a pin it alone changes — was reviewed as no
     first install and stops, whether the ledger is empty or not; it may write nothing to the
     database, not even the first file of an empty one. A revert that removed the file and a later
     pull request that added it again change nothing: in the history arm both are younger than the
     owner's commit, which stays the oldest entry, and in the record arm neither touches the
     record's authority; a later removal or re-addition cannot reset either authority. If `main`
     moved before that release served — the freshness check below stops it, and a stopped release
     can no longer retry — that handoff is the only way on, written where the authorization is: its
     `deploy/first-install` — four `Key: value` lines, `Worker: <name>`, `Account: <account id>`,
     `D1: <database id>` and `Bucket: <the attachment bucket's name> @ <its jurisdiction>`,
     `default` when the config sets none, to which a handoff adds two — also holds `Resumes: <full
     SHA of the interrupted release> at <its Strata commit>` — one SHA twice on the wiki — and
     `Ledger: <the applied names, comma-separated, in Wrangler's order>`, the observed ledger, with
     nothing after the colon when it is empty. The run requires that list to equal the live ledger's
     names in order, and no run of the named release's commit that can write to this database —
     classified as the census below classifies a writer, so a known non-writing check is not one —
     to be in a nonterminal state (`gh api --paginate`
     `"repos/${GITHUB_REPOSITORY}/actions/runs?head_sha=<SHA>&status=<status>&per_page=100"`, for
     each of `requested`, `queued`, `in_progress`, `waiting` and `pending`, lists every run of that
     commit; each listed run is then read by its jobs, as the census below reads it, and the
     requirement is that none of them can write to this database — a known non-writing check, a CI
     run on that SHA included, is left alone, and the query has no raw zero-count condition —
     `total_count: 0` or an empty `workflow_runs` array is no answer by itself; a page that cannot
     be read, or that lacks either field, ends the run), the `head_sha` filter being the
     exact-SHA check that binds the query to that commit, so that nothing applies after the snapshot
     was taken. For the current, owner, named and other candidate releases the marker and, where
     needed, the selected lockfile are resolved at their exact SHAs by verifying the regular
     tree-entry mode and reading that blob. The named release's own file is resolved so — `git
     ls-tree <SHA> -- <the site's path to it>` answers `100644` or `100755` for a regular file and
     `120000` for a symlink, and the blob id it names is read, `git cat-file -p <blob>`; an object
     id alone is no proof — and its file and this release's must each declare the same `Worker:`,
     `Account:`, `D1:` and `Bucket:` as the file of the release that owns the install, the owner
     that arm identified: the oldest regular introducing marker of a verified history, or the
     record. Authority over the target comes from that one authorization and from nothing since. A
     handoff that changes any of the four is refused, and a later handoff that carries or repeats
     the change is refused with it, so a handoff cannot move the install to another Worker, account,
     database or bucket. Its Strata commit is not the successor's to choose: on the wiki it is the
     named SHA itself, and on an installed site it is the commit the named release's own selected
     importer records for `@nevrlabs/strata` — the selected site's own directory:
     `sites/<name>/pnpm-lock.yaml`, or the repository root's when the site is installed there,
     resolved at the named release's SHA by its regular tree-entry mode the same way: `git ls-tree
     <SHA> -- <site>/pnpm-lock.yaml` answers `100644` or `100755` and that blob is read
     (`pnpm-lock.yaml` for a root install) — which the `Resumes:` line must repeat. That lockfile is
     the release's own selected importer, read as step 4 reads the site importer, and no external
     pin is taken from anywhere else. A Contents response — which follows a symlink to a normal
     file, https://docs.github.com/en/rest/repos/contents — an object id alone, a symlink or an
     unresolved path is no such read, so a missing entry, a mode of `120000` or a blob that cannot
     be parsed as a lockfile ends the run: the pin is never taken from the handoff's word alone.
     Every candidate on that listing older than this release is looked up before any is ranked: its
     file is read and parsed at its own SHA, and its own full Strata pin is resolved from that
     commit's own tree by the same rule — the lockfile at its selected site's directory, resolved at
     the candidate's own SHA by its verified regular tree-entry mode and read as a blob, with step
     4's importer rule, no Contents response, object id alone, symlink or unresolved path being
     evidence here (https://docs.github.com/en/rest/repos/contents, "Get repository content") — or,
     on the wiki, the exact wiki commit. Its `Resumes:` line is the pin it declares for an earlier
     commit and is never treated as its own. The candidates are then ranked by target and ordered
     prefix and bytes, and the newest matching candidate is the predecessor, never the release that
     last wrote the ledger: an entry whose lookup succeeded and that fails any of the tests below is
     passed over. The rank does not prove actual admission, nor who wrote the ledger: no earlier
     review, failed run or refused handoff is read as evidence that anything did. A stopped or
     incompatible lookup cannot be worked around by naming an older candidate: resolve and parse
     each candidate's immutable inputs before ranking, and unresolved or unreadable evidence stops
     — where the lookup of an entry stops, its file cannot be read, its entry is not a regular
     file or its pin cannot be resolved, the release stops. Skip only an intelligible, resolved
     candidate that fails the eligibility tests. Those tests, on a candidate so resolved, begin
     with its file's four `Key: value` lines — and for a handoff also `Resumes:` with a full
     40-hex SHA and a Strata commit, and `Ledger:`, empty or not; a handoff that lacks either line
     or the pin's syntax is
     refused as a predecessor, and only the owner is exempt from handoff syntax; its file declares
     the owner's four values, so a handoff that changed the target never acquired authority; for a
     handoff, its own `Ledger:` line is an ordered prefix of the live ledger; and its own migration
     list holds the live ledger as an ordered prefix. Both are compatibility tests: a matching line,
     or a shorter compatible list, proves neither that the candidate was admitted nor which bytes it
     applied. That last test compares lists, not ancestry: the predecessor's `migrations/` is listed
     at its own resolved Strata commit and the target's at this release's, and the first as many
     entries of the target's list as the live ledger holds names must equal the predecessor's list
     of that length, name for name and blob `sha` for blob `sha`; that the candidate's own Strata
     commit is contained in this release's (`gh api repos/NevrLabs/strata/compare/<named>...<this
     release's>` answering `ahead` or `identical`) is a necessary condition of the handoff and is
     not the prefix proof, which is never inferred from Git reachability. A ledger the named
     release's own list cannot contain was not left by it. The pin this release must carry or
     descend from is the predecessor's, so the handoff names the newest passing candidate and no
     other: it may not name an older one to get round a nonterminal run of a newer one, which stops
     it as above. The rule cannot tell a candidate that was admitted and stopped before applying
     anything from one that was refused yet compatible, so a newer candidate can be named whose pin
     never wrote; the release then carries that pin or stops for recovery, and the gate does not
     pretend otherwise. Every release that may write to the database is in that listing by that
     rule: a successor writes only as the commit that last modified the file, so no writer is
     missing when the next handoff looks for its predecessor. Then the empty baseline admits the
     live ledger as above and the release applies what is left. A handoff's reads are ordered, and
     its write comes last: (1) the immutable identity and target — this run's commit, the owner's
     and the predecessor's, each read at its SHA, the four values and the pin — and one non-mutating
     read of the ledger, which selects the predecessor; (2) the predecessor's nonterminal-run read
     and the held-writer check below; (3) a re-read of the table and of the exact ledger, by name
     and in order, while the release's hold is held, equal to the first read and to the `Ledger:`
     line adopted; (4) only then initialize or apply, under the freshness rechecks below. A handoff
     may be re-run while it is still the head of `main` and it has made no migration progress: its
     file is byte-identical to the reviewed one and the live ledger still equals its own `Ledger:`
     line, so the first read and the re-read show the exact unchanged ledger and no new evidence is
     needed — the exact-equality same-head rerun. The replay admits only that: an unchanged marker
     and the exact unchanged ledger, with no file applied since. The ledger table may already exist,
     because an initialization that applied no file is no progress. After any ledger progress, a
     live ledger longer than the handoff's `Ledger:` line, a new reviewed handoff is required,
     naming the one that stopped with the ledger it left, and the gate checks that it is named; a
     handoff is adopted once, on one exact ledger. The file is deleted in the first release after a
     receipt shows a serving version: a release that carries it afterwards finds a Worker with
     deployments and is an ordinary one. On the empty baseline `added` is every file in the
     package's `migrations/` at this release's commit, and the upgrade-edge check does not apply.
   - **Two comparisons, named.** *Live ledger ahead of the serving release* is an interrupted
     upgrade. *Live ledger containing a file outside the target* is a revert or a deployment on
     an older pin. They are checked differently, and neither is a set comparison.
   - **What this release adds is computed, not declared.** `added` is the set of files present in
     the package's `migrations/` at this release's Strata commit and absent at the running
     release's, or every file at this release's commit when there is no running release. Both lists
     come from the package tree at the verified pin,
     `gh api repos/{owner}/{repo}/contents/migrations?ref=<sha>`, the prefix resolved to a full sha
     by `repos/{owner}/{repo}/commits/<prefix>`: for the wiki the repository is this one and the
     directory is the root's `migrations/`, for an installed site it is `NevrLabs/strata`; never
     `sites/<name>/migrations`, which no ledger tracks. A listing that is absent or cannot be parsed
     stops the release. §2.6 rule 1 makes the history immutable, so a changed file is a new name —
     and that is read back here, not assumed: every name present at both commits must answer the
     same blob `sha` in both listings, and one that differs stops the release, because the ledger
     holds the name and the new code would expect the other body. A name the target does not carry
     is not compared here: a reviewed revert to an older pin is left to the ledger check and the
     upgrade edge below.
   - **The database and the attachment bucket are the serving version's.** For a serving version,
     read exactly one `DB` of the proven D1 type and one `FILES` of the proven R2 type from serving
     JSON: `pnpm exec wrangler versions view <the serving version id read above> --name <worker>
     --config <config> --json` prints the serving version (`wrangler@4.172.1
     wrangler/src/versions/view.ts:67-70`), whose `resources.bindings` (`:99`) hold each resource
     binding. The disposable serving-JSON canary of §5.1 establishes the fields, not the upload
     form: Cloudflare's schema for that response defines a `d1` binding with a required
     `database_id` and a deprecated `id` ("This property has been renamed to `database_id`"), and an
     `r2_bucket` binding with a required `bucket_name` and an optional `jurisdiction`
     (https://github.com/cloudflare/api-schemas, `workers_binding_kind_d1` and
     `workers_binding_kind_r2_bucket`), while the upload form sends `r2_bucket` with `bucket_name`
     and `jurisdiction` and `d1` with `database_id`
     (`deploy-helpers/src/deploy/helpers/create-worker-upload-form.ts:316-321,344-347`); neither the
     schema nor the form is a reading of what serves, so the names the canary records are the ones
     this step uses. `DB` and `FILES` are selected from `resources.bindings` by their `name`,
     never as the first binding of a type, and each must appear exactly once. Reject a missing
     canonical ID or bucket name, a wrong type and a conflicting identity: an absent binding, a
     second binding of that name, a legacy `id` where the canonical `database_id` is required, two
     spellings that disagree with each other or with the config, an empty value that is not the
     string the type expects, and a value that cannot be read each stop the release before any
     ledger is read. Jurisdiction is normalized one way only: the representation the §5.1 canary
     proves for a default-configured bucket becomes `default` when the config expects default —
     the §1 sample sets no `jurisdiction`, and the `Bucket:` line writes `default` when the config
     sets none — while a bucket configured for another jurisdiction requires a valid exact value
     equal to the config's. Wrangler itself takes an R2 binding for the same one only when name
     and jurisdiction match (`deploy-helpers/src/deploy/helpers/provision-bindings.ts:230-243`),
     and so does this gate. Each must equal what step 7 resolved from the config, or the release
     stops before any ledger is read. That comparison belongs to a release that has a serving
     version. A first install has
     none, so the `versions view` read is not made: its source is the file that authorized it, and
     there the `DB` binding's canonical ID must equal the `D1:` line of `deploy/first-install` and
     the `FILES` binding's `bucket_name` and `jurisdiction` its `Bucket:` line under that same
     normalization, each selected by
     name and each named once, or the release stops before any ledger is read. The same two values,
     from
     the one place reviewed with the owner. A config that pointed at another database, or at another
     bucket the token can reach, would otherwise pass every check above against that resource:
     attachments are authorised by rows in D1 and served by key from `FILES`, so a new bucket would
     make authorised downloads vanish or serve bytes no row covers. Either change would leave the
     serving version unavailable as a rollback target as well. Changing a site's database, bucket or
     the bucket's jurisdiction is therefore a separate, reviewed transfer of the paired data,
     outside this workflow, never a release.
   - **The ledger is read and preserved.** On an existing database it is read without mutation:
     `pnpm exec wrangler d1 execute DB --remote --config <config>`
     `--command "SELECT name FROM d1_migrations ORDER BY id" --json` against the account and
     database ID step 7 validated gives `applied`, the complete ordered ledger, and on an existing
     database the absence of that ledger is a stop, not an opportunity to initialize it, and there
     that `SELECT` is also what proves the table exists before `list` is called, because `list` is
     not a pure read: it runs `CREATE TABLE IF NOT EXISTS` for the ledger table on every call, a
     caught-up database included (`wrangler/src/d1/migrations/list.ts:91-99` calls
     `initMigrationsTable`, `helpers.ts:410-439`, whose statement is `:146-153`), which creates
     nothing where the table is and creates it where it is not. A table that does not exist is a
     different state from an empty ledger, and the `SELECT` cannot show it: before the first ledger
     exists the query itself fails, a failed query being an error and not an empty result
     (`wrangler/src/d1/execute.ts:178-192`). That failure is read as an absent table, not as a stop,
     only on the expressly authorized, verified new D1, and only when a successful scoped catalog
     read — a read of the database's table list for the ledger table's name — shows the table
     absent; on any other database an absent table is a stop, and so is a read that cannot decide.
     An absent table is treated as zero applied for computing `to-apply`; it is neither a successful
     `SELECT` nor a proof that the database is new, since a first install's no-deployment read says
     nothing about the database and a database may hold the table with no file applied. So the two
     terms are these. **No initialization** means no `CREATE TABLE` that creates: on an existing
     database the table is proven present first, so the statement `list` issues changes nothing.
     **No SQL mutation** means no write at all, and of this step's commands only the first read
     above, a `SELECT`, and the catalog read are held to it. Authority to initialize is settled
     before any command that can create the ledger: the owner or the reviewed handoff (above), the
     exact ordered prefix, the reviewed edge and the expected pending names are decided from the
     verified package inputs first, so a release that will be refused has created nothing. Only
     then, on `migrate: true` and with the verified empty new target, may `d1 migrations list`
     initialize the table — only for an expressly authorized new database, and only after the
     authorized, newly provisioned D1 target is independently verified twice over. First its
     identity: the `D1:` line of `deploy/first-install` is matched against the account and the
     `database_id` the config resolves, and that exact database is read on that account — the
     scoped catalog read above — before any command that can create the ledger runs. Second its
     own provisioning evidence: the UUID in the configuration snippet Wrangler prints when
     `wrangler d1 create` made it — writing the config is conditional, on an editable JSON config
     and a confirmation or an option that stands in for it
     (`wrangler@4.172.1 wrangler/src/d1/create.ts:147-157`,
     `wrangler/src/utils/add-created-resource-config.ts:57-66,107-119`) — matched to the authorized
     provisioning receipt, the recorded run of that command, and to the same-account, same-ID
     database readback of `created_at`
     (https://developers.cloudflare.com/api/resources/d1/subresources/database/methods/get/): the
     three must name the same ID, and a first-install retry re-reads that record instead of reading
     the Worker baseline or a missing ledger as freshness; neither Worker state nor a missing ledger
     proves the database is new. The table's expected state is recorded with the ledger: before
     initialization the scoped catalog read must show the table absent, and an indeterminate
     catalog read is not that absence.
     On the empty baseline a
     release without that permission stops before `list` is called: `list` would create the ledger
     table, a write to D1 the release may not make, and every file the package carries would be
     pending in any case. Migration authority is therefore read before any command that can create
     the ledger, not at the `apply` step alone. `list` is parsed as ordered names, never by exit
     status: it exits normally with pending files and prints them (`:117-122`). `to-apply` is
     `added` minus `applied`, the names `list` reports pending must equal `to-apply` exactly, **in
     Wrangler's order** — the pending set is read from the actual `list` before `apply` — and after
     `apply` `list` must report nothing pending.
   - **The ordered-prefix rule.** On the normal migration path the live ledger must be an ordered
     prefix of the tested target history; an out-of-order history fails, whatever its set of
     names. A pending file outside `added` was left by another release or by a failed run of a
     release this one does not carry, and fails here.
   - **A differing ledger needs evidence — one rule.** Whenever the live ledger differs from the
     serving release's expected ledger — it is not exactly the serving release's list — or contains
     names outside the target, the release needs `deploy/ledger.expected` to equal the exact ordered
     live state, and reviewed evidence for the actual serving release, the target site configuration
     and that ledger, with one exception, the exact reviewed retry of the next bullet and no other.
     A revert leaves D1 unchanged and needs that evidence even when it is an operator rollback and
     the data or schema changed. A release that changes which paths run — sign-in turned on or off —
     on a ledger that differs records its own evidence, because the release that applied those files
     was proved for its configuration, not for this one. A ledger that lacks a file of the serving
     release, or holds a name this release does not carry, is not a retry: it takes this rule, or
     the reviewed revert below if it is eligible, and is never excused on same names alone. Older
     pins and reverts pass only through their reviewed edge and the exact ledger.
   - **The exception: the exact reviewed retry.** The live ledger holds the serving release's whole
     list and, after it in Wrangler's order, only files this release adds — part of `added` or all
     of it: the difference is what an interrupted run of this very release leaves, its files, some
     or all, applied before activation. The exception is granted only on the exact tuple the
     rehearsal tested: the same actual serving release, read as above, the same target, and the
     exact tested ordered ledger prefix with identical installed bytes — the bytes `list` and
     `apply` will use, read from the installed package and equal to the verified package inputs of
     steps 2 and 4, not only the repository blobs whose names match. Installed or effective SQL that
     is unverified or unequal is a hard stop on every path, this one included: step 7's comparison
     fails the job before any ledger is read, and no reviewed evidence waives it. Where parity is
     proved but the bytes or the history cannot support the retry exception, the exception is not
     granted: the release requires the exact `ledger.expected` plus its own newly reviewed evidence.
     Current installed-byte parity is mandatory but not applied-byte provenance: the ledger
     records names, not the bytes that were applied. The exact retry exception therefore requires
     evidence tying the applied writes to immutable inputs for those writes; a currently merged,
     immutable file and matching current bytes are not that evidence for historical writes. Where
     such an input exists — a file a merged predecessor introduced and never edited afterwards,
     which §2.6 rule 1 and the gate's merged-pin check give for a merged file and not for a
     pre-final tree — the exception holds for that prefix: each such state is a prefix this
     release's pull request tested, the new release reading what the old one wrote at it (§2.6
     rule 2), so the exception needs neither `deploy/ledger.expected` nor new evidence, and the
     release keeps the upgrade edge and the evidence it was reviewed with, computes `to-apply` as
     above, and applies only what is left. The run that left the ledger may have been another
     release's, and the exception rests neither on that release's review nor on its ancestry: the
     database stands at a prefix this release's own rehearsal covered with this release's own
     configuration while the serving release ran against it; where that evidence is missing,
     parity and a currently merged file do not reopen the exception, and the release requires the
     exact ordered live ledger and fresh reviewed evidence. The evidence kept is that
     one, and it must be
     attributable to this release's reviewed change, as the upgrade edge below requires; a release
     that changed its effective configuration after that rehearsal — sign-in or pull mode included —
     is not covered and fails there. A missing or ambiguous GitHub, Worker or ledger fact — a read
     that fails, a page that cannot be read, a binding, version or ledger entry that cannot be
     identified — stops the release; nothing in this rule is inferred.
   - **The upgrade edge.** Three files are read from this release's commit, and nothing
     repository-wide is consulted; being read from that commit does not put each one in its pull
     request's diff, so each has a rule for when it must be there: `deploy/upgrade-from` is required
     in the reviewed change when that change first authorizes or changes a required edge — when the
     Strata pin changes and the release adds a migration file, and for a different-pin revert whose
     target already carries files the ledger holds, which needs the edge even when its ledger
     differs from the serving release's in nothing; `deploy/ledger.expected` is required when the
     differing or outside-the-target rule above calls for it and no exact retry applies;
     `deploy/first-install` is added by the pull request that authorizes the first install, changed
     only by a reviewed handoff — its `Resumes:` and `Ledger:` lines — and removed by the first
     release after a receipt shows a serving version. Each file is added or changed in the pull
     request when the required value changes, and a release that must change one and does not fails
     here; a file carried byte-identical needs no change, and then the renewed approval of the exact
     tuple — the serving release, the target configuration and the ledger — must be attributable to
     this pull request, not inherited from the change that first wrote the file.
     `deploy/upgrade-from` holds the space-separated tags of the releases this one may start from,
     in the form step 10 writes them, `strata-<site 12 hex>-<strata 12 hex>`; the running release's
     tag, read above, must be in it. An entry binds both halves of the serving release: its Strata
     half carries the supported edges of §2.6 rule 3, and its site half is the site commit the
     rehearsal ran against, because a site-only release on the same pin can change the live
     configuration or what the Worker writes without changing the pin or the ledger. A serving
     release whose tag is not listed is a predecessor this release was not rehearsed against: it
     holds and is reviewed again. A serving version from before this design has no tag; the
     operator's identification of its two commits, made above, is written in that form and cited in
     the evidence. So the file is required when the pin differs and the release adds a migration
     file, and for a different-pin revert whose target already carries files the ledger holds —
     whenever that edge is first authorized or changed, as this bullet's first rule says. A same-pin
     release needs no synthetic upgrade edge, and a same-pin caught-up release needs neither file.
     Evidence must be attributable to this release's reviewed change: inherited files alone are not
     approval when the evidence tuple or the active paths changed. Changes to migration history, to
     the effective directory or pattern, or to order that invalidate the tested prefix fail.
   - **Only then `apply`, and only what the database lacks.** With `migrate: true` and `to-apply`
     non-empty: `pnpm exec wrangler d1 migrations apply DB --remote --config <config>`, which
     applies the pending files in their order; then `list` again, which must report no pending file.
     With `migrate: false`, `to-apply` must be empty and nothing is applied: a release that carries
     a file the database lacks fails here. A retry of a release whose files were applied before its
     deploy failed is the retry case above: it finds `to-apply` empty, applies nothing and deploys;
     a revert to an older pin whose `to-apply` is empty mutates nothing likewise, and only after the
     older target passed the compatibility evidence and the upgrade edge and its own zero-pending
     read — "does the same" is no mutation, never an exemption from those gates; neither reapplies a
     file nor skips one it carries and the database lacks. `migrate` is a permission the caller
     grants a release, never a statement of what it contains.
   - **The compatibility evidence is review evidence.** The sequence of §2.6 rule 2 — old reads and
     writes at each remaining prefix, new reads of what the old release wrote there and new
     writes, old reads and writes again where a version rollback is promised — is proved on one
     migrated fixture database in the release's pull request; no command in this step proves it.
     If it is incompatible or the evidence is missing, the release holds, forward-fixes, or uses a
     separately authorized and rehearsed maintenance window with a restore; it never switches code
     blindly.
   - **Freshness at each first write.** Recheck head, baseline, target and unfiltered bytes at
     each boundary. After the intervening reads, each first write boundary — before any authorized
     ledger initialization, before `apply` if it is used, and before the upload when no migration
     runs or after migration finishes — rechecks current `main` against `github.sha`, and three
     more things against what step 9 recorded: the target, the serving version with its database
     and attachment bucket or the first install's authorized ones; the table state and the ledger
     — before initialization the catalog read's proven absence with the empty ledger, before
     `apply` the table present with the exact ordered pre-apply ledger and the named pending list,
     before the upload the exact expected post-apply ledger with nothing pending, or on a no-apply
     path the exact unchanged ledger with the table present — each an exact comparison, never with
     the first snapshot after a write this release made on purpose; and the effective bytes, the
     installed files' unfiltered blob ids against the verified package inputs, which is step 7's
     comparison. An unsuccessful or indeterminate read is not a match on any of them: an absent
     table and an existing empty one are different states, and a failed `SELECT` is read as
     neither. A mismatch in any of the four stops further writes; D1 changes already applied
     remain. The `main` comparison is a freshness check, not an atomic lock on GitHub merges.
   - **A `main` recheck does not see a change of the Worker.** Another writer with the account's
     credentials, an operator's own `wrangler deploy` or an approved job outside the release group,
     can activate a different version against the same database and bucket after step 9's read, and
     `apply` would then run against a Worker this release was never rehearsed with. So the
     boundaries above each re-read the serving version id as step 9 did, and it must be the id step
     9 recorded; a different one, or a Worker with no serving version where step 9 read one, ends
     the release before that write, and a first install re-reads its own baseline instead, no
     deployments or no Worker, and a deployment or a Worker where there was none ends it the same
     way: nothing is applied at the first boundary, and at the last, after `apply`, the D1 changes
     already made remain, as the freshness check above says. A read cannot see what starts after it,
     so from step 9's read to step 11's receipt the release is under the writer hold, stated once in
     the next bullet and held here by its wording: the run reads, with its own token and completely,
     `production`'s deployments and the repository's nonterminal runs, judges each as that bullet's
     rules judge it, and goes on only while every nonterminal deployment of `production` is
     correlated to this run by its job and attempt — never by its SHA alone — through a rehearsed
     job-to-deployment read: the attempt's jobs, and each job's check run with its deployment
     relation (https://docs.github.com/en/graphql/reference/checks#checkrun, `deployment`, "The
     corresponding deployment for this job, if any"), joined to the exact deployment id. A
     deployment with no such relation or an ambiguous one, an unknown state or an incomplete page
     blocks the write — except a deployment related to a job queued in this run's own concurrency
     group, which the bullet below clears on that job's proof — and no job that can resolve to
     `production` is in flight or waiting outside this run's own concurrency group,
     `strata-deploy-<repository>-main`, where it cannot start until this run ends. The judgement is
     by job, not by run, and this run's own jobs are read the same way: a run is left alone only
     when it cannot write or every job of it that can resolve to `production` sits in that group,
     and a second such job of this run, or of a queued one, outside the group is a writer like any
     other. A run that cannot write, a pull-request check or a dry run, is left alone; a writer in
     another group is waited for, and one waiting for approval is refused. An unreadable or capped
     page, or a run whose files cannot be read, ends the release before the write. The writers no
     list shows are held by the writer hold: for a release its reservation is the acknowledged one
     the operator record names, taken before the environment's approval is given; the approval is a
     step inside it, and the reservation precedes every step of the release, these reads included.
     The approval admits the recorded job and nothing more — it neither starts nor ends the
     reservation — and the reservation ends as the next bullet says: after the applicable serving,
     rollback or final cleanup readback, never at the approval and never at a terminal failure, a
     red receipt included, since a red receipt may mean the new Worker serves (§4.3).
     - **The writer hold, stated once.** Every window in which a release, a capture or a destructive
       readback depends on nothing else writing — this release's, the rollback of §4.4, the
       transitions of §5, the S3 window of §10 — is held by one contract, and those places name it
       instead of restating it: no local synonym of the hold is kept beside it as a second
       procedure. Before any approval, authoritative capture or destructive readback, the operator
       reserves the window with the full eligible reviewer set and all capable writers, dashboard
       and OAuth operators included and not account-token holders alone — a capable writer being
       anyone who can write the site's Worker, database, bucket or secrets through an authorized
       path: an acknowledged reservation, with the operator's name and the time, taken before the
       approval is given. The window names what it admits — a job with its run and attempt, or a
       named operator action — and admits nothing else: competing waiting jobs are denied, the
       required reviewers approve no other deployment while it stands, those writers write nothing
       the window does not name — a cleanup window names its recorded secret deletions and nothing
       else — and every other waiting writer is denied or cancelled. The operator then drains
       competing and unclassified writers to a terminal state — not known non-writers and not the
       reserved job — with one complete, classified census of the repository's runs plus its current
       production deployments, carrying the legacy workflow's id across the revisions of its file,
       and resolving each entry to its exact execution identity and its current status from complete
       result sets: a SHA alone, a displayed status alone, or an unreadable or capped response
       clears nobody. At each boundary repeat the complete classified run/deployment census — every
       approval, capture and write this contract names depends on it, and the predecessor query of
       step 9 keeps its exact SHA and full result checks but has no raw zero-count condition. What a
       window allows is written with it, as the jobs it admits, each recorded
       when it is admitted. A normal release allows only its named job, its own dispatch by run id
       and attempt. A risky release (§4.4, §5, §10) reserves, freezes, drains, captures its
       baseline, and only then lifts only the freeze for that one recorded, protected dispatch. A
       cleanup window admits no deploy and no rollback, and its only account writes are its recorded
       Worker-secret deletions. A rollback window (§4.4) allows the one path taken: path (a)'s
       rollback, the named operator action, or path (b)'s one fresh dispatch of the verified head, a
       reviewed gated revert, made after only the freeze is lifted and its run, job and attempt are
       recorded and checked before the approval. The S3 window (§10) allows its recorded fresh
       dispatch of the verified head on the same terms and, on failure, that one rollback path, with
       its read-only verification. Every other push or dispatch admission is blocked through the
       reservation. The approval admits only the recorded job: it neither starts nor ends the
       reservation. A terminal failure never releases the hold. It is released only after the
       applicable serving, rollback or final cleanup readback; otherwise the repository is left
       frozen and held for the owner's recovery, and on a failure that cannot be reconciled the
       operator stops.
   - **Who may approve, and of what.** The environment's required reviewers are named in full in the
     reservation: the setting is satisfied by one eligible approval and does not serialize approvals
     (https://docs.github.com/en/actions/reference/workflows-and-actions/deployments-and-environments,
     "Required reviewers"), so every one of them must withhold for the window to hold. An approver
     approves from the run link and checks what it is — the repository, the workflow and job, the
     run id and its attempt, the event, the ref and the SHA — against the operator record, never by
     SHA alone: a second dispatch of the same SHA is another run with another run id, and is not the
     reserved one.
   - **How each writer is identified and read.** Jobs are read with the Jobs REST endpoint for the
     run and its attempt (`repos/{owner}/{repo}/actions/runs/<run id>/attempts/<attempt>/jobs`,
     https://docs.github.com/en/rest/actions/workflow-jobs, "List jobs for a workflow run attempt").
     Each job is classified by its concrete event, ref and inputs and by the evidence of what
     actually executed — the caller's workflow file as the job ran it, never the run's raw REST
     `head_sha` alone, which for a pull request is the head commit and not the merge tree the job
     executed
     (https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows,
     `pull_request`), and each callee at the `sha` its `referenced_workflows` names: the same job is
     a writer on a `push` to `main` with `deploy: true` and not one on `pull_request` with `deploy:
     false`, and a job that can resolve to `production` through its callee is a writer with or
     without a deployment record. An unknown context, a file that cannot be read or an unresolved
     callee leaves the run in the held set: it is not a non-writer. Deployment statuses are read
     current — a deployment's latest status is its state and its earlier ones are history
     (https://docs.github.com/en/rest/deployments/statuses, "About deployment statuses") — and an
     unknown or missing status does not clear its writer; `queued`, `in_progress` and `pending` are
     writers not yet done, and a run waiting for approval is read through the pending-deployment
     read (`repos/{owner}/{repo}/actions/runs/<run id>/pending_deployments`,
     https://docs.github.com/en/rest/actions/workflow-runs, "Get pending deployments for a workflow
     run"), since `waiting` is not a deployment status. A filtered run search answers at most 1,000
     runs (same page, "List workflow runs for a repository"): a result at that size, or pages that
     disagree, is not a census, and the read is partitioned — by workflow, by event or by date —
     until every partition is under the cap; an empty page is not proof of a complete one. A plain
     list would not do: `gh run list` returns twenty runs at most by default, and a limit returns
     the newest, so an older deploy could be omitted behind newer pull-request runs. The API's
     nonterminal set includes `requested`, which the four older names miss. The census carries the
     legacy workflow's id, observed where §10's window records it, across the revisions of the file
     that window edits; that file is queried by name separately only when the census needs it for
     complete coverage. A joined same-group queued job and its deployment are exempt only with
     evidence that its admission remains blocked after the current job terminates and through all
     recovery: the group slot does not admit it until this run ends, no reviewer approves it while
     the window stands, and every gate it would read when it does start — the freeze and the head
     gate — still refuses it, with the reservation outlasting it through the recovery the window
     names. That evidence is read at each boundary, not once: a job already approved, or one whose
     approval-time reads cannot be shown to refuse it while the freeze is lifted for another
     recorded run, is not exempt. Otherwise it is denied or cancelled and drained like any other
     writer, and any deployment record related to it is cleared only on the same proof, never on
     the run listing alone. The approval-to-terminal read of a deployment and the operator's
     rollback verification of §4.3 are different reads of different endpoints; neither is inferred
     from the other.
   - **What the hold does not see.** A Worker/version or GitHub read is a readback, not a lock
     across writers: it proves what serves and what runs at the moment of the read, and the
     reservation of the approvers and the account writers is what holds the rest. The drain is
     rehearsed before it is relied on for a migration or a retirement.
   - **With `migrate: false` there is a second condition.** Zero pending files, and for S3
     additionally A2's deployed receipt for this same database and its exact frozen ordered ledger,
     before the upload; S3 neither initializes nor applies on it (§10): its `list` is permitted only
     on the proven table, where the `CREATE TABLE IF NOT EXISTS` it issues creates nothing, and that
     is the whole of what it may do.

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
    effective account, the D1 ID and the attachment bucket's name and jurisdiction, the site and
    package full SHAs, and a retrievable clean config reference — the commit plus path, or a
    non-secret retained config artifact — and verify it before release. Query both
    `deployments status --json --name <worker> --config <config>`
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

**What carries a secret, step by step.** Steps 1–6 carry no Cloudflare value and no Worker secret:
the gate uses the run's own `GITHUB_TOKEN` for the rules and identity reads and an anonymous
`git ls-remote` for the head, and the pull-request arm's `--plan` run holds no Cloudflare value.
Step 2 and only the GitHub reads in step 9 set `GH_TOKEN`; build and Cloudflare commands do not. The
private-repo path authenticates its `git fetch` and head read without persisting a credential. Step
7's `env` holds the six Worker/App names and the two Cloudflare names, because it checks those; its
preflight evaluates the names the candidate takes. Step 8's `env` holds the six Worker/App names and
neither Cloudflare name — it never calls the API — and writes to the file only the names the
candidate takes, which step 7 named. A value the environment retains for a name the candidate does
not take is therefore present in those two steps' environments and is used by neither: not used, and
not included in the candidate. Step 9 carries the two Cloudflare names and no Worker secret. Step 10
carries the two Cloudflare names and reads the secrets file from disk; the Worker secrets travel in
the uploaded version, not in the step's environment. Step 11 carries the two Cloudflare names. Step
12 carries nothing.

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
    records what serves at 100 percent — after the drain below and before the recorded dispatch is
    approved — with the receipt fields of §4 step 11: the exact version, deployment and tag, the
    Worker name, the effective account, the D1 ID and the attachment bucket with its jurisdiction,
    the site and package full SHAs, and the config path and account the rollback command will need,
    plus a retrievable clean config reference. The version id is the rollback target. Competing
    deploys and re-runs are frozen for the window: `STRATA_DEPLOY_FREEZE` is set, so step 2
    refuses every deploy arm, and no competing manual dispatch or re-run is started either — the
    one recorded dispatch this path names below is the only one admitted, and it is admitted at
    its own stage. The freeze stops what has not started; a deploy that passed the gate before it
    was set runs on. The hold is a different thing: it is the writer hold of §4.1 step 9, taken
    before any read and by its one wording — the reservation with every authorized approver and
    every capable writer — dashboard and OAuth operators included — the other waiting writers
    denied or cancelled, and the drain — and kept until the rollback's verification ends. The
    window allows three writers and no others, each
    recorded when it is admitted: the release's own dispatch, its named job by run id and attempt,
    which was started before the freeze was set and waits for the environment's approval while the
    window is taken: it is exempt from the drain below and stays unapproved until the baseline is
    recorded, and it has not passed the gate — the gate reads the freeze after the approval — so
    once the baseline is recorded the freeze is lifted for that one recorded run id and attempt
    before its approval is given, as path (b) does for its revert, while the hold stays. The lift is
    verified by its own readback before the approval, and the rehearsal records what that parked
    attempt actually reads at approval time; where that approval-time freeze read cannot be proved,
    this path uses the fresh dispatch of path (b) or stops, never a re-run. And a
    dispatch that has already passed that approval, or whose deploy has started, is not one this
    capture can protect: its rollback target is the serving version its own step 9 recorded before
    its first write, the operator's read must equal that id, and a difference stops the window; path
    (b)'s reviewed revert, as one fresh dispatch of the verified head after only the freeze is
    lifted for it, its run, job and attempt recorded and checked before the approval; and path (a)'s
    rollback, the named operator action. Every other push or dispatch admission is blocked through
    the reservation. No capable writer deploys anything in it except the writers the window names
    — the release's recorded dispatch, path (b)'s one fresh dispatch, or path (a)'s named rollback
    — and no other run or person writes. The operator then makes the hold's drain, the one
    census of §4.1 step 9, by its reads and its classification, for the site's own repository and
    environment: every nonterminal run in the repository, whatever its file and revision — the
    legacy workflow's id carried across the revisions of its file — and every `production`
    deployment, each read by its current status and not its history. Under that census the waiting
    competitors and unclassified writers are denied, cancelled and drained, known non-writers are
    left alone, and only the hold's documented exemptions apply to jobs and their deployments. One
    already waiting for approval — other than the recorded dispatch, whose pending deployment is
    exempt with it — would never empty that census while the hold stands, since no reviewer may
    approve it, so each one is cancelled first, `gh run cancel <run id> -R <site repo>`, or its
    deployment review rejected; a deployment of `production` waiting for approval, read through the
    pending-deployment read, is treated the same. Only when all of it is quiet — every competing and
    unclassified writer at a terminal state — is the baseline recorded, and only then is the freeze
    lifted for the recorded dispatch and its approval given — the baseline first, the lifted freeze
    second, the approval third — and the same census comes before path (a), so that no writer is
    approved or in flight between a drain and the capture, because a separately approved production
    job could otherwise replace the recorded baseline or supersede the restored version after its
    readback.
    If the recorded dispatch fails its checks, the freeze is re-set and that census repeated
    before either recovery path — path (a)'s exact-baseline rollback or path (b)'s reviewed revert
    — and, where a return of the legacy workflow is possible, that workflow is disabled and read
    back first, because an ungated file would deploy over the restored version without this
    window's gate.
- **Recovery path (a): an operator's version rollback.** `wrangler rollback <version-id> --name
  <worker> --config <config> --message "…"`, with the account in `CLOUDFLARE_ACCOUNT_ID`, run from
  the site's directory by a person, outside the workflow, as the named operator action of the writer
  hold's window — the one write it allows with an account credential — using the version id recorded
  as the baseline before the deploy — the operator's capture of the paragraph above, or, where no
  window was taken, the serving version id the run's own step 9 recorded before its first write —
  never an id taken from the receipt of the release being rolled back, whose step 11 names the
  version that release deployed, and the same target when that release has no receipt because its
  run ended before step 11; and only after the ledger and data check of step 9 (F): a rollback
  restores code, and the older code must be able to read and write the ledger as it stands. The
  target must also be of the site's current mode and path: a version from before a completed
  public-only transition signs in with bindings that no longer exist, and a version from before a
  completed pull retirement expects the cron and the App secrets that retirement removed, so neither
  is one (§5, §10) — even if Cloudflare accepts the switch. Returning to pull is a reviewed
  restoration, not a rollback: a change that re-establishes the trigger and the credentials, merges
  through the gate, and whose first pull run is verified. The receipt's separate operator record is
  then annotated with the rollback and its own readback. Never the form without an id: Wrangler then
  skips the current deployment and takes the newest older deployment with a version at 100 percent
  (`wrangler@4.172.1 wrangler/src/versions/rollback/index.ts:170-196`), which can be a secret-only
  deployment or another intervening one rather than the recorded baseline. Never a historical id
  from a document as the default target.
- **Recovery path (b): a reviewed revert pull request**, merged through the same gate. There is no
  other path: the called workflow has no input that selects a commit, a dispatch takes the tip of
  the ref it selects, a re-run keeps its original commit and inputs, and a re-run is therefore never
  a recovery. The revert merges while the writer hold of §4.1 step 9 stays in force; once it is the
  exact verified head of `main`, the operator lifts only the freeze, for one recorded run id and
  attempt, keeps the hold until that dispatch's readback, and so uses a fresh dispatch. A revert
  dispatch that fails its checks re-freezes and re-drains under the same contract before any
  authorized rollback of path (a); an unverified rollback stops with the hold intact. A re-run keeps
  its original commit and ref; whether it re-reads a changed variable is not stated by the
  documentation, so the procedure never relies on one: use a fresh dispatch.
- **A rollback that fails, or whose verification fails, is a stop, not a retry.** The repository
  stays frozen and held: neither the rollback command's exit status nor a terminal run status
  releases the hold, only the restored serving read of §4.3 does, or the owner's named recovery
  (§10's exception). A second rollback is not attempted on an unverified one, and the hold stays
  through that read.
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
  - **Secrets.** `secrets.required` is `["OPERATOR_TOKEN"]`: that is the only Worker secret the site
    holds once the signed-in to public-only transition's cleanup is done; while that transition
    runs, the serving version still carries the retained sign-in bindings, unused (below). The two
    Cloudflare credentials are the pipeline's, not the Worker's. Session-secret length validation
    (`src/auth/config.ts:30,37`) is unchanged and applies to the signed-in branch, which still needs
    `SESSION_SECRET`.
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
    `STRATA_DEPLOY_FREEZE`; then take the writer hold of §4.1 step 9 and make its drain, the one
    complete census of §4.4, of every nonterminal run in the repository and of `production`'s
    deployments; and only then run the public-mode check. That first release supplies its candidate
    with `OPERATOR_TOKEN` alone: step 8 writes only the names step 7 named for that candidate, so no
    sign-in value is used for it or written to its file — not used, and not included in the
    candidate — although the environment still holds the pair, which retention allows. Deploy
    preserves the previous version's secret bindings on the candidate (§4 step 10): the candidate
    still carries the sign-in bindings, unused, until the cleanup deletes them, after the
    public-only version is verified serving. "Only `OPERATOR_TOKEN`" is that steady state after the
    cleanup, not the transition. From that check to the end of the cleanup the writer hold of §4.1
    step 9 stays in force, and its window admits no deployer at all between the check and the end of
    the cleanup — no release and no rollback: the freeze is set and no rollback is run, because a
    reviewed release or an authorized rollback can put a signed-in version back at 100 percent, and
    the cleanup would then revoke the client or remove bindings that version needs. The hold covers
    every capable writer the trust model of §4.1 admits — dashboard and OAuth operators included —
    not this workflow alone. Before the first destructive step the operator lists `environment:` in
    every workflow file on `main` and in each reusable workflow those files call, read at its pinned
    revision, and names every job that can resolve to `production`: a caller without an
    `environment:` key can still select it through its callee. That record is for whoever reads the
    hold; the drain does not depend on it, because a workflow file that `main` no longer names, or
    that has lost its key, can still have an approved run. The drain is the writer hold's one census
    and classification (§4.1 step 9), made here by environment — `production`'s deployments, each
    read by its current status and not its history — and over every nonterminal run in the
    repository, whatever its file and revision, with that contract's exemptions and its fail-closed
    rules: a joined same-group queued job is exempt only on §4.1 step 9's evidence that its
    admission stays blocked through this whole window and its recovery, a known non-writer is left
    alone, and an unreadable run, page or status stops the cleanup. The reservation names
    every authorized reviewer and every capable writer for the whole window — the complete eligible
    set, since the required-reviewers setting serializes nothing (§4.1 step 9) — and they approve no
    other run: the approval is the gate every production job that deploys passes, so a withheld
    approval holds every such writer, and the run read covers the rest. A writer that does not reach
    a terminal state, or a page or a status that cannot be read, ends the cleanup before anything is
    revoked. Before each destructive step the operator reads what serves
    and continues only while it is the public-only version; a different version ends the cleanup,
    and the removal is planned again. Every secret deletion, here and in §10's pull retirement, is
    an account-side write under the writer hold and follows one clause. A durable **pre-request**
    record is written before each deletion — the target account, Worker and config, the baseline
    deployment and version ids, the name to delete, the established operator identity and the
    request time. It is written because `wrangler secret delete` calls the Worker secrets DELETE and
    prints success and no id (`wrangler@4.172.1 wrangler/src/secret/index.ts:295-308`), and a
    secret, put or deleted, "creates a new version of the Worker and deploys it immediately"
    (https://developers.cloudflare.com/workers/configuration/secrets/, which says it of the delete
    as §4.1 says of the put): the freeze stops workflow deploys, not that, so these deletions are
    the window's only account writes and nothing else is. After the deletion, a same-target
    `wrangler deployments list --json --name <worker> --config <config>` must show the baseline
    still in its list and exactly one successor after it, that successor attributable to the
    recorded request and identity under the hold — author, source and time
    (`wrangler/src/versions/deployments/list.ts:59-66` prints the returned deployments as JSON; its
    text leaves the deployment id out on purpose, `:104`) — and `wrangler versions view <it> --name
    <worker> --config <config> --json` (`wrangler/src/versions/view.ts:67-70`) must show it created
    after the recorded baseline, under the operator identity the record established
    (`metadata.created_on`, `metadata.author_email`, which need not name a particular human for
    every token or session), with `resources.bindings` equal to the baseline's except that the
    deleted name is gone. The successor must also be the serving version — `deployments status
    --json --name <worker> --config <config>` on the same target shows it at 100 percent — carrying
    the binding change the record expected and the mode the cleanup is for, public-only here and
    push-only in §10. Equal bindings are a necessary test, not the proof: they do not make two
    versions the same code or secret values. Adoption is conditional on unambiguous provenance under
    the hold; an absent author, baseline or history, more than one successor, or any uncertainty
    means stop, not a guess, and an in-flight or unanswered deployment change is not made safe by
    one read. A resumed cleanup adopts an unrecorded serving version by the same test — never for
    being what serves — and goes on with the names the same-target `wrangler secret list` still
    shows. A version that fails the test ends the cleanup, which is planned again. No uncertain
    successor, unreadable history, unfinished request or failed absence read authorizes another
    deletion. The gate of each deletion is the absent-name readback that follows it — a successful
    `wrangler secret list --name <worker> --config <config> --format json` in the recorded account,
    which takes the Worker by name, resolves the account from the config and prints JSON by default
    (`wrangler/src/secret/index.ts:319-330,347-378`), and no longer names it — never the delete
    command's exit status. A GitHub environment secret is another kind of deletion and makes no
    Worker version: its readback is the same repository's exact environment secret-name list, `gh
    secret list --env <environment> -R <repository>`, and nothing else. The operator then reads back
    the actual binding-name set and re-runs this acceptance before calling the site public-only
    complete. From then on a version older than the public-only release is not a rollback target
    (§4.4 path (a)): it signs in with the client and session bindings just removed. The receipt
    marks those versions signed-in-retired; rolling back to one is a new transition that first
    restores the client and those bindings and reads them back, and after any rollback the readback
    of §4.3 tests the mode the target serves. Omitting a name from `--secrets-file` is not deletion
    (§4 step 10), and removal first would break code that is still serving signed-in. If the removal
    and its readback cannot be done under the approved transition, the site is not claimed "only
    `OPERATOR_TOKEN`" and the rollout is not completed silently.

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
   decides — its default is that a private deploy stays off until that token is approved and the
   environment controls are proven (§11) — and, on the Free, Pro and Team plans, loses the required
   reviewers of step 7, which exist there for public repositories only — and turns on branch
   protection for `main` (Q-B); this lane creates nothing. Before the deploy arm is turned on, the
   operator reads back for both repositories — `NevrLabs/strata` and `NevrLabs/strata-site` — and
   records in the site's first pull request: the caller's own Actions policy
   (`repos/{owner}/{repo}/actions/permissions`, not the producer's `/access` endpoint), the required
   checks' actual context names, source and a successful run on a test merge commit, and the active
   rules on `main` (`repos/{owner}/{repo}/rules/branches/main`) with the applicable rulesets' bypass
   lists read by an administrator. None of it is inferred from today's settings, from an org-wide
   default, or from `ref_protected`.

   Before any credential is installed (step 7), the same record carries the production trust model
   as a named decision row — Q-B's choice, with its owner, its date and the acceptance evidence that
   proved it — and the named owners: a base-branch `CODEOWNERS` file, which must exist on `main` to
   count for any pull request
   (https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/customizing-your-repository/about-code-owners,
   "CODEOWNERS file location"), covering itself and every path that executes or selects tooling
   under the token (§4.1: `.github/CODEOWNERS` and `.github/workflows/**`, the privileged scripts
   and the modules they import, the selected workspace and site manifests, the tool configuration,
   the lockfiles); and an enforced review rule that requires the Code Owners' review. Those are two
   controls and are named apart: the branch rule demands that review of the change; preventing
   self-review is the `production` environment's own setting (step 7), and a ruleset has no such
   switch. The `production` environment's policy is verified independently of the file and the rule
   — restricted to `main`, its required reviewers, **Prevent self-review** on, no admin bypass.
   Neither the file nor the rule exists in the product tree today: at `65024ec` there is no
   `CODEOWNERS` under `.github/`, in the root or under `docs/`. The default of Q-B is usable only
   after the file, the rule and the environment's policy are installed and proven on
   `NevrLabs/strata` and `NevrLabs/strata-site`, and before either repository installs a credential
   or moves a production value: the operator records the actual base-branch ownership of those paths
   and exercises two pull requests on each repository on the exact candidate — a workflow-only
   change and a preflight-only change — and requires the Code Owners' review to be demanded of each
   and each required check to be produced there. Those paths are resolved at their real paths on the
   actual reviewed candidate and its base rule — the selected workspace and site manifests, the
   lockfiles and the site-local tool configuration among them, and every local import and tooling
   input the configuration, the workflows and the privileged scripts execute or select — and
   effective Code Owners coverage of each resolved path, and of `CODEOWNERS` itself, is verified;
   basenames and example patterns alone do not prove coverage. A context with no producer is never
   required.

5. **D1 and R2.** In a checkout of the site with its dependencies installed, so the pinned Wrangler runs, the operator, authenticated to the account of step 1, runs `pnpm exec wrangler d1 create strata-nevrlabs` — it "provides the binding and UUID that you will put in your config file" (https://developers.cloudflare.com/d1/wrangler-commands/) — and `pnpm exec wrangler r2 bucket create strata-nevrlabs-files` (https://developers.cloudflare.com/r2/buckets/create-buckets/).
6. **First commit: only what runs.** `package.json`, `pnpm-lock.yaml`, `tsconfig.json`, `eslint.config.mjs`, `.gitignore`, `astro.config.mjs`, `wrangler.jsonc` with the real D1 id, `src/worker.ts`, `src/env.d.ts`, `src/content.config.ts`, `public/_headers`, the landing page and its CSS and assets once the mockup is approved, and `deploy.yml` with the `pull_request` trigger only. No `docs/` and no `sync.yml` yet. The pull request's dry run (§4 steps 1–6) must pass; `wrangler.jsonc` is committed and on `main` before any deploy.
7. **Environment policy, then environment secrets.** The `production` environment is created first
    with its policy and read back before any value is placed in it, as step 9 does for `sync`,
    because an environment that does not exist yet is created without protection rules when a
    workflow first names it
    (https://docs.github.com/en/actions/how-tos/deploy/configure-and-manage-deployments/manage-environments):
    it is restricted to `main`, requires an approval with **Prevent self-review** selected — without
    it a required reviewer may approve a run they triggered; the page is
    https://docs.github.com/en/actions/reference/workflows-and-actions/deployments-and-environments,
    "Required reviewers" — and has no admin bypass; "independent approval" below means that setting
    on; `pull-request` holds no secret (§4.1, Q-B). It is read back as well that none of the mapped
    names exists at repository or organisation level (`gh secret list -R NevrLabs/strata-site`, and
    the organisation's list under an administrator); one that does reaches the pull-request arm.
    Only then `gh secret set --env production -R NevrLabs/strata-site` for `CLOUDFLARE_API_TOKEN`,
    `CLOUDFLARE_ACCOUNT_ID`, `OPERATOR_TOKEN` and, on the signed-in branch, `OIDC_CLIENT_SECRET` and
    `SESSION_SECRET` (`openssl rand -base64 32`; at least 32 characters,
    `src/auth/config.ts:30,37`). Each value is piped from where it is made, never printed.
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
9. **Sync source, then sync — the inventory is approved first.** With the operator token, `POST
https://strata.nevrlabs.com/_strata/admin/sync-sources` with `{ "name": "strata-site",
"path_prefix": "strata/" }` (`README.md:28`). Before that request is sent, four things are verified:
that the exact source key — this name with this `path_prefix` — is unused on the approved target,
revoked or live, since a revoked one is rotated rather than created
(`src/store/sync.ts:305-331,357`); the branch and repository rules the source depends on (§4.1 step
2, and the rule of the Content paragraph below); that no repository or organisation secret of either
name exists as a fallback (below); and the owner-approved inventory — never empty, since the source
refuses an empty tree (§1) — which the tree is compared with before the commit merges (below). The
approved inventory is never a substitute for the checkout-bound selection item 10 measures. Q-R
(§11) recommends acceptance and requires an explicit recorded answer before this first production
source `POST`; a refusal or no answer leaves the source off. To the first request only the
fresh-source answer is accepted: `201`, which the route returns for a new source; `200` is a
rotation of a revoked one and `409` a live conflict (`src/plugin/routes/sync-sources.ts:40-55`), and
either, any other status or an ambiguous response stops here — the status is read, never piped on. A
`201` whose answer was lost is a state of its own: the source exists and is live, and its token
reached nobody, so installation stops here and the source is recovered under one record — the
recorded fresh attempt, the exact key and the operator who made it. It is not repeated in the hope
of a `201` — the repeat answers `409` — and no replacement is installed over it. On the same target,
the new live row is uniquely attributed to that recorded attempt before any revoke: the exact key,
its stable id and the creation evidence, read under that one authorized operator; a `409`, a list
entry alone or any inference from the status is no attribution of identity or permission. If
attribution, authorization or the unused, uninstalled state cannot be verified, stop without
revoking.

A `200` whose answer was lost is the same state for a returning source, and it is recovered under
that source's own record, never under a fresh attempt's: the exact key, its stable id — unchanged by
the rotation (`src/store/sync.ts:298,357`) — the revoke that preceded it and the operator who made
it. The row is attributed as that source, the list showing the exact key live with that same id, and
what is verified is the uninstalled state alone: the returned token reached nobody. That the source
published before is no objection, since a revoke clears the token's hash and leaves its pages intact
(`:380-400`); nothing is treated as a fresh row and the source keeps its identity, so its pages keep
their URLs. If attribution or authorization cannot be verified, stop without revoking, as above.

The list is read, `GET /_strata/admin/sync-sources`, which shows every push source and whether it is
revoked (`src/store/sync.ts:361-365`); revoke only that id with `DELETE
/_strata/admin/sync-sources/<id>`, whose stock revoke clears the hash (`:380-400`) and leaves pages
intact — the recovery is for the row attributed above — a newly created, unused one or a recorded
returning source — and its uninstalled state is verified above rather than assumed of the delete —
and read the same row back as revoked in the list, verifying that it is the row the same key will
rotate. Then repeat once, under that same recovery record and only once: the route answers `200` for
a rotation and `201` for a new source (`src/plugin/routes/sync-sources.ts:51`), and the store
returns that id and that flag with the token (`src/store/sync.ts:298,357`), so the repeat accepts
only `200` with `rotated: true`, the same expected id and a valid returned token. On that repeat a
`201`, an id mismatch, a missing field, another status or ambiguity stops before any value is
installed, and the source keeps its id, so no second row is created. A repeat whose answer is lost
is the same state once more and opens a new record with the same steps — attribute the live row,
revoke it, read it back as revoked, repeat — and a list that does not show the expected row, live or
revoked, stops here: nothing is installed before a `200` with both was received. A revoke whose
answer is lost is not retried blind, and the repeat does not follow it at once: a revoke request
that outlived its client can land after the repeat and clear the replacement token's hash — its
statement checks only that a hash exists (`src/store/sync.ts:396`) — so after a lost answer the list
is read again at least fifteen minutes after that request, a row still live is revoked again and the
wait starts over, and the repeat is made only on a read that shows the row revoked. Fifteen minutes
is the bound §10 already waits, the longest a scheduled invocation may run on the Workers Paid plan
(https://developers.cloudflare.com/workers/platform/limits/, wall time); a revoke is a request, not
a scheduled invocation, so here the number is a margin the design chooses and the list read is the
evidence. A revoke that answered `200` needs no wait: the route answers only after the statement has
run (`src/plugin/routes/sync-sources.ts:65-69`, `src/store/sync.ts:389-398`). A returned token is
proved before it is installed, by a small non-JSON probe: `POST /_strata/sync/push` with a non-JSON
body answers `400` for a live token (`src/plugin/routes/push.ts:61-66`) and `404` for a dead one
(`:48-50`); the `400` is required before the installation, and a `404` or an indeterminate result —
another status or a lost answer — stops the installation, nothing being installed or published with
that token, and is the same state once more, recovered by the same steps. The probe proves only that
moment: a revoke that outlives the margin above can still clear the token after it, which is inside
the residual Q-R asks the owner to accept (§11). The first sync after the recovery is a separate
check, made after the installation and read as item 10 reads it; it is not the proof the
installation rests on. The returned token then goes straight into
`gh secret set STRATA_SYNC_TOKEN --env sync -R NevrLabs/strata-site`, and `STRATA_URL` =
`https://strata.nevrlabs.com` the same way. The token is not a repository secret: any workflow that
a same-repository pull request runs can read one of those before its merge, and the push endpoint
authenticates the token, not the reviewed merge. It is the `sync` environment's, restricted to
`main` by its deployment branches rule: an open or re-synchronised pull request runs from
`refs/pull/<n>/merge` and does not match it, and a pull request's merged event runs from the base
branch, after its merge. The environment and that rule are created and read back before either value
is placed in it, because an environment that does not exist yet is created without protection rules
when a workflow first names it
(https://docs.github.com/en/actions/how-tos/deploy/configure-and-manage-deployments/manage-environments),
and no repository or organization secret of either name may exist beside it. The product's
`sync.yml` gains an `environment` input for it (§3), and the caller passes `environment: sync`. It
passes `main-head-only: true` as well: this caller is a new source, and only a caller that opts in
gets the head check of §1. A third commit adds `sync.yml` (with `path-prefix: strata/`,
`environment: sync` and `main-head-only: true`) and `docs/`. The prefix is not optional here: with
an empty prefix `docs/index.md` is the page `/`, which the seeded Welcome page owns as a web page
(`migrations/0002_seed.sql:2-3`), so the push would be a conflict. A dedicated prefix, or an
explicit file list with no `index.md` at the top, avoids it.

Before that commit is merged, the actual Markdown tree the caller will scan is compared with the
owner-approved inventory exactly: any unlisted file, or any intended public file without an
explicit `level: 1`, is refused — not just a count discrepancy after publication. For this
opted-in new-source publication, each selected body is required, before anything is sent, to be
the bytes of a regular reviewed Git-tree file in the intended `docs/` root at the executed SHA: a
symlink, an unresolved path and bytes that cannot be tied to that tree are refused, and the client
refusal of §5.1 is what makes that hold before its first request. The inventory is an itemised
list of every file intended for public reading, each with its canonical URL and the body the
reviewer expects at that URL. It is recorded in the pull request as that list, because the
client's log prints no path list (item 10). At acceptance the exact paths the pinned client
selected are reconstructed from the executed checkout, or taken from a separate selection record
measured on that checkout and bound to it — the approved inventory is never a substitute for that
measurement — and the two lists are then compared. The owner's answer to Q-R (§11) is recorded on
this checklist before the first production source `POST`, as step 9 requires. A file with no
`level:` would publish at the top level, so the approval is over the list and not over whatever
the directory happens to contain. Warden is not in the list.

10. **Sync acceptance.** The client prints one line per chunk — `strata-sync: <n> files: <a>
applied, <u> unchanged, <c> conflicts, <e> errors` (`scripts/strata-sync.mjs:102-103`) — and one per
finish round (`:138`), and it collects `**/*.md` under the directory itself, skipping dot entries
(`:37-44`). There is no overall N-file line, no path list in its log, and a count is not the proof.
So the acceptance reconstructs, for the exact checkout the run executed, the path list the client
selects — the sorted list it builds (`:46-53`) — from the executed checkout, or from a separate
selection record measured on that checkout and bound to it; the approved inventory is never a
substitute for that measurement. An empty list is not a sync but a withdrawal (§1): it has no finish
line, no supported withdrawal operation and so no acceptance, and an empty intended inventory — or a
missing `docs/` directory confirmed to represent one — stops here with acceptance unrecorded. Every
selected body must be the bytes of a regular reviewed Git-tree file in the intended `docs/` root at
the executed SHA (§5.1): the reconstruction resolves each path and refuses a symlink, an unresolved
path and bytes that are not those of that tree: a body is tied to it only when `git hash-object
  --no-filters` of the checked-out file equals the blob id of its tree entry at the executed SHA,
  since a `.gitattributes` rule such as `eol=crlf` changes the checked-out bytes without changing
  the tree (https://git-scm.com/docs/gitattributes, `eol`), and it must decode as valid UTF-8: the
  client reads it with Node's `utf8` decoder (`scripts/strata-sync.mjs:115`), and an invalid byte
  would be sent as U+FFFD. No two selected files may map to one page — `foo.md` and `foo/index.md`
  do (`src/sync/reconcile.ts:72-78`) — and the check is over the whole selection before the first
  request: the client sends chunks of fifty (`scripts/strata-sync.mjs:75`) and the receiver's own
  duplicate rule holds within one request only (`src/plugin/routes/push.ts:110-126`), so two such
  files in separate chunks would both be applied and the later would replace the earlier. The
  opted-in client refuses such a selection before it sends, and the acceptance checks the same on
  the reconstructed list. It compares the two lists path for path and keeps the totals, the
  current-head and authorized-reader checks below. It requires the total sent, summed over the chunk
  lines, to equal that list's length; for every chunk, `applied + unchanged = sent`, with zero
  conflicts and zero errors; and the finish rounds accounted across all of them: the archived count
  of each round is summed, and on a first sync it must be 0, with `finish: 0 archived, 0 remaining`
  on the last round. On a recovery rerun the gate is the readback, over a set wider than the
  difference between the two accepted inventories: a page that only an unaccepted attempt published
  — one that failed before its finish round — is withdrawn by the next head's finish as well. The
  set is every page of the previous accepted inventory and of the selection record of each
  unaccepted attempt since, that the new inventory does not list; the last round must end
  `0 remaining`, and each of them is then read back withdrawn once known outstanding work has
  settled (§1). Removed pages may remain readable, and neither job completion nor a count is proof:
  a page of the set that still reads, or whose withdrawn state cannot be verified, is the withdrawal
  stop of §1, and acceptance is not recorded. The archived counts are accounting, not a gate: the
  finish lines of every attempt are kept, and their sum may fall short of the set — a page an
  attempt never reached was never published, and the archive batch of a finish round
  (`src/store/sync.ts:212-226`) can commit without its answer — or exceed the difference between the
  accepted inventories, by a page only an unaccepted attempt published. One count is still a
  condition: the rerun's own archived count may not exceed the size of the set, since a larger one
  archived a page that no
  record accounts for. Conflicts do not fail the client (`:105`), which is why they are read from
  its lines and never from its exit status. An identical rerun may report `unchanged` instead of
  `applied` and must still end at 0 conflicts, 0 errors and 0 archived. The run's SHA is then read
  against the current head of `main` once more, here at acceptance and not only in the job's own
  admission. That is the proof of the first publication, stated as what it is: the run of the
  current head accepted the expected inventory with no reported conflicts or errors and finished. A
  completed job is not a publication fence: it says what that run did, and neither its status nor
  the next push is a guarantee about a request already sent or about a later one. The required
  readback is a named sample: the record names the pages read, and an authorized reader verifies
  each one's rendered body and clearance — the rendered body against the body the inventory expects,
  never rendered HTML against the Markdown byte for byte — with the lower-clearance negative of the
  next paragraph where the page's clearance matters. It is called full only after the per-path
  checks of that paragraph have been made for every page of the inventory.

    Then each page is fetched at the path the sync derives, not at the file's name:
    `strata/index.md` → `/docs/strata`, `strata/guide/intro.md` → `/docs/strata/guide/intro`, with
    the file's case (`src/sync/reconcile.ts:72-78`: the extension drops and `index.md` maps to its
    directory). Status and body are checked at each clearance the page is meant for — anonymous for
    level 1, and on the signed-in branch a named authorized session per level, a reader the page
    resolves itself (`src/plugin/routes/Page.astro:11-14` reads the reader and gets the page through
    it), never the operator's bearer, which is not that reader; where clearance matters a session of
    lower clearance is tried as well and must get the one 404.

**Content.** The first `docs/` is written for the site and approved for public reading at `level: 1`
explicitly, against the inventory above. Warden is excluded from the content inventory and from this
acceptance. The product's own `docs/` tree is not pushed as public content until it is cleaned: at
`65024ec`, `docs/design.md:129` still carries a Warden example. The inventory is not re-checked by
the sync: `level: 1` is read from frontmatter on every later push, and the push endpoint takes it.
What stands behind it is the docs repository's own rule: the sync runs from a push to its `main`,
and Q-B's protection is asked for that repository too, in the form a docs-only repository can prove
— enforced pull-request review on the merged revision, no bypass actor, and stale approvals
dismissed on push — and not in the two deploy contexts, `site / site` and `site-checks`, which a
repository without a deploy workflow does not produce and is not asked for. So every later file and
every replacement body arrives through a pull request reviewed on the revision that merged: an
approval given to an earlier revision is dismissed by the next push and carries nothing, where a
ruleset that keeps stale approvals would let a later, unreviewed body publish under it. The sync
does not check that itself: an administrator's read of that setting —
`dismiss_stale_reviews_on_push`, a ruleset parameter (https://docs.github.com/en/rest/repos/rules) —
is a precondition of registering the source, as the bypass-list read is of arming deploy (§4.1 step
2); the active rules of a branch are readable with Metadata, which the run token has; that read does
not replace the administrator's. A repository without that rule gets no sync source.

Browser or console steps: 1, 2, 3 and 4.

### 5.1 The example site's checks are the product's own (S5)

The pull-request path in `strata-site` does not re-implement the product's gates and does not trust
a tarball fixture: the caller's `site-checks` job (§1's `deploy.yml`; a required check beside
`site / site`, §4.1 step 2) checks out Strata at the same commit as the installed package, installs
and builds the site, and then runs the same K1 and K12 scanners against the site-owned module scope
of §3 — the whole site tree with its named exceptions, the site's `astro.config.mjs` included — the
runner `node scripts/check-site.mjs <site-dir>` that checkout carries, which needs the installed
package and the built Worker. Runner and package are therefore the same commit by construction, and
the runner reads the site's installed copy of the package to confirm it (below).

**The sync client reads regular files only when its caller opts in.** The stock client selects
Markdown entries by name (`scripts/strata-sync.mjs:38-44`: a symlink is neither a directory nor
skipped) and the read that follows resolves the link (`:115`), so a link at an approved path — a
file symlinked into the synced directory, or one pointing outside the checkout — would publish a
body that the reviewed revision does not contain, at that path's clearance. Branch protection
reviews the revision, not the bytes the runner reads, and the first-publication readback of §5 item
10 comes after the write. So before the first production source is created, the client gains an
opt-in switch — passed by the opted-in `sync` caller, the one that sets `main-head-only: true`, and
by nobody else — under which it refuses a symlinked entry, any entry whose real path leaves the
synced directory, an entry that is not a regular file of the tree at the executed SHA, a selection
in which two files map to one page, and a body whose `git hash-object --no-filters` is not the blob
id of that file's tree entry at that SHA (https://git-scm.com/docs/git-hash-object, `--no-filters`)
or that is not valid UTF-8 — the client reads each file with Node's `utf8` decoder
(`scripts/strata-sync.mjs:115`), which turns an invalid byte into U+FFFD, so the bytes sent would
not be the reviewed blob — compared for every selected file before the first request, with a
non-zero exit before its first request. A caller that does not pass the switch keeps today's
behaviour, as §1 promises the existing callers: the wiki's own workflow runs the client from its
workflow revision (`.github/workflows/sync.yml:76`). The switch is a change to the package's own
client, with a fixture in the product's tests, and it is recorded under U12 before the rollout.

The source checks are factored out of the root-only guard entry point; the example caller is not
required to have the wiki's three optional mappings. If the job runs the existing root guard fixture
or ESLint path instead of the factored scanner, it installs its own pinned dependencies in that
checkout as well and uses its working directory explicitly. Plant `.astro`, site-JS and audit-write
negatives and require them to fail.

`scripts/check-site.mjs <site-dir>`, its contract:

- **Resolution.** Reads `<site-dir>`'s installed `@nevrlabs/strata` and refuses anything but the checked-out commit — a `link:` into this checkout or a git resolution naming `strata-commit`; a registry tarball or another commit fails, so the checks cannot silently run against a different package.
- **Guards.** One concrete site-owned module scope is scanned, and every check below scans it: the
  whole site tree under `<site-dir>`, with the one named exclusion set excepted — `node_modules`,
  `dist`, `.astro`, `.wrangler`, `.worker-snapshot`, `public` and the generated declarations
  (`worker-configuration.d.ts`) — which the lint below reads as its ignores, the site's
  `astro.config.mjs` included, as the root's is (`scripts/guards.mjs:24`) — never `src/**` alone,
  because a page can import a module from anywhere in the site (`src/pages/x.astro` from
  `../../lib/db.ts`). The runner invokes `scripts/guards.mjs` from the Strata checkout with that
  scope as one argument, the site directory as a path relative to the guard's own working directory
  (`../site` in §1's `site-checks` job, whose two checkouts sit side by side); the guard has no
  site-root mode at `65024ec` — it takes no argument, walks `'src'` from its working directory
  (`:24`) and stats each entry relative to it (`:18-22`, `statSync` at `:21`, which follows a
  symlink) — and S3 adds that argument with one normalization: every path the guard sees is made
  relative to the verified site root before any predicate tests it, so the same site-relative scope
  serves the root install (`src/` under the repository root), the wiki (`sites/<name>/`) and a
  standalone site (`../site`) alike, and no predicate is written against the spelled path. So K1's
  `.astro` scan and K12's audit-write scan apply to the site's own code exactly as they apply here
  (§3, §9), and the K12 scan carries A2's scan of the publication table and A5's whole-file `INSERT
  INTO audit` rule, whole-file as they are here (§10, what S3 lands on). A static scan is a
  guardrail, not an import boundary: it proves what the selected paths contain, and `public`,
  generated or excluded directories, linked or external sources and import forms the scanners cannot
  read are not proven by it. Reviewed dependencies are a stated trust boundary — what the lockfile
  admits is what the build runs. For reviewed site-owned server code one isolated check closes the
  rest: the runner verifies the resolved first-party server build-input graph — every module the
  build resolves as a server input, recorded by the build before tree shaking and before output
  filtering and each followed to its real module identity — against the scanned scope, and fails on
  any input that lies outside it or whose provenance is unknown, so an ignored, generated, `public`,
  linked or out-of-tree source, or a link that resolves outside the site, never becomes a
  first-party server input. Its fixtures are a page importing a module from an ignored directory,
  from a generated one, through a symlink to a file outside the site and from under `public`; all
  four must fail it, and the ignored one is ignored by the scope's own named exclusions, not by a
  Git ignore alone, which leaves a directory inside the stated scope. This is a build-input check,
  not isolation from reviewed dependencies. The scanners are line predicates and miss an alias —
  `import { env as runtime } from 'cloudflare:workers'`, then `runtime.DB` — so the runner also
  lints the site's own scripts with the package's two K1 ESLint rules (`eslint.config.mjs:5-21`,
  applied at `:54-55`: `no-restricted-syntax` and `no-restricted-imports`, which see the imported
  name, alias or not), over the same scope. The site's own manifest therefore carries `eslint` and
  `typescript-eslint` at the package's ranges (`package.json:25,27`), because the site's scripts are
  `.ts`, which ESLint's default parser cannot read. Its `eslint.config.mjs` has four entries: the
  site's ignores — the same exclusion set — `...tseslint.configs.recommended`, which gives `.ts`
  files the TypeScript parser, as `eslint.config.mjs:36` does here; the root's `**/*.d.ts` exception
  (`eslint.config.mjs:43-48`: `@typescript-eslint/triple-slash-reference` is off, because the site's
  `src/env.d.ts` hands types over by a reference directive and the recommended preset reports it);
  and the two K1 rules over every script file of that scope, `no-restricted-syntax` with the
  package's `D1_SYNTAX` and `no-restricted-imports` with its `ENV_IMPORT`
  (`eslint.config.mjs:49-57`), both imported from `@nevrlabs/strata/eslint/k1`, the package's export
  (§3). The lint runs from the site's install — the one the `site-checks` job already makes (§1) —
  with the site as its working directory. Its proof is the package's own TypeScript negative, by
  ESLint's Node API: `lintText` selects the configuration by the `filePath` it is given
  (https://eslint.org/docs/latest/integrate/nodejs-api, `eslint.lintText(code, options)`), so the
  runner instantiates `ESLint` with the site as its `cwd` and its config and passes
  `test/fixtures/k1-violation.ts` as the site path `<site-dir>/src/k1-violation.ts` and
  `test/fixtures/site-k1-outside.ts` as `<site-dir>/lib/db.ts`; every `// expect:` line of both must
  be reported with that `ruleId` at that line — the outside fixture's direct `env.DB` by the
  scanner, and the aliased import it tags separately by the site-cwd ESLint run, as
  `scripts/guards.mjs:47-69` requires here — a parser error, an empty result or an ignored-file
  warning is a failure, never a pass. The existing fixture carries the `env` import and the
  tagged-syntax cases (`test/fixtures/k1-violation.ts:1-15`); the aliased import is a separate
  assertion: the outside fixture gains one such line, `import { env as runtime } from
  'cloudflare:workers'` tagged `// expect: no-restricted-imports`, the alias a line predicate
  misses. The `.astro` frontmatter scan gains a second predicate for the same rule: a frontmatter
  that imports from `cloudflare:workers` at all fails, alias or not — no `.astro` file of the
  package imports it at `65024ec` — and `test/fixtures/site-k1-alias.astro` (`import { env as
  runtime } from 'cloudflare:workers'`, `const db = runtime.DB`, `db[method](…)`) is its negative.
  The runner refuses, before it runs the smoke, a site whose effective source root is not
  `<root>/src` — the site contract fixes it there — including an out-of-tree or excluded root; the
  setting is read as Astro resolved it, never inferred from a substring of `astro.config.mjs`.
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
  environment variable: the runner exports `STRATA_LOCAL_STATE` to that path before the preview
  starts — as A1's `run` does (`docs/design.md:285,322` at the pin) — passes that same path to every
  Wrangler `--persist-to`, the migrations and the seed's D1 and R2 commands included, and, before
  any assertion is made on `STRATA_LOCAL_STATE`, the run's own seeded responder is read back: the
  seed writes one row unique to the run, and the preview must answer with that row, so a preview
  serving the familiar fixture rows from a default shared state proves nothing and fails first. The
  canary asserts the configured state (§5.1's canary: the preview serves the rows the seed wrote to
  that path and nothing else), so two runs never share a database and neither falls back to a
  default shared one. A signed-in fixture config, if that mode is tested, is staged under a marked
  name and always removed. It exits non-zero on the first failed check and prints the failing
  check's name.

**The canary is separate and comes first.** Before any production trigger is added, the S5 author
and the operator prove a fresh, disposable, git-installed site end to end: the same deploy and
preflight configuration, the token boundary and environment, the approved merge and check reads, and
a first-deploy detection that tells three answers apart — a Worker that exists and has no
deployments, a scoped absent Worker, and a permission or timeout error — each recorded verbatim,
code and text, so that only the first two can be read as an empty baseline and the third stops a
release; the initial migrations and secret upload, the actual serving status, headers and auth mode,
and a subsequent no-op migration. It also proves the binding types and fields of the serving JSON
for two R2 jurisdictions, with a same-name bucket in the wrong jurisdiction refused: no schema and
no identity can be inferred from upload metadata, so the fields step 9 reads are read back as they
are served, and the names step 9 uses are corrected to what it prints if the two differ. It also
covers the signed-in to public-only transition with the retained values present, the positive
transition, which a site that never held the values cannot show: a disposable signed-in site's
environment keeps its sign-in values while the public-only candidate is built and deployed, the
preflight counts `OPERATOR_TOKEN` alone, the file omits the pair, the deploy passes and the readback
shows the public mode; and the App trio's and the sign-in pair's value predicates run there against
populated environments, in both modes. `d1 migrations list` has no `--json` at the pin
(`wrangler@4.172.1 packages/wrangler/src/d1/migrations/list.ts:24-50`, its options), so the workflow
parses what it prints, and the canary exercises that parse. No successful canary receipt means
production is not armed, and the first deployment stays the separately authorised step of §5 step 8,
behind Q-T's confirmation (§10). The canary is not the production rollout.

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
| K1 | Unchanged rule. S1 moves the middleware to `src/plugin/middleware.ts` and the lint exception that lets it import `env` moves with it (`eslint.config.mjs:68`). S3 widens lint to site code (`eslint.config.mjs:52`) and the guard's path predicate (`scripts/guards.mjs:72-73`) to one site-relative scope — the whole site tree under its verified root, with one named exclusion set for both, the generated declarations included (§3, §5.1) — with negative fixtures at site paths (§3). |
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
| K12 | Unchanged rule. S3 widens the guard's scan to the whole site tree under the same site-relative scope and exclusion set, and its extension filter (`scripts/guards.mjs:39`) to every script extension, carrying A2's and A5's whole-file checks over it, with a negative fixture at a site path (§3). |
| K13 | Unchanged. |
| K14 | Unchanged. |
| K15 | Unchanged in code. `OPERATOR_TOKEN` lives per site, in that site's `production` environment and its Worker; `secrets.required` lists it in both Q3 branches, so a deploy without it fails at §4 step 7. |

The response-header section, `docs/design.md` §8, gains one sentence: a site's own inline script needs its hash added to the package list, so sites ship scripts as files.

## 10. Build order

**Order: S1, S2, then A1, A2 and A5, then S3, then A8, A3, A4, A6 and A7, then S4, then S5.** Each is one pull request, one review, CI green as it stands. A8 keeps its place in §12.11's order — A8 ahead of A3, because A3 needs its per-source counts — and the sites order keeps that; A8 touches none of the files S3 moves. A2 and A7 edit the middleware, which after S1 is `src/plugin/middleware.ts`; their §12.11 rows name `src/middleware.ts` and are read with that path.

| PR | Scope | Test that proves it |
|---|---|---|
| **S1** package shape | §2.2 JSDoc conversion; §2.3 middleware move and registration; §2.4 S1 delta — `eslint.k1.mjs` created, imported by the root config, exported and packed as `./eslint/k1` — `pnpm-lock.yaml`, toolchain pin, frozen installs; §2.6 rule 1's check in `ci.yml`, required there before the first pin relies on the rule; `src/push-worker.ts`; `docs/design.md:16,21` correction. The root stays the wiki's install. | Existing CI unchanged and green, plus the rule 1 check with its five fixtures. New job "package installs into a clean site": `pnpm pack`; a scratch project from `test/fixtures/consumer/` outside the workspace (its own `package.json` naming the tarball and the three peers, `astro.config.mjs`, `wrangler.jsonc` with local bindings, `src/worker.ts` shim, `src/env.d.ts`, `tsconfig.json`, `src/content.config.ts`); `pnpm install`; `node -e "import('@nevrlabs/strata').then(m => { if (typeof m.strata !== 'function') process.exit(1) })"`; `wrangler types`; `astro sync && astro check`; `astro build`; `wrangler d1 migrations apply DB --local --config wrangler.jsonc`; preview, then `/docs/` 200 with the seeded page, `Cache-Control: private, no-store` and the CSP (proof that the registered middleware ran and built a Reader), then `node_modules/@nevrlabs/strata/scripts/csp-hashes.mjs` over that page's HTML and the header it received. The fixture installs the pinned pnpm and Node, `astro check`, TypeScript, Wrangler and all three peers; its migrations and its preview use one fixture-only state path, never the default shared state; and S1 is blocked on the package-source check, this clean-consumer check and the rendered request (H). |
| **S2** home rule | §6: `home` option, `src/plugin/routes/home.ts`, the guard; `src/pages/index.astro` deleted with `home: 'docs'` in the same commit; `signIn: false` if Q3 is answered "public only" by then (§5) | `test/plugin/home.test.ts`; the fixture builds of §6; smoke: `/` → 302 `/docs/` with CSP and `private, no-store` |
| **A1, A2, A5** | §12.11 rows, unchanged | as §12.11 |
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
operation and on the preview (§12.11, the A1 row), A2's K12 scan of the publication table and A5's
whole-file `INSERT INTO audit` guard (A2 and A5 rows), and every existing smoke assertion. It also
requires A2's **deployed** ledger, evidenced by A2's own run receipt rather than by A2's merge:
`0009` and `0010` are applied on the live database, the receipt shows the deploy that applied them,
and the ledger it was applied to is the exact frozen ordered one step 9 reads. Its pull request runs
the whole CI with the wiki in `sites/wiki`, including the smoke and the required dry run.

**No pull source is retired with work undone.** Only after explicit Q-P authorization is a pull
source retired, and each affected source ref is held at its agreed recorded SHA before the final
reconciliation. Before the pull writer is switched off — before the retiring change below merges —
an immutable final snapshot is agreed for every pull source: the full SHA of each source's branch
head, recorded on the retiring change. The pull writer is left running until each source is
reconciled to that snapshot or expressly dispositioned, and that is verified, not assumed. And the
snapshot is held, not only read: from before that reconciliation until the pull writer is off and
the retirement read back, each source's branch accepts no push — a no-bypass branch protection rule
that refuses pushes, set and read back on each source's repository, lifted only after the retiring
release's readback — so no new branch advance is possible. That lock does not stop an invocation
that has already sampled an older SHA, which is what the two cutoffs below are for. A repository
whose branch cannot be locked keeps its pull sync: that source is not retired.

The scheduler's run does at most fifty units of work per source (`src/store/sync.ts:25`, `:21`); a
run that stops at the cap saves a cursor and resumes from it at the next tick
(`src/sync/reconcile.ts:313-314`, `:380`, `:297-298`), and one that reaches the end of the tree
clears the cursor and records the head (`src/store/sync.ts:233-235`). Those two rows are supporting
evidence only: the cursor and the last applied SHA are recorded separately
(`src/store/sync.ts:85-89,228-236`), a run can stop on a failure, and a source is skipped when the
shared budget is spent (`src/sync/reconcile.ts:402-417`), so an empty cursor alone says nothing
about the source's final contents.

For each source the record is one of two outcomes, and one is enough. **Completed reconciliation:**
no pending cursor and a last applied SHA equal to the snapshot's, read from the database itself
because no route lists a pull source's cursor — `GET /_strata/admin/sync-sources` returns push
sources only (`src/store/sync.ts:361-365`), so the read is `wrangler d1 execute <the database>
--remote --command` with the query `"SELECT id, repo, branch, last_applied_sha, cursor FROM
sync_sources WHERE branch IS NOT NULL"`; the tree of the snapshot compared with what the pages hold,
every file of it applied; and a readback of each page's expected body and clearance, and of the
withdrawals, a page the snapshot no longer carries being archived. The cursor and the applied SHA
support that evidence and do not replace it. **Or the owner's disposition:** a source that cannot be
brought to its snapshot, because its branch moves faster than one run applies, and every page left
unapplied or refused, are not read as completion, and the owner's explicit disposition of each is
recorded on the retiring change: a page left over is accepted as it stands, or the retirement stops,
because this design has no operator withdrawal of a repo-owned page (§1) and no page is archived by
hand. A source with neither outcome recorded is not complete, and pull is kept.

**Pre-switch evidence, before the retiring merge.** After explicit Q-P, the agreed locks and heads
are verified, the pre-lock invocation drain is completed, and completion or the owner's explicit
disposition is recorded for every source. That drain is the first cutoff, the lock readback plus
the invocation wall-time bound: the lock is read back, and the three verification reads above
follow no sooner than fifteen minutes later — the longest a scheduled invocation may run on the
Workers Paid plan (https://developers.cloudflare.com/workers/platform/limits/, wall time) — so no
invocation that began before the lock readback is still executing. This is what the retiring merge
waits for; the second cutoff below depends on the change that merge introduces serving, so it
cannot be a precondition of it.

**Post-switch clearance, before any credential is removed.** Deploy and read back the push-only
Worker and the schedule's removal, which begins the second clock rather than proving anything by
itself. Establish no-new-start accounting for propagation: adding, updating or deleting a Cron
Trigger "may take several minutes (up to 15 minutes) to propagate to the Cloudflare global
network" (https://developers.cloudflare.com/workers/configuration/cron-triggers/, "Update
configuration"), so when old invocations can no longer start is established from that confirmed
removal and its interval, unless stronger no-new-start evidence exists; then wait the additional
invocation wall-time bound from that cutoff and prove outstanding writes settled, with any
outstanding scheduled write accounted for. A successful schedule read and a verified serving
version are neither of those cutoffs. On a plan without that wall-time limit pull is not retired.
Before any credential removal, under the cleanup hold and with the same refs still locked, reread
the publication and every recorded disposition, including verified withdrawal where selected: that
final per-source reread, not the deployment's readback, is the gate on the first deletion. Release
only after final cleanup readback.

If the lock, either cutoff, the drain, the write settlement or the readback cannot be proved, the
retirement is not completed and no credential is removed: pull is kept, or where it is already
switched off the source stops under the hold and the reviewed restoration path of §4.4 is used
before pull is relied on again. Unexpected branch movement, unfinished scheduled work or drift stops
the retirement and requires a newly verified or dispositioned snapshot. No source moves, no new
source takes those pages, and no existing push caller changes.

**And not onto another source.** A page belongs to the source that created it: a synced file that
lands on a page another source owns is refused and never overwritten, archived or not
(`src/store/sync.ts:124-136`). So once the scheduler is gone, a new push source cannot take a
retired source's pages over, and they stay as they were last applied. Moving one source to push is
the change §1 leaves to a separate design; until it exists, retiring pull means each pull source's
pages are kept as they are or withdrawn one by one, and Q-P's default, to keep it, stands for the
wiki's own.

**What the wiki keeps (pull compatibility).** The wiki uses `./worker/pull` (§2.5) and keeps its
`triggers.crons` (`wrangler.jsonc:22`), its D1 and R2 bindings, its three `GITHUB_*` Worker secrets
and their `STRATA_GH_*` names, which the caller maps by name (§3, §4 step 8). Whether the wiki pulls
today is not said here, because that would mean reading secret values: today's workflow takes the
whole trio or none of it (`.github/workflows/deploy.yml:60-81`). So before the mapping pull request
runs, S3 verifies the wiki's actual posture: that the values its candidate needs resolve from the
`production` environment and from no repository or organisation fallback, and whether the App trio
is active and authorized there. If it is, it is proven in `production` and the pull behaviour is
preserved as it is; if the trio is absent, S3 stops before that pull request and asks the owner,
rather than turning pull on to satisfy the preflight or dropping it by accident. When the owner
retires pull (Q-P) — on the owner's answer, and only after the pre-switch evidence above is on
record: the agreed locks and heads verified, the pre-lock invocation drain complete, and
completion or the owner's explicit disposition recorded for every source — one reviewed change
does all of it; preflight counts what the candidate takes, not what the environment retains (§4.1
steps 7–8), so the push-only release passes while the three values are still in the environment:
the shim switches to `./worker`; `triggers` becomes `{ "crons": [] }`, because an absent `crons`
leaves the deployed schedule in place and only an empty list removes it (`wrangler@4.172.1
deploy-helpers/src/triggers/deploy.ts:385-392`); and the caller's three `STRATA_GH_*` mappings go
in that same pull request. Until that release has deployed and been read back, the older Worker
can still run its scheduled pull with the secrets it holds. The deletion then waits for the
post-switch clearance above — the push-only version and the schedule's removal read back, the
propagation accounting and the invocation bound waited out, outstanding writes proved settled, the
same refs still locked and the publication and every recorded disposition reread under the cleanup
hold — and not for the deployment alone. Then the
operator deletes the three Worker secrets with `wrangler secret delete` (a deploy's secrets file
never removes them, §4 step 10) and the three environment secrets. That deletion follows the
public-only transition's discipline (§5), clause by clause: the pre-request record before each
Worker-secret deletion, and, for a GitHub environment secret, the same repository's environment
secret-name list as its only readback, since it makes no Worker version. The writer hold of §4.1
step 9 is taken and its full drain is made **before** the readback that authorizes the retirement —
not from that readback — and it then holds through each deletion to the final readback:
`STRATA_DEPLOY_FREEZE` set, no rollback, and the authorized secret deletions are the only
account-side writes in that window. The authoritative mode and baseline read — the serving version,
the cron trigger and the bindings — is repeated after the full drain and before the first
destructive action, and before each one after it, and the operator continues only while they are the
push-only release's, or the successor version a `wrangler secret delete` made and the operator
proved to be so by §5's deletion clause, which governs each of these deletions too: the pre-request
record, the same-target list with the baseline and exactly one successor, and provenance or a stop;
the gate of each is the absent-name readback — the same-target `wrangler secret list` for a Worker
secret, the environment's secret list for a GitHub one — never the delete command's exit status. The
hold is released only after the cleanup's own readback.

**S3 release.** Preconditions: the owner's answer to Q-W and Q-T's confirmation; the recorded trust
decision with its owners, date and proof, the Code Owners file, the review rule and the `production`
environment's policy proven as §5 step 4 says, all before any production value moves; branch
protection on `main` (Q-B) with a `required_status_checks` rule naming `site / site` and
`site-checks` and a `pull_request` rule with a required review and no bypass actor — the rules read
back from `repos/{owner}/{repo}/rules/branches/main` (§4 step 2), and each applicable ruleset's
bypass list read back by hand, by an administrator, on the ruleset settings page or with
`gh api repos/{owner}/{repo}/rulesets/{id}` under an administrator's own login, because no workflow
token can read it; and a deploy only from a merged pull request that an approval covers, which the
gate reads on every deploy — the repository is unprotected today
(`gh api repos/NevrLabs/strata/branches/main` → `"protected": false`, no rulesets, read 2026-12-11);
A2's deployed ledger, evidenced by its run receipt; **no pending migration and no `apply`** — S3's
caller passes `migrate: false`, and step 9 reads the exact frozen ordered ledger and requires zero
pending, failing instead of applying, which is what makes S3 schema-neutral; and the serving
deployment and version recorded with `deployments status --json --name <worker> --config <config>`
together with that config path, the account, the D1 ID, the attachment bucket and its jurisdiction,
and the two full SHAs, with deploys frozen (§4.4). The wiki's production values are set in its
`production` environment — verified to resolve from there and from no repository or organisation
fallback, as the paragraph above requires — and the repository-level secrets of those names are
deleted (`gh secret delete`, which errors on a name that is not there — the App trio was not there
on 2026-12-11 — and prints success alone; the gate of each deletion is the absent-name readback that
follows it, never the command's exit status), both read back again afterwards and the organisation's
list for the wiki read as §5 step 7 has it, before the pull request that adds the mapping caller
first runs: its own check run maps the names on the pull-request arm, and a repository-level copy is
what a same-repository pull request's `${{ secrets.NAME }}` resolves there. Today's workflow reads
its Cloudflare credentials and the App trio as repository secrets
(`.github/workflows/deploy.yml:20-21`, `scripts/guards.mjs:86-87`), and until those copies are gone
the pull-request arm receives them and the boundary of §4.1 does not hold for the wiki. From that
deletion until S3 merges — for as long as that pull request stays open, so it is opened when its
merge is planned — the legacy workflow cannot deploy, its values being gone: nothing deploys in that
interval, by design.

The window is controlled as one merge:

1. **Rehearse both transitions first.** The S3 author and the operator run them on disposable pull
   requests, including producing both checks before the legacy workflow is disabled and recording
   what it produces for a pull request once it is disabled. Exposing the two jobs separately is
   simpler than a second hidden exception.
2. **Enter the window.** Obtain both successful PR checks on the exact S3 test merge and record the
   protected base. Hold all other `main` merges and disable auto-merge and queue admission for the
   window. The freeze does not reach the legacy workflow, which knows no gate, so disable it at the
   repository level, `gh workflow disable deploy.yml -R NevrLabs/strata`, and confirm the disabled
   state, recording the workflow's id — `gh api repos/NevrLabs/strata/actions/workflows/deploy.yml`
   — because a file name is not a durable identity and the merge edits that very file; disabling a
   workflow does not cancel a run already started, so those runs are drained by step 3's census and
   not by a separate status sweep here; read the workflow back as `disabled_manually` after the
   disable and again after the merge, before the dispatch. The disabled workflow is treated as
   producing no
   pull-request check unless the rehearsal of step 1 showed otherwise and recorded it: both checks
   for the S3 merge are the ones obtained before the disable, on this exact merge commit, and for no
   other. If the head changes and they must be refreshed, the window is left and entered again:
   re-enable the workflow while every other `main` merge is still held, obtain both checks on the
   new test merge commit, disable it again and re-read the baseline at step 3. There is no producer
   independent of that file for `site / site`, which is why the window closes on any other merge.
3. **Hold, freeze, drain, then record.** The order is §4.4's, because a production job approved
before the window, outside `deploy.yml`, could otherwise finish after the capture and leave a stale
rollback target. So first the writer hold of §4.1 step 9: the reservation is taken with every
authorized approver and every capable writer, dashboard and OAuth operators included, before any
approval is given, and the window's one allowed writer is a single dispatch of step 5 — its run id
and attempt recorded when it starts, after the gated file is confirmed on `main` — the release this
window exists for, sent once and never re-run, its failure going only to the one rollback this step
names and never to a second dispatch; the `production` environment's required reviewers approve no
run from here until the checks of step 5 pass, except that one; every other push or dispatch
admission is blocked through the reservation; and no capable writer deploys anything by hand in the
same window, with one exception: when the dispatch of step 5 fails its checks, the window ends in
the recovery §4.4 path (a) gives, the operator's rollback to the baseline this step records, as a
named operator action. Then `STRATA_DEPLOY_FREEZE` is set. Then the writer hold's one census and
classification (§4.1 step 9) is made for this repository — the contract §4.4 names, not a second
procedure — carrying the legacy workflow's id across the revisions of the file the merge edits, so
no separate legacy query is made once the repository-wide inventory is shown to carry that id;
disabling does not cancel a run already started, which is why those runs are drained rather than
   assumed gone, and the waiting competitors and unclassified writers of that census are denied,
   cancelled and drained first — known non-writers are left alone, and only that contract's
   exemptions apply to jobs and their deployments — each read through the pending-deployment read.
   At each boundary this window has — the merge readback, the dispatch's record and check, the
   approval and the rollback — the same classified census is repeated in full, because each of them
   depends on nothing else writing. Only when the census is quiet — every competing and unclassified
   writer at a terminal state — is the serving baseline captured, with the receipt fields of §4.4.
   It is the rollback target that a failure after the merge uses.
4. **One merge.** Merge only the authorized S3 PR. Read back its exact merge SHA and verify it is
   still `main` and carries the caller; authorize no different SHA. If the head changes, stop; do
   not deploy a successor against the S3 baseline.
5. **Lift the freeze, and dispatch.** Only the freeze is lifted, for one recorded run id and
   attempt; the writer hold stays. Verify the disabled legacy state, enable the gated workflow — the
   file step 2 disabled, which now holds the gate — dispatch that exact current head, and record the
   run, its job and the attempt and check them against the reservation before the approval is given:
   it is the window's one allowed writer, and every other push or dispatch admission stays blocked.
   Keep the hold until the serving receipt and the cron, route and auth checks pass, and release it
   only then. Use a fresh dispatch after the lift, never a re-run: whether it re-reads a changed
   variable is not documented. If the dispatch fails its checks: re-set the freeze; disable that
   workflow again and read back `disabled_manually` as step 2 did, since a revert to the legacy file
   must not find it enabled; repeat step 3's held drain, so every other writer is rejected or
   drained as it drained them, and restore the exact recorded baseline by §4.4 path (a), the one
   named exemption, verified by §4.3's readback; an unverified rollback is a stop, not a retry. A
   failed rollback, or a failed verification of it, leaves the repository frozen and held: there is
   no second automatic rollback and no deploy, the owner's recovery is a separate authorization, and
   the hold stays through the restored serving read or that recovery. The separate owner-only
   two-check exception below is unchanged, and neither context is optional in it.

After the merge: the deploy log shows "No migrations to apply", the custom domain
`wiki.entelechia.cloud` and the run summary; the receipt shows that version at 100 percent and its
deployment id; routes, cron trigger, domain, headers and auth are read back in §4.3's order; and a
real sign-in. Failure modes: CI green but the deploy reads the wrong directory, a secret not passed
by the new caller, or the pull secrets dropped. Recovery is §4.4 path (a), to the version recorded
before the merge, the one deploy with an account credential that the window of step 3 allows, and it
ends at that rollback's verification — §4.3's readback of the restored version, its cron, route,
domain, headers and a real sign-in — not at the rollback command; at the time of writing the last
recorded `main` deploy is run 48420863744, `Current Version ID:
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
request does not produce both contexts — one is not enough — deployment stays frozen and the
operator asks for a new decision. §11 carries this question with its default.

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
6. **Q-P.** Keep the wiki's legacy pull sync (cron and GitHub App secrets) or retire it? Default:
   keep it until you retire it; retiring it needs your answer, and §10 says what the retirement must
   prove first — for every pull source, either completed reconciliation to an agreed final snapshot
   with its readback, or your explicit disposition of every page left or refused — before the pull
   writer is switched off.
7. **Q-B.** Approve enforcing pull requests, a required review with no bypass actor, and the two
   checks the gate reads, `site / site` and `site-checks`, on the branch that deploys, `main`, in
   both `NevrLabs/strata` and `NevrLabs/strata-site` — and, on `main` of each site's docs
   repository, which the sync runs from (§5), its own enforced review on the merged revision, no
   bypass actor and stale reviews dismissed on push, the two deploy contexts excepted because a
   docs-only repository does not produce them? Recommend yes, holding deployments until each
   context's actual name, source and a successful run are recorded on a test merge commit in each
   deploying repository, and until each applicable ruleset's bypass list is read back by an
   administrator: the active rules are readable with Metadata, which the run token has, and a bypass
   list is not; `contents: read`, `pull-requests: read`, `actions: read` and `deployments: read` are
   the four grants both deploy callers need. The example site's sync token is its `sync`
   environment's, restricted to `main` (§5 step 9); no existing caller is asked to move a token or
   change a pin here (§1). **Default for a private deploy:** the deploy path is public repositories
   only; a private deploy stays off until its read-only authentication is approved and separately
   authorized and the equivalent environment controls are proven — the required reviewers of §5 step
   7 exist, on the Free, Pro and Team plans, for public repositories only. A private docs
   repository's sync is not that decision: its caller-scoped read-only credential (§1) provisions no
   deploy credential. A required approval with self-review prevented has a cost: every production
   deploy waits for a named person who did not trigger it, so agents that merge to `main` on their
   own cannot deploy unattended. **Second, separate decision — the production trust model.** Three
   answers exist and are named apart: (a) every workflow author is treated as a production operator;
   (b) only reviewed, approved jobs in the protected `production` environment deploy — a
   caller-repository environment, restricted to `main`, with a required approval, self-review
   prevented and no admin bypass, holding the deploy credentials and Worker secrets, which the
   called job references only on the validated deploy arm (§4.1), with the Code Owners' control over
   the workflow files and over what else runs on the runner with the token as what makes a job
   trusted; and (c) credential release is bound to the intended workflow, a build-workflow-bound
   release. Recommend (b). No production credential is installed and no deploy runs before an actual
   choice is recorded and proven, whichever it is. If your account or workflow arrangement cannot
   enforce the environment boundary, (b) is not available to you: either hold the rollout, or choose
   (a) explicitly; (a) changes the security claim, not just where the secret is stored, and (c)
   holds the rollout until that mechanism exists. The same decision names the production trust
   model, and it is taken before any credential is installed: the environment gives its secrets to
   any approved job on `main`, while the pin, freeze, migration and binding checks run only inside
   `site-deploy.yml`, so an approved job outside it would deploy without them — which is why (b)
   rests on the Code Owners' control and (a) does not, and why (c) is what a GitHub environment
   cannot do (§4.1) and must be built and proven first. Either way the owner's answer is recorded on
   this document as a named decision row — the model chosen, its owner, its date and the acceptance
   evidence — before §5 step 7 installs anything, and the row names the owners: a base-branch
   `CODEOWNERS` file covering itself and every path that executes or selects tooling under the token
   (§5 step 4 lists them), and an enforced review rule that requires the Code Owners' review;
   self-review is prevented by the environment's own setting, a separate control (§5 steps 4 and 7).
   Neither the file nor the rule exists in the product tree today, so the recommended default is
   usable only after the file, the rule and the environment's policy are installed and proven on
   `NevrLabs/strata` and `NevrLabs/strata-site`; until then no credential is installed. **Third,
   separate decision:** must a build-to-deploy boundary exist before the first production deploy — a
   second job that deploys an uploaded artifact on a fresh runner (§4.1)? Recommend no for the wiki
   in v0.7, whose allowlist is empty today (`package.json:1-31`, no `pnpm-workspace.yaml`, at
   `65024ec`), so pnpm runs no dependency build, and whose lockfile is reviewed, and yes, before any
   site whose lockfile admits one deploys through this caller.
8. **Q4.** Analytics (§7): is per-page traffic counting acceptable on a classified wiki, and at what
   granularity? Default: no per-page or per-reader counting in v0.7.
9. **S3's emergency exception.** After restoring and verifying the compatible Worker, may the
   operator temporarily remove **both** required check contexts for **one named, reviewed S3
   revert**, with every other merge held, the review requirement retained, and both checks restored
   before the forward-fix merge? Default: no standing waiver — leave Deploy disabled and ask at the
   event if this has not been explicitly approved (§10).
10. **Q-R.** Q-R asks whether the owner accepts older bodies or clearance replacing newer ones,
newer pages being withdrawn, removed pages remaining readable after a failed finish, and delayed
work republishing a withdrawn page, and a revoke that outlives the margin §5 step 9 waits and clears
a replacement token. There is no time bound or fence; a verified current-head recovery after known
outstanding work settles is evidence, not a guarantee. Recommend accepting only by an explicit
recorded owner decision before the first production `POST`; refusal or silence leaves the source
off.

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
- **U12 — unverified before S3: an empty `environment` input leaves a job without one, and a caller
  that does not opt in is unaffected.** `jobs.<job_id>.environment` takes the `inputs` context
  (https://docs.github.com/en/actions/reference/workflows-and-actions/contexts, "Context
  availability"), so `sync.yml` can pass its input through. Bounds: neither was executed at the time
  of writing, and whether an empty string is taken as "no environment" was read on no page; both
  stay unverified until the probe below is recorded. The S5 canary cannot prove them: S5 follows S3
  in §10 and runs on the deploy workflow S3 introduces. A disposable probe settles both before S3
  merges. Use a scratch repository whose default branch is `main`, holding the caller workflow on
  that branch, and on the other ref the first arm is dispatched from, before the dispatch
  (https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows,
  `workflow_dispatch`: the file must be on the default branch, and once run, a workflow can be
  dispatched against any branch), the S3 branch's `sync.yml` at its exact candidate SHA, a real
  Markdown fixture and an isolated rejecting receiver — a disposable target that proves which dummy
  pair arrived, rejects both deterministically and writes nothing. Map both names in each arm, since
  the stock client exits before any request when either is missing
  (`scripts/strata-sync.mjs:25-32`): dummy repository values for the omitted input, and different
  dummy `sync`-environment values for the named input, in the disposable repository only; the
  scratch repository's `sync` environment carries the selected-branch rule for `main`, as the real
  one will, and every arm passes a value the receiver refuses. The first arm passes neither
  `environment` nor the opt-in and is dispatched from a ref whose head is not `main`'s; the second
  passes `environment: sync` with `main-head-only: true`, from `main`'s head. Require both attempts
  to reach the receiver with their designated dummy values and refuse without effects, read from
  each run's log and from the receiver's own record — the first arm's arrival is also what shows
  that a caller which does not opt in is unaffected, head check and all, since the head check would
  have stopped it — and require no attributable deployment for the first and exactly one for the
  second, joined by actual job/attempt. Before installing the first production source, a disposable
  current-head call that opts in must succeed, and stale and wrong-ref/same-SHA attempts that opt in
  must refuse. S3 does not merge until all of it is recorded in its pull request (§3): missing or
  ambiguous evidence blocks S3, and a probe that cannot be dispatched, or that ends in any other
  state, stops it. No temporary production caller is added for any of it, and no existing source
  takes this pin (§1). Legacy direct dispatch is proved too, with unchanged inputs and dummy values,
  at the exact candidate, beside the reusable omitted-input arm. In the disposable opted-in
  negatives the other controls are left permissive enough to reach the publishing job; the explicit
  head-gate refusal and no receiver request are required, and the positive current-head call is
  proved as well. The client's opt-in refusal of a symlinked Markdown entry, of an entry whose real
  path leaves the synced directory, and of two files that map to one page (§5.1) is recorded there
  too: a checkout carrying a symlinked `.md` ends the run before its first request, and a caller
  that does not opt in is shown unchanged. Missing evidence blocks the rollout at the stated gate.
  Lint waives only the exact unsupported `queue` diagnostic; GitHub must validate unchanged YAML.

### 12.2 Named gates

| # | Claim | Settled by | Fallback |
|---|---|---|---|
| U3 | `"main": "@nevrlabs/strata/worker"` (a package subpath) works through `wrangler types`, `astro build` and `wrangler deploy --dry-run` with the adapter's emitted config. That is the whole proof, and it is a dry run: a dry run resolves and bundles the entry Wrangler will upload, while a live deployment would add an account and a domain without testing anything more about `main`. A deployment without the site's one-line shim is permitted only for a site whose fixture passes all three on the pinned package and the pinned Wrangler; until then the shim is the default. | A pinned end-to-end fixture in CI, run by the S1 author if anyone proposes using it. | The default: the site's one-line `src/worker.ts` (§2.5). |
| U5 | Which Cloudflare account holds the active `nevrlabs.com` zone (name servers do not say). | The zone's operator, by a readback, before §5 step 2. | No resource is created until it is known. |
| U6 | The least-privilege permissions of the bootstrap credential and of the recurring deploy token (Workers Scripts, D1, R2, Zone and the custom-domain calls `wrangler@4.172.1 deploy-helpers/src/triggers/publish-routes.ts:257-292,384` makes). | The operator, by creating the tokens and exercising each call on the chosen account (§5 step 2). | No recurring token that passes on the minimum scope means stop; the broader bootstrap credential stays operator-only and is never a fallback deploy credential. |
| U7 | The JSDoc `.js` files pass the strict `astro check` in the root project — the package sources' own check (§2.8); the clean consumer's `astro check` and rendered request are a separate gate, not evidence for it. | The S1 author, by CI (§10, S1). | Keep the type in a `.d.ts` beside the `.js` file. |
| U11 | A landing page through `StarlightPage` with `template: 'splash'` renders under `prerender: false` with Strata's middleware, its headers and its CSP. Starlight's splash source supports the route data and the layout without a sidebar (`@astrojs/starlight@0.43.2` `dist/utils/starlight-page.js:54-66,92-108`), which says nothing about this packed site's render, its headers or its inline-hash acceptance. | The S5 author, by the rendered `/` checks of §6 and the `check-site.mjs` run of §5.1 against the git-installed site; the packed shape is the S1/S2 fixture's check, a different proof. | An ordinary Astro page with the same header and CSP gates. |
