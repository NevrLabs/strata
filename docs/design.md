# Strata Wiki — Design v0.4

**Status:** v0.4. It replaces the custom renderer in v0.3 with Starlight; the classification rules from v0.3, which was reviewed in two rounds, carry over unchanged. Nothing is built yet.
**Owner:** NevrLabs. **License:** FSL-1.1-ALv2. **Product home:** `strata.nevrlabs.com`.

## 1. What it is

Strata Wiki is a product-docs site, in the same space as Mintlify and Docusaurus. Every page and every revision carries a **classification** from C1 (public) upward. Each reader has a **clearance** from their identity provider (IdP), and every read path returns only what that clearance allows. Pages are stored in D1 and edited in the browser, so a change goes live without a rebuild.

**Built on Starlight, not beside it.** Strata is a Starlight plugin (`@nevrlabs/strata`). An install is an ordinary Starlight project, with `prerender: false` and the Cloudflare adapter:

```js
// astro.config.mjs of an install
export default defineConfig({
  output: 'server',
  adapter: cloudflare(),
  integrations: [starlight({
    title: 'Acme Docs', logo: {...}, customCss: [...], components: {...}, locales: {...},
    prerender: false,
    plugins: [strata({ levels: ['Public', 'Internal', 'Confidential', 'Restricted'], idp: {...} })],
  })],
});
```

The install configures the look and behaviour through Starlight itself: theme, CSS, logo, component overrides, i18n, head tags, edit links, and community themes and plugins. Strata only adds what Starlight lacks: storing pages in D1, classification, sign-in, editing and sync. Strata's own UI pieces (classification badge, history, editor) are Astro components, and the install can replace them through `strata({ components })`, in the same way Starlight's overrides work.

### Goals

- G1. Configurable levels: `levels` is an ordered list of labels, and the first is always public. The default is four levels.
- G2. Edit in the browser, live on save, with no rebuild.
- G3. Sign-in through any OIDC provider; clearance comes from claims.
- G4. Optional one-way sync from a git repo into D1.
- G5. Agents read through a bearer API, at their user's clearance.
- G6. Runs on Cloudflare Workers (Paid), D1 and R2. Nothing else.

### Non-goals (v1)

Export to git, back-channel logout, MCP, compartments, approvals, comments, co-editing, WYSIWYG, multiple organisations, edge-cached HTML, and MDX in stored pages (stored pages are Markdown only).

## 2. Visibility (the only definition; `store/` implements it)

| Term | Meaning |
|---|---|
| Level | An integer from 1 to `levels.length`. Level 1 is public. |
| Clearance | The highest level a reader may see. An anonymous reader has level 1. |
| Reader | `{kind: anonymous\|user\|agent\|system, sub, clearance, perms}`, built once per request in Astro middleware. |
| Source | `web` (edited in Strata) or `repo` (synced from git and read-only in Strata). |

- **Page visible** = it is published and its **published revision's** level ≤ clearance. A reader with `page:write` also sees an unpublished page whose **head revision's** level ≤ clearance.
- **Revision visible** = its level ≤ clearance. If it is not the published revision, the reader must also hold `page:write`.
- **Diff visible** = both of its revisions are visible.

Lowering a page from C4 to C1 leaves its old C4 revisions at C4. History lists only the revisions the reader may see, with no "N hidden" counter.

## 3. Architecture

```mermaid
flowchart LR
  B[Browser] -->|HTML, session cookie| W[Install Worker: Astro + Starlight + Strata]
  A[Agent] -->|Bearer access token| W
  W -->|SQL via store/ only| D[(D1)]
  W -->|objects| R[(R2 attachments)]
  W -->|OIDC| I[IdP]
  G[GitHub App] -->|push webhook| W
```

What the Strata plugin adds to the Starlight project (through `addIntegration`, which injects routes and middleware):

