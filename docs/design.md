# Strata Wiki — Design v0.5

**Status:** v0.5 closes review R3 ([reviews/R3-design-v0.4.md](reviews/R3-design-v0.4.md)); see Appendix A. v0.4 replaced v0.3's custom renderer with Starlight and kept its classification rules.
**Owner:** NevrLabs. **License:** FSL-1.1-ALv2. **Product home:** `strata.nevrlabs.com`.

## 1. What it is

Strata Wiki is a product-docs site, in the same space as Mintlify and Docusaurus. Every page and every revision carries a **classification** from C1 (public) upward. Each reader has a **clearance** from their identity provider (IdP), and every read path returns only what that clearance allows. Pages are stored in D1 and edited in the browser, so a change goes live without a rebuild.

**Built on Starlight, not beside it.** Strata is a Starlight plugin (`@nevrlabs/strata`). An install is an ordinary Starlight project, with `prerender: false` and the Cloudflare adapter:

```js
// astro.config.mjs of an install
export default defineConfig({
  output: 'server',
  adapter: cloudflare({ workerEntryPoint: { path: 'src/worker.ts' } }),
  prefetch: false,          // hovering a link must not render (and audit) a page
  integrations: [starlight({
    title: 'Acme Docs', logo: {...}, customCss: [...], components: {...}, locales: {...},
    prerender: false, disable404Route: true,
    plugins: [strata({ levels: ['Public', 'Internal', 'Confidential', 'Restricted'], idp: {...} })],
  })],
});
```

The install configures the look and behaviour through Starlight itself: theme, CSS, logo, component overrides, i18n, head tags, edit links, and community themes and plugins. Strata only adds what Starlight lacks: storing pages in D1, classification, sign-in, editing and sync. Strata's own UI pieces (badge, history, editor) are plain Astro components in the package. An install that wants different ones forks them; there is no second override map.

### Goals

- G1. Configurable levels: `levels` is an ordered list of 1–9 labels, and the first is always public. The default is four levels. Labels may be renamed; the list may not be reordered or shortened once pages exist (checked at startup against `MAX(level)` in D1, which fails closed).
- G2. Edit in the browser, live on save, with no rebuild.
- G3. Sign-in through any OIDC provider; clearance comes from claims.
- G4. Optional one-way sync from a git repo into D1, polled by cron.
- G5. Agents read through a bearer API, at their user's clearance.
- G6. Runs on Cloudflare Workers (Paid), D1 and R2. Nothing else.

### Non-goals (v1)

Export to git, push webhooks, full-text ranking (FTS5), back-channel logout, MCP, multiple locales for stored pages, compartments, approvals, comments, co-editing, WYSIWYG, multiple organisations, edge-cached HTML, and MDX in stored pages (stored pages are Markdown only).

## 2. Visibility (the only definition; `store/` implements it)

| Term | Meaning |
|---|---|
| Level | An integer from 1 to `levels.length`. Level 1 is public. |
| Clearance | The highest level a reader may see. An anonymous reader has level 1. |
| Reader | `{kind: anonymous\|user\|agent\|system, sub, clearance, perms}`, built once per request in Astro middleware. |
| Source | `web` (edited in Strata) or `repo` (synced from git and read-only in Strata). |

- **Page visible** = it is published and its **published revision's** level ≤ clearance. A reader with `page:write` also sees an unpublished page whose **head revision's** level ≤ clearance.
- **Revision visible** = its level ≤ clearance and its page is not archived. A reader without `page:write` sees only the published revision of a published page.
- **Diff visible** = both of its revisions are visible.
- **Attachment visible** = `attachment.level ≤ clearance` **and** its page is visible.

Anything not visible gets the K2 404.

Lowering a page from C4 to C1 leaves its old C4 revisions at C4. History lists only the revisions the reader may see, with no "N hidden" counter.

## 3. Architecture

```mermaid
flowchart LR
  B[Browser] -->|HTML, session cookie| W[Install Worker: Astro + Starlight + Strata]
  A[Agent] -->|Bearer access token| W
  W -->|SQL via store/ only| D[(D1)]
  W -->|objects| R[(R2 attachments)]
  W -->|OIDC| I[IdP]
  W -->|cron: read tree| G[GitHub App API]
```

