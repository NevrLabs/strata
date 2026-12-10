# Strata Wiki — Design v0.5

**Status:** v0.5 closes review R3 ([reviews/R3-design-v0.4.md](reviews/R3-design-v0.4.md)); see Appendix A. v0.4 replaced v0.3's custom renderer with Starlight and kept its classification rules. v0.6 adds §12, the admin panel, written from the code at `65024ec`.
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

## 12. Admin panel

**Status:** new in v0.6. Written from the code at `65024ec`, not from a promise: the
mockup (`admin-mockup-v5`) supplies layout, states and the approved polish list
([#24](https://github.com/NevrLabs/strata/issues/24)); every permission, level and
visibility rule below comes from `src/`. A row that does not exist yet is marked
`MISSING` in §12.9; nothing else is invented.

### 12.1 The gate

Seven screens: Overview, Pages, Page history, Audit log, People, Settings, Sync sources.
Each is one HTML page route and one JSON data route, both under `/_strata/admin/`, both
injected by the plugin the way every other Strata route is (`src/plugin/index.ts:43-62`).
The HTML is server-rendered through `StarlightPage`, as pages and history already are
(`src/plugin/routes/Page.astro:29`, `src/plugin/routes/history.astro:25`). One script,
`/_strata/admin/client.js`, is served as a route like the editor's script
(`src/plugin/index.ts:59`) so `script-src 'self'` covers it and the §8 hash list does not
change; it draws the loading state and submits filters to the data route. Every response
is `private, no-store` from the middleware (`src/middleware.ts:27`).

Every admin route, page and data, checks in this order:

1. **An agent is refused.** `reader.kind === 'agent'` gets the K2 404: an agent token that
   carries `space:manage` must not read People or the full log (K7). Today it cannot even
   arrive — a bearer is verified only under `/_strata/api/` (`src/auth/index.ts:145`), so an
   agent reaches this route anonymous and fails the permission check as well — but the
   explicit refusal keeps the rule true if that scope ever widens. The store has the
   precedent (`src/store/write.ts:141`).
2. **No `space:manage` gets no data.** The data route answers `jsonNotFound`
   (`src/plugin/http.ts:13`): the same bytes as a missing route, so "denied" and "empty"
   are indistinguishable (K2). The HTML page route draws the denied state instead, naming
   only the key the reader lacks and the clearance they already hold, with no row, count,
   level or link into the panel: the panel's own URL is documented here, so a bare 404
   would be indistinguishable from a typo while telling the reader nothing they do not
   already know from their session.
3. **A bearer never authorises a panel route.** Bearers are verified only under
   `/_strata/api/` (`src/auth/index.ts:145`); the operator routes keep their own token and
   answer `/404` when it is unset or wrong (`src/store/import.ts:30-41`,
   `src/plugin/routes/sync-sources.ts:21`). So a cookie never opens an operator route and a
   token never opens a panel route (K8).
4. **A cookie POST carries the Origin check.** Any panel action that writes checks
   `isSameOrigin`, exactly as the editor's write route does
   (`src/plugin/routes/edit-write.ts:33`). In v1 the only panel write is an audit-log
   read's own audit row, which runs server-side after the response (§12.5).

The panel opens on `space:manage`, the manage key §5 already defines for reading the audit
log (`docs/design.md:118`). Whether it earns its own key is decision D-1.

### 12.2 Overview

**Purpose.** The landing screen: what the reader's slice of the wiki holds, what changed
lately, and whether sync is healthy.

**Permission.** `space:manage`. Without it: the data route's K2 404 and the denied page
(§12.1). A reader with `space:manage` and a clearance below the top gets the same screen
over their own set: every total, share and level row is theirs, and there is no "of N"
denominator above them.

**Page route.** `GET /_strata/admin` (and `/_strata/admin/`).

**Data route.** `GET /_strata/admin/overview`

```json
{ "pages": { "total": 14, "by_status": { "published": 12, "draft": 1, "archived": 1 },
             "by_level": [ { "level": 1, "label": "Public", "count": 9, "share": 64.3 } ] },
  "audit": { "rows": [ { "id": 340, "at": "2026-12-09 05:47", "actor_sub": "sub_9f2c1a",
                         "action": "operator_import", "page_id": 18, "revision_id": 224,
                         "from_level": 1, "to_level": 1, "detail": { "path": "/partner/weekly-report" } } ],
             "total": 30 },
  "sync": { "sources": [ { "id": 1, "name": "noovoleum/ucollect-docs", "state": "healthy", "page_count": 2 } ],
            "by_state": { "healthy": 1, "resuming": 1, "attention": 1 } } }
```

`by_level` lists only levels at or below the reader's clearance; the labels come from
`LEVELS` (`src/levels.ts:7`). Shares are of the reader's own total and sum to 100.0.
`state` follows the mockup's own rule (`admin-mockup-v5/generate.mjs:100-107`): a
`sync_error` row in the window is `attention`, else a `cursor` is `resuming`, else
`healthy` (columns: `migrations/0001_init.sql:92-93`, `migrations/0008_push_sync.sql:21-23`).

**Limited reader.** The ladder stops at their clearance; sync counts are of their own
pages (§12.8); "Above your clearance" never appears here, because no session is named.

**States.** Loading: skeleton cards while the script refetches. Empty: no pages at all —
"No pages yet", plus a link to the wiki. Error: D1 failure (§9) — the screen says the
database did not answer and shows no partial number. Limited and denied as above.

**Actions.** Links only: to Pages, Audit log, Sync sources, each carrying the reader's own
state. No write.

### 12.3 Pages

**Purpose.** Every page this manager can act on, with the inspector that opens the page, its
history, the editor and the archive.

**Permission.** `space:manage`. Without it: the 404 on the data route and the denied page.
A limited manager sees rows at or below their clearance; an archived row is visible only
at or below it.

**Page route.** `GET /_strata/admin/pages`

**Data route.** `GET /_strata/admin/pages?level=&status=&source=&q=&order=&before=&limit=`

```json
{ "rows": [ { "id": 20, "path": "/engineering/simlock-migration", "title": "SIM lock migration plan",
              "order": 19, "status": "published", "source": "web", "level": 1,
              "revision_id": 206, "published_revision_id": 206, "updated_at": "2026-11-27 09:01",
              "description": "Operator key rotation plan for the field fleet.", "sync_source_id": null,
              "editable": false, "classifiable": false, "archivable": true } ],
  "total": 14, "next": null }
```

`q` is a `LIKE` over path and title with `%` and `_` escaped as search does it
(`src/store/search.ts:8`); `limit` defaults to 15 and caps at 100; `before` is the last id
of the previous page. `level` is the level of the revision the reader is shown — the
published revision for a published page, the head for a draft, exactly §2
(`src/store/pages.ts:15-24`). The response carries **no level above the reader's
clearance** and no id of a revision they cannot see; the action booleans are
computed server-side with the same predicate the actions use
(`src/store/write.ts:74-78`), which is how a visible page with a hidden head becomes
`editable: false` without disclosing its head level. `updated_at` is the shown revision's
`created_at`, never `pages.updated_at` (`migrations/0001_init.sql:14`): the owner's rule
is the date of the version the reader sees.

**Limited reader.** Own rows, own count, own order sequence 1…N with no gaps and no hidden
rows. An archived page at or below clearance is listed as archived. A row above their
clearance is absent, not dimmed (K2).

**States.** Empty has two shapes and they are different sentences: no pages at all for this
reader, versus no row matching the filters — the second keeps the reader's totals in the
header. Loading, error (§9, no partial table), limited, denied.

**Actions, and the guard on each.** All four are links into existing routes; the panel adds
no write path of its own.

- **Open page** — `/docs<path>` (`src/store/sidebar.ts:16`); visible by §2, or the page's
  own 404.
- **History** — `/_strata/admin/pages/<path>/history` (§12.4).
- **Edit** — `/_strata/edit<path>`; needs `page:write`, a visible head and `source = web`
  (`src/plugin/routes/edit.astro:13`, `src/store/write.ts:142,171-172`). A `repo` page is
  read-only and editing it is a 409 (`src/store/write.ts:172`).
- **Change level** — the editor's save with a different level: `page:classify`, clearance
  for both levels, and the IdP re-check before a drop
  (`src/store/write.ts:188-205`).
- **Archive** — `space:manage` only, head visible, `source = web`
  (`src/store/write.ts:359-368`). A synced page is a 409 (K14).

### 12.4 Page history

**Purpose.** One page's revisions, the reader's own, and the diff between two of them.

**Permission.** `space:manage`. Without it: 404 on the data route, denied page on the HTML.
A limited manager sees the revisions §2 allows: `level ≤ clearance`, page not archived
(`src/store/revisions.ts:13-15`).

**Page route.** `GET /_strata/admin/pages/<path>/history`

**Data route.** `GET /_strata/admin/pages/<path>/history`

```json
{ "page": { "id": 5, "path": "/operations/collection-run", "title": "Running a collection round",
            "status": "published", "revision_id": 222, "published_revision_id": 222,
            "archived": false },
  "revisions": [ { "id": 222, "title": "Running a collection round", "level": 2,
                   "author_name": "Dewi Kartika", "created_at": "2026-12-08 11:33",
                   "description": "Fix stop order after route change", "published": true } ] }
```

Revision ids are real and gaps stay: `listRevisions` drops hidden rows and never counts
them (`src/store/revisions.ts:24-32`, `docs/design.md:57`). `published` is
`id === published_revision_id`. The page row is the one §2 gives the reader, so a page
whose head is hidden shows the published revision they know, without the head id. The
head id is `MISSING` for this screen today (§12.9 row 16); the mockup's second line
("head 223") needs it.

**Limited reader.** The revisions list is theirs; no "N hidden" counter; the level pill on
each row is at or below their clearance, and the page's own title is the visible one.
Navigation marks Pages active at both widths (issue #24).

**States.** Empty: "No revisions you can see". Loading, error, limited, denied.

**Actions.** Pick two revisions → the existing diff page `/_strata/diff/<a>/<b>`
(`src/plugin/routes/diff.astro:14`); both sides must be visible or it is the K2 404
(`src/store/revisions.ts:35-42`). Edit, only when the Pages row says `editable`. No new
route.

### 12.5 Audit log

**Purpose.** The trail the reader may see, filterable, and exportable as the window shown.

**Permission.** `space:manage`. The store's read already returns `[]` without it
(`src/store/audit.ts:86`) and filters by clearance in SQL (`src/store/audit.ts:88-117`);
the panel does not re-filter in JS. Without the key: 404 on the data route, denied page.

**Page route.** `GET /_strata/admin/audit`

**Data route.** `GET /_strata/admin/audit?action=&actor=&path=&from=&to=&before=&limit=&format=`

```json
{ "rows": [ { "id": 340, "at": "2026-12-09 05:47", "actor_sub": "sub_9f2c1a",
              "actor_name": "Raisal Wardana", "action": "operator_import", "page_id": 18,
              "revision_id": 224, "from_level": 1, "to_level": 1,
              "detail": { "path": "/partner/weekly-report" } } ],
  "total": 30, "next": null,
  "by_action": [ { "action": "save", "count": 14, "share": 46.7 } ],
  "window": { "from": "2026-11-09", "to": "2026-12-09" } }
```

The filter and the count are the same `WHERE` clause, so a filter cannot widen the
clearance set and `total` is the number of rows the reader may see. `actor_name` comes from
the live `sessions.name` (`migrations/0007_session_name.sql:1-4`) and falls back to
`actor_sub`; a session older than 30 days idle has no row, so an old row may show a sub
(decision D-4).

**Reading the log is audited (owner's rule, K12).** After the response, one
`admin_audit_read` row is written through `ctx.waitUntil`, carrying the filters and the
row count, not one row per row read. The code has no audit read today: `auditRead` only
covers top-level page views (`src/store/audit.ts:40-55`), and `listAudit` writes nothing.

**Limited reader.** Only rows whose page is at or below clearance with both ends of a level
change at or below it; a page-less row is hidden when its detail points at a page above the
clearance (`src/store/audit.ts:72-83,108-116`). The summary counts are of those rows and
their shares sum to 100.0.

**States.** Empty: no row in the window. Loading, error — the trail stays empty rather than
partial (§9), limited, denied.

**Actions.** Filter, page, and **Export CSV** — the same filtered query with
`format=csv`, so the export cannot contain a row the screen would not show; the read is
audited as above. Retention is decision D-6; the screen shows one 30-day window and does
not invent one.

### 12.6 People

**Purpose.** The sessions the install holds, read-only: who is signed in, at what
clearance, with which permissions, until when.

**Permission.** `space:manage`. Without it: 404 on the data route, denied page.

**Page route.** `GET /_strata/admin/people`

**Data route.** `GET /_strata/admin/people`

```json
{ "sessions": [ { "sub": "sub_88e2b1", "name": "Yusuf Rahman", "clearance": 2,
                  "perms": ["space:manage"], "expires_at": 1798761600 } ],
  "total": 7, "by_level": [ { "level": 1, "label": "Public", "count": 1, "share": 14.3 } ] }
```

The query names its columns and never selects `id_hash`, `refresh_enc` or `id_token_enc`:
the tokens must not be read, not merely not rendered (`src/auth/sessions.ts:62` selects
them for the session lookup; a panel query must not). Expired rows are excluded.

**A session is not a page.** §2 governs pages, and a page above the clearance must not
exist for the reader. A person does: the row appears, its clearance reads "Above your
clearance" and no level, numeral or label is drawn, and the reader's own counts include it
(the owner's decision, and the approved screen). That asymmetry is deliberate and is the
one place this section reads §2 as not applying.

**Limited reader.** Rows at or below their clearance are drawn in full; a row above it
still appears — a person is not a page — and its clearance reads "Above your clearance",
never a level, numeral or label. Kind is `MISSING` today: `sessions` has no `kind` column
(`migrations/0001_init.sql:49-59`) and only browsers ever create sessions
(`src/auth/index.ts:145-162` verifies bearers solely under `/_strata/api/`), so the
mockup's agent row has no source (decision D-3).

**States.** Empty: "No sessions". Loading, error, limited, denied.

**Actions.** None. The mirror is read-only: a session ends by expiry (`30 days idle`,
`90 days` from sign-in — `src/auth/sessions.ts:41-45`) or when a refresh fails
(`src/auth/index.ts:101-107`); revocation is the IdP's, and the panel adds no
`DELETE /sessions` route.

### 12.7 Settings

**Purpose.** What this install is configured to do, read-only: the ladder, the sign-in
mapping, the limits, and whether the operator token exists.

**Permission.** `space:manage`. Without it: 404 on the data route, denied page.

**Page route.** `GET /_strata/admin/settings`

**Data route.** `GET /_strata/admin/settings`

```json
{ "levels": [ { "level": 1, "label": "Public" }, { "level": 2, "label": "Internal" } ],
  "limits": [ { "key": "revision_body", "value": "1 MB" }, { "key": "import_batch", "value": "50 revisions" } ],
  "operator": { "configured": false },
  "idp": { "issuer": "https://idp.example", "claim": "groups",
           "levels": { "docs-internal": 2 }, "perms": { "docs-writers": ["page:write"] } },
  "agents": { "audience": "project-id", "cap": 3 } }
```

`levels` is `LEVELS` sliced to the reader's clearance, so the payload itself carries no
label above them (`src/levels.ts:7`). `operator.configured` is a boolean, never the token:
the store's only accessor returns the secret (`src/store/import.ts:16`), so a boolean is
`MISSING`. `idp` is read from `authConfig(env)` (`src/auth/config.ts:33-54`) and must not
include `clientSecret` or `sessionSecret`. `agents.cap` is `TOP_LEVEL - 1`
(`src/auth/claims.ts:66-68`). The limits are the constants the code enforces:
`src/store/write.ts:10`, `src/store/import.ts:9`, `src/store/sync.ts:25`,
`src/store/search.ts:5`, `src/auth/claims.ts:66`. The backup block is the §9 posture as
text (`docs/design.md:164`), not a probe: no code measures a backup (`MISSING`).

**Limited reader.** The ladder stops at their clearance; the mapping is filtered to the
roles that grant a level at or below it, and an agent row above the clearance reads
"Above your clearance" — with the wording fixed so it does not read as a contradiction of
the cap (issue #24, decision D-3).

**States.** Empty: `authConfig` returns null (sign-in not configured —
`src/auth/config.ts:37`) — "Sign-in is not configured", and no mapping block. Loading,
error, limited, denied.

**Actions.** None. Read-only by design: editing the ladder or the mapping is an install
change, and §5 puts it in the IdP, not in the wiki.

### 12.8 Sync sources

**Purpose.** Which sources feed the wiki, what state each is in, and how many pages each
owns — the reader's own pages.

**Permission.** `space:manage`. Without it: 404 on the data route, denied page. Writes stay
on the operator routes and are not reachable from the panel in v1 (decision D-5).

**Page route.** `GET /_strata/admin/sync-sources`

**Data route.** `GET /_strata/admin/sync-sources`

```json
{ "sources": [ { "id": 1, "name": "noovoleum/ucollect-docs", "branch": "main", "pull": true,
                 "glob": "**/*.md", "path_prefix": "", "revoked": false, "allow_empty": false,
                 "last_applied_sha": "e7f2a90c41d9", "cursor": null, "page_count": 2 } ],
  "errors": [ { "id": 324, "action": "sync_error", "origin_path": "engineering/dumps/legacy.md",
                "reason": "blob over 1 MB" } ] }
```

`pull` distinguishes the cron sources (`branch` set) from the push sources
(`branch IS NULL`, `migrations/0008_push_sync.sql:15-30`). `page_count` is counted inside
the reader's visible set, so a limited manager's counts do not describe pages they cannot
see and do not sum to a hidden total. `errors` is the audit read filtered to `sync_error`
and `sync_conflict` (the audit route, §12.5), which is why it inherits that route's
clearance filter: a refusal naming a page above the reader is absent
(`src/store/audit.ts:112-116`).

**Limited reader.** Own counts and own error rows. A source with no page at or below the
reader's clearance still lists, with `page_count: 0`: a source is configuration, not a
page, and the owner's rule is about pages.

**States.** Empty: "No sync sources". Loading, error, limited, denied.

**Actions.** None in v1. Create, rotate and revoke exist only under the operator token
(`src/plugin/routes/sync-sources.ts:20,60,65`) and each is audited
(`src/store/sync.ts:295-400`); the screen prints the route and the token's one-return rule
as documentation, with no button.

### 12.9 Endpoint and query inventory

One row per piece of data a screen shows. "Today" is the store function or route that
provides it at `65024ec`; `MISSING` means no code returns it. "Partial" names what is
there and what is not.

| # | Screen | Data | Today |
|---|---|---|---|
| 1 | Overview | the reader's clearance and the ladder labels | `src/middleware.ts:19` (Reader), `src/levels.ts:7` |
| 2 | Overview | page totals by status | `MISSING` |
| 3 | Overview | pages per level, with share | `MISSING` |
| 4 | Overview | the ten most recent audit rows | `src/store/audit.ts:85` — partial: newest 50, no filters, no total, no route |
| 5 | Overview | sync sources for the rail | `src/store/sync.ts:85` (pull), `:361` (push) — partial: no route, no page count |
| 6 | Overview | per-source health (`healthy` / `resuming` / `attention`) | `MISSING` |
| 7 | Pages | the managed listing (path, title, order, status, source, level, shown revision ids, description, sync source) | `MISSING` — `listPages` hides archived pages and has none of the columns (`src/store/pages.ts:44-53`) |
| 8 | Pages | `updated_at` of the version the reader sees | `MISSING` — `pages.updated_at` exists (`migrations/0001_init.sql:14`) but is the wrong date; the shown revision's `created_at` is not selected (`src/store/pages.ts:34`) |
| 9 | Pages | whether the row may be edited, reclassified, archived | `MISSING` — the predicate exists (`src/store/write.ts:74-78`) but is only reachable behind `page:write` (`:85-89`) |
| 10 | Pages | description | `MISSING` for the listing — the column is on the revision (`migrations/0003_revision_description.sql:4`) and only the editor reads it (`src/store/write.ts:56`) |
| 11 | Pages | filters, sort, paging | `MISSING` |
| 12 | Pages | inspector detail | `MISSING` |
| 13 | Pages | the wiki URL of a row | `src/store/sidebar.ts:16`, served by `src/plugin/routes/Page.astro:13-16` |
| 14 | Page history | the page row (status, shown revision) | `src/store/pages.ts:32` |
| 15 | Page history | the revisions the reader may see | `src/store/revisions.ts:25-32` |
| 16 | Page history | the head revision id | `MISSING` — `EditTarget` has it but is gated on `page:write` (`src/store/write.ts:85-89`); `getPage` returns only the shown revision (`src/store/pages.ts:34`) |
| 17 | Page history | the diff of two revisions | `src/store/revisions.ts:35-42`, `src/plugin/routes/diff.astro:14` |
| 18 | Audit log | rows, newest first | `src/store/audit.ts:85-121` |
| 19 | Audit log | the total for the window | `MISSING` |
| 20 | Audit log | filters and cursor paging | `MISSING` — the function takes only a limit (`src/store/audit.ts:85`) |
| 21 | Audit log | the actor's name | `MISSING` — the row holds `actor_sub` (`src/store/audit.ts:22`); the name is in `sessions` (`src/auth/sessions.ts:62`) |
| 22 | Audit log | the read itself, audited | `MISSING` — `auditRead` covers top-level page views only (`src/store/audit.ts:40-55`) |
| 23 | People | session rows (sub, name, clearance, perms, expiry) | `MISSING` — `readSession` looks up one hash (`src/auth/sessions.ts:95`); no listing selects a column subset |
| 24 | People | user versus agent | `MISSING` — no `kind` column (`migrations/0001_init.sql:49-59`) |
| 25 | Settings | the ladder labels and the top | `src/levels.ts:7`, built by `src/plugin/config.ts:27` |
| 26 | Settings | whether the operator token is set | `MISSING` — the only accessor returns the secret (`src/store/import.ts:16`) |
| 27 | Settings | issuer, claim, level and permission mapping | `src/auth/config.ts:33-54` (`mapping` from `src/auth/claims.ts:71-91`) — partial: server-side only, no route |
| 28 | Settings | the enforced limits | `src/store/write.ts:10`, `src/store/import.ts:9`, `src/store/sync.ts:25`, `src/store/search.ts:5`, `src/auth/claims.ts:66` — partial: constants, no route |
| 29 | Settings | backup posture | `MISSING` — §9 states it (`docs/design.md:164`); no code reads a backup |
| 30 | Sync sources | push sources with glob, prefix, `allow_empty`, `revoked` | `src/plugin/routes/sync-sources.ts:60` via `src/store/sync.ts:361` — partial: operator bearer only, no page count, no `last_applied_sha` |
| 31 | Sync sources | cron (pull) sources | `src/store/sync.ts:85-91` — partial: cron-only, no route |
| 32 | Sync sources | pages per source, counted in the reader's set | `MISSING` |
| 33 | Sync sources | `last_applied_sha` and `cursor` of a push source | `MISSING` — the columns exist (`migrations/0008_push_sync.sql:21-22`) and the list omits them (`src/store/sync.ts:363`) |
| 34 | Sync sources | `sync_error` / `sync_conflict` rows per source | `MISSING` — stored (`src/store/sync.ts:249-258`) but `listAudit` has no action filter |
| 35 | Sync sources | create, rotate, revoke | `src/plugin/routes/sync-sources.ts:20,65` — operator bearer only |

**35 rows, 21 `MISSING`.** The missing ones in build order, first screen first:

1. **7** the managed listing — blocks every screen; nothing else can be drawn without it.
2. **8, 9, 10, 11, 12** — Pages' date, action booleans, description, filters and
   inspector; each is a field on the listing, so they land with it or the screen lies.
3. **2, 3, 6** — Overview's three aggregates, computed over the listing.
4. **16** — the head id on history.
5. **19, 20, 21, 22** — the audit total, filters, actor name and the audited read.
6. **23, 24** — People's listing and kind.
7. **26, 29** — Settings' operator boolean and backup block.
8. **32, 33, 34** — Sync's page counts, push bookkeeping and error rows.

Where this document and the code disagree, in one sentence each:

- §4's `pages` table has no `description` column; the editor stores it on the revision, as
  the migration says (`docs/design.md:93-94` vs `migrations/0003_revision_description.sql:1-4`).
- §6 says the operator import route "also accepts `space:manage`"; the route accepts only
  the operator token (`docs/design.md:128` vs `src/plugin/routes/import.ts:18`).
- §3 lists `/_strata/admin/*` among the routes Strata adds, but only the import and
  sync-source routes exist; no admin screen is routed today (`docs/design.md:79` vs
  `src/plugin/index.ts:49-51`).
- §10's delivery table ends at P5 and has no admin phase, so the panel's phases are the
  build order below (`docs/design.md:168-175`).

### 12.10 Rule map

Every rule the owner fixed, and the one place each screen enforces it. "Panel route" means
the code this section specifies; nothing in this column exists at `65024ec`.

| Rule | Where the panel enforces it | Screens |
|---|---|---|
| **K2** hidden page, revision, diff, attachment | Listings select only rows §2 allows (`src/store/pages.ts:15-24`, `src/store/revisions.ts:13-15`); a row's links are already-visible objects; a 404 comes from the one renderer (`src/plugin/routes/NotFound.astro:7-16`) | all |
| **K2** in a listing | A page above the clearance is absent — not a dimmed row, not a "hidden" count, and its title, path, level, numeral and id appear in no field, attribute or payload | Pages, Overview, Audit, History, Sync |
| **K2** denied equals empty | The data route answers `jsonNotFound` (`src/plugin/http.ts:13`); the denied page names only the key the reader already lacks, and renders no row | all |
| **K3** nav and search | The Pages `q` runs over the managed listing's own `WHERE` with `%`/`_` escaped (`src/store/search.ts:8`); no panel result is fed into the wiki sidebar, and a panel link opens a page the listing returned | Pages, all links |
| **K8** CSRF | Every cookie POST checks `isSameOrigin` (`src/plugin/routes/edit-write.ts:33`); a bearer authorises only `/_strata/api/*` (`src/auth/index.ts:145`) and the operator routes, never a panel route | all, Sync writes |
| **K12** writes audited | The panel writes nothing but the audit-read row; every existing write path already audits in its batch (`src/store/write.ts:240-247`, `src/store/import.ts:95-100`, `src/store/sync.ts:169-193`) | all |
| **K12** reads of the log audited | After the response, one `admin_audit_read` row per request (filters plus row count), through `ctx.waitUntil`, as top-level page views already do (`src/plugin/http.ts:24-34`) | Audit, Sync errors, Overview activity |
| **K12** top-level page reads | The panel renders no page body, so `auditRead` (`src/store/audit.ts:40-55`) fires only where a body is rendered — the wiki page, the diff and the editor's 409 — not here | all |
| **K14** sync versus web | Sync sources is read-only in the panel; the archive action refuses a `repo` page (`src/store/write.ts:368`) and the sync write guards ownership (`src/store/sync.ts:150-203`); no panel route can overwrite a `web` page | Pages, Sync |
| Owner: a hidden page and a missing page look the same | Every listing's `WHERE`; the Pages empty state distinguishes "nothing for you" from "no filter match", never "some hidden" | all listings |
| Owner: a session above the clearance reads "Above your clearance" | People and the Settings agent row: the row shows, the level does not; no numeral, no label | People, Settings |
| Owner: the `Updated` date of the version the reader sees | Pages `updated_at` is the shown revision's `created_at`, never `pages.updated_at` (`migrations/0001_init.sql:14`) | Pages, Overview |
| Owner: real revision numbers, gaps included | `listRevisions` and `listAudit` return ids as stored, with no renumbering and no counter (`src/store/revisions.ts:24-32`) | History, Audit |
| Owner: archiving needs `space:manage` | The `archivable` boolean and the action itself (`src/store/write.ts:361`), plus a visible head (`:365`) | Pages |
| Owner: a web page is never overwritten by a sync and is not archived from the web | No panel write path; the archive and save both refuse a repo page (`src/store/write.ts:172,368`); K14 lives inside the sync write | Pages, Sync |
| Owner: dense, colour-coded, two to three columns, explicit percentages | Layout; each share is a plain `count/total` of the reader's own set, one decimal, summing to 100.0 | all |

### 12.11 Build order

Eight pull requests, each one review. Every one passes CI as it stands — typecheck, the K1
lint and guards, `vitest`, build and smoke (`.github/workflows/ci.yml:29-60`) — and none
changes an existing page's response.

| PR | Serves | Files | Test that proves it |
|---|---|---|---|
| **A1** gate and the managed listing | every screen's gate; Pages' data | `src/store/admin.ts` (new: `canManage`, `listManagedPages`), `src/plugin/routes/admin-pages.ts` (new, JSON), `src/plugin/index.ts` | `test/store/admin.test.ts` — archived at or below clearance is listed, a page above it is absent, the id is not in the payload; `test/http/admin.test.ts` — no `space:manage` gets the same bytes as a missing route, an agent gets 404, a bearer gets 404 |
| **A2** Pages screen and inspector | Pages | `src/plugin/routes/admin-pages.astro`, `src/components/AdminPages.astro`, `src/plugin/routes/admin-client.ts`, `admin-pages.ts` (filters), `src/plugin/index.ts` | `test/http/admin-pages.test.ts` — filters and paging agree with `total`; a visible page with a hidden head is `editable: false` and the JSON carries no level above the reader's |
| **A3** Overview | Overview | `src/store/admin.ts` (aggregates), `src/plugin/routes/admin-overview.ts`, `admin-overview.astro`, component | `test/store/admin-overview.test.ts` — totals equal the listing's, shares sum to 100.0, the activity card returns only rows `listAudit` returns |
| **A4** Page history | Page history | `src/plugin/routes/admin-history.astro`, `admin-history.ts`, component | `test/http/admin-history.test.ts` — a limited reader gets real ids with gaps, no hidden revision, and no head id |
| **A5** Audit log | Audit log; Sync errors | `src/store/audit.ts` (filter, count, `admin_audit_read`), `src/plugin/routes/admin-audit.ts`, `admin-audit.astro`, component | `test/store/audit-query.test.ts` — a filter cannot widen the clearance set, `total` equals the rows, one read row is written and appears on the next read |
| **A6** People | People | `src/store/people.ts` (new), `admin-people.ts`, `admin-people.astro` | `test/store/people.test.ts` — the returned keys exclude `id_hash`/`refresh_enc`/`id_token_enc`, an expired session is absent, a row above the clearance carries no level |
| **A7** Settings | Settings | `src/store/import.ts` (`operatorConfigured`), `src/auth/config.ts` (a view that cannot return secrets), `admin-settings.ts`, `admin-settings.astro` | `test/http/admin-settings.test.ts` — the payload carries no secret and no level above the reader's |
| **A8** Sync sources | Sync sources | `src/store/sync.ts` (push rows gain `last_applied_sha`/`cursor`, new `countSourcePages`), `admin-sync-sources.ts`, `admin-sync-sources.astro` | `test/store/sync-sources-admin.test.ts` — counts are the reader's own set, a revoked source still lists with `revoked: true` |

A1 blocks the rest; A2 gives the first screen. The audit read (A5) comes before People
because People's empty and error states reuse its shape, not its data.

### 12.12 Decisions needed

Each cannot be defaulted by this section. The recommendation is the one the code prefers.

| # | Fork | Recommendation |
|---|---|---|
| **D-1** | The panel's permission key: reuse `space:manage`, or add a fourth key (e.g. `panel:read`) | Reuse `space:manage`. §5 defines three keys and every install maps them in its IdP (`docs/design.md:118`); a fourth changes every install's mapping for a screen that reads what `space:manage` already gates. |
| **D-2** | What the managed listing adds to §2: archived pages, and drafts | Include archived pages at or below clearance — §2 makes them invisible to everyone (`docs/design.md:51`, `src/store/pages.ts:15-21`) and a manager cannot manage what they cannot list; §2 gains one sentence. Include drafts at or below clearance too: `archivePage` acts on a draft the manager cannot list (`src/store/write.ts:365`), so excluding them would hide a page from the screen that can archive it. |
| **D-3** | People's user/agent split | Add no column. `sessions` holds browsers only (`src/auth/index.ts:145-162`), so the agent row is dropped and Settings carries the cap (`src/auth/claims.ts:66-68`). A `kind` column plus an agent sign-in path is a product decision, not a panel one. |
| **D-4** | Audit actor names | Read `sessions.name` from a store function (legal under K1, which confines D1 to `store/`), fall back to `actor_sub`. The ceiling: a session older than 30 days idle is gone (`src/auth/sessions.ts:41-45`), so historic rows show a sub. A migration adding `actor_name` to `audit` is the alternative and cannot be backfilled. |
| **D-5** | Widening the operator sync-source routes to sessions | No in v1: the Sync screen is read-only and the routes stay bearer-only. Widening adds a second authorisation path and the K8 Origin check to a route that deliberately has none (`src/plugin/routes/sync-sources.ts:8-15`). |
| **D-6** | Audit retention and the export window | The screen shows one 30-day window and exports exactly it; retention is not in the code at all, and the compliance window is the owner's call. |

### 12.13 Carried from issue #24

The approved polish list is not deferred: each item lands in a named PR, except the three
that describe the mockup itself.

| Item (issue #24) | Lands in |
|---|---|
| Page history has no active navigation item | A4 — Pages is the active item at both widths |
| The limited Settings agent chip reads as a contradiction | A7, with D-3's wording ("Above your clearance" on a session, not a level) |
| The history diff fixture's step numbers and stray text | Not carried: the build's diff is `lineDiff` over stored bodies (`src/plugin/diff.ts:17`), with no fixture |
| A number split from its label at a plain space | A2, A3, A5 — each count and its share is one no-break pair |
| The Confidential ladder bar sits 4 px right | A3 — one grid row per level, so the bars align |
| Paths break at hyphens | A2 — `<wbr>` after each `/`, `overflow-wrap: anywhere` in the cell |
| The inspector's `Updated` uses a larger face | A2 — one value style |
| The phone Settings ladder zig-zags | A7 — one alignment for label and number |
| Colour reuse (save/read, the two imports) | A3, A5 — distinct action tones, labels still carry the meaning |
| Sparse space at 1440 | A3, A7 — the owner's dense two-to-three-column layout with explicit percentages |
| The level ban is narrow (five planted edits passed) | A1, A2 — a sweep over every panel payload and page for a numeral above the clearance outside Level cells, with one case per planted edit: a numeral in the People Clearance chip, one in a `title`, the level tone with a stray space, and prose such as "level 2 of 4" |
| The probe misses icons, dots, bars and `overflow: hidden` | A2 — the screen's render check, extended as the issue describes |
| A limited reader sees the `Updated` date of the version they see | A2 — the shown revision's `created_at` (§12.3), never `pages.updated_at` |
| Readers below the top clearance see real revision numbers, gaps included | A4, A5 — ids as stored, no renumbering (§12.4, §12.5) |
| 55 captures nobody viewed | Not carried: the build has no captures; the owner judges the screens in the browser |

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