| Piece | How |
|---|---|
| Page route | A catch-all `[...slug]` route that loads the page through `store/` and renders `<StarlightPage frontmatter sidebar headings>` with the HTML from §4. Starlight then draws the layout, sidebar, table of contents, prev/next links and theme. |
| Sidebar | Built for each request from the pages this reader can see, and passed through `StarlightPage`'s `sidebar` prop. |
| Search | Overrides Starlight's `Search` component with a dialog that calls `/_strata/search`, backed by D1 FTS5 with visibility applied. Pagefind is not used because it needs prerendering. |
| Middleware | Builds the `Reader`; sets the §7 headers on every response. |
| Strata routes | `/_strata/login`, `/_strata/callback`, `/_strata/logout`, `/_strata/edit/*`, `/_strata/history/*`, `/_strata/search`, `/_strata/files/*`, `/_strata/api/*`, `/_strata/webhook/github`, `/_strata/admin/*`. Using one prefix means no clash with page paths or with any `/auth/*` an IdP reserves. |
| Cron | A scheduled handler runs the git reconcile (§6) every 10 minutes. |

- **Rendering.** Stored Markdown is rendered with `markdown-it`, with `html:false`, heading anchors and a link-scheme allowlist, wrapped in Starlight's `sl-markdown-content` styles. Mermaid renders in the browser with `securityLevel: 'strict'`. Astro's own Markdown pipeline is not used, because it passes raw HTML through.
- **No edge caching** of HTML or API responses: they are sent with `Cache-Control: private, no-store`. Only hashed static assets are cached.
- **P0 spike risks.** The P0 spike settles four things: whether the injected catch-all clashes with Starlight's own `[...slug]` route (one fallback is an empty `docs` collection; another is serving pages under a configurable base), whether `StarlightPage` works with `prerender: false` on the Workers adapter, whether the Worker fits the size limit, and whether `Search` can be overridden cleanly.

## 4. Data model (D1)

| Table | Key columns | Notes |
|---|---|---|
| `pages` | `id, path UNIQUE, title, order, status(draft\|published\|archived), source(web\|repo), origin_repo, origin_path, origin_blob_sha, head_revision_id, published_revision_id, updated_at` | The sidebar tree is built from `path` segments plus `order`. |
| `revisions` | `id, page_id, base_revision_id, body_md, title, level, author_sub, author_name, created_at` | Never changed once written. `UNIQUE(page_id, base_revision_id)`. Body ≤ 1 MB. |
| `page_fts` | FTS5(`title, body`), `rowid = pages.id` | Holds published revisions only. It can always be rebuilt. |
| `attachments` | `id, page_id, r2_key, sniffed_type, bytes, sha256, level` | `level` is fixed at upload: the level of the page's head revision at that moment. |
| `sessions` | `id_hash, sub, clearance, perms_json, refresh_enc, id_token_enc, access_exp, refresh_lock_until, expires_at` | The cookie holds 256 random bits; the table holds their SHA-256. |
| `audit` | `id, at, actor_sub, action, page_id, revision_id, from_level, to_level, detail_json` | Append-only; the code has no update or delete path. |
| `sync_sources` | `id, repo, branch, glob, path_prefix, last_applied_sha` | |
| `sync_deliveries` | `delivery_id PK, at` | Deduplicates webhook deliveries. |

## 5. Identity and clearance