What the Strata plugin adds to the Starlight project (through `addIntegration`, which injects routes and middleware):

| Piece | How |
|---|---|
| Page route | `docs/[...slug]`, injected by the plugin's Astro integration. Starlight always injects its own `[...slug]`, and an identical pattern would lose the tie; a static first segment wins by Astro's route priority. `/` redirects to `/docs/`. The route loads the page through `store/` and renders `<StarlightPage frontmatter sidebar headings>` with the HTML from the renderer. Starlight then draws the layout, sidebar, table of contents, prev/next links and theme. The install sets `disable404Route: true`, so every 404 comes from Strata's one renderer (K2). |
| Sidebar | Built for each request from the pages this reader can see, and passed through `StarlightPage`'s `sidebar` prop. Each path segment is a group labelled by its index page's title (or the segment name). A page with children is the group's first link. Siblings are sorted by `order`, then `title`. Prev/next follow the same order. |
| Search | Overrides Starlight's `Search` component with a dialog that calls `/_strata/search`: `LIKE` over the published revision's title and body, with the visibility rule in the same SQL, `LIMIT 20`. The input is bound as a parameter with `%` and `_` escaped. That route is cookie-only; agents run the same query through `/_strata/api/search` with a bearer token, at their own clearance. A hit at the top level writes one read-audit row through the same path as a page view (K12); a snippet of a lower level writes none. Pagefind is not used because it needs prerendering. FTS5 can come later if ranking matters. |
| Middleware | Registered with the plugin's `addRouteMiddleware` and Astro middleware. Builds the `Reader` and sets the §8 headers on every response. |
| Strata routes | `/_strata/login`, `/_strata/callback`, `/_strata/logout`, `/_strata/edit/*`, `/_strata/history/*`, `/_strata/search`, `/_strata/files/*`, `/_strata/api/*`, `/_strata/admin/*`. Using one prefix means no clash with page paths or with any `/auth/*` an IdP reserves. |
| Cron | The adapter does not export `scheduled`. The install ships `src/worker.ts`, which exports `fetch` (Astro's handler) and `scheduled` (the git reconcile, §6), with `triggers.crons: ["*/10 * * * *"]` in `wrangler.jsonc`. |

- **Rendering.** Stored Markdown is rendered with `markdown-it` (`html:false`, `linkify:false`, tables and strikethrough on) plus one anchor plugin. The slugger that writes heading ids also produces `StarlightPage`'s `headings`, so the table of contents matches. Links allow http, https, mailto and relative only. Output is wrapped in Starlight's `sl-markdown-content` styles. Mermaid renders in the browser with `securityLevel: 'strict'`. Astro's own Markdown pipeline is not used, because it passes raw HTML through.
- **Links between pages.** A relative link starts next to the page's file: against `/docs<path>`, the address the browser is on, with no trailing slash (F8). A page a repo sync took from an `index.md` is its folder, so its links to pages start inside that folder instead, against that address with a trailing slash; the page row's `origin_path` is what says so (P10). The visibility check and the emitted `href` use that one resolution (K3), and a visible link to a page is emitted as an absolute path. Any other relative link is resolved the same way and, naming no page, becomes plain text. An image address, or a relative link that leads outside `/docs/`, is left as written; the browser resolves it against the page's address, which has no trailing slash even for a page taken from an `index.md`.
- **No edge caching** of HTML or API responses: they are sent with `Cache-Control: private, no-store`. Only hashed static assets are cached.
- **No sitemap.** The template sets no `site`, so Starlight adds no build-time sitemap, which couldn't see D1 pages anyway.
- **Single locale.** Stored pages carry no locale in v1. Starlight's `locales` still translates the UI chrome.
- **P0 spike risks.** The P0 spike settles four things: that `/docs/*` is served by Strata's route (prove it with a request, not by reading the manifest), that `StarlightPage` works with `prerender: false` on the Workers adapter, that the Worker fits the size limit with Expressive Code included, and that the theme toggle still works under the §8 CSP.

## 4. Data model (D1)

| Table | Key columns | Notes |
|---|---|---|
| `pages` | `id INTEGER PRIMARY KEY, path UNIQUE, title, order, status(draft\|published\|archived), source(web\|repo), sync_source_id, origin_repo, origin_path, origin_blob_sha, head_revision_id, published_revision_id, updated_at` | `title` caches the published revision's title. It is written in the publish batch, so the sidebar never needs a join. `sync_source_id` is the sync source that owns a `repo` page; several sources may share a repo. |
| `revisions` | `id INTEGER PRIMARY KEY, page_id, base_revision_id, body_md, title, level, description, order, author_sub, author_name, created_at` | Never changed once written. `order` is nullable; NULL keeps the page's current order. `UNIQUE(page_id, base_revision_id)`. A body over 1 MB is rejected, never truncated. |
| `attachments` | `id, page_id, r2_key, sniffed_type, bytes, sha256, level` | `level` is fixed at upload: the level of the page's head revision at that moment. |
| `sessions` | `id_hash, sub, name, clearance, perms_json, refresh_enc, id_token_enc, access_exp, refresh_lock_until, expires_at` | The cookie holds 256 random bits; the table holds their SHA-256. `expires_at` = min(30 days idle, sign-in + 90 days). `name` is the ID token's `name` (else `preferred_username`), kept for the header; it authorises nothing. |
| `audit` | `id, at, actor_sub, action, page_id, revision_id, from_level, to_level, detail_json` | Append-only; the code has no update or delete path. |
| `sync_sources` | `id, repo, branch, glob, path_prefix, last_applied_sha, cursor, last_run_seq, push_token_hash, allow_empty` | `cursor` lets a capped run resume; `last_run_seq` orders the sources least recently run first (§6). A pull source (P4) has `repo` and `branch`; a push source (P7) keeps its name label in `repo`, has no branch, stores only the SHA-256 hex of its token, and carries the operator's `allow_empty` switch. |

## 5. Identity and clearance

- **Browser sign-in (BFF).** Authorization code with PKCE S256, `state` and `nonce`, held in a 10-minute AES-GCM `__Host-strata-tx` cookie. The callback verifies the ID token with `jose`, maps clearance, creates a session, and sets `__Host-strata` (`HttpOnly; Secure; SameSite=Lax; Path=/`). `next` must be a same-origin path. It is emitted only on a page that is not a not-found: a 404 carries none, so hidden and missing pages stay byte-identical (K2). Without it the login route returns the reader to a same-origin `Referer`, else `/`.
- **Refresh.** On the first request after `access_exp`, Strata refreshes the token and recomputes clearance. This is how revocations take effect, within one access-token lifetime. Only one refresh runs per session: a single-flight promise inside the isolate, and a D1 `refresh_lock_until` compare-and-swap across isolates. On `invalid_grant`, Strata reads the row again before deleting the session. A refresh that genuinely fails deletes the session, and the reader drops to level 1.
- **Logout.** Delete the session, revoke the refresh token (RFC 7009), then do RP-initiated logout with `id_token_hint`.
- **Bearer tokens (agents).** Verified with `jose`: allowed `alg` equal to the JWK's `alg`, `kid`, exact `iss`, own `aud`, `exp`/`nbf` within 30 s, and `typ`. Tokens carrying `act` or `cnf`, or a `nv_crit` naming anything, are rejected. Before verifying, the header and payload are parsed strictly: duplicate JSON members, `null` or wrong-type claims, and non-integer literals in integer claims are all rejected. Machine (`client_credentials`) tokens are rejected. The agent's clearance is its user's clearance, capped one level below the top (an install with one or two levels caps at level 1).
- **Clearance mapping.** One mechanism: one claim whose values map to levels and permissions.

  ```js
  idp: {
    issuer: 'https://auth.example.com', clientId: env.OIDC_CLIENT_ID, scopes: ['openid','profile','email','offline_access'],
    claim: 'groups',               // value may be a string, an array, or an object (keys are used)
    levels: { 'docs-internal': 2, 'docs-confidential': 3, 'docs-restricted': 4 },
    perms:  { 'docs-writers': ['page:write'], 'docs-admins': ['page:write','page:classify','space:manage'] },
  }
  ```

  Clearance is the highest level any value grants. No match means level 1. A preset is a function returning this object, for example `zitadel({ projectId })` for Zitadel's role claim. IdPs with nested org claims get a preset that flattens them, not a second mapping engine.
- **Permissions:** `page:write`, `page:classify`, `space:manage`. The IdP grants them through the same mapping. Reading the audit log needs `space:manage`, and is then filtered by clearance (K2): a reader sees a row only if it names a page at or below their clearance and carries no level above it, or if it names no page and its detail does not point at a page above their clearance (a sync's refusal names the page it refused). A page's level here is the higher of its head and its published level. So a manager with limited clearance cannot read the trail of a page they cannot see, nor learn from a refusal that the page exists.

## 6. Writing

- **Editor.** `/_strata/edit/<path>` shows the Markdown source with a live preview through the same `markdown-it` setup. Frontmatter fields: `title`, `level`, `order`, `description`.
- **Save.** One D1 `batch()`: insert the revision with `base_revision_id` = the client's base, then `UPDATE pages SET head_revision_id=? WHERE id=? AND head_revision_id IS ?`. The store refuses unless the client's base *is* the head it authorised against, so the permission, level and visibility checks and the swap look at one row. If the update matches no row the batch rolls back and the client gets **409** with a diff. `IS` makes a page's first save safe too, and a save that carries a base for a path with no page writes no page row. `order` is stored on the revision, like `description`, and the editor shows the head revision's; **Publishing** copies the published revision's order to `pages."order"`, so a draft never reorders the live sidebar and a Save then Publish keeps the reorder. **Publishing** needs `page:write`, publishes the head only (an older revision would change the page's effective level without `page:classify`), and the revision's level must be ≤ the publisher's clearance. It is the same compare-and-swap on `published_revision_id`, and it writes `pages.title` and `pages."order"` in the same batch.
- **Classification.** A save needs the revision's level ≤ the writer's clearance. A level change needs `page:classify` and a clearance ≥ max(old, new), and it is audited. **Lowering** a level forces a token refresh and a recheck first, against the same head row and before the write. If the IdP has a live decision endpoint, Strata asks it, and an outage means deny. Lowering to level 1 asks the user to confirm. A new page's level defaults to `min(top level, the writer's clearance)`; a writer without `page:classify` does not choose one on create (a client-supplied level is ignored).
- **Archive.** Needs `space:manage` only (not `page:write`), and the head must be visible to the manager. It is audited, and the page becomes invisible to every reader. A page synced from git cannot be archived on the web (**409**), like every other web write to it.
- **Accepted residual (writers).** Creating a page means editing a path that does not exist, so any `page:write` holder can tell a path they may create (200) from one that exists above their clearance or was archived (404). That is inherent to `UNIQUE (path)`; it leaks existence, never content. The editor itself answers a visible page with a hidden head with one neutral "You can't edit this page". An archived path is never reusable: it stays invisible to everyone, and saving it is the K2 404.
- **Git sync in (cron only).** Every 10 minutes, for each `sync_source`: read the branch's current head and its tree (GitHub App installation token), compare blob SHAs with `origin_blob_sha`, do at most 50 units of work (a file written, a refusal audited, or a page archived; refusals and archives are collected and written in batches of at most 50 statements), then archive removed ones as the cap allows. A file at a path another source (or the web) owns is refused from the tree and the page row alone, with no blob fetch. Tree-level errors are audited once per head, not on every resumed tick. Sources run least-recently-run first (`last_run_seq`), so one that spends the budget cannot starve the rest, and a tree walk that runs out of budget is audited as `sync_error`. A run that hits the cap saves `cursor` (`<headSha>:<path>`, ignored under another head) and leaves `last_applied_sha` alone; the next tick resumes. Only a run that finishes the tree sets `last_applied_sha` and clears `cursor`; a tick that finds that head unchanged with no cursor reads no tree at all. One fetch budget of 45 subrequests covers the whole tick (a deliberate per-tick cost cap; Workers Paid allows far more), and a tree entry whose `size` is over 1 MB is refused before its blob is fetched. Reconcile never overwrites a `web` page (the file is skipped and audited, K14). `repo` pages are read-only on the web, a missing `level` in frontmatter means the top level, and a page belongs to the one `sync_source` that imported it. A run whose head is unchanged but whose cursor belongs to an older head starts the tree over.
- **Operator route.** `/_strata/admin/import` (Markdown staged in R2, ≤ 50 revisions per batch). It takes a Bearer `OPERATOR_TOKEN`, compared in constant time, and answers 404 when the secret is unset or wrong (K15). From P2 on it also accepts `space:manage`. Every call is audited.
- **Push sync (the default; P7).** The docs repo's GitHub Action sends its files, so the wiki holds no git credentials. An operator creates a source once — `POST /_strata/admin/sync-sources` under the operator token (K15, the one 404 when unset or wrong) — and gets a token of 32 random bytes, base64url, whose SHA-256 hex is the only thing stored (`sync_sources.push_token_hash`); it is returned once, and revocation (`DELETE …/[id]`) nulls the hash and leaves the pages. Creating, rotating and revoking a source are each audited (`sync_source_create`, `sync_source_rotate`, `sync_source_revoke`), in the same transaction as the write. One live source per name and prefix (a partial unique index): a second is a 409, and creating a revoked one again is a rotation on the same row, so its pages stay owned. The push route `POST /_strata/sync/push` authorises on `Authorization: Bearer`, looked up by hash; it never reads a cookie, so no Origin check is needed and a session can never authorise it, and an unknown token answers the same 404 as a missing route. A file request `{ head, files: [{ path, body }] }` carries at most 50 files and 8 MB of JSON — anything larger is a 413 before anything is parsed. `head` is written to `last_applied_sha` when the run finishes, so the operator can read which commit the wiki is at; each body's SHA-256 becomes `origin_blob_sha`, so no git host is required, and a file whose hash, origin path and archive state are unchanged writes nothing — replays and out-of-order pushes are idempotent, content deciding. Paths resolve as the pull does, minus the prefix: the glob, canonical page paths, `index.md` over `x.md`. The prefix only decides what the source accepts and is not removed, so the path the caller sends is the page's path (`warden/x.md` is `/warden/x`, P9); a file that breaks a rule is a per-file error, not a failed request; a missing `level` means the top level; every write goes through `upsertRepoPage`, so K14 holds in the write and a conflict is audited `sync_conflict`. The client then sends `{ head, done: true, paths }` — the file paths of every file it pushed, exactly as sent, so it derives no wiki path. The wiki derives each listed file's page with the push's own rule and archives this source's pages at any other path, and clears a page left where an earlier rule put it once the page its file derives now exists or once the listing no longer names that file; such a page counts towards that decision, so a listing that names none of the source is refused while one is live and nothing is archived; and emptying the source needs the operator's allowance however the listing gets there: a non-empty listing that would archive every page, because it names none of them (a caller that forgot the source's prefix had every file refused), is rejected like an empty one. Archive goes through `archiveRepoPage` and its chunking, at most `MAX_SYNC_BATCH` per request; the response is `{ archived, remaining }` and the client repeats until `remaining` is 0. An empty `paths` list is refused with a 400 unless the client sends `allowEmpty: true` and the operator set `allow_empty` on the source: an empty tree would otherwise archive everything, and the client's word alone is not permission, and a listing that is not a list of Markdown file paths is refused: the first real run of the workflow listed page paths instead, matched nothing, and archived every page it had just applied (P9), so a listing in another vocabulary must never archive. The cron pull (P4) stays as an optional path: a push source has no branch and is invisible to the cron's source list.

## 7. Controls

| ID | Threat | Control | Verified by (phase) |
|---|---|---|---|
| K1 | A query skips visibility | All D1 access goes through `src/store/`, and every function there takes a `Reader`. The one exception is `src/auth/sessions.ts`, which looks up a session by hash before any Reader exists, and touches only `sessions`. Lint (tests included) forbids, outside those paths: `env.DB`, `env['DB']`, `.prepare(`, `.batch(`, `.exec(`, `.withSession(`, and importing `env` from `cloudflare:workers` (statically or with `import()`), in every script extension. Auth routes may import `env` for OIDC settings, and tests may import it to stage R2 objects; neither may touch D1. | Lint in CI, plus a fixture whose every line must stay reported (P1) |
| K2 | Existence leak | Anything not visible (page, revision, diff, attachment, API object) gets a 404 byte-identical to a missing one: status, headers, body, `<head>`, `HEAD`, JSON. It writes nothing. Paths are canonicalised by rewriting alone, before any lookup. One Strata renderer makes every 404. | Contract test over all five object kinds (P1) |
| K3 | Leak through nav or search | Sidebar, search, prev/next and links come from the same `store/` queries. A link to a page the reader can't see renders as plain text. Search applies visibility in SQL, and snippets come only from rows that pass. | Seeded top-level terms are never returned; `"`, `%` and `_` in queries return 200 (P1) |
| K4 | XSS | `html:false`, the scheme allowlist, Mermaid `securityLevel: 'strict'` with its default `secure` list, §8 headers | Hostile corpus, including Mermaid `click … javascript:` and `%%{init}%%` (P1) |
| K5 | Cached leak | `private, no-store` on everything except hashed assets | Deployed check: anonymous GET, raise the level, GET again → 404 (P1) |
| K6 | Revoked access lingers | Refresh-time recompute, single-flight refresh | 5 parallel requests at expiry → 1 token call (P2) |
| K7 | Agent over-reach | Agent cap; machine tokens rejected; the bearer API ignores cookies | Tests (P3) |
| K8 | Session theft or CSRF | `__Host-` cookies, hashed session id, Origin check on every POST except `/_strata/admin/*` (bearer only) | Tests (P2) |
| K9 | Lost update | `IS ?` compare-and-swap plus UNIQUE | Concurrent saves, including a first save and a first publish → one 200, one 409 (P3) |
| K10 | Attachment XSS | Type sniffed at upload. png, jpeg, gif and webp are served inline; everything else, pdf included, is `attachment` (F14: Chromium refuses its PDF viewer under `CSP: sandbox`, so an inline pdf is a blank frame). All get `Content-Security-Policy: sandbox; default-src 'none'` and `nosniff`. | An html or svg upload never renders inline, and a pdf is a download (P1) |
| K11 | Forged or malformed token | §5 bearer checks and strict parsing | Table: bad `typ`; `alg` not allowed; `alg` ≠ JWK `alg`; unknown `kid`; bad signature; wrong `iss`; `aud` miss; `exp`/`nbf` at ±30 s; `act`; `cnf`; any `nv_crit`; duplicate JSON member; `01` / `1.0` / `1e3` integers; null or wrong-type claim (P2) |
| K12 | Audit gaps or tampering | Level changes, publish, archive, sync conflicts and operator calls are audited. Reads of the top level are audited after the response (`ctx.waitUntil`). The code has no update or delete path on `audit`. | Static test; one row per top-level view, none per lower view (P1/P3) |
| K13 | Attachment outlives its page | The attachment rule in §2 | Level-2 attachment on a page raised to level 4 or archived → K2 404 for a level-2 reader (P1) |
| K14 | Sync clobbers web content | Reconcile skips `source=web` paths and audits `sync_conflict` | Test (P4) |
| K15 | Unauthenticated operator write | `OPERATOR_TOKEN` compared in constant time; 404 when unset or wrong | Unset → 404; wrong → 404; nothing written (P1) |

## 8. Response headers

One header block, set by the middleware on every Worker response:

`Content-Security-Policy: default-src 'self'; script-src 'self' <hashes>; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'; form-action 'self'; base-uri 'none'; object-src 'none'`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: same-origin` (`no-referrer` makes Chromium send `Origin: null` on same-site form POSTs, which the K8 check refuses), `Cache-Control: private, no-store`.

`<hashes>` are the SHA-256 hashes of the inline scripts Starlight emits, kept as a fixed list in `src/csp.ts` (never computed from a response body, so an injected script stays blocked). CI renders pages and fails when one carries an inline script not in that list, which is how a Starlight upgrade surfaces. The policy goes in a response header, not a `<meta>` tag, because `frame-ancestors` is ignored in `<meta>`. Static assets get the same CSP and `nosniff` through `public/_headers`. Attachments get the stricter K10 policy instead.

Sign-out answers a 200 page that hands off to the IdP's `end_session_endpoint` by `<meta http-equiv="refresh">`, not a 302: `form-action 'self'` also covers redirects that follow a form POST, so a 302 to the IdP would be blocked and the IdP session would survive.

## 9. Operations

- If D1 fails, Strata answers 503 and never falls back to a less-filtered path. If the IdP is down, sign-in and refresh return 503, and existing sessions keep working until `access_exp`. If R2 fails, attachments return 503 and pages still render.
- **Backup.** D1 Time Travel (30 days). `wrangler d1 export` works as-is, because there are no virtual tables. The restore is rehearsed once as a P1 gate.

## 10. Delivery

| Phase | Scope | Gate |
|---|---|---|
| P0 Spike | Astro + Starlight `prerender:false` on Workers; `docs/[...slug]` renders one D1 row through `StarlightPage` with a per-request sidebar; custom Worker entrypoint with cron; `Search` overridden; CI and deploy workflows | `/docs/` on the deployed preview is served by Strata; Worker size recorded with Expressive Code; theme toggle works under the §8 CSP |
| P1 Read path | Schema, `store/`, rendering, sidebar, search, attachments, operator import, headers, backup rehearsal | K1–K5, K10, K12, K13, K15; level-1 pages are served without sign-in |
| P2 Identity | BFF sign-in, the claim mapping and the Zitadel preset, sessions, refresh, logout, bearer verification | K6, K8, K11; real sign-in against the first install's IdP |
| P3 Writing + agent API | Editor, revisions, compare-and-swap, publish, classification, history and diff, audit; `/_strata/api/pages/*` and `/_strata/api/search` for bearer tokens | K7, K9, K12 |
| P4 Git sync | Cron reconcile with cap and cursor | K14; a real repo's `docs/` tree, larger than one run's cap, converges at the correct levels |
| P5 First install | A private install repo for the first customer | Owner approval |

Each phase is reviewed by an agent from a different model family before merge.

## 11. Later

Export to git, push webhooks (the cron is enough until someone needs faster sync), FTS5 ranking, back-channel logout, MCP, compartments (`level ≤ clearance AND compartments ⊆ reader.compartments`; only `Reader` and `store/` change), approvals, comments, multiple locales for stored pages, a Node/Postgres runtime behind `store/`, and build-time Starlight pages for level 1 mixed with D1 pages.

## Appendix A. R3 closure map

| Finding | Closed by |
|---|---|
| B1 route tie | §3 Page route: `docs/[...slug]`, `disable404Route`; P0 gate proves it with a request |
| B2 attachment rule | §2 Attachment visible; K13; K2 covers attachments |
| M1 K15 dropped | K14 restored, with its P4 gate |
| M2 K17 dropped | K15 restored, with its P1 gate |
| M3 integer ids | §4 `INTEGER PRIMARY KEY`; FTS5 dropped, so nothing else depends on the rowid |
| M4 CSP vs theme script | §8: header carries Astro's script hashes; P0 gate checks the theme toggle |
| M5 cron entrypoint | §3 Cron: `src/worker.ts` plus `triggers.crons` |
| M6 publish permission | §6 Publishing |
| M7 K1 lint and session exception | K1 |
| M8 title authority | §4 `pages.title` is a cache written at publish |
| M9 unbounded reconcile | §6 cap of 50 plus `cursor`; P4 gate |
| m1 search escaping | §3 Search, K3 |
| m2 token test table | K11 |
| m3 one header block | §8 |
| m4 `expires_at` | §4 sessions |
| m5 sidebar derivation | §3 Sidebar |
| m6 renderer plugins and slugger | §3 Rendering |
| m7 mapping config | §5 code block |
| m8 level reordering, single level | G1; §5 agent cap |
| m9 sitemap | §3 No sitemap |
| m10 locale | §3 Single locale; §1 non-goals |
| m11 404 producer | §3 Page route, K2 |
| m12 reject not truncate | §4 revisions |
| m13 prefetch | §1 config `prefetch: false` |
| m14 P0 spike list | §3 P0 spike risks, §10 P0 gate |
| C1 FTS5 → LIKE | Taken |
| C2 drop webhook | Taken |
| C3 `strata({components})` | Taken |
| C4 constant knobs | Taken: agent cap and claim rejections are constants |
| C5 fold P5 into P3 | Taken |
| C6 one mapping plus presets | Taken |
