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
  adapter: cloudflare(),    // the Worker entry is "main" in the deployed Wrangler config
  prefetch: false,          // hovering a link must not render (and audit) a page
  integrations: [starlight({
    title: 'Acme Docs', logo: {...}, customCss: [...], components: {...}, locales: {...},
    prerender: false, disable404Route: true,
    plugins: [strata({ levels: ['Public', 'Internal', 'Confidential', 'Restricted'] })],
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
- **Revision visible** = its level ≤ clearance and its page is not archived. A reader without `page:write` sees only the published revision of a published page. In the admin panel only (§12.4, D-8): a `space:manage` holder without `page:write` reads one step further than here, the revisions of a published page they may **list** (below) that have ever been its published revision, each only if its own level ≤ clearance, and never a draft's nor an archived page's; a `space:manage` holder who also holds `page:write` is bound by this bullet alone, with no listing test (§12.4).
- **Diff visible** = both of its revisions are visible.
- **Attachment visible** = `attachment.level ≤ clearance` **and** its page is visible.
- **Page listed** (admin panel only) = a reader with `space:manage` also lists a draft or archived page that has a head revision, when the head revision's level **and** the published revision's level are both ≤ clearance — the audit log's rule (§5). Of such a page the listing shows its **path, title and description only**, with the one word that says whether it is a draft or archived and its action booleans (§12.3; the owner's wording, D-2): never a body, a date, a level, an order, a source or a revision number. The wiki, search, sidebar, links and attachments keep the rules above.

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
| Strata routes | `/_strata/login`, `/_strata/callback`, `/_strata/logout`, `/_strata/edit/*`, `/_strata/history/*`, `/_strata/search`, `/_strata/files/*`, `/_strata/api/*`, `/_strata/admin/*`. Under the last prefix the operator keeps `/_strata/admin/import` and `/_strata/admin/sync-sources/*` (bearer only); the rest is the admin panel's screens and their JSON data (§12.1). Using one prefix means no clash with page paths or with any `/auth/*` an IdP reserves. |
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
- **Permissions:** `page:write`, `page:classify`, `space:manage`. The IdP grants them through the same mapping. Reading the audit log needs `space:manage`, and the read then applies the reader's clearance, the time window and the requested filters. A page-linked row keeps the audit's max(head, published) test and the row-level checks. For a page-less row the row's own level checks apply, and only its `path` is tested against the page at that exact address; `originPath` never selects rows, so the `sync_error` writers, which carry no `path`, cannot be suppressed by the page probe, while a `sync_conflict` can still be withheld by the audit rule for the page at its `path`. A page's level here is the higher of its head and its published level. So a manager with limited clearance cannot read the trail of a page they cannot see, and a refusal tells them neither the content nor the level of one; the one residual, that an address is occupied, is §6's and §12.8's, accepted until the owner decides otherwise.

## 6. Writing

- **Editor.** `/_strata/edit/<path>` shows the Markdown source with a live preview through the same `markdown-it` setup. Frontmatter fields: `title`, `level`, `order`, `description`.
- **Save.** One D1 `batch()`: insert the revision with `base_revision_id` = the client's base, then `UPDATE pages SET head_revision_id=? WHERE id=? AND head_revision_id IS ?`. The store refuses unless the client's base *is* the head it authorised against, so the permission, level and visibility checks and the swap look at one row. If the update matches no row the batch rolls back and the client gets **409** with a diff. `IS` makes a page's first save safe too, and a save that carries a base for a path with no page writes no page row. `order` is stored on the revision, like `description`, and the editor shows the head revision's; **Publishing** copies the published revision's order to `pages."order"`, so a draft never reorders the live sidebar and a Save then Publish keeps the reorder. **Publishing** needs `page:write` (the panel's Change level is the one exception, see Classification below), publishes the head only (an older revision would change the page's effective level without `page:classify`), and the revision's level must be ≤ the publisher's clearance. It is the same compare-and-swap on `published_revision_id`, and it writes `pages.title` and `pages."order"` in the same batch.
- **Classification.** A save needs the revision's level ≤ the writer's clearance. A level change needs `page:classify` and a clearance ≥ max(old, new). That second test is its own and is not implied by the new level lying within the clearance. The change is audited. The panel's **Change level** (§12.3) is the one write that moves `published_revision_id` without `page:write`: it needs `space:manage` and `page:classify`, on a web page the reader may list that is published or a draft, and on a published page it is offered only when the head is the published revision, so it copies published content and never a draft; an otherwise eligible draft with no published revision is re-levelled and publishes nothing, and a draft that still carries a published pointer is the 409; and it writes the `classify` row. **Lowering** a level forces a token refresh and a recheck first, against the same head row and before the write. If the IdP has a live decision endpoint, Strata asks it, and an outage means deny. Lowering to level 1 asks the user to confirm. A new page's level defaults to `min(top level, the writer's clearance)`; a writer without `page:classify` does not choose one on create (a client-supplied level is ignored).
- **Archive.** Needs `space:manage` only (not `page:write`), and the page must have a head whose level and whose published level are both ≤ the manager's clearance (the audit log's rule, §5). It is audited, and the page becomes invisible to every reader. A page synced from git cannot be archived on the web (**409**), like every other web write to it.
- **Accepted residual (writers, and the manager one row over).** Creating a page means editing a path that does not exist, so any `page:write` holder can tell a path they may create (200) from one that exists above their clearance or was archived (404). That is inherent to `UNIQUE (path)`; it leaks existence, never content. The editor itself answers a visible page with a hidden head with one neutral "You can't edit this page". An archived path is never reusable: it stays invisible to everyone, and saving it is the K2 404. A `space:manage` holder without `page:write` reads the same fact from the panel: a listed published **web** page whose `archivable` is false has a draft head above them. A listed published page has its published level at or below them, and `archivable` needs `source = 'web'` and every level at or below; a `repo` page is never archivable on the web, so its false says nothing about a head (§12.3). The panel's level route says it once more: for a published web page with a newer draft it answers 409, whatever the draft's level, which tells the reader that a draft exists and nothing about it (§12.3). A second panel residual is of the same kind and is accepted with it: a draft row carries no revision id (D-2), so a Change level sent from one names no revision; the route binds the request to the head in the snapshot its checks used: a change that lands after that snapshot changes the guarded tuple, loses the batch and is the 409, while a draft saved after the manager's read but before admission is the head the snapshot holds, so its level can be taken on content the manager did not review; nothing is published by it (§12.3). A third is the Sync screen's, and is accepted only until the owner says otherwise: a `space:manage` holder who can also write to a source's repository can tell, through which row the sync leaves, that an address is occupied by a page above their clearance; existence, never content or level (§12.8).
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
| K8 | Session theft or CSRF | `__Host-` cookies, hashed session id, Origin check on every **cookie** POST: `/_strata/edit/write/*` (`src/plugin/routes/edit-write.ts:33`), `/_strata/edit/preview` (`src/plugin/routes/edit-preview.ts:22`), `/_strata/logout` (`src/auth/routes/logout.ts:15`) and the panel's `/_strata/admin/level/*`. The operator routes (`/_strata/admin/import`, `/_strata/admin/sync-sources/*`) and `/_strata/sync/push` take a bearer only, so no cookie can authorise them and they need no Origin check. A cross-site top-level navigation can start the Audit log's data `GET` (`SameSite=Lax` sends the cookie). The route makes one best-effort attempt to append its own read row; if written it is at the reader's clearance (§12.5), so it pads the log of every manager at or above that clearance and of no one else. | Tests (P2, A5) |
| K9 | Lost update | `IS ?` compare-and-swap plus UNIQUE | Concurrent saves, including a first save and a first publish → one 200, one 409 (P3) |
| K10 | Attachment XSS | Type sniffed at upload. png, jpeg, gif and webp are served inline; everything else, pdf included, is `attachment` (F14: Chromium refuses its PDF viewer under `CSP: sandbox`, so an inline pdf is a blank frame). All get `Content-Security-Policy: sandbox; default-src 'none'` and `nosniff`. | An html or svg upload never renders inline, and a pdf is a download (P1) |
| K11 | Forged or malformed token | §5 bearer checks and strict parsing | Table: bad `typ`; `alg` not allowed; `alg` ≠ JWK `alg`; unknown `kid`; bad signature; wrong `iss`; `aud` miss; `exp`/`nbf` at ±30 s; `act`; `cnf`; any `nv_crit`; duplicate JSON member; `01` / `1.0` / `1e3` integers; null or wrong-type claim (P2) |
| K12 | Audit gaps or tampering | Level changes, publish, archive, sync conflicts and operator calls are audited. Reads of the top level are audited inline, before the response is returned, on every runtime, and a read whose audit row cannot be written is refused (O13, design v0.8 §0; the `ctx.waitUntil` this row named until B2 is gone). A panel read of the log attempts one `admin_audit_read` row per request, best-effort (§12.5) — its timing and mechanism are the panel slice's, since a route no longer has `ctx.waitUntil`; the row carries the filters' **names** and the row count, at the reader's own level, so a lower reader never sees it. The code has no update or delete path on `audit`. | Static test; one row per top-level view, none per lower view; one `admin_audit_read` attempted per panel read, hidden from a lower clearance (P1/P3, A5) |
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
| A1–A8 Admin panel | §12's eight pull requests in their order (A1, A2, A5, A8, A3, A4, A6, A7), each green alone | K2, K8 and K12 over every panel route: denied equals missing, no numeral above the clearance, one `admin_audit_read` attempt per read of the log, from A5 |
| P5 First install | A private install repo for the first customer | Owner approval |

The panel phase is named by its steps, not by a `P` number: every number through P10 already names shipped work (R-P5A to R-P10), and a `P` number has changed its title once already: P5 was "Agent API" in the plan's first
version (`0f495c5`) and "First install" from `a420c55` on.

Each phase is reviewed by an agent from a different model family before merge.

## 11. Later

Export to git, push webhooks (the cron is enough until someone needs faster sync), FTS5 ranking, back-channel logout, MCP, compartments (`level ≤ clearance AND compartments ⊆ reader.compartments`; only `Reader` and `store/` change), approvals, comments, multiple locales for stored pages, a Node/Postgres runtime behind `store/`, and build-time Starlight pages for level 1 mixed with D1 pages.

## 12. Admin panel

**Status:** new in v0.6. Written from the code at `65024ec`, not from a promise, and
revised against the two closure checks of the review on pull request #25 (R-ADMIN-DESIGN,
then R2-ADMIN-DESIGN): its two blockers, thirteen majors, the twenty-five minors and
decisions D-1 to D-8 are applied below. The mockup
(`admin-mockup-v5`) supplies layout, states and the approved polish list
([#24](https://github.com/NevrLabs/strata/issues/24)); every permission, level and
visibility rule below comes from `src/`. A row that does not exist yet is marked
`MISSING` in §12.9; nothing else is invented.

### 12.1 The gate

Seven screens: Overview, Pages, Page history, Audit log, People, Settings, Sync sources —
all on `space:manage` (D-1). Each screen is one HTML page and one JSON data route — Page
history has two, its diff read — and the two never share a path: `injectRoute` takes one
entrypoint per pattern, so one URL cannot serve both (`src/plugin/index.ts:43-62`).

| Screen | HTML page | JSON data |
|---|---|---|
| Overview | `GET /_strata/admin` | `GET /_strata/admin/data/overview` |
| Pages | `GET /_strata/admin/pages` | `GET /_strata/admin/data/pages` |
| Page history | `GET /_strata/admin/history/<path>` | `GET /_strata/admin/data/history/<path>` |
| Audit log | `GET /_strata/admin/audit` | `GET /_strata/admin/data/audit` |
| People | `GET /_strata/admin/people` | `GET /_strata/admin/data/people` |
| Settings | `GET /_strata/admin/settings` | `GET /_strata/admin/data/settings` |
| Sync sources | `GET /_strata/admin/sources` | `GET /_strata/admin/data/sources` |

Page history also has `GET /_strata/admin/data/diff/<a>/<b>`, its diff read (§12.4): one
page, two data routes. It renders inside the history screen, so the diff needs no page of
its own and the `/_strata/diff/<a>/<b>` page stays the wiki's.

**Why it routes.** The JSON surface is one prefix with a catch-all,
`/_strata/admin/data/[...rest]`, answering `jsonNotFound` for every miss, as
`/_strata/api/[...rest]` does (`src/plugin/routes/api.ts:91`). Each screen's data route is
its own entrypoint at a static child of that prefix, so Astro's static-over-dynamic order
sends every known screen to its route and every other data path to the catch-all: a
denied or unknown data path is JSON, byte-identical either way. The screens are static
first segments under `/_strata/admin/`, and every pattern that has a rest parameter ends
it: `data/[...rest]`, its two rest children `data/history/[...path]` and
`data/diff/[...ids]` (one more static segment, so they outrank the catch-all), and the
screens' own `history/[...path]` and `level/[...path]` — the shape
`/_strata/history/[...path]` already has (`src/plugin/index.ts:60`); each of those two sits on its
own first segment under `admin/`, and the three `data` patterns share theirs by design, the children
outranking their catch-all. No pattern puts a rest parameter in the middle. Sync sources is
`/_strata/admin/sources`, not `sync-sources`:
`/_strata/admin/sync-sources/[...id]` is the operator's route
(`src/plugin/index.ts:51`), and its rest parameter matches the bare path too — the
operator's `GET` list and `POST` create are served there
(`src/plugin/routes/sync-sources.ts:20,60`) — so a static panel route at that path would
take them away silently. `/_strata/admin/import` (`src/plugin/index.ts:49`) stays the
operator's as well.

**What no test proves.** A1's test that the operator's `GET /_strata/admin/sync-sources`
still answers runs through `fakeContext` (`test/http/context.ts:9-42`), which calls a
route's handler directly: the router never runs, so no test observes Astro's priority or
the absence of a collision. A1 therefore adds two checks to `scripts/smoke.sh` against
the built Worker. They prove different things.

1. **The static child is routed.** `test/fixtures/session-manager.sql` (new) seeds one session row
   for a reader with `space:manage` and clearance 4: `id_hash` is the SHA-256 of a fixed cookie
   value (`src/auth/sessions.ts:74-76`), and `access_exp` and `expires_at` are far in the future, so
   no refresh is attempted. The session is read only if sign-in is configured at all:
   `resolveReader` answers anonymous whenever `authConfig(env)` is null, which needs `OIDC_ISSUER`,
   `OIDC_CLIENT_ID` and a `SESSION_SECRET` of 32 or more characters (`src/auth/index.ts:164-165`,
   `src/auth/config.ts:33-37`), and the smoke preview lacks `SESSION_SECRET` alone
   (`wrangler.jsonc:7-8` already sets the other two; `scripts/smoke.sh:164`,
   `.github/workflows/ci.yml:83-89`). A1 sets the session secret **after the build, in a site the smoke owns** (the
    issuer and the client id already come from `wrangler.jsonc`). CI builds first and runs the
    smoke on the built Worker afterwards (`.github/workflows/ci.yml`), and the Cloudflare Vite
    plugin reads, at preview time, the worker config and the local bindings file from the output
    directory the build recorded under the project root (`.wrangler/deploy/config.json`, pointing
    at the server output's `wrangler.json`, with `.dev.vars` beside it) — neither a preview flag
    nor the config's output paths can point it elsewhere. So the smoke never writes into the
    checkout and reads nothing of it that the run does not need. `run` creates one directory
    private to the run (`mktemp -d` under the temporary directory, outside the tree), works from
    it — its logs and captures land there, never at the checkout's root — and gives the preview a
    root of its own inside it: the built output copied **without the bindings file the build may
    have emitted** (never read; a link in the tree is refused, never followed), a deploy record
    rewritten into the copy by relative path and checked to stay inside it, links to the
    checkout's `astro.config.mjs`, `node_modules`, `src` and `.cloudflare` to read, and the
    throwaway bindings created fresh beside the copy's server config — a constant, not a
    credential, whose first line says so. A developer's root `.dev.vars`, an emitted
    `dist/server/.dev.vars`, and anything they link to are neither read nor replaced, so nothing
    of theirs can be lost whatever arrives at that path while the smoke runs; an earlier
    mechanism that moved the emitted file aside and restored it by a marker could not tell its
    own throwaway from a second run's, and is gone. The smoke's local D1 and R2 state live in the
    same private directory: every local Wrangler command the smoke runs takes `--persist-to` it,
    the migrations are applied to it before the seed, and the preview's persistence root is that
    root's `.wrangler/state`, so the two read one place and a developer's `.wrangler/state` is
    never touched — no adapter option is needed for it. Cleanup is armed before the directory
    exists: on success, failure and interrupt it stops the preview and waits for it with a bound
    (TERM, ten seconds; KILL, five more), judging by the port and not by a process it holds — the
    bound is on the stop, and a child that outlives a KILL is reported rather than hidden. The
    preview is the installed Astro CLI started in the foreground (`--ignore-lock`; left to itself
    it backgrounds a listener when an agent runs it) on `127.0.0.1`, the address the port check
    dials and the requests use, so the two speak to one socket. Whatever still answers on the
    port when the wait ends keeps its site, ends the run non-zero and is said; so does a port that
    answers again before the directory is removed. The smoke refuses to start while the port
    already answers — it will not probe a server that was there first; a listener that takes the
    port between that check and the preview's own bind is not excluded
    (`scripts/smoke.sh:37-68`, `:178-179`). INT and TERM are ignored once cleanup has its status.
    CI proves the property rather than the mechanism, around seven runs: the regular files of
    `dist` are hashed (an edited or replaced bindings file by its own exact hash) and the
    checkout's top-level names listed before and after each; after an interruption, with an
    edit and with a rebuild's successor arriving mid-run, the tree and the root are as they were
    and the private directory is gone; a link at the bindings pathname pointing outside the tree
    is never written through; a developer's file at the root under a scratch name survives. What
    those proofs measure is `dist` and the checkout's top-level names: a write inside
    `node_modules` or `.wrangler/` through one of the four links would show in neither, and is not
    claimed — the links are writable by the same account, not read-only mounts, and the preview is
    given no reason to write through them (it runs from the private site, with no lock file). The
    record that names the preview's Worker configs is rebased only inside `dist`, the tree that
    was copied (`scripts/smoke.sh:131-141`). Every `run` starts from an empty D1 state of its
    own, because the seed inserts fixed ids
   (`test/fixtures/seed.sql:3-36`), which a database that already holds them refuses. The seed must
   not delete its rows first to make room: after A2 the publication log names the fixture's
   published revisions, and neither its rows nor the revisions they name can be deleted (§12.4), so
   under D1's foreign-key enforcement that seed fails. What follows describes the A1 amendment as it was planned (its line numbers refer to the script as of `fd9fa65`, before the private root) — `prepare`, `run` and `clean` steps around a marked root `.dev.vars`, a `.wrangler/smoke` state exported as `STRATA_LOCAL_STATE` and handed to the adapter as `persistState`; where it differs from the paragraph above, that paragraph is what the script does (raised in the PR that changed it, for the design's own lane to settle). Nor does the smoke touch a developer's state.
   Today its Wrangler commands and its preview share `.wrangler/state` with `astro dev`
   (`scripts/smoke.sh:75`, `:79`, `:120`; `astro.config.mjs:14` passes the adapter no option), so
   clearing that directory would take a developer's pages and attachments with it. So the smoke
   keeps its state in a directory of its own, `.wrangler/smoke`, which `.gitignore:4` already
   covers. `run` deletes that directory alone, exports `STRATA_LOCAL_STATE=.wrangler/smoke`, applies
   the migrations to it
   (`pnpm exec wrangler d1 migrations apply strata-wiki --local --persist-to "$STRATA_LOCAL_STATE"`,
   the job's command of `.github/workflows/ci.yml:48` with one flag more), and every Wrangler
   command the script runs from there on takes the same flag: the seed's D1 and R2 commands
   (`scripts/smoke.sh:75`, `:79`), and also the K5 update that raises revision 103 to level 4 while
   the preview is up (`scripts/smoke.sh:492-493`). `run` also applies the new
   `test/fixtures/session-manager.sql` fixture to that same smoke D1 before the preview starts, and
   that Wrangler call takes the flag too. Pointed at the default directory, that update would leave
   the smoke's own revision at level 1, so K5 would fail, and it would raise the level of a revision
   in a developer's database. `astro.config.mjs:14` passes the variable to the adapter as
   `persistState: { path }` when it is set and passes nothing when it is not, so a developer's
   `astro dev` keeps the default. Both then read one place: the persistence layout is verified from
   published package source, not from a locked install. A `--persist-to` directory keeps its data
   under `v3`, and the adapter hands `persistState` to the Vite plugin, whose persistence root is
   that directory and `v3`. A1 removes the job's own migrations step, which would apply to a state
   `run` does not use. If `prepare` has been run on its own and a build fails, run
   `scripts/smoke.sh clean` before a plain build; `prepare` prints that instruction when it writes
   or replaces the throwaway. `run` uses one exit trap that stops and reaps its preview when it was
    started and calls `clean` (`scripts/smoke.sh:70`); it is installed before `run`'s first fallible
    step, the reset of the smoke state, and not after the seed as the script stands
   , and removes the file only when its first line
   is the marker; a later `prepare` can replace a marked leftover after an interruption. The file is
    git-ignored (`.gitignore:7`). The marked file and `.wrangler/smoke` belong to a checkout, not to
    an invocation: the marker names smoke data, not the invocation that owns it, so a second
    procedure started in the same checkout could remove the first's configuration before its build
    reads it, or reset the state its preview is checking. One smoke procedure runs in a checkout at
    a time; two at once use two checkouts and two ports. `run` takes its port from
    `STRATA_SMOKE_PORT` (default 4321, `scripts/smoke.sh:8`), refuses to start its preview while
    that port already answers, and probes only that port, so a readiness check cannot reach another
    checkout's Worker. The port alone does not prove who answers: a
    process that takes it between that refusal and the preview's own bind, another checkout's
    preview included, would answer the readiness request, and would accept the fixed-session checks
    below as well. So `run` proves the responder's identity before any check runs: before the
    preview starts it writes a nonce generated for this run into its own smoke database, in one
    fixture row that the first request reads, and its readiness step is the first answer that
    returns that nonce, not the first 200 on the port. A foreign responder holds no such row and
    cannot answer it. `run` exports `STRATA_LOCAL_STATE` for the
    preview; no
    Worker
   sign-in values and no process-environment-copy switch are exported for the build, because that
   switch copies the runner's whole environment into the build output. The copy the build leaves
   under `dist/` holds the three values and the Wrangler config's own variables, nothing more; it is
   git-ignored (`.gitignore:2`) and is not deployed. `.github/workflows/ci.yml` is therefore A1's
   file too, and nothing is committed either way. The values are throwaway. The issuer is an
   unresolvable host, `https://issuer.invalid`, so the one smoke line whose answer changes, the
   sign-in check (`src/auth/routes/login.ts:24-26`), is a fast 503 and CI never depends on the real
   IdP. The seeded row's fields are as the reader code reads them (`src/auth/index.ts:164-185`,
   `src/auth/sessions.ts:64-76`): `id_hash` is the lowercase hex SHA-256 of a fixed cookie value
   that is not the literal `smoke` (the push check sends that one), `perms_json` a JSON array
   holding `"space:manage"`, `expires_at` and `access_exp` Unix seconds in the future, `sub` and
   `clearance` non-null. A1 then re-reads the smoke lines that assumed sign-in was unconfigured
   (`scripts/smoke.sh:229-240`). With that cookie, `GET /_strata/admin/data/pages` must answer 200
   and a body holding `"rows"`. Only the static child can answer that: were it missing, the
   catch-all would answer the miss for that path too.
2. **A refused read is a miss.** Without a session, the K2 line stays as it was:
   `identical "admin data" "/_strata/admin/data/pages" "/_strata/admin/data/nothing"`.
   On its own it proved nothing about routing. A missing static child sends both requests
   to the catch-all, and the two answers are identical there as well.

The operator's paths are kept clear by name (`sources`, not `sync-sources`), and that is a
rule a reviewer checks, not a test.

The HTML is server-rendered through `StarlightPage`, as pages and history already are
(`src/plugin/routes/Page.astro:29`, `src/plugin/routes/history.astro:25`), over the wiki's own
sidebar (`buildSidebar(listPages(reader))`, the shape every `StarlightPage` route passes); the
panel's own six-item navigation is a strip above the content with the current screen marked and **no
counts** (a count per screen would run every screen's query on every page — §12.9 row 38). One
script, `/_strata/admin/client.js`, is served as a route like the editor's script
(`src/plugin/index.ts:59`) so `script-src 'self'` covers it and the §8 hash list does not change.
The HTML renders the shell, the navigation and the denied state; the rows come from the data route.
On the Audit log screen the data route makes one best-effort attempt to append an `admin_audit_read`
row per request (§12.5); every other screen's data route makes none, and no HTML shell makes one. A1
ships the first data routes without the audit helper; A5 adds it, for that screen alone. Without the
script the screen says the panel needs JavaScript, and the denied page still renders. Every response
is `private, no-store` from the middleware (`src/middleware.ts:27`).

**What the gate adds to `space:manage`.** D-1 reuses the key, so its meaning widens from
"archive and read the filtered log" to four things: list drafts and archived pages at or
below the reader's clearance (§2, §12.3); read the revisions of a page they may list, each
at or below their clearance (§12.4); archive a web page whose head and published level are
both at or below it, and change a web page's level within their own clearance (§12.3); and
read the panel — the log's own slice, People's session rows read-only, Sync's sources, and
Settings' secret-free view, not one screen's rows behind another's key. No key is added,
and nothing here widens `page:write`; `page:classify` keeps its meaning, because a level
change still needs it (§6).

Every admin route, page and data, checks in this order:

1. **An agent is refused.** `reader.kind === 'agent'` gets the K2 404: an agent token that
   carries `space:manage` must not read People or the full log (K7). Today it cannot even
   arrive — a bearer is verified only under `/_strata/api/` (`src/auth/index.ts:145`), so an
   agent reaches this route anonymous and fails the permission check as well — but the
   explicit refusal keeps the rule true if that scope ever widens. The store has the
   precedent (`src/store/write.ts:141`).
2. **No `space:manage` gets no data.** The data route answers `jsonNotFound`
   (`src/plugin/http.ts:13`), the same bytes as a data path the catch-all does not know.
   Denied is therefore indistinguishable from **missing**, not from empty: a permitted read
   that matches nothing is `200 {"rows": [], "total": 0}` and says so in words (K2). The
   HTML page route draws the denied state instead, naming only the key the reader lacks and
   the clearance they already hold, with no row, count, level or link into the panel: the
   panel's own URL is documented here, so a bare 404 would be indistinguishable from a typo
   while telling the reader nothing they do not already know from their session.
3. **A bearer never authorises a panel route.** Bearers are verified only under
   `/_strata/api/` (`src/auth/index.ts:145`); the operator routes keep their own token and
   answer `/404` when it is unset or wrong (`src/store/import.ts:30-41`,
   `src/plugin/routes/sync-sources.ts:21`). So a cookie never opens an operator route and a
   token never opens a panel route (K8).
4. **A cookie POST carries the Origin check and audits its write.** The panel has two cookie POSTs
   and no third. **Archive** posts to the editor's route, `POST /_strata/edit/write/<path>` with
   `{action: 'archive'}`, which checks `isSameOrigin` (`src/plugin/routes/edit-write.ts:33`) and
   archives in one audited batch (`src/store/write.ts:359-394`); a refused archive is the status the
   store raises — 403 without `space:manage`, 409 for a `repo` page, the K2 404 for a path the
   manager may not list. **Change level** posts to `POST /_strata/admin/level/<path>`, the section's
   one new write route: `isSameOrigin` the same way, then one store function whose guard, level
   rule, effect, audit row and refusals are specified in §12.3, in an order of its own. Every
   refusal that answers exactly what a missing page answers comes first, and a cross-origin POST
   before it: a reader without `space:manage`, a `repo` page, an archived page, a path that does not
   list, an empty path. Each of those is one 404 with the body this route answers for a path that
   does not exist, so the route cannot be read as an oracle for which of two cases a path is. What
   follows, a 400, a 409 and two 403s, comes only after the page has listed. Reading the log
   triggers one best-effort audit attempt after the response, not a POST (§12.5).

### 12.2 Overview

**Purpose.** The landing screen: what the reader's slice of the wiki holds, what changed
lately, and whether sync is healthy.

**Permission.** `space:manage`. Without it: the data route's K2 404 and the denied page
(§12.1). A reader with `space:manage` and a clearance below the top gets the same screen
over their own set: every total, share and level row is theirs, and there is no "of N"
denominator above them.

**Page route.** `GET /_strata/admin` (and `/_strata/admin/`).

**Data route.** `GET /_strata/admin/data/overview`

```json
{ "pages": { "total": 14, "by_status": { "published": 12, "draft": 1, "archived": 1 },
             "by_level": [ { "level": 1, "label": "Public", "count": 9, "share": 75.0 } ] },
  "audit": { "rows": [ { "at": "2026-12-09 05:47", "actor_sub": "sub_88e2b1", "actor_name": "Yusuf Rahman",
                         "action": "save", "revision_id": 224,
                         "from_level": 2, "to_level": 2, "detail": { "path": "/partner/weekly-report" } } ],
             "total": 30 },
  "sync": { "sources": [ { "source_id": 1, "name": "noovoleum/ucollect-docs", "state": "healthy", "page_count": 2 } ],
            "by_state": { "healthy": 1, "resuming": 1, "attention": 1 } } }
```

`by_level` lists only levels at or below the reader's clearance and counts **published pages only**,
the rows that show a level: a draft or an archived page counts in `by_status` and in no level. The
labels come from `LEVELS` (`src/levels.ts:7`). Shares are of the reader's published total and sum to
100.0. No row carries a page id or an audit id (§12.9 row 40); `revision_id` stays, because revision
numbers are real and gapped by the owner's rule (§12.10). `state` extends the mockup's rule
(`admin-mockup-v5/generate.mjs:100-107`), in the two ways named below, over the reader's
**filtered** audit rows, matched to a source by `detail.source_id`, the key A5 writes into the five
sync workload actions (§12.8; source lifecycle events are separate); `detail.repo` is not unique and
cannot group rows. A source with a `sync_error` or `sync_conflict` row in the window is `attention`,
a collision being as actionable as a refusal (the mockup counts errors alone); else a source with a
`cursor` is `resuming`, which means that a capped run left a cursor. It says that a cursor is saved
and nothing more: a later run resumes from it only while the head has not moved
(`src/sync/reconcile.ts:269-272`), and only on a tick that reaches the source with fetch budget left
(`:410-411`); else `healthy`. `healthy` means that no refusal the reader may see was recorded in the
window for that source; it is not a promise that the source has none. It is a count of audit rows,
and a row does not always mean a refused file: a run records the refusal of a file it has reached
(`src/sync/reconcile.ts:320-331`, `:343-349`), of a file the tree does not admit (`:280-284`), or of
the tree itself when the walk runs out of budget (`:258-265`). So `attention` does not say that a
file was refused, and `healthy` does not say that none is: a run can reach a file and fail before
its audit write (`:375`), and what lets a run reach a file, or stops it before that write, is the
sync's own behaviour, which this panel does not change. Two more things keep a refusal out of the
count: the reader's clearance, which withholds a conflict about a page above it, and a row written
before A5, which carries no `source_id` and cannot be attributed. The rail says so in a healthy
source's tooltip, "No visible refusal of this source recorded in the window", which the mockup does
not draw. A push source never shows `resuming`: only `saveCursor` writes that column and
`completeSource` nulls it again (`src/store/sync.ts:229-236`), and a push run has no cursor to
resume from. Columns: `migrations/0001_init.sql:92-93`, `migrations/0008_push_sync.sql:21-23`.

**Limited reader.** The ladder stops at their clearance; the sync rail's sources, counts
and states are computed over their own pages and their own audit rows (§12.8); "Above your
clearance" never appears here, because no session is named.

**States.** Loading: skeleton cards until the data route answers. Empty: no pages at all —
"No pages yet", plus a link to the wiki. Error: the data route answers **503** with
`{"error": "database unavailable"}` and no rows (§9) — the screen says the database did not
answer and shows no partial number. Limited and denied as above.

**Actions.** Links only: to `/_strata/admin/pages`, `/_strata/admin/audit` and
`/_strata/admin/sources`, each carrying the reader's own state. No write.

### 12.3 Pages

**Purpose.** Every page this manager can act on, with the inspector that opens the page, its
history, the editor and the archive.

**Permission.** `space:manage`. Without it: the 404 on the data route and the denied page.
The listing is §2's **Page listed**: every published page at or below the reader's
clearance, plus a draft or archived page that has a head revision and whose head level
**and** published level are both at or below it — the audit log's predicate
(`src/store/audit.ts:94-98`). A missing published level counts as 0, as that predicate
does (`src/store/audit.ts:95`), so a draft's level is its head's. `archivable` reads its
`max(head, published)` the same way, with `COALESCE(published, 0)`: a plain `MAX` over a
NULL published level is NULL in SQLite, which would hide every draft from a reader who
may list it and block its archive. An archived page joins nothing in `src/store/pages.ts:15-21`,
so this is a new read rather than a flag on `listPages`, and `archivePage` moves to the same
test in A1: its head-only check (`src/store/write.ts:365`) lets a manager archive a page
whose published level is above them.

**Page route.** `GET /_strata/admin/pages`

**Data route.** `GET /_strata/admin/data/pages?level=&status=&source=&q=&order=&before=&limit=`

```json
{ "rows": [ { "path": "/engineering/simlock-migration", "title": "SIM lock migration plan",
              "order": 19, "status": "published", "source": "web", "level": 1,
              "revision_id": 206, "published_revision_id": 206, "updated_at": "2026-11-27 09:01",
              "description": "Operator key rotation plan for the field fleet.", "sync_source_id": null,
              "editable": false, "classifiable": false, "archivable": true } ],
  "total": 14, "next": null }
```

`q` is a `LIKE` over path and title with `%` and `_` escaped as search does it
(`src/store/search.ts:8`); `limit` defaults to 15 and caps at 100. `order=` takes `path`, `title`,
`updated_at`, `status`, `level`, or the default `"order", title` (the sidebar's sort). A draft or
archived row withholds its level, source, order and date (below), so no filter or sort may give them
back: `level=` and `source=` never match such a row, and in a sort by `level`, `updated_at` or
`order`, the default included, it is returned after the published rows, in one block ordered by
path. Where such a row sits in the result then says nothing about the values it withholds. `before`
is an opaque, sealed cursor for the row that ended the page the reader was shown. The server seals
that row's **path** and its **sort key as served** as it serves the page, the way the audit cursor
is sealed (§12.5: AES-256-GCM under `locals.cursorKey('strata/pages-cursor')`, the capability A2
adds with the first sealed cursor, one key per purpose label, so an audit token sent to Pages does
not decrypt), and hands the same string back as `next` for the following page. The shape has three
reasons. The boundary is where the reader left it: the key is captured when the page is served, so a
row hidden between two pages is simply gone, and with equal titles and the paths `/a`, `/b` and
`/c`, a page that ends at `/b` continues at `/c`. The position is the boundary row's old key, not
its name: renamed to sort before that position, the row is not shown again; renamed to sort after
it, it is shown once more; and a listing that starts over puts it where it now belongs. The
guarantee is that row's alone: a row not yet shown that is renamed to sort before the boundary is
missed on that listing, as under any keyset paging, and a listing that starts over shows it. A draft
or archived row can end a page in any sort although its row shows no `order`, `level` or
`updated_at` (below): in a sort by `level`, `updated_at` or `order` such a row sits in the trailing
block by path, so its sort key is the block and its path, and no withheld value is ever sealed. And
the cursor discloses nothing: a string that does not decrypt under the key is a 400, not a page.
What it seals is a fixed-width encoding of the block marker and the numeric sort values, then the
path and, in every sort whose key includes the title, the default and a title sort, the title, both
at full length. Neither has one length limit to fix a width from: a path is as long as
`canonicalPath` accepts (`src/store/paths.ts:7-10`), and an imported title as long as the import
accepts (`src/store/import.ts:70`; a web save's is at most 300 characters,
`src/store/write.ts:149`). Both are on the row the reader was just shown, so their lengths tell
nothing. A numeric value is padded, because GCM keeps the length of what it encrypts and a digit
count would show. A path the reader may no longer list is still a valid position and reveals
nothing, because only rows the reader may list are ever returned. `next` is the current page's
cursor, the value the following request sends as `before`: with rows A to F and a limit of two, it
is the cursor for B, not D. It is `null` on the last page.

`level` is the level of the published revision of a published page — exactly §2
(`src/store/pages.ts:15-24`); a draft or archived row carries none (below). The response
carries **no level above the reader's clearance**, no id of a revision they cannot see, and
no page id at all (§12.9 row 40). `revision_id` is that same published revision's id. It
is never the id of a head the reader cannot see, so a published page with a hidden newer
draft shows its published id alone.
`title` for a draft or archived row is the **head** revision's title: `pages.title` caches
the published one (`src/store/pages.ts:28-30`, written at publish, `src/store/write.ts:339`)
and would hand a limited manager a title above their clearance. `published_revision_id` is
`null` whenever that revision's level is above the reader — the field must not name a
revision they may not read. `description` is the shown revision's, and it is index metadata
like the title the wiki sidebar already prints for a reader at that level: the audited
objects are bodies — the page, the diff, and the search snippet that quotes one
(`docs/design.md:78`, K12) — so the listing audits nothing of its own (m4).

A draft or archived row is narrower, by the owner's wording (D-2). It carries `path`, `title`,
`description` and `status`, and its action booleans, which say nothing about the content. A listed
draft carries `readable`, true exactly when the reader holds `page:write`. For a web draft,
`editable` follows `page:write`, `archivable` follows `space:manage`, and `classifiable` follows
`page:classify` only if no published revision is retained. Two draft rows are the exceptions, both
made by an import. An operator import of a `draft: true` entry at the path of a `repo` page makes a
draft whose source is `repo` (`src/store/import.ts:103-107`, which sets the status without a source
test); its three write booleans are `false` whatever the reader holds, so the row shows that it is
not a web page, and its `readable` is the reader's alone, as on any draft row. The same import at
the path of a published web page leaves a draft that still carries its published pointer, the third
state of §12.3: Change level answers it the 409, so there `classifiable` is `false` as well and the
button is not drawn. The row says what that 409 would have said, that the page has a published
revision, and no more. No draft row sends either revision pointer; the pointer is read inside the
row builder. An archived row carries `archivable` only, and it is `false`. The links are drawn from
the path and these booleans alone. It carries no `level`, `order`, `source`, `updated_at`,
`sync_source_id` or revision id, whatever is true of them, and the filters and sorts give none of
them back (above). The fields described above belong to a published page's row.

The action booleans are computed server-side with the predicate each action actually
uses (`src/store/write.ts:74-78`), which is how a visible page with a hidden head becomes
`editable: false` without disclosing its head level:

- `editable` = `page:write`, `source = 'web'`, and the head visible at or below clearance
  (`src/store/write.ts:74-78,172`);
- `classifiable` = `page:classify` **and the level route's whole guard** — not `editable`, which is
  the `page:write` test the route exists to avoid (M2, N1): `space:manage` + `page:classify`,
  `source = 'web'`, status `published` or `draft`, `pageListed`, and
  (`head_revision_id = published_revision_id` or `published_revision_id IS NULL`) — §12.3's Change
  level;
- `archivable` = `space:manage`, `source = 'web'`, `status <> 'archived'`, and
  max(head, published) ≤ clearance, a missing published level read as 0 (`src/store/write.ts:361-368`, as amended in A1 — the
  status test is new, because `archivePage` answers an archived row with the 404,
  `src/store/write.ts:365`).
- `readable`, on a draft row only, = the reader holds `page:write`. Open page and History are drawn
  on a draft row from it and never from `editable`: `editable` is `false` on the one draft that is
  not a web page, and its History is that holder's (§12.4). A published row carries no such boolean,
  because both links are drawn on it for every reader of the panel, and an archived row carries
  none.

`updated_at` is the shown revision's `created_at`, never `pages.updated_at`
(`migrations/0001_init.sql:14`): the owner's rule is the date of the version the reader
sees.

**Limited reader.** Own rows and own count; no hidden row, no "N hidden" counter, and no
renumbering. `order` is the writer-set sidebar key as stored (`"order": 19`), not a rank
and not a 1…N sequence — a rank is the screen's own concern (§12.9 row 11). An archived
page at or below clearance is listed as archived. A row above their clearance is absent,
not dimmed (K2).

**States.** Empty has two shapes and they are different sentences: no pages at all for this
reader, versus no row matching the filters — the second keeps the reader's totals in the
header. Loading, error (503 with no partial table, §9), limited, denied.

**Actions, and the guard on each.** Five, of which two write.

- **Open page** — `/docs<path>` (`src/store/sidebar.ts:16`); visible by §2, or the page's own 404.
  Not drawn on an archived row at all, and on a draft row only for a `page:write` holder, from the
  row's `readable`: `getPage` serves a draft to that holder alone and never an archived page
  (`src/store/pages.ts:15-24`), so any other link would be the K2 404.
- **History** — `/_strata/admin/history<path>` (§12.4). Drawn on a published row, and on a draft row
  only for a `page:write` holder (the row's `readable`, never its `editable`). A reader without
  `page:write` gets none of a draft or an archived page (D-8): History shows each revision's level
  and date, more than such a row carries, and the wiki serves a draft to a `page:write` holder alone
  and never an archived page (`src/store/pages.ts:15-24`).
- **Edit** — `/_strata/edit<path>`; needs `page:write`, a visible head and `source = web`
  (`src/plugin/routes/edit.astro:13`, `src/store/write.ts:142,171-172`). A `repo` page is
  read-only and editing it is a 409 (`src/store/write.ts:172`).
- **Change level** — `POST /_strata/admin/level/<path>` with `{level, head}`, `head` the head
  revision the listing showed where the row carries one (below), drawn on the same predicate that
  guards it (`classifiable`, above), which is why a `space:manage` and `page:classify` holder who is
  not a writer reaches it. It exists because no existing route changes a level without `page:write`.
  It is offered on no published page that has a pending draft, for any reader; the mockup offers it
  whenever the head is seen (`generate.mjs:427`), which is the intended departure, and A2 must not
  restore it. A writer on such a page keeps the editor's save-then-publish path. `relevelPage` (new
  in A2) has this order and these rules, and no others. Check the Origin and the one-404 guards
  first. Then reject a malformed `level` or a present non-integer `head` with a 400. On a published
  row the supplied `head` must match the head in the authorized page snapshot; a missing or stale
  `head`, or a retained published revision different from the current head, is
  `409 {error: 'conflict'}`, before the clearance re-check. For a still-draft page with no published
  revision, a request with no `head` targets the head in that snapshot, and a supplied `head` must
  match it. The route authorizes and copies from that one snapshot, and every batch write is guarded
  by its head, its published pointer and `status <> 'archived'`. A page already archived at
  admission is the one K2 404; a page that changes after admission and loses the guarded batch is
  `409 {error: 'conflict'}`, and nothing is written.
  - **Guard.** `isSameOrigin` on the POST (`src/plugin/routes/edit-write.ts:33`), then
    `space:manage`, `page:classify` (§6's classification rule; the key itself is §5's, so no new
    key), `source = 'web'`, and a page this reader may **list** (§12.1's predicate) that is
    published or a draft. An archived page gets no action and is one of the 404s, as an archive of
    an archived row is (`src/store/write.ts:365-366`); its row already says "archived", so no other
    status would tell more. The refusals come in a fixed order, and each is the same for every path
    in its class. A cross-origin POST is a 403, before anything is read. Every refusal of a key, of
    the source, of the listing, of an archived page, and of an empty path is one 404 shape, the body
    this route answers for a path that does not exist, so it is no oracle for which case a path is.
    Those are tested first, before the level is looked at, so a reader without the keys gets the 404
    for every path and every body, `{level: 9}` included, and each is answered with `jsonNotFound`
    (`src/plugin/http.ts:13`). Then the shape of the `level` and of a present `head` (next bullets),
    then the two refusals that depend on the page's state. On a published page whose head is not the
    published revision, a Change level is a 409 whatever the draft's level: that tells a reader who
    may list the page that a newer draft exists, and nothing about it — not its level, not its
    content — a fact that row's `archivable` already carries, which §6's accepted residual records;
    a `page:write` holder may already read the draft. On a listed draft that still carries a
    published pointer, the same 409 says only that the page has a published revision: prior
    publication, not content and not a level.
  - **Level.** Two tests, each its own. The new level is an integer from 1 to the
    reader's own clearance (`src/store/write.ts:188`); one that is not is a 400, answered
    before anything else is taken from the page, so it does not depend on the page's
    content. And the reader's clearance is at least max(old, new), old being the page's
    effective level, the greater of the head's and the published revision's — stronger
    than a save's, whose old is the head's level alone (`src/store/write.ts:65,203`). The
    second holds by
    construction only while the offer rule below stands, so it is tested on its own:
    without it, a clearance-2 classifier could re-issue a level-4 body at level 2. A drop
    whose re-check fails, or that fails this second test, is a 403, as a save's refusals
    are (`src/store/write.ts:194-196,203-205`); both come after the page has listed, so
    neither is an oracle. A **drop**, a new
    level below the head's — on a published page or a draft alike — also runs the IdP
    re-check first, and the refreshed reader must still hold `space:manage` and `page:classify` and
    have a clearance of at least max(old, new), the same two levels: a token re-issued with a lower
    clearance does not carry the drop through on the session's older figure. `relevelPage` has its
    own re-check for that. `saveRevision`'s re-check
    is not touched and keeps its `page:write` test (`src/store/write.ts:193-197`): a save
    is still refused when write access has been withdrawn, whatever else the refreshed
    token holds.
  - **Offered only when the head is the published revision or there is none.** The action is decided
    by the two pointers and not by the status. Where the head is the published revision, the action
    copies published content and never a draft. A published page with a newer draft gets no action,
    and the route answers 409 and writes nothing: copying that head and publishing it would publish
    a draft its author has not published, and publishing needs `page:write`
    (`src/store/write.ts:304`), which this reader may lack. The same holds for the third state, a
    draft row that still carries a published pointer, which an operator import of a `draft: true`
    entry leaves on a published page: it moves the head and the status and not the pointer
    (`src/store/import.ts:103-107`). Read by the status alone that row looks like a draft and would
    be offered, and the effect below would move the published pointer onto a copy of the draft. So
    it gets no action and the same 409. An otherwise eligible draft with no published revision is
    offered: there the action re-levels the draft and publishes nothing.
  - **Effect.** One batch guarded on the admitted snapshot's head and published pointer, and `status
    <> 'archived'`: `head_revision_id IS ? AND published_revision_id IS ? AND status <> 'archived'`.
    On a published row the supplied `head` must equal that snapshot's head; an eligible draft
    request without `head` instead targets the head in the snapshot. A publish checks the head,
    published pointer and live status (`src/store/write.ts:327,341`); a save checks the head and
    live status, not the published pointer (`:253`). An archive moves neither pointer (`:376-382`),
    so the live-status test is necessary: without it a re-level landing after an archive would write
    a revision onto an archived page. The batch writes
    a new revision copying the head's title, description, `order` and `body_md` at the new level,
    `base_revision_id` = the head; the head moves to it; and, if the page has a published revision,
    `published_revision_id` moves to it in the same batch, the update `publishRevision` writes
    (`src/store/write.ts:339-342`), so readers see the same content at the new level at once, and
    the publication log's trigger (§12.4) names the new revision in the same statement. A page with
    no published revision stays a draft, and its new level takes effect when it is published. On a
    published row a lost race, a save or a publish landing between the manager's read and this
    request writes nothing and is the 409 conflict (K9): the row's `head` is the revision the
    manager reviewed, and a replacement would otherwise take the level without having been reviewed;
    the conflict sends the manager back to the page. On a draft row the request names no revision,
    and its window is split at admission (below). An archive landing first is the 404 the guard
    gives every archived page (above), and nothing is written; the panel drops the row on that
    answer. The 409's body is `{error: 'conflict'}` and nothing else: a save's 409 carries the
    head's level and the page's full body (`src/store/write.ts:91-100`) after `visible()`, which
    needs `page:write` (`src/store/write.ts:75`), and this reader may lack it. So the reply carries
    no `head` and no `diff`, and the route does not reuse `saveRevision`'s. The panel's script asks
    for the same confirm before posting a lowering to level 1 that the editor does
    (`src/plugin/routes/edit-client.js:56`). The request binds the level to what the manager saw.
    For a published row, `head` is the shown `revision_id`; the request binds to that revision. A
    present non-integer `head` is a 400 after admission's guards. A draft row carries no revision id
    (D-2), so a request sent from a draft row has no `head`; the route targets the head in the
    snapshot its checks used. That splits the window at admission. A publish landing before
    admission makes the page a published one, and the request is the 409 above and not a 400,
    because the listing that sent it showed a draft. A save landing before admission is different:
    its draft is then the head the snapshot holds, the request targets it, and the batch may
    re-level a draft the manager did not review. That is the residual §6 accepts for a draft row,
    and the action publishes nothing: a later publish is a writer's own decision, made with the
    level in front of them. A change that lands after admission loses the guarded batch and is the
    409. What that means is defined for both readers. A reader without `page:write` is never shown a
    draft's body (`src/store/pages.ts:15-24`), so on a draft page their action is a decision about
    the page and not about content they reviewed; a writer who read an earlier draft may re-level a
    later draft saved before admission without reviewing that draft. Neither reader publishes
    anything; the level tests and a drop's re-check still apply.
  - **Audit.** One row through the audit helper (§12.5): action `classify`, `from_level`, `to_level`
    and `actor_name`, in the same batch. A2's tests: a `space:manage` + `page:classify` holder
    without `page:write` raises a level; a reader below then sees the new level at once; a level
    above the clearance is refused; a non-classifier's drop is refused; a published page with a
    newer draft is a 409 that writes nothing, including a published level-2 page whose draft head is
    level 4 for a clearance-2 classifier, after which the level-4 body is still unpublished, and
    that 409 carries no `head` and no `diff`; a draft row that still carries a published pointer, as
    the operator import leaves one, is the same 409 and writes nothing; a POST whose `head` is not
    the page's head is that conflict and writes nothing, a publish landing between the manager's
    read and the request included; a lost race writes nothing and answers `{error: 'conflict'}` and
    nothing else; an archive landing first answers the guard's 404 and writes nothing; a request
    with no `head` on a draft row that is published by now is that conflict and not a 400; with an
    otherwise eligible headless draft request, a save of draft B before the admission snapshot is
    taken makes the new head copy B at the requested level, leaves the published pointer null and
    writes one `classify` row, which is the residual §6 accepts, and the same save after the
    snapshot is that 409 with no effect from Change level; an archive that lands after admission
    loses the guarded batch and answers that 409, and nothing is
    written; a supplied `head` on a draft that differs from the snapshot's head is that conflict and
    writes nothing; a reader without the keys gets the 404 for `{level: 9}` as for any other body,
    and for a missing `head`; a drop whose re-check fails is a 403, and so is a drop whose refreshed
    clearance no longer reaches max(old, new); a refreshed reader who has lost `page:write` still
    cannot save; the audit row carries `from_level`, `to_level` and `actor_name`.
- **Archive** — `POST /_strata/edit/write/<path>` with `{action: 'archive'}`: the panel
  posts to the editor's own route, which checks the Origin (`src/plugin/routes/edit-write.ts:33`)
  and archives in one audited batch (`src/store/write.ts:359-394`). `space:manage` only,
  `source = web`, not already archived, max(head, published) ≤ clearance. A synced page is
  a 409 (K14), a path they cannot see the K2 404, no `space:manage` a 403. The response
  carries **no page id**: `archivePage` returns `{page_id: row.id}` (`src/store/write.ts:393`)
  and `edit-write.ts:82` forwards it whole, but nothing reads it — `src/plugin/routes/edit-client.js:72-87`
  reloads on success and reads only `error` and `diff`, and `Editor.astro:65` is the button
  — so A1 answers `{archived: true}` and the id stays inside the store (M8).

### 12.4 Page history

**Purpose.** One page's revisions, the reader's own, and the diff between two of them.

**Permission.** `space:manage`. Without it: 404 on the data route, denied page on the HTML.
The revision rule has two halves, by reader (D-8). A `page:write` holder keeps §2's
**Revision visible** rule on a live page (`src/store/revisions.ts:13-15`), the wiki's own
rule, a draft included. A reader without `page:write` reads the **published line** of a
published page they may **list**: every revision that has ever been that page's published
revision, each only if its own level ≤ their clearance. Nothing unpublished is shown to
them. A revision written between two publishes and never published sits off the line, even
where its number falls between two published ones. A draft or an archived page has no
History for them, and both data routes answer the K2 404: `getPage` serves a draft to a
`page:write` holder alone and never an archived page (`src/store/pages.ts:15-24`), and a diff
of those revisions would hand over the same bodies. The wiki's own history route is
unchanged. `listPanelRevisions(reader, path)` and `getPanelDiff(reader, before, after)`
implement both halves in `src/store/revisions.ts` (A4) over one shared `PANEL_VISIBLE`
predicate, which is §2's rule with one clause more for a reader without `page:write`: an archived
page is outside it for every reader; the revision's own level is ≤ the reader's clearance; and for a
reader without `page:write` the page passes §12.1's **Page listed** test, is published, and the
publication log names the revision. A `page:write` holder is not held to the listing: a writer reads
a draft revision at or below their clearance even where the page's published revision is above it,
as the wiki lets them (`src/store/revisions.ts:13-15`). Neither function calls `getRevision` or
`getDiff`, whose `? = 1` clause and `status <> 'archived'` test are the wiki's rule
(`src/store/revisions.ts:13-15,35-42`). Without the second half, the approved screen's
"7 revisions you can see · head 223" would draw one revision (M1): `listRevisions`
admits a non-published revision only to `page:write`, and a `space:manage` manager
without it would have no visible pair left for the diff. A revision the reader cannot
read is not in the list, so the head of a page with a newer draft is simply not among
the revisions returned.

**The publication log (D-8).** "Has ever been published" is written nowhere today: `revisions` has
no such column (`migrations/0001_init.sql:19-32`), and the audit log answers it only in part: a
`publish` row and the sync's rows name revisions that were published, but an `operator_import` row
does not say whether its entry was a draft (`src/store/import.ts:96-100`), and a save that changes a
level writes a `classify` row for a revision that stays a draft (`src/store/write.ts:247`). A2
therefore adds one append-only table and one trigger, in
`migrations/0010_revision_publications.sql`. A2 is the step that adds the first new
publish path, §12.3's Change level, and the log has to exist before a publish goes
through it: a revision published by that route before the log existed would be off the
line for good, because its audit row is a `classify` row, the same action a draft save
writes. A4 only reads the log:

```sql
CREATE TABLE revision_publications (
  revision_id INTEGER PRIMARY KEY REFERENCES revisions (id)
) WITHOUT ROWID;
CREATE TRIGGER pages_publication_log AFTER UPDATE OF published_revision_id ON pages
WHEN NEW.published_revision_id IS NOT NULL
BEGIN
  INSERT OR IGNORE INTO revision_publications (revision_id) VALUES (NEW.published_revision_id);
END;
```

The table gets the same two `RAISE(ABORT)` triggers the audit table has
(`migrations/0001_init.sql:78-84`), so it can be added to and never rewritten, and the K12 scan
learns its name (`scripts/guards.mjs:38`). The migration backfills in two steps. First, every
revision that an audit row of action `publish`, `sync_import` or `sync_level_change` names, skipping
a row whose `revision_id` is empty: that column is the log's key, an empty key would take a new row
number, and the row would then name a revision that was never published. The table is `WITHOUT
ROWID` so that it refuses an empty key altogether. Those three paths always publish the revision
they name, in the same batch and under the same guard (`src/store/write.ts:324-327`, `:339-341`;
`src/store/sync.ts:170-173`, `:182-193`, `:195-199`), so each such revision was published, whatever
the page's current revision is now. Second, each page's current published revision: `INSERT OR
IGNORE INTO revision_publications SELECT published_revision_id FROM pages WHERE
published_revision_id IS NOT NULL`. What those two steps cannot recover stays off the line: a
revision the operator import published, because its `operator_import` row does not say whether the
entry was a draft (`src/store/import.ts:96-100`), and a revision published before its path wrote an
audit row at all. Such a revision is hidden from a reader without `page:write` and still read by a
`page:write` holder. That is the one place where the line is shorter than the truth; it never runs
the other way, and it ends at the migration, because from the migration on the trigger names every
publish. Every publish moves `pages.published_revision_id`. That column has three writes today, all
`UPDATE` statements: the web (`src/store/write.ts:339`), the operator import
(`src/store/import.ts:110`) and the sync (`src/store/sync.ts:197`); the panel's Change level adds a
fourth of the same shape (§12.3), and no statement inserts a page with a published revision. So one
trigger covers every publish and no write path changes. A revision may be published more than once —
none is today: a sync writes a new revision for a revert (`src/store/sync.ts:164`) — so the insert
ignores a row that is already there. The failure is closed: a revision the log does not name is
hidden from a reader without `page:write`. Rows are never purged (D-6). Nor can a page be
hard-deleted while the log names one of its revisions: deleting a page cascades to them
(`migrations/0001_init.sql:21`) and the log's key refuses it. No path deletes a page today.

**Page route.** `GET /_strata/admin/history/<path>`

**Data route.** `GET /_strata/admin/data/history/<path>`

```json
{ "page": { "path": "/operations/collection-run", "title": "Running a collection round",
            "status": "published", "revision_id": 222, "published_revision_id": 222, "archived": false },
  "revisions": [ { "id": 222, "title": "Running a collection round", "level": 2,
                   "author_name": "Dewi Kartika", "created_at": "2026-12-08 11:33",
                   "description": "Fix stop order after route change", "published": true } ] }
```

Revision ids are real and gaps stay: `listPanelRevisions` drops hidden rows and never counts them
(`src/store/revisions.ts:24-32`, `docs/design.md:58`). `published` is `id ===
published_revision_id`. The page block carries no page id (§12.9 row 40), and it names nothing
outside the list under it. The block names no head revision id at all. `title` and `revision_id`
come from that list's first row, the newest revision the reader may read, for every reader alike, so
no id of a revision the reader may not read is ever given. For a reader without `page:write` the
first row is the published revision, so a newer draft's id is never given. For a `page:write` holder
it is not the page's head when the head sits above their clearance: the wiki gives that writer
History (`src/store/revisions.ts:13-15`), and the editor's target row would name that head, since
its `title` is the head revision's (`src/store/write.ts:55-56`). `path` and `status` come from the
page row: for a reader without `page:write` through §2's listing rule; for a `page:write` holder
through a read of those two columns alone that lives inside `listPanelRevisions` and is exported
nowhere, so no route can test through it whether a hidden or an archived path exists. A4 adds it
because the listing rule may leave the page out. `readTarget` stays unexported and is not read here
(`src/store/write.ts:58-62`). `published_revision_id` is given only when that revision is in the
reader's list. A reader whose list would be empty gets the 404, as a reader without `page:write`
already does. An archived page has no History here, as in the wiki (`src/store/revisions.ts:15`).

`author_name` is the revision's stored value (`src/store/revisions.ts:6`). Today that is the
literal `'Editor'` or `'Agent'` (`src/store/write.ts:233`), `'Operator'`
(`src/store/import.ts:89-91`) or `'Strata'` (`src/store/sync.ts:164-165`) — never a person
(M7, §12.9 row 36). A4 writes the signer's name there (`reader.name`, `src/store/types.ts:6`)
and the screen shows the stored value; revisions written before A4 keep their placeholder,
because the column is written once and never rewritten (D-4's rule, one row over).

**Limited reader.** The revisions list is theirs; no "N hidden" counter; the level pill on
each row is at or below their clearance, and the page's own title is the visible one.
Navigation marks Pages active at both widths (issue #24).

**States.** Empty: "No revisions you can see". Loading, error (503, §9), limited, denied.

**Actions.** Pick two revisions → `GET /_strata/admin/data/diff/<a>/<b>`, the panel's own
diff read: `getPanelDiff` (above) resolves the pair under the panel rule, and the route
answers `{page, before, after, lines}`, `lines` from `lineDiff` over the two bodies
(`src/plugin/diff.ts:17`). It never routes the reader to `/_strata/diff/<a>/<b>`, whose
`diffView` → `getDiff` → `getRevision` chain is the wiki rule and answers every pair with
the K2 404 for this persona, and every pair on an archived page for anyone (M1). The
panel's route gives the same 404 for a draft or an archived page to a reader without
`page:write`, and for a side the publication log does not name. The route
audits each side at the top level through `auditTopRead`, as the wiki's diff page does
(`src/plugin/reads.ts:51-53`), because a diff renders bodies (K12). Both sides are at or
below the reader's clearance or the answer is that same 404. Both ids must belong to one
page (`src/store/revisions.ts:42`) and differ (`src/plugin/diff.ts:96`): today's rules,
kept so the panel's diff is not a second, looser diff. `before` and `after` are not
`Revision` rows sent as stored: each names `id`, `title`, `level`, `author_name`,
`created_at` and `body_md`, and never `page_id` or `author_sub`
(`src/store/types.ts:32-41`; §12.9 row 40). Edit, only when the Pages row
says `editable`; no Open page on an archived row. No new HTML page.

### 12.5 Audit log

**Purpose.** The trail the reader may see, filterable, and exportable as the window shown.

**Permission.** `space:manage`. The store's read already returns `[]` without it
(`src/store/audit.ts:86`) and filters by clearance in SQL (`src/store/audit.ts:88-117`);
the panel does not re-filter in JS. Without the key: 404 on the data route, denied page.

**Page route.** `GET /_strata/admin/audit`

**Data route.** `GET /_strata/admin/data/audit?action=&actor=&path=&from=&to=&before=&limit=&format=`

```json
{ "rows": [ { "at": "2026-12-09 05:47", "actor_sub": "sub_88e2b1", "actor_name": "Yusuf Rahman",
              "action": "save", "revision_id": 224,
              "from_level": 2, "to_level": 2, "detail": { "path": "/partner/weekly-report" } },
            { "at": "2026-12-09 05:12", "actor_sub": "operator", "actor_name": null,
              "action": "operator_import", "revision_id": 223,
              "from_level": 2, "to_level": 2, "detail": { "path": "/partner/weekly-report" } } ],
  "total": 30, "next": null,
  "by_action": [ { "action": "save", "count": 14, "share": 46.7 } ],
  "window": { "from": "2026-11-09", "to": "2026-12-09" } }
```

No row carries an audit id or a page id (§12.9 row 40); `revision_id` stays, because
revision numbers are real and gapped by the owner's rule. The filters: `action` matches
exactly, `actor` matches `actor_sub` exactly, `from` and `to` bound `at`, and `path`
matches `detail_json`'s `$.path` alone — never `originPath`, `path_prefix` or the raw
JSON — because a filter runs in SQL before the strip (§12.8) and a wider match would
return rows exactly when a hidden prefix exists. `before` and `next` are the sealed
cursor over `(at, id)`. `at` has whole-second precision
(`migrations/0001_init.sql:65`), so rows written in one second share it and the row id
orders them. Sealed means encrypted, not merely signed. The token is base64url of a
12-byte random IV followed by the AES-256-GCM encryption of `"<at>|<id>"`, with the id
written at a fixed width of eight bytes, because GCM keeps the plaintext's length and a
variable-width id would show how many digits the counter has. The key is a `locals`
capability: `locals.cursorKey(label)`, which A2 adds with the Pages cursor (§12.3), a `CryptoKey`
the middleware derives once per purpose label from the session secret with HKDF: here
`strata/audit-cursor`, for Pages `strata/pages-cursor`, so the two cursors cannot read each other's
tokens. It is not the key `src/auth/cookies.ts:40-47` derives for sessions and transactions, and it
is passed the way `refreshNow` is (`src/middleware.ts:18`). A signature alone would not do. The row
id is a counter, and a
signed `(at, id)` pair still shows it, which would let a limited reader count the rows
above them (M8).

The filter and the count are the same `WHERE` clause, so a filter cannot widen the
clearance set and `total` is the number of rows the reader may see. `actor_name` is the
row's own column, `audit.actor_name` (`migrations/0009_audit_actor_name.sql`, A2), written
from `reader.name` when the row is created (`src/store/types.ts:6`) and never looked up from
a live session: a name read from `sessions.name` (`migrations/0007_session_name.sql:1-4`)
would be rewritten whenever a person is renamed in the IdP and would be gone 30 idle days
later (D-4). Rows written before the migration have `NULL` there, and so do rows whose actor
has no name — the operator token (`src/store/import.ts:19-24`) and a sync (`system`) — and
the screen shows `actor_sub` for those. The column is not one line: A2 adds the helper
and routes `relevelPage`'s own row through it; A5 routes **every other** audit write
through it, and `git grep -n 'INSERT INTO audit'` finds ten statements at
`65024ec` — the helper at `src/store/audit.ts:20` and nine direct writes at
`src/store/write.ts:241,324,375`, `src/store/import.ts:96` and
`src/store/sync.ts:170,183,219,336,391`. The helper fills `actor_name` from `reader.name` in
both shapes it serves: a plain `VALUES` row and a row written under a batch's own guard
(`SELECT … FROM pages p WHERE …`, as every write path needs). A5 also adds one rule to
`scripts/guards.mjs`, beside the K12 scan at `:37-45` — the file has five rules today, at
`:26,37,47,71,82` — and CI already runs the script (`pnpm guards`,
`.github/workflows/ci.yml:29-53`): the phrase `INSERT INTO audit`, case-insensitive and allowing an
optional quote before the table name, must occur in `src/store/audit.ts` and nowhere else under
`src/`. The rule matches each file's whole text with runs of whitespace folded to one, because the
K12 scan beside it is line-based (`:40-43`) and a phrase split across two lines would pass it. A
vitest
file cannot do this: the test pool runs inside workerd and reads no source file, and a
literal scan would match the test itself. The column makes the trail immutable, which is what K12 is for.

**Reading the log is audited (owner's rule, K12).** After the response, one `admin_audit_read` row
is attempted through `ctx.waitUntil`, best-effort — one per request, not one per row read. It is a
page-less row, so it writes:

- `to_level = reader.clearance`, never the level of anything it read;
- `detail = { kind: reader.kind, filters: ["action", "path"], count: 30 }` — the **names** of
  the filters used and the row count, never the typed values.

If the write succeeds, the row is recorded at the reader's own clearance, so it is in the log of
every manager at or above that clearance and of no one below it; a cross-site `GET` that starts one
pads a log its own reader can already read in full (K8). The row records a log request authenticated
with that session; it is not proof of client type, receipt, or deliberate access. The session cookie
is `SameSite=Lax` (`src/auth/cookies.ts:91`), which a top-level navigation from another site
carries, and the panel's Origin rule for writes (`isSameOrigin`, `src/auth/http.ts:3-11`) reads a
header that such a navigation does not send. An investigator reads the row as access by the session,
never as intent.

Both halves are needed (B2). Without the level, every manager sees a top manager's read row
(the existing filter tests `from_level`/`to_level` only on rows that name a page,
`src/store/audit.ts:108-111`), so a clearance-2 reader learns from "42 rows" that 12 exist
above them. With a typed path in the detail, they read `/finance/unit-costs` verbatim, or —
if the path is stored where the page probe looks — watch their own row vanish exactly when
the path is a hidden page, which is an existence test. A5 therefore also extends the
page-less branch of `listAudit` to `(from_level IS NULL OR from_level <= ?) AND (to_level IS
NULL OR to_level <= ?)`: today that test sits inside the `page_id IS NOT NULL` branch only,
so `to_level` alone would hide nothing.

The code has no audit read today: `auditRead` covers top-level content reads only
(`src/store/audit.ts:40-55`), and `listAudit` writes nothing. The HTML shell does not read rows. The
Audit log's data route, including CSV, schedules one best-effort `admin_audit_read` attempt per
request, not per row, through the Worker's `ctx.waitUntil`; the response does not wait for it. This
applies the owner's own K12 rule for reads of the top level (`src/plugin/http.ts:24-34`), and its
consequence is stated rather than implied: the record is best-effort. A response whose row failed to
write cannot be told apart afterwards from a request that was never made, and nothing here claims
that it can. An export that must be on record before it leaves needs a different rule, and that is
the owner's to change. What an operator can detect is defined, and it is nothing in the product: on
rejection, emit one Worker log entry with the action name and a fixed error category; do not include
exception text or filter values. K12's row in the table of rules and its row in the rule map
(§12.10) say "attempted", not "written", for that reason.

**Limited reader.** The read applies the reader's clearance, the time window and the requested
filters. A page-linked row keeps the audit's max(head, published) test and the row-level checks. For
a page-less row the row's own `from_level`/`to_level` checks apply, and only its `path` is tested
against the page at that exact address, never `originPath`; a `sync_error` carries no `path`, so the
probe cannot suppress it, while a `sync_conflict` can still be withheld by the audit rule for the
page at its `path` (`src/store/audit.ts:72-83,108-116`, extended in A5, the probe narrowed as §12.8
states). See §12.8 for redaction and the separate sync-write residual. The summary counts are of
those rows and their shares sum to 100.0.

**States.** Empty: no row in the window. Loading, error — the trail stays empty rather than
partial (503, §9), limited, denied.

**Actions.** Filter, page, and **Export CSV** — the same filtered query and the same row builder as
the screen, with `format=csv`, so the export cannot contain a row or a field the screen would not
show; the route attempts to audit that read as above. The window is 30 days on `at`, which is UTC
text written by `datetime('now')` (`migrations/0001_init.sql:65`): `from` and `to` are UTC dates and
the screen says so. An export returns at most **10 000 rows** in one response, so one request cannot
stream an unbounded file (m10), and a window that holds more is fetched in chunks and never refused.
The first chunk is the plain request, `format=csv` with the window: it answers 200 with the first 10
000 rows. When rows remain, that response, and each later one, carries the cursor for the next chunk
in the `Strata-Next-Cursor` response header: the same sealed token the JSON route returns as `next`
over `(at, id)`, passed back as `before=`. The last chunk carries no such header. A CSV body has no
place for a cursor, which is why it travels in a header. The panel's script reads the header and
follows it, so its export runs to the last chunk; a plain link downloads the first 10 000 rows
alone. An export is not a snapshot: each chunk is filtered as it is requested, under the clearance
and the page levels of that moment. A row that becomes hidden between chunks is absent from the
later ones; a row that becomes visible appears from the next chunk on, and not at all once the
cursor has passed its place in the `(at, id)` order, so it is absent from the finished file. The
export is one forward pass, complete for the visibility of each chunk as it ran and for no single
moment. This route answers no 413. `from` and `to` are not used to split a window: they are dates,
and one day can hold more than 10 000 rows. Each chunk is its own request and attempts its own read
row. Retention is decided (D-6, the owner): **rows are kept for the life of the install and nothing
is purged**. The screen shows one window and does not invent a longer one. A purge would be a
migration that drops a control, since the append-only trigger (`migrations/0001_init.sql:82-84`) and
the K12 guard (`scripts/guards.mjs:38`) forbid it today, and it would need a new decision and a
security sign-off.

### 12.6 People

**Purpose.** The people the install holds sessions for, read-only: who is signed in, at what
clearance, with which permissions, until when. People only — no agent row (D-3).

**Permission.** `space:manage`. Without it: 404 on the data route, denied page.

**Page route.** `GET /_strata/admin/people`

**Data route.** `GET /_strata/admin/data/people`

```json
{ "sessions": [ { "sub": "sub_88e2b1", "name": "Yusuf Rahman", "clearance": 2, "above": false,
                  "perms": ["space:manage"], "expires_at": 1798761600 },
                { "sub": "sub_2c41d0", "name": "Ayu Lestari", "clearance": null, "above": true,
                  "perms": ["page:write", "page:classify"], "expires_at": 1798710400 } ],
  "total": 7,
  "by_level": [ { "level": 1, "label": "Public", "count": 1, "share": 14.3 },
                { "level": null, "label": "Above your clearance", "count": 2, "share": 28.6 } ] }
```

A row above the reader's clearance carries `clearance: null` and `above: true`, and the
screen draws "Above your clearance" — never a level, numeral or label (owner's rule). Its
`perms` and `expires_at` stay: neither names a level. `by_level` carries the same "above"
bucket so the shares add up to 100.0 (m7). Rows are **sessions, not accounts**: one person
signed in on two browsers is two rows, and the header says the total is sessions.

The query names its columns and never selects `id_hash`, `refresh_enc` or `id_token_enc`:
the tokens must not be read, not merely not rendered (`src/auth/sessions.ts:62` selects
them for the session lookup; this query must not). Expired rows are excluded.

**A session is not a page.** §2 governs pages, and a page above the clearance must not
exist for the reader. A person does: the row appears, its clearance reads "Above your
clearance" and no level, numeral or label is drawn, and the reader's own counts include it
(the owner's decision, and the approved screen). That asymmetry is deliberate and is the
one place this section reads §2 as not applying.

**Limited reader.** Rows at or below their clearance are drawn in full; a row above it
still appears, in the shape above. There is no `kind` column (`migrations/0001_init.sql:49-59`)
and only a browser sign-in creates a session — `createSession`'s one caller is the sign-in
callback (`src/auth/routes/callback.ts:74`, `src/auth/sessions.ts:74`), and a bearer is
verified only under `/_strata/api/` (`src/auth/index.ts:145`) — so the mockup's "6 users, 1
agent" split and its agent row are gone (decision D-3). Adding agents would need a `kind`
column, a second sign-in path and a new authorisation surface for K7 — a product phase, not
a panel one.

**States.** Empty: "No sessions". Loading, error (503, §9), limited, denied.

**Actions.** None. The mirror is read-only: a session ends by expiry (`30 days idle`,
`90 days` from sign-in — `src/auth/sessions.ts:41-45`) or when a refresh fails
(`src/auth/index.ts:101-107`); revocation is the IdP's, and the panel adds no
`DELETE /sessions` route.

### 12.7 Settings

**Purpose.** What this install is configured to do, read-only: the ladder, the sign-in
mapping, the limits, and whether the operator token exists.

**Permission.** `space:manage`. Without it: 404 on the data route, denied page.

**Page route.** `GET /_strata/admin/settings`

**Data route.** `GET /_strata/admin/data/settings`

```json
{ "levels": [ { "level": 1, "label": "Public" }, { "level": 2, "label": "Internal" } ],
  "limits": [ { "key": "revision_body", "value": "1 MB" }, { "key": "import_batch", "value": "50 revisions" },
              { "key": "sync_batch", "value": "50 units" }, { "key": "search_hits", "value": "20" },
              { "key": "agent_cap", "value": "3" } ],
  "operator": { "configured": false },
  "idp": { "issuer": "https://idp.example", "claim": "urn:zitadel:iam:org:project:roles",
           "levels": { "strata:clearance:internal": 2 },
           "perms": { "strata:space:manage": ["space:manage"] } },
  "agents": { "audience": "project-id", "cap": 3 } }
```

`levels` is `LEVELS` sliced to the reader's clearance, so the payload itself carries no
label above them (`src/levels.ts:7`). `idp` is the mapping the code actually ships: the
`zitadel()` preset's claim, level keys and permission keys (`src/auth/claims.ts:71-91`,
`src/auth/config.ts:39,51`), not §5's illustrative `groups` config — and `levels` and
`perms` are both filtered **on the server** to the roles that grant a level at or below the
reader's (m8): filtering in the template would still ship the keys. A role that maps only
permissions grants no level at all (`src/auth/claims.ts:79-83`), so it stays in `perms` — it
names no level, and the reader's own permissions are not a secret from them.
`clientSecret` and `sessionSecret` never leave `src/auth/` (`src/auth/config.ts:17-27`).

**Where the route gets this (M6).** A panel route cannot import `env`: the K1 lint allows
it only under `src/auth/routes/**` and `src/middleware.ts` (`eslint.config.mjs:64-70`,
`:19-21`). A7 therefore adds a capability on `locals` — `locals.adminConfig()`, set by the
middleware the way `refreshNow` is (`src/middleware.ts:18`) — that returns this secret-free
view: issuer, claim, the two filtered maps, the operator boolean, the limits, the agent
audience and cap. It names no secret and takes the `Reader` as its argument, so the
filtering happens where the mapping is read.

`operator.configured` is a boolean, never the token: the store's only accessor returns the
secret (`src/store/import.ts:16`), so a boolean is `MISSING`. The limits are the constants
the code enforces: `MAX_BODY` (`src/store/write.ts:10`), `MAX_IMPORT` (`src/store/import.ts:9`),
`MAX_SYNC_BATCH` (`src/store/sync.ts:25`), the search `LIMIT` (`src/store/search.ts:5`), and
the agent cap — which is a function, `agentClearance` (`src/auth/claims.ts:63-68`), not a
constant. The backup block is the §9 posture as text (`docs/design.md:165`), not a probe: no
code measures a backup (`MISSING`).

**Limited reader.** The ladder stops at their clearance, and so do the mapping's keys. The
agent cap is the top level minus one (`src/auth/claims.ts:67`), so it is a numeral above a
limited reader's clearance: `cap` and the `agent_cap` limit are sent **only** to a
top-clearance reader, and everyone else reads the fixed sentence "Agents read one level
below the top" with no number in it (M5). The same rule removes the mockup's "Above your
clearance" agent chip: with D-3 there is no agent row to put it on.

**States.** Empty: `authConfig` returns null (sign-in not configured —
`src/auth/config.ts:37`) — "Sign-in is not configured", and no mapping block. Loading,
error (503, §9), limited, denied.

**Actions.** None. Read-only by design: editing the ladder or the mapping is an install
change, and §5 puts it in the IdP, not in the wiki.

### 12.8 Sync sources

**Purpose.** Which sources feed the wiki, what state each is in, and how many pages each
owns — the reader's own pages.

**Permission.** `space:manage`. Without it: 404 on the data route, denied page. Writes stay
on the operator routes and are not reachable from the panel in v1 (decision D-5).

**Page route.** `GET /_strata/admin/sources`

**Data route.** `GET /_strata/admin/data/sources`

```json
{ "sources": [ { "source_id": 1, "name": "noovoleum/ucollect-docs", "branch": "main", "pull": true,
                 "glob": "**/*.md", "path_prefix": "", "revoked": false, "allow_empty": false,
                 "last_applied_sha": "e7f2a90c41d9", "resuming": true, "page_count": 2 },
               { "source_id": 2, "name": "noovoleum/ucollect-docs-push", "branch": null, "pull": false,
                 "revoked": false, "allow_empty": false,
                 "last_applied_sha": "3b91c0d7e2af", "resuming": false, "page_count": 0 } ],
  "errors": [ { "source_id": 1, "action": "sync_error", "origin_path": "engineering/dumps/legacy.md",
                "reason": "invalid level", "at": "2026-12-09 04:10" },
                { "source_id": 1, "action": "sync_error", "origin_path": null, "reason": "blob over 1 MB",
                  "at": "2026-12-09 04:11" } ] }
```

The example is a reader below the top level: source 1 lists pages they may list, and the first
`origin_path` is the origin path of one of them, which is why it is kept while the second is `null`.
`pull` distinguishes the cron sources (`branch` set) from the push sources (`branch IS NULL`,
`migrations/0008_push_sync.sql:15-30`). `page_count` is counted inside the reader's visible set, so
a limited manager's counts do not describe pages they cannot see and do not sum to a hidden total.
`errors` uses the same sanitized `listAudit` store read as §12.5, filtered to `sync_error` and
`sync_conflict`; it does not call the Audit log data route or append a read row. Apply the reader's
clearance, time window and filters. Page-linked rows require max(head, published) and their own
level checks; page-less rows require their own level checks and test `path` against the page at that
exact address, never `originPath`. The probe cannot suppress a `sync_error` (no `path`); it can
suppress a `sync_conflict` whose `path` names a page above clearance (`src/store/audit.ts:108-116`).

**Which source a row belongs to (M10).** `auditSyncRows` writes `detail.repo`
(`src/store/sync.ts:256`) and `repo` is not unique — several pull sources may share one repo
(`migrations/0004_sync_owner.sql`), and a push source's `repo` is a free label — so no error row can
be grouped per source today. **A5** adds `source_id` to that detail (`src/store/sync.ts:249-258`),
because A5 lands before A8 and its own redaction (§12.8) needs the key; `errors` is grouped by it
from A8 on. A row written before A5 has no `source_id` and is not shown here; it is still in the
audit log (§12.5), which is where the reader would look for a trail anyway. `state` on the Overview
rail (§12.2) uses the same key over the same filtered rows, so the two screens cannot disagree.

`resuming` is a pull-only state, and it is all the row says about the cursor. `cursor` is
written by `saveCursor` and cleared by `completeSource` (`src/store/sync.ts:229-236`), and
only a capped pull run ever saves one, so a push source's `cursor` is always `NULL` and it
never shows `resuming` (0008's columns are there, the value is not). The column itself never
leaves the server: its value is `<headSha>:<originPath of the last file processed>`
(`src/sync/reconcile.ts:380`), so a clearance-2 manager would read
`e7f2…:finance/board/q3.md` out of a source mid-run — a file path above their clearance. The
route reads the column as a boolean, `resuming: cursor IS NOT NULL` (N2).

**Limited reader.** Own counts and own error rows. A source with no page at or below the reader's
clearance still lists, with `page_count: 0`, and shows every other field of the example's second row
— name, id, the booleans and the counts — but not its `glob` and `path_prefix`: a prefix such as
`finance/board/` — or a glob that names a folder — is a path above the reader in effect and
`page_count: 0` says they may list none of its pages. That is **D-7** on this screen (§12.12): the
reader sees a source's path prefix only if they may list at least one of its pages. The Audit log
has to keep the same secret, and today it does not: `sync_source_create` and `sync_source_rotate`
rows carry `path_prefix` in `detail_json` with no page and no level (`src/store/sync.ts:332-339`),
so the page-less branch of `listAudit` shows them to every manager (`src/store/audit.ts:112-116`).
A5 closes it twice. The read has **one row builder**, inside `listAudit`, which serves every output
— the Audit screen's JSON, its CSV export, and the Overview's activity card, which takes its rows
only from `listAudit` — and it strips `path_prefix`, `glob` and `originPath` from every row's
`detail` unless the reader may list at least one page of the source the row names, found only
through an id, `detail.source_id` (the key A5 adds to all five sync workload actions, `sync_error`,
`sync_conflict`, `sync_import`, `sync_level_change` and `sync_archive`) or `detail.id`, which a
source lifecycle event (create, rotate, revoke) carries when it has one, and only when it names a
live source. A row is never matched by its `repo` label: a label can be shared, and a revoked
source's label can be reused, so a create row written before A5, which carries the label and the
prefix but no id, loses the keys, and so does a row of a revoked or deleted source. And from A5 on,
the create and rotate rows stop storing `path_prefix`: they store `repo` and, for a rotate, `id`. A
`sync_error` row is held to the stricter of two tests, because a refused file need not be a page at
all: a file with a non-canonical or duplicate path, or one over 1 MB, is refused before any page row
is written for it, which neither creates a page nor proves that none already exists at that address
(`src/sync/reconcile.ts:203-224,329-330,346-349`), so the page probe has no page of its own to
authorize the name against. An otherwise eligible error row is shown with its source, its `reason`
and its time. D-7 accepts a source's configuration on the strength of one visible page; it does not
accept every file name the source ever refused. So `origin_path` has one rule on every row the
builder serves. First require a live source matched by ID and at least one page of that source the
reader may list. Otherwise strip the source configuration keys and render `origin_path: null`, at
the top level too, because a refused file's name can carry the prefix D-7 hides
(`engineering/dumps/legacy.md` names its folder). With that source test satisfied, at top clearance
the recorded filename is kept (`TOP_LEVEL`, `src/plugin/config.ts:27`; a clearance is capped there,
`src/auth/claims.ts:47`), because no page is then hidden from them and no file name can tell them
anything; below it the name is kept only if it is the origin path of a listable page of that same
source, and is `null` otherwise. A visible conflict's `path` is independent of its filename: its
page is checked by the audit rule, and this key by the filename rule. Of the two existing assertions
that read a refused file's name through `listAudit`, one passes unchanged:
`test/sync/reconcile.test.ts:336` reads as `operator()`, whose clearance is the top level
(`test/store/fixtures.ts:9`), and its source lists a page, `/handbook`, so it keeps the name. The
other changes. In `test/http/push.test.ts:140` the source `conflict-owner` owns no page, its only
file having collided with the web page `/docs/owned-by-web`, so the source test takes `origin_path`
off that row for every reader, and the assertion comes to expect `path` alone. A reader below the
top level gets `null` on the first row too, and A5 tests both. The rule also needs a source to test
against. `sync_import`, `sync_level_change` and `sync_archive` are written directly, with a `repo`
label and an `originPath` and no source id (`src/store/sync.ts:177`, `:190`, `:221`), so without
A5's key they could never be matched to a source and would lose their file name for every reader.
Those three writes store no `path` either: they hold a `repo` label and an `originPath` only, and
the panel sends no page id and its `path=` filter reads `detail_json`'s `$.path` alone (§12.5), so
it could neither show nor find their page. **A5** adds `source_id` to `auditSyncRows`, and
`source_id` and the page's `path` to those three writes (`input.path` in `upsertRepoPage`,
`page.path` in `archiveRepoPages`). It does so in its own pull request, before the redaction's
tests, because A5 lands before A8 (§12.11) and a redaction that finds no source id blanks every sync
row in between. A row that passes the audit predicate and both redaction tests, about a page the
reader may list, an archived one included, then keeps its file name and names its page by `path`, as
every row does and never by its id. Its row records two names, the page's own address at the
collision and the rejected file's, when a file collides with a page owned by the web or by another
source (`src/sync/reconcile.ts:321,363`). The page the reader may list at that address does not make
the other file's name visible. The Sync screen's error list (A8) takes its rows through the same
builder, so it inherits this.

**The page probe of a page-less row (A5).** `listAudit` hides a page-less row when any page above
the reader's clearance has the row's `path` or its `originPath` (`src/store/audit.ts:112-116`), with
"above" meaning the higher of the page's head and published levels (`:94-98`). That would make a
row's presence depend on a page it is not about, so A5 changes it and keeps one rule for the whole
log. The clearance, time window, requested filters and row-level checks in §12.5 still apply;
page-linked rows still require max(head, published) within clearance. For page-less rows, the probe
works as follows. First, a `path` is tested against the page at that address and nothing else; as
the code stands, a conflict about a page the reader may list vanishes when any page above their
clearance, of any source, has the same file name. Second, an `originPath` is not tested at all.
Testing it against the row's own source alone would only move the oracle: a manager who can submit a
file chooses its name, and a refusal that vanished when a hidden page of that source had the name
would tell them the page exists. Third, a row that passes selection is then redacted by the store as
above. Without a live ID-matched source with a listable page, configuration keys are removed and
`origin_path` is null, even at top clearance. With that source test satisfied, keep the recorded
filename at top; below top keep it only if it is the origin path of a listable page of that same
source. An otherwise eligible `sync_error` cannot be suppressed by this page probe, because its
writer carries no `path`; a `sync_conflict` carries one, and it can still be withheld by the audit
rule for the page at that address. What either tells is the source-level signal D-7 already accepts,
that the source recorded a refusal at that time and why. The redaction is part of the read, not of a
route: `listAudit` itself returns rows whose `detail` has lost those keys for this reader, so no
output can forget. The test that pins the old behaviour, a refusal that names a hidden page being
absent from a limited manager's log (`test/sync/reconcile.test.ts:258-287`), changes with it. For
that test the clearance-2 reader sees two `sync_error` rows with reason `invalid level` and null
filenames, and no conflicts. The top reader lists `/audit-repo` and keeps both error filenames.
Assert conflict `path` and filename separately; the old assertion used `path ?? originPath` and did
not verify the latter. Whether a conflict row is shown at all follows the log's own rule for every
row that names a page, both levels at or below the reader's clearance, which is stricter than the
Pages listing, that lists a published page on its published level alone (§12.1): a conflict about a
page whose head is above the reader is not in their log, like every other row about that page.

**One difference remains, and is stated rather than hidden.** Reconciliation refuses a file that
collides with a page another source owns before it reads the file's level
(`src/sync/reconcile.ts:320-321`, then `:347`), so an invalid file at a free address leaves a
refusal, and the same file at an address a hidden page occupies leaves a conflict, which the probe
withholds. A `space:manage` holder who can also write to a source's repository can therefore tell
that an address is occupied by a page above their clearance. The signal concerns occupancy, not page
content or its exact level, and it is the same order of leak §6 already accepts for a writer who
creates a page. A run can report more than one collision within its work budget. Equalizing this
case in pull requires fetching and validating bodies that the early collision path currently skips;
that takes from the shared fetch budget. The design records this as a provisional residual under §6,
subject to the owner's decision (`src/sync/reconcile.ts:313-365`, `src/store/sync.ts:25`). A5's
test: a create row that carries `path_prefix` reaches a reader who may list none of that source's
pages without `path_prefix`, `glob` or any `origin_path`, for otherwise eligible rows, assert that
without a live source matched by ID and at least one listable page, configuration keys and the
filename are withheld at every clearance; with the source test satisfied, a `sync_error` keeps its
`reason` and keeps its filename at top clearance, and below top its filename is null unless it is
the origin path of a listable page of the same source; assert error presence with an unrelated
hidden page sharing the filename; assert a visible `sync_conflict`'s `path` and filename
independently: the address follows the audit predicate, and the filename follows the same source and
clearance tests as the error; a conflict about a page the reader may list is still shown when a
hidden page elsewhere has the rejected file's name, and a conflict about a page whose head is above
the reader is not in their log; and a pre-A5 create row, or a row of a revoked source, loses the
keys.

**States.** Empty: "No sync sources". Loading, error (503, §9), limited, denied.

**Actions.** None in v1. Create, rotate and revoke exist only under the operator token
(`src/plugin/routes/sync-sources.ts:20,60,65`) and each is audited
(`src/store/sync.ts:295-400`); the screen prints the route and the token's one-return rule
as documentation, with no button (D-5).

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
| 6 | Overview | per-source health (`healthy` / `resuming` / `attention`) | `MISSING` — the rule it borrows matches rows to sources by `detail.repo`, which is not unique (M10) |
| 7 | Pages | the managed listing (path, title, order, status, source, level, shown revision ids, description, sync source) | `MISSING` — `listPages` hides archived pages and returns only id, path, title, order and status (`src/store/pages.ts:28-30`); the rest are missing, and its level test is the shown revision's, not max(head, published) |
| 8 | Pages | `updated_at` of the version the reader sees | `MISSING` — `pages.updated_at` exists (`migrations/0001_init.sql:14`) but is the wrong date; the shown revision's `created_at` is not selected (`src/store/pages.ts:34`) |
| 9 | Pages | whether the row may be edited, reclassified, archived | `MISSING` — the predicate exists (`src/store/write.ts:74-78`) but is only reachable behind `page:write` (`:85-89`), and it covers Edit only: archive (`:361-368`) and classify (`:202`) are different tests (M2) |
| 10 | Pages | description | `MISSING` for the listing — the column is on the revision (`migrations/0003_revision_description.sql:3`) and only the editor reads it (`src/store/write.ts:56`) |
| 11 | Pages | filters, sort, paging | `MISSING` |
| 12 | Pages | inspector detail | `MISSING` |
| 13 | Pages | the wiki URL of a row | `src/store/sidebar.ts:16`, served by `src/plugin/routes/Page.astro:13-16` |
| 14 | Page history | the page row (status, shown revision) | `src/store/pages.ts:32` |
| 15 | Page history | the revisions the reader may see | `src/store/revisions.ts:25-32` |
| 16 | Page history | the newest revision the reader may read, its id and title | `MISSING` for the panel — `listRevisions` can return the newest revision the wiki permits (`src/store/revisions.ts:25-31`); it has no panel publication-line predicate or gated page block. `editorTarget` is a head-only editor lookup (`src/store/write.ts:63-89`) and is not a substitute. |
| 17 | Page history | the diff of two revisions | `MISSING` for the panel — `getDiff` (`src/store/revisions.ts:35-42`) and `/_strata/diff/<a>/<b>` (`src/plugin/routes/diff.astro:14`) apply the wiki's rule, which denies a non-writer every pair (M1); A4's `getPanelDiff` is the panel's |
| 18 | Audit log | rows, newest first | `src/store/audit.ts:85-121` |
| 19 | Audit log | the total for the window | `MISSING` |
| 20 | Audit log | filters and cursor paging | `MISSING` — the function takes only a limit (`src/store/audit.ts:85`) |
| 21 | Audit log | the actor's name | `MISSING` — the row holds `actor_sub` (`src/store/audit.ts:20-23`) and no name column; the name lives in `sessions`, which a panel must not read for it (D-4) |
| 22 | Audit log | the read itself, audited | `MISSING` — `auditRead` covers top-level content reads only (`src/store/audit.ts:40-55`) |
| 23 | People | session rows (sub, name, clearance, perms, expiry) | `MISSING` — `readSession` looks up one hash (`src/auth/sessions.ts:95`); no listing selects a column subset |
| 24 | People | user versus agent | not carried (D-3): People lists people only; `sessions` has no `kind` column (`migrations/0001_init.sql:49-59`) and a session row exists only where the sign-in callback made one (`src/auth/routes/callback.ts:74`) |
| 25 | Settings | the ladder labels and the top | `src/levels.ts:7`, built by `src/plugin/config.ts:27` |
| 26 | Settings | whether the operator token is set | `MISSING` — the only accessor returns the secret (`src/store/import.ts:16`) |
| 27 | Settings | issuer, claim, level and permission mapping | `src/auth/config.ts:33-54` (`mapping` from `src/auth/claims.ts:71-91`) — partial: server-side only, no route |
| 28 | Settings | the enforced limits | `src/store/write.ts:10`, `src/store/import.ts:9`, `src/store/sync.ts:25`, `src/store/search.ts:5`, `src/auth/claims.ts:63-68` (a function, not a constant) — partial: constants, no route |
| 29 | Settings | backup posture | `MISSING` — §9 states it (`docs/design.md:165`); no code reads a backup |
| 30 | Sync sources | push sources with glob, prefix, `allow_empty`, `revoked` | `src/plugin/routes/sync-sources.ts:60` via `src/store/sync.ts:361` — partial: operator bearer only, no page count, no `last_applied_sha` |
| 31 | Sync sources | cron (pull) sources | `src/store/sync.ts:85-91` — partial: cron-only, no route |
| 32 | Sync sources | pages per source, counted in the reader's set | `MISSING` |
| 33 | Sync sources | `last_applied_sha` and `resuming` of a push source | `MISSING` — the columns exist (`migrations/0008_push_sync.sql:21-22`) and the list omits them (`src/store/sync.ts:363`). `last_applied_sha` is real for a push run (`completeSource`, `src/store/sync.ts:233-236`); `cursor` never is, so a push row's cursor is always `NULL` and it never resumes — and no payload carries the cursor's value, only `resuming` (M10, N2) |
| 34 | Sync sources | `sync_error` / `sync_conflict` rows per source | `MISSING` — stored (`src/store/sync.ts:249-258`) but `listAudit` has no action filter |
| 35 | Sync sources | create, rotate, revoke | `src/plugin/routes/sync-sources.ts:20,65` — operator bearer only |
| 36 | Page history | the revision's author name | `MISSING` — the column exists (`migrations/0001_init.sql:27`) and holds a role label, never a person: `'Editor'`/`'Agent'` (`src/store/write.ts:233`), `'Operator'` (`src/store/import.ts:89-91`), `'Strata'` (`src/store/sync.ts:164-165`) |
| 37 | Pages | the level and title of an archived row | `MISSING` — `archivePage` tests the head only (`src/store/write.ts:365`), and `pages.title` caches the **published** title (`src/store/pages.ts:29`) |
| 38 | all | the panel's navigation and its counts | `MISSING` — v1 draws the wiki's sidebar plus a six-item strip with no counts (§12.1); a per-screen count would run every screen's query on every page |
| 39 | Sync sources | which source an error row belongs to | `MISSING` — `auditSyncRows` writes `detail.repo` (`src/store/sync.ts:256`), and `repo` is not unique |
| 40 | all | the page id and the audit row id | not sent (M8): every payload is keyed by path, `before` is the last row's `path` on Pages and a sealed `(at, id)` on Audit; only revision ids are shown, gaps allowed by the owner's rule |

**40 rows: 25 `MISSING`, one not carried (D-3), one deliberately not sent (M8).** The missing
ones in build order, first screen first:

1. **7** the managed listing — blocks every screen; nothing else can be drawn without it.
   **37** lands with it, because the listing's title and level rule is the same predicate.
2. **8, 9, 10, 11, 12** — Pages' date, action booleans, description, filters and
   inspector; each is a field on the listing, so they land with it or the screen lies.
3. **2, 3, 6** — Overview's three aggregates, computed over the listing.
4. **16, 17** — the newest readable revision's id and title, and the panel's own diff on History;
   **36**, the revision's
   author name.
5. **19, 20, 21, 22** — the audit total, filters, actor name and the audited read.
6. **23** — People's listing (no `kind`: D-3).
7. **26, 29** — Settings' operator boolean and backup block.
8. **32, 33, 34, 39** — Sync's page counts, push bookkeeping, error rows and the row's source.

Where this document and the code disagree, in one sentence each:

- §4's `pages` table has no `description` column; the editor stores it on the revision, as
  the migration says (`docs/design.md:94-95` vs `migrations/0003_revision_description.sql:1-3`).
- §6 says the operator import route "also accepts `space:manage`"; the route accepts only
  the operator token (`docs/design.md:129` vs `src/plugin/routes/import.ts:18`).
- §3 lists `/_strata/admin/*` among the routes Strata adds, but only the import and
  sync-source routes exist; no admin screen is routed today (`docs/design.md:80` vs
  `src/plugin/index.ts:49-51`).
- §6's archive rule tests the head, and this section's listing rule tests max(head,
  published): A1 aligns `archivePage` with the listing (`src/store/write.ts:365`).

### 12.10 Rule map

Every rule the owner fixed, and the one place each screen enforces it. "Panel route" means
the code this section specifies; nothing in this column exists at `65024ec`.

| Rule | Where the panel enforces it | Screens |
|---|---|---|
| **K2** hidden page, revision, diff, attachment | Listings select only rows §2 allows (`src/store/pages.ts:15-24`, `src/store/revisions.ts:13-15`), plus §2's **Page listed** rule for a `space:manage` holder; a row's links are already-visible objects; a 404 comes from the one renderer (`src/plugin/routes/NotFound.astro:7-16`) | all |
| **K2** in a listing | A page above the clearance is absent — not a dimmed row, not a "hidden" count, and its title, path, level, numeral and id appear in no field, attribute or payload | Pages, Overview, Audit, History, Sync |
| **K2** denied equals **missing** | The data route answers `jsonNotFound` (`src/plugin/http.ts:13`) and the `/_strata/admin/data/[...rest]` catch-all answers the same bytes for a path it does not know; the denied page names only the key the reader already lacks, and renders no row. Empty is a permitted `200 {"rows": []}`, a different thing said in words | all |
| **K3** nav and search | The Pages `q` runs over the managed listing's own `WHERE` with `%`/`_` escaped (`src/store/search.ts:8`); no panel result is fed into the wiki sidebar, and a panel link opens a page the listing returned | Pages, all links |
| **K8** CSRF | Every **cookie** POST checks `isSameOrigin`: `/_strata/edit/write/*` (`src/plugin/routes/edit-write.ts:33`, the Archive action) and `/_strata/admin/level/*`. A bearer authorises only `/_strata/api/*` (`src/auth/index.ts:145`) and the operator routes, never a panel route. The one panel `GET` with a side effect, the Audit log's data route, attempts to append the reader's own read row and nothing else; if written it is at the reader's clearance (§12.5) | all, Pages' two writes |
| **K12** writes audited | The panel writes two things, each in one batch: an archive (through `archivePage`, `src/store/write.ts:359-394`) and a level change (`relevelPage`, with its audit row, §12.3). The read-audit attempt is separate and best-effort (next row). Every write path in the code audits in its own batch (`src/store/write.ts:240-247`, `src/store/import.ts:95-100`, `src/store/sync.ts:169-193`), and A5 routes all ten audit statements through one helper that fills `actor_name` (§12.5) | all |
| **K12** reads of the log audited | After the response, one `admin_audit_read` row is attempted per Audit log data request, JSON or CSV, through `ctx.waitUntil`, best-effort as §12.5 states (`src/plugin/http.ts:24-34`), carrying the filters' **names** and the row count and `to_level = reader.clearance`, never a typed value | Audit log data (including CSV); no HTML shell, Sync error list or Overview activity |
| **K12** top-level page reads | The panel renders no page body, so `auditRead` (`src/store/audit.ts:40-55`) fires only where a body is rendered — the wiki page, the panel's diff route (which audits each side, §12.4) and the editor's 409 — not for a listing | all |
| **K14** sync versus web | Sync sources is read-only in the panel; the archive action refuses a `repo` page (`src/store/write.ts:368`), the level route refuses one in its guard (§12.3) and the sync write guards ownership (`src/store/sync.ts:150-203`); no panel route can overwrite a `web` page | Pages, Sync |
| Owner: a hidden page and a missing page look the same | Every listing's `WHERE`; the Pages empty state distinguishes "nothing for you" from "no filter match", never "some hidden" | all listings |
| Owner: a `space:manage` holder lists drafts and archived pages at or below their clearance | §2's **Page listed**; max(head, published) ≤ clearance with a head present, the head's title, and on a published row `published_revision_id: null` above the reader (`src/store/audit.ts:94-98`); a draft or archived row carries no revision id | Pages, History, Overview |
| Owner: a `space:manage` holder reads a published page's published line, each revision by its own level; nothing unpublished to a reader without `page:write` (D-8) | §12.4: the panel-only widening of `src/store/revisions.ts:13-15` over the publication log | History |
| Owner: no page id and no audit row id below the top clearance | No payload carries either. Path is the key; `before` is the last row's `path` on Pages and a sealed `(at, id)` on Audit, and the audit row id appears in no field. Revision ids stay, with gaps (§12.9 row 40) | all |
| Owner: a session above the clearance reads "Above your clearance" | People: the row shows with `clearance: null`/`above: true`, the level does not; no numeral, no label | People |
| Owner: the `Updated` date of the version the reader sees | Pages `updated_at` is the shown revision's `created_at`, never `pages.updated_at` (`migrations/0001_init.sql:14`) | Pages, Overview |
| Owner: real revision numbers, gaps included | `listPanelRevisions` and `listRevisions` return revision ids as stored, with no renumbering and no counter (`src/store/revisions.ts:24-32`); `listAudit`'s row id orders its sealed cursor and reaches no payload | History, Audit |
| Owner: archiving needs `space:manage` | The `archivable` boolean and the action itself (`src/store/write.ts:361`), on `status <> 'archived'` and max(head, published) ≤ clearance after A1 | Pages |
| Owner: the audit log is the immutable record | `audit.actor_name` filled at insert by the one audit helper from `reader.name`, never resolved from `sessions` (D-4: the column and the helper come with A2, the nine existing sites with A5; `migrations/0009_audit_actor_name.sql`) | Audit, Overview |
| Owner: a web page is never overwritten by a sync; a `repo` page is not archived from the web | The archive, the level route and the save each refuse a `repo` page (`src/store/write.ts:172,368`); K14 lives inside the sync write | Pages, Sync |
| Owner: dense, colour-coded, two to three columns, explicit percentages | Layout; each share is a plain `count/total` of the reader's own set, one decimal, summing to 100.0 | all |

### 12.11 Build order

Eight pull requests, each one review, in the order **A1, A2, A5, A8, A3, A4, A6, A7**. Every one
passes CI as it stands — typecheck, the K1 lint and guards, `vitest`, build and smoke
(`.github/workflows/ci.yml:29-53`) — and none changes an existing **page's** response. Two existing
JSON responses do change, and each moves its own test with it: the archive reply loses `page_id`
(A1), and the operator's source list gains `last_applied_sha` (A8, where
`test/http/push.test.ts:216-223` is an exact `toEqual` on that row). A5 also changes what two
existing assertions expect, the audit read's detail (`test/http/push.test.ts:140`, §12.8) and the
refusal test at `test/sync/reconcile.test.ts:258-287`, which comes to compare action, reason and
count, with the conflict's `path` and filename asserted separately. A5 lands before A8, so it is A5
that writes `source_id` into all five sync workload actions (`sync_error`, `sync_conflict`,
`sync_import`, `sync_level_change`, `sync_archive`): its redaction needs the key, and
`test/sync/reconcile.test.ts:336` would fail between the two otherwise. Each new route is injected
by its own PR, and A1's `/_strata/admin/data/[...rest]` catch-all answers `jsonNotFound` for a
screen that does not exist yet, so every step is green alone. A3 comes after A5 and A8 because
Overview's JSON uses A5's sanitized audit rows and count (row 19) and A8's per-source counts (row
32). It does not append an `admin_audit_read` row; that attempt belongs to the Audit log data route,
including CSV (row 22).

| PR | Serves | Files | Test that proves it |
|---|---|---|---|
| **A1** gate, the managed listing, the data catch-all | every screen's gate; Pages' data | `src/store/admin.ts` (new: `canManage`, `pageListed`, `listManagedPages`), `src/plugin/routes/admin-data-pages.ts` (new, JSON), `src/plugin/routes/admin-data-miss.ts` (new, the catch-all), `src/store/write.ts` (`archivePage`'s predicate, and its reply), `src/plugin/routes/edit-write.ts` (`{archived: true}`), `src/plugin/index.ts`, `scripts/smoke.sh` (the `prepare`, `clean` and `all` steps, the marker-checked removal, and `run` deleting `.wrangler/smoke`, applying the migrations and seeding with `--persist-to`), `astro.config.mjs` (`persistState` from `STRATA_LOCAL_STATE`), `.github/workflows/ci.yml` (the `prepare` step before the Build step, the migrations step removed, and the always-run `clean` step after the smoke step), `test/fixtures/session-manager.sql` (new) | `test/store/admin.test.ts` — an archived page whose published level is above the reader is absent, one wholly at or below is listed with `path`, `title` (the head's), `description` and `status`, and its action booleans, `archivable` `false` on an archived row and `editable`, `archivable`, `classifiable` and `readable` on a draft row, `classifiable` following `space:manage` + `page:classify` on `source = 'web'`, with `pageListed` and the head either the published revision or no published pointer, `readable` following `page:write` alone, and all three write booleans `false` on the draft that is not a web page, and no other field, whatever is true of its level, order, source or date; no page id in the payload or in the archive reply. `test/http/admin-gate.test.ts` — no `space:manage` gets the same bytes as `/_strata/admin/data/nothing`, an agent 404, a bearer 404, and the operator's `GET /_strata/admin/sync-sources` and `POST` still answer. Two `scripts/smoke.sh` checks, a signed-in 200 and the `identical` line, both against the `session-manager.sql` fixture that `run` applies, because the test above cannot run the router; the smoke preview gets a throwaway sign-in config for them (§12.1). More lines of that job prove the file handling and the empty start: `prepare` refuses a `.dev.vars` without the marker and leaves its bytes unchanged, `prepare` replaces a marked leftover and writes the throwaway where there is none, after a failed build the marked root file is gone and `run` did not start, and the throwaway is gone once the smoke script has exited, a bare second run of the smoke script ends with the same lines, a marker file written into `.wrangler/state` before it is still there after it, `.wrangler/smoke` holds the seeded rows, and a revision 103 at level 1 that the job writes into the default database before the second run still reads level 1 after it; the always-run `clean` step ends by failing if a marked file is still there |
| **A2** Pages screen, inspector, the two writes | Pages | `src/plugin/routes/admin-pages.astro`, `src/components/AdminPages.astro`, `src/plugin/routes/admin-client.ts`, `admin-data-pages.ts` (filters, cursor), `src/plugin/routes/admin-level.ts` (new POST), `src/middleware.ts` (`locals.cursorKey`), `src/env.d.ts` (`App.Locals.cursorKey`), `migrations/0009_audit_actor_name.sql` (new), `migrations/0010_revision_publications.sql` (new, §12.4), `scripts/guards.mjs` (the K12 scan learns the table), `src/store/audit.ts` (the one insert helper with `actor_name`), `src/store/write.ts` (`relevelPage`, with its own re-check; `saveRevision` is not changed), `src/plugin/index.ts` | `test/http/admin-pages.test.ts` — filters and cursor paging agree with `total`; a cursor is sealed and holds every sort value as served, the title wherever the sort has one, so two rows of equal order resume by title and then by path; the row that ended a page is placed by its old key: renamed to sort before it, it is not repeated, and renamed to sort after it, it appears once more, as §12.3 states; a draft or archived row that ends a page resumes in every sort, in the block such rows form there; a cursor that does not decrypt is a 400, and so is one the test seals itself under the audit label; `level=` and `source=` never match a draft or archived row, and a sort by `level`, `updated_at` or `order` returns them after the published rows, by path; `next` is the current page's last row; a visible page with a hidden head is `editable: false`/`archivable: false` and the JSON carries no level above the reader's; a `space:manage` + `page:classify` holder without `page:write` raises a level and a reader below sees it, a level above the clearance is refused, a non-classifier's drop is refused, a published page with a newer draft is a 409 and writes nothing, including the published level-2 page with a level-4 draft head for a clearance-2 classifier, a lost race writes nothing, a stale `head` is the conflict, a draft row with a retained published pointer is the 409 and is not `classifiable`, an archive landing first is the guard's 404, an archive that lands after admission loses the guarded batch and is that 409, a supplied `head` on a draft that differs from the snapshot's head is that conflict, a request with no `head` on a since-published draft is the conflict, a refreshed clearance below max(old, new) is a 403, `saveRevision`'s re-check still refuses a refreshed reader without `page:write`, the audit row carries `from_level`/`to_level`/`actor_name`, a missing Origin is 403 and a `repo` page the one 404 — and every case §12.3's own list names for A2, which this row does not repeat: the newer-draft 409's body, the lost race's body, an archive landing first, `{level: 9}` for a reader without the keys, and the re-check's 403; `test/store/revisions-visible.test.ts` (begun here, with the migration): a Change level that publishes adds its revision to the publication log, and the tests of the web publish, the operator import and the sync each assert the same through the trigger; the migration's backfill names every page's current published revision, a revision an older `publish` audit row names and one a `sync_import` row names, and none that only an `operator_import` row names; the table refuses `UPDATE` and `DELETE` |
| **A5** Audit log, the read row, the remaining audit sites | Audit log; Sync errors | `src/store/audit.ts` (action filter, count, `adminAuditRead`, the sealed cursor, the page-less level test, the narrowed probe and the redaction of §12.8), `test/sync/reconcile.test.ts` (its R-P8 M1 assertion changes, and `:336` gains a twin, §12.8), `test/http/push.test.ts` (`:140` changes and gains a case, §12.8), `src/store/write.ts`, `src/store/import.ts`, `src/store/sync.ts` (the nine existing call sites move to the helper A2 added; `source_id` in `auditSyncRows` and in the three direct writes, with the page's `path`, before the redaction, §12.8), `src/plugin/routes/admin-data-audit.ts`, `admin-audit.astro`, component, `scripts/guards.mjs` (the new rule, matched on whole file text) | `test/store/audit-query.test.ts` — a filter cannot widen the clearance set, the `path=` filter matches `$.path` alone and returns no row for a hidden prefix, the CSV and the Overview card come from the one row builder and carry no stripped key, `total` equals the rows, the test captures and awaits the background task: one attempt per successful Audit log data request, JSON or CSV, and none for its HTML or for the Sync errors data route, which ships in the same phase; on a forced audit-write failure the response is unchanged and the Worker log gets one sanitized error entry; after the task it asserts the successful row's `to_level = clearance` and the lower-clearance exclusion; a level-2 manager never sees a level-4 manager's read row; its detail holds filter names and no typed value; `actor_name` is stored, a row written before the migration shows its sub, an altered, malformed or foreign-key cursor is a 400, and a decoded token shows neither the time nor the row id as text; under §12.5's clearance, window and filters, a linked row must pass max(head, published) and its own level checks, and a page-less row must pass its own level checks; with those checks held equal, a `sync_error` without `path` still returns if a hidden page shares its filename, and a `sync_conflict` is withheld if the page at its exact `path` fails the audit's page-level check; neither selection uses `originPath`, and `listAudit` owns the redaction, so no output can forget it; `test/sync/reconcile.test.ts:258-287` comes to expect two `sync_error` rows with reason `invalid level` and null filenames for its clearance-2 reader and no conflicts, and both error filenames for the top reader, with the conflict's `path` and filename asserted separately, the old assertion having used `path ?? originPath`; a refused file's name is kept, for a row of a source the reader may list a page of, by a reader whose clearance is the top level and is `null` below it unless it is a listable page's own: `test/sync/reconcile.test.ts:336` reads as `operator()` and keeps it, with a twin below the top level that gets `null`; `test/http/push.test.ts:140` changes to assert that the push row keeps `path` and lacks the rejected filename (`originPath` absent in the sanitized detail; `origin_path` null where rendered), because `conflict-owner` owns no page and the source test applies, and a new case with a source that lists a page keeps the refused file's name; all five sync workload actions, `sync_error`, `sync_conflict`, `sync_import`, `sync_level_change` and `sync_archive`, store `source_id` on A5's own commit, and the three direct rows their page's `path`, found by the `path=` filter, so `test/sync/reconcile.test.ts:336` passes there. The guards script fails if `INSERT INTO audit` occurs outside `src/store/audit.ts` |
| **A8** Sync sources | Sync sources | `src/store/sync.ts` (reads the `source_id` A5 wrote into all five sync workload actions, §12.8; push rows gain `last_applied_sha`, new `countSourcePages`), `src/plugin/routes/admin-data-sources.ts`, `admin-sync-sources.astro`, `test/http/push.test.ts` (the exact-match test at `:216-223` learns the new key) | `test/store/sync-sources-admin.test.ts` — counts are the reader's own set; a revoked source still lists with `revoked: true`; two sources sharing one `repo` get their own error rows; a push row shows `resuming: false` and never the cursor's value; a source with no listed page carries no `glob` or `path_prefix`, and its rows lose `origin_path` too (D-7), for a reader at the top level as well; with the source test satisfied (a live source, matched by ID, with at least one page the reader may list) the top level keeps the recorded filename and a reader below keeps it only as the origin path of a listable page of that same source; a conflict's `path` is asserted independently of its filename; every one of the five workload actions it groups carries the `source_id` A5 wrote, and the JSON route schedules no `admin_audit_read` attempt |
| **A3** Overview | Overview | `src/store/admin.ts` (aggregates), `src/plugin/routes/admin-data-overview.ts`, `admin-overview.astro`, component | `test/store/admin-overview.test.ts` — totals equal the listing's, shares sum to 100.0, the activity card returns only rows `listAudit` returns, through the audit read's one row builder, the rail's state groups by `source_id`, no payload carries a numeral above the reader's clearance, and the JSON route schedules no `admin_audit_read` attempt, which is the Audit log's alone (A5) |
| **A4** Page history | Page history | `src/store/revisions.ts` (`PANEL_VISIBLE`, `listPanelRevisions`, `getPanelDiff`, and, unexported, for a writer the page row's `path` and `status`), `src/store/write.ts:233` (`reader.name`), `src/plugin/routes/admin-data-history.ts`, `src/plugin/routes/admin-data-diff.ts` (new), `admin-history.astro`, component | `test/store/revisions-visible.test.ts` (begun in A2, extended here) — a page that was never published lists nothing to a reader without `page:write`; after a publish it lists the published revision; a revision saved after it is off the line; a revision saved between two publishes and never published is off the line after the second publish. `test/http/admin-history.test.ts` — a limited manager gets real ids with gaps, no revision above the clearance, `revision_id` and `title` equal to the first listed row's for every reader and the block carries no head revision id, so a manager gets the published revision's id where the head is a newer draft and never the draft's, the one 404 for a draft page and for an archived page, and a new revision carrying the signer's name; a `page:write` holder still lists a draft page's revisions and gets the 404 for an archived page; a writer whose clearance is below the page's published level still lists its draft revisions at or below their clearance, as the wiki does; a writer whose head is above their clearance gets the title and the id of the newest revision at or below it and never the head's; a reader whose list would be empty gets the 404; a writer whose published revision is above their clearance gets no `published_revision_id` and no row marked `published`. `test/http/admin-diff.test.ts` — a `space:manage` manager without `page:write` gets a diff of two of a page's revisions, a pair with a side above the clearance is the one 404, so are an archived page's pair, a draft page's pair and a pair with a side the publication log does not name for a reader without `page:write`, a cross-page pair and a pair with equal ids are the 404, the reply carries no `page_id`, and a top-level side writes its read row |
| **A6** People | People | `src/store/people.ts` (new), `src/plugin/routes/admin-data-people.ts`, `admin-people.astro` | `test/store/people.test.ts` — the returned keys exclude `id_hash`/`refresh_enc`/`id_token_enc`, an expired session is absent, a row above the clearance carries `clearance: null` and no numeral, `by_level` sums to 100.0 |
| **A7** Settings | Settings | `src/store/import.ts` (`operatorConfigured`), `src/auth/config.ts` (a `Reader`-taking view that cannot return secrets), `src/middleware.ts` (`locals.adminConfig`), `src/env.d.ts` (`App.Locals.adminConfig`, next to `refreshNow` at `:5-16`), `src/plugin/routes/admin-data-settings.ts`, `admin-settings.astro` | `test/http/admin-settings.test.ts` — the payload carries no secret, no `cap` or agent-cap limit below the top clearance, and `idp.levels`/`idp.perms` are filtered on the server |

A1 blocks the rest; A2 gives the first screen. The §7 K8 text above already names both
cookie POSTs, so no step has to amend a control.

### 12.12 Decisions

D-1 to D-8 are decided. D-7's rule was taken after the closure check, D-6 and D-8 by the owner on a
direct question, and the owner is told.
Nothing here is a question again.

| # | Fork | Decision | State |
|---|---|---|---|
| **D-1** | The panel's permission key: reuse `space:manage`, or add a fourth key (e.g. `panel:read`) | Reuse `space:manage`, no fourth key: every install already maps it, and the panel returns only what the key already gates. The meaning widens to People's names and the panel's screens, and the owner accepted that wording (§12.1). | taken |
| **D-2** | What the managed listing adds to §2: archived pages, and drafts | Both, on the audit log's predicate: a draft or archived page with a head, whose head level **and** published level are ≤ clearance, showing **path, title and description only**, with the status word and its action booleans (content-free, §12.3), and never a body, a date, a level, an order, a source or a revision number, the owner's own wording. §2's **Page listed** bullet and the §12.3 row say exactly that; `archivePage` moves to the same test in A1. | taken |
| **D-3** | People's user/agent split | People lists people only. No `kind` column and no agent row: a session row exists only where the sign-in callback made one (`src/auth/routes/callback.ts:74`). The approved screen's "6 users, 1 agent" split is withdrawn. | taken |
| **D-4** | Audit actor names | A nullable `audit.actor_name` column, filled from `reader.name` when the row is created — one migration (`0009`) and the one audit helper every write path is routed through, `relevelPage` in A2 and the nine existing sites in A5; ten statements at `65024ec` (§12.5). Never looked up from live `sessions`: a rename would rewrite history, and a name would vanish 30 idle days later. Rows written before it, and rows whose actor has no name, show their sub. | taken |
| **D-5** | Widening the operator sync-source routes to sessions | No: the Sync screen is read-only and the routes stay bearer-only. Widening adds a second authorisation path and an Origin check to a route that deliberately has none (`src/plugin/routes/sync-sources.ts:8-15`). | taken |
| **D-6** | Audit retention and the export window | The screen shows one 30-day window on `at` (UTC text) and exports exactly it, at most 10 000 rows per response and in chunks beyond that (§12.5). **Rows are kept for the life of the install; nothing is purged** (the owner's decision). The append-only trigger (`migrations/0001_init.sql:82-84`) and the K12 guard (`scripts/guards.mjs:38`) already forbid a purge, so there is nothing to build and nothing to sign off; undoing it would be a migration that drops a control and needs both again. | taken |
| **D-7** | A sync source with no page at or below the reader's clearance: list it with its name, glob and `path_prefix`, or hide its configuration | The source lists, always, with its name and its counts; its `glob` and `path_prefix` are shown only to a reader who may list at least one of its pages, because a prefix or a glob that names a folder is a path above them in effect (§12.8). The Audit log strips the same keys from every row's `detail`, and the create and rotate rows stop storing the prefix (§12.5, A5). Closed after the closure check; the owner is told. | **closed** |
| **D-8** | History and the diff for a reader without `page:write`: every revision at or below their clearance of any page they may list, or less | **The published line only** (the owner's decision): a reader without `page:write` reads the revisions of a published page that have ever been its published revision, each at or below their clearance, and a draft or an archived page draws no History for them, so nothing unpublished is shown. The owner's wording for those rows was "path, title and description only" (D-2), and the wiki serves a draft to a `page:write` holder alone and never an archived page (`src/store/pages.ts:15-24`). A `page:write` holder keeps §2's rule. It takes one append-only table and one trigger (§12.4). | taken |

### 12.13 Carried from issue #24

The approved polish list is not deferred: each item lands in a named PR, except the four
that describe the mockup itself or were withdrawn since.

| Item (issue #24) | Lands in |
|---|---|
| Page history has no active navigation item | A4 — Pages is the active item at both widths |
| The limited Settings agent chip reads as a contradiction | Withdrawn with D-3: there is no agent row to carry a chip |
| The People screen's "6 users, 1 agent" split | Withdrawn with D-3: People lists people only (§12.6) |
| The panel's six-item navigation with counts | A2 — the strip carries no counts (m6): a count per screen would run every screen's query on every page (§12.9 row 38) |
| The history diff fixture's step numbers and stray text | Not carried: the build's diff is `lineDiff` over stored bodies (`src/plugin/diff.ts:17`), with no fixture |
| A number split from its label at a plain space | A2, A3, A5 — each count and its share is one no-break pair |
| The Confidential ladder bar sits 4 px right | A3 — one grid row per level, so the bars align |
| Paths break at hyphens | A2 — `<wbr>` after each `/`, `overflow-wrap: anywhere` in the cell |
| The inspector's `Updated` uses a larger face | A2 — one value style |
| The phone Settings ladder zig-zags | A7 — one alignment for label and number |
| Colour reuse (save/read, the two imports) | A3, A5 — distinct action tones, labels still carry the meaning |
| Sparse space at 1440 | A3, A7 — the owner's dense two-to-three-column layout with explicit percentages |
| The level ban is narrow (five planted edits passed) | A1, A2 — a sweep over every panel payload and page for a numeral above the clearance outside Level cells, with one case per planted edit: a numeral in the People Clearance chip, one in a `title`, the level tone with a stray space, and prose such as "level 2 of 4" — and the two numerals M5 and M8 found, `agents.cap` in Settings and a page or audit id, one case each |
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