- **Browser sign-in (BFF).** Authorization code with PKCE S256, `state` and `nonce`, held in a 10-minute AES-GCM `__Host-strata-tx` cookie. The callback verifies the ID token with `jose`, maps clearance, creates a session, and sets `__Host-strata` (`HttpOnly; Secure; SameSite=Lax; Path=/`). `next` must be a same-origin path.
- **Refresh.** On the first request after `access_exp`, Strata refreshes the token and recomputes clearance. This is how revocations take effect, within one access-token lifetime. Only one refresh runs per session: a single-flight promise inside the isolate, and a D1 `refresh_lock_until` compare-and-swap across isolates. On `invalid_grant`, Strata reads the row again before deleting the session. A refresh that genuinely fails deletes the session, and the reader drops to level 1.
- **Logout.** Delete the session, revoke the refresh token (RFC 7009), then do RP-initiated logout with `id_token_hint`.
- **Bearer tokens (agents).** Verified with `jose`: allowed `alg` equal to the JWK's `alg`, `kid`, exact `iss`, own `aud`, `exp`/`nbf` within 30 s, `typ`, and the IdP profile's extra checks (configured `requiredClaims`/`rejectClaims`, for example `act`, `cnf` and unknown `nv_crit`). Before verifying, the header and payload are parsed strictly: duplicate JSON members, `null` or wrong-type claims, and non-integer literals in integer claims are all rejected. Machine (`client_credentials`) tokens are rejected. The agent's clearance is its user's clearance, capped by `agentMaxLevel` (default: one below the top level).
- **Clearance mapping** (`strata({ idp: { mapping } })`):
  - `claim-values`: one claim (a string or an array, such as `groups`) mapped value → level and value → permission.
  - `org-permissions`: reads the `orgs[]` entries for the configured org id. Each entry is evaluated on its own, and an overflow list is fetched once per refresh.
  - Either way, clearance is the highest level any mapped value grants. No match means level 1. An overflow that can't be resolved shows "ask for access", never a silent level 1.
- **Permissions:** `page:write`, `page:classify`, `space:manage`. The IdP grants them through the same mapping.

## 6. Writing

- **Editor.** `/_strata/edit/<path>` shows the Markdown source with a live preview through the same `markdown-it` setup. Frontmatter fields: `title`, `level`, `order`, `description`.
- **Save.** One D1 `batch()`: insert the revision with `base_revision_id` = the client's base, then `UPDATE pages SET head_revision_id=? WHERE id=? AND head_revision_id IS ?`. If the update matches no row or the UNIQUE constraint fails, the batch rolls back and the client gets **409** with a diff. `IS` makes a page's first save safe too. Publishing is the same compare-and-swap on `published_revision_id`, and it rewrites that page's FTS row in the same batch.
- **Classification.** A save needs the revision's level ≤ the writer's clearance. A level change needs `page:classify` and a clearance ≥ max(old, new), and it is audited. **Lowering** a level forces a token refresh and a recheck first. If the IdP has a live decision endpoint, Strata asks it, and an outage means deny. Lowering to level 1 asks the user to confirm. A new page without a level gets the top level.
- **Git sync in.** A GitHub App `push` webhook is checked with HMAC-SHA256 (constant time) and its installation id. The delivery id goes into `sync_deliveries`, so a redelivery does nothing, and the webhook triggers a reconcile through `ctx.waitUntil`. **Reconcile** reads the branch's current head and its tree, compares blob SHAs with `origin_blob_sha`, upserts changed files, archives removed ones and sets `last_applied_sha`. The 10-minute cron runs the same reconcile, so it is also the retry; no queue is needed. Reconcile never overwrites a `web` page (the file is skipped and audited). `repo` pages are read-only on the web, and a missing `level` in frontmatter means the top level.
- **Operator routes.** `/_strata/admin/import` (Markdown staged in R2, ≤ 50 revisions per batch) and `/_strata/admin/fts-rebuild`. They take a Bearer `OPERATOR_TOKEN`, compared in constant time; when the secret is unset they answer 404. From P2 on they also accept `space:manage`. Every call is audited.

## 7. Rules and controls

| ID | Rule or threat | Control | Verified by (phase) |
|---|---|---|---|
| K1 | A query skips visibility | All D1 access goes through `store/`, and every function there takes a `Reader`. Lint forbids `env.DB`, `.prepare(`, `.batch(` and `.exec(` outside `store/`. | Lint in CI (P1) |
| K2 | Existence leak | Anything not visible gets a 404 byte-identical to a missing one (status, headers, body, `<head>`, `HEAD`, JSON), and it writes nothing. Paths are canonicalised before the lookup. | Contract test (P1) |
| K3 | Leak through nav or search | Sidebar, search, prev/next and links come from the same `store/` queries. A link to a page the reader can't see renders as plain text. FTS applies visibility in SQL before `snippet()`. | Seeded top-level terms are never returned (P1) |
| K4 | XSS | `html:false`, the scheme allowlist, strict Mermaid, CSP `default-src 'self'; script-src 'self'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'`, `nosniff`, `Referrer-Policy: no-referrer` | Hostile corpus (P1) |
| K5 | Cached leak | `private, no-store` on everything except hashed assets | Deployed check: anonymous GET, raise the level, GET again → 404 (P1) |
| K6 | Revoked access lingers | Refresh-time recompute, single-flight refresh | 5 parallel requests at expiry → 1 token call (P2) |
| K7 | Agent over-reach | `agentMaxLevel`; machine tokens rejected; the bearer API ignores cookies | Tests (P5) |
| K8 | Forged or replayed webhook | HMAC, installation id, `sync_deliveries` PK | Tests (P4) |
| K9 | Session theft or CSRF | `__Host-` cookies, hashed session id, Origin check on every POST (except the webhook and admin, which have their own checks) | Tests (P2) |
| K10 | Lost update | `IS ?` compare-and-swap plus UNIQUE | Concurrent saves, including a first save and a first publish → one 200, one 409 (P3) |
| K11 | Attachment XSS | Type sniffed at upload. png, jpeg, gif, webp and pdf are served inline; everything else is `attachment`. All get `CSP: sandbox` and `nosniff`. | An html or svg upload never renders inline (P1) |
| K12 | Forged or malformed token | §5 bearer checks and strict parsing | Table-driven tests, plus the IdP's conformance vectors where they exist (P2) |
| K13 | Audit gaps or tampering | Level changes, publish, archive and operator calls are audited; reads of the top level are audited after the response (`ctx.waitUntil`) | Static test, plus one row per top-level view (P1/P3) |

## 8. Operations

- If D1 fails, Strata answers 503 and never falls back to a less-filtered path. If the IdP is down, sign-in and refresh return 503, and existing sessions keep working until `access_exp`. If R2 fails, attachments return 503 and pages still render.
- **Backup.** D1 Time Travel (30 days). An export runs without `page_fts`, which is rebuilt afterwards through `/_strata/admin/fts-rebuild`. The restore is rehearsed once as a P1 gate.

## 9. Delivery

| Phase | Scope | Gate |
|---|---|---|
| P0 Spike | Astro 6 + Starlight `prerender:false` on Workers; the plugin injects a catch-all that renders one D1 row through `StarlightPage` with a per-request sidebar; `Search` overridden | Deployed preview renders the D1 page in the Starlight layout; route clash settled; Worker size recorded |
| P1 Read path | Schema, `store/`, rendering, sidebar, FTS search, attachments, operator routes, headers, backup rehearsal | K1–K5, K11, K13; level-1 pages are served without sign-in |
| P2 Identity | BFF sign-in, both mappings, sessions, refresh, logout, bearer verification | K6, K9, K12; real sign-in against the first install's IdP |
| P3 Writing | Editor, revisions, compare-and-swap, publish, classification, history and diff, audit | K10, K13 |
| P4 Git sync | GitHub App, webhook, reconcile, cron | K8; a real repo's `docs/` lands at the correct levels |
| P5 Agent API | `/_strata/api/pages/*` (raw Markdown) and `/_strata/api/search`, bearer only | K7 |
| P6 First install | A private install repo for the first customer | Owner approval |

Each phase is reviewed by an agent from a different model family before merge.

## 10. Later

Export to git, back-channel logout, MCP, compartments (`level ≤ clearance AND compartments ⊆ reader.compartments`; only `Reader` and `store/` change), approvals, comments, a Node/Postgres runtime behind `store/`, and build-time Starlight pages for level 1 mixed with D1 pages.
