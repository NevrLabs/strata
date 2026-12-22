# Strata v0.8 — Sites, projects, compilers and the operator surface

**Status:** designed, not built. A draft for an independent review; nothing merges on this
document's word, and the owner approves it separately. Every slice in §11 is a pull request
whose CI run is the only executor (this host runs no builds).
**Base:** `main` at `3093d1e` (product). Every repository claim names file:line at that commit.
**Evidence:** the three spike reports under the lane kit (`spike/SPIKE-46a-bun-build.md`,
`SPIKE-46b-db.md`, `SPIKE-46b-http.md`) with their CI run ids, read 2026-12-15; the ten research
reports (`research/RESEARCH-03` … `RESEARCH-10`), read 2026-12-15; the decision tickets #39–#58
and the map #32, read 2026-12-15. §12 says what is proven and what stays a gate.
**Supersedes in part:** `docs/design-v0.7-sites.md` — its §1 (site repository as the deployment
unit), §3, §4 (`site-deploy.yml`), §5, §10 (S1–S5) and §11's Q-W, Q-T, Q-B and U12 are retired by
the decisions below (RESEARCH-08's inventory, rows marked *retire*); its §2 (the package), §6
(the home rule), §9 (controls) and the admin panel of `docs/design.md` §12 survive re-scoped.
**Vocabulary is binding** (§0.5): a *site* is the deployable; a *project* is a content source
inside it. Research #33–#38's "Project" reads as *site*.

## 0. Where each decision comes from

Nothing below is reopened by this document; each item says whose it is. Where the research and a
decision disagree the decision wins and the section says so in a footnote; where two decisions
disagree the later one wins — #43 was **reversed** the same day (the cron pull stays), #53 was
**corrected** by the owner (the editor lives inside the site's server), and #39's fourth amendment
is superseded by its fifth — and each section says so.

**Amendment (post-merge, 2026-12-16 — the owner, in chat, after approving #59).** Two open items are
decided and the design follows. **P9 — the eligibility test counts what the artifact emits, the
published projection only** ("public docs are statics; server-mode APIs only trigger when a user is
logged in anyway, so it's easy to check when to go server mode"): a published page that is not
public forces server mode; a classified draft, history or archive does not (§2.2, K20, ST1, the
glossary). **P8 — audit retention, the MCP ledger included, is configuration** ("should just be
configurable"): `AUDIT_RETENTION_DAYS` and `MCP_CALLS_RETENTION_DAYS`, unset or 0 = kept for the
install's life (the default, D-6); when set, a retention job per database — the control plane's
timer for `mcp_calls` and the static sites it holds, a server site's own tick for its `audit` —
deletes older rows inside a maintenance window that the append-only triggers admit and records
each run in that database, in the same transaction (L6, §4.1, §4.2, §4.3, §8.3, N1, N3, C3). P2,
P7 and L18 were confirmed as written.

**Revision note (F1, after R1's review of PR #59 at `7ac0d70`).** R1 found 5 BLOCKERs, 8 MAJORs and
11 MINORs; three commits close them and each lists here what it carries. Commit 1 — the blockers:
B1, every `/_strata/*` handler runs where the site's database is held (§1); B2, the site operator
token is sealed, its hash kept (§3.2, §3.3); B3, the projection row is authoritative until rewritten
or deleted (L3, §4); B4, §5 agrees with L2 and K15; B5, the CLI's credential is a control-plane
bearer (L12, K7). Commit 2 — the majors: M1, the registry lives under `src/store/registry/` and
AGENTS.md is unamended; M2, the generation fence's marker; M3, the build credential; M4, only
build-queuing changes write `build_queued`; M5, the site repository's push; M6, the audit list; M7,
O17 is the controller's resolution; M8, the owner-supplied gates per slice. Commit 3 — the minors
m1–m11: the slice count (24), the migration number (`0011`), the full join map, the three missing
assertions, target versus mode, P1 as the cutover's precondition, the generic claim mapping, the
control plane as a static site's migrator, eleven registry tables.

**Revision note (F2, after R2's review of PR #59 at `e342512`).** R2 found 1 BLOCKER, 3 MAJORs and
MINORs, and left two owner questions; two commits close them and each lists here what it carries.
Commit 1 — the blocker and the majors: R2-B1, the fence stages the artifact and only the confirm
transaction switches (§2.2, §7.3, K20, G-race, ST3); R2-M2, `site-builds` admits the site
repository's workload token alone (§3.1, K7, K19, L8); R2-M3, a static site's compile is in-process,
with no route (§1, §3.1, §8.2); R2-M4, §7.2's one order — the snapshot with the build credential,
and the CLI bearer's four uses after the inputs (L1, §7.2). Commit 2 — the minors: the join map's
path (§9.1); two concurrently valid bearer keys (§3.3); a token issuer, not an authorization server
(§8.3); the lifetimes — a renewable CLI bearer, a build credential re-minted to a six-hour cap — and
the mint route (L1, L12, §3.1, §7.2, the glossary); §8.1's honest claim for the CLI's bearer (§8.1,
K17); O17 moved to the lane's choices as L17 (§0.3); and the open items P7 and P8, each with its
provisional default (§0.4, L6).

**Revision note (F3, after R3's review of PR #59 at `a64d343`).** R3 found 0 BLOCKERs, 5 MAJORs, 8
MINORs and 4 NOTEs; two commits close them and each lists here what it carries. Commit 1 — the
fence: R3-M1, the fence is static-only and a server deploy activates on the digest and the
migrations (§2.2, §7.3, K20, §10 step 6); R3-M2 and R3-M3, the marker state machine, its rollback
branch and its closing transaction are replaced by a **write pause** on a static site's write path,
the deploy recorded `switching` before the switch and reconciled at start-up, and withdrawal as a
named control (§2.2, §4.1, §4.2, §7.3, K5, K20, G-race, G-withdrawal, ST1, ST3, D1, the join map,
the glossary; L18); R3-M4, staged artifacts non-serving by construction and owned, with a deadline
reaper (§2.2, §7.3 step 5, K20); NOTE 14, a write during the build re-queues it, bounded (§2.2,
§6.1); NOTE 15, §2.2's and §2.4's wording against O8. Commit 2 — the rest: R3-M5, L12's one-time
code is bound by PKCE and the IdP registers no loopback URI (L12, §3.1, K7, B3, R2); minor 6, P8's
default flips to kept, as D-6, with a trigger over `mcp_calls` and no retention job (P8, L6, §4.1,
§4.3, §8.3, K12, C3); minor 7, the six-hour cap's three conditions (L1, §7.2, K7, the glossary);
minor 8, K19's scope and the dispatch order (§3.1, §6.2, K19); minor 9, seventeen tools (L16, L17,
§8.3); minor 10, every registry write mapped to its audit table and `site-builds` given
`site_code_push` (§4.3, §6.1, §6.2, §6.4, K12); minor 11, K7's negatives (K7); minor 12,
`cli/login.ts` tested against a stub in B3 (B3); minor 13, §10's secrets rotated at provisioning and
X1's owner-supplied inputs named (§10 steps 2 and 6, §11, §12.3); NOTE 16, a teaser `HEAD` audited
like a GET (L7, §5, K12); NOTE 17, the example site repository unnamed (§10, X1); P9 added (§0.4,
§2.2, §13).

**Revision note (F4, after R4's review of PR #59 at `3b41a5b`).** R4 found 0 BLOCKERs, 4 MAJORs, 7
MINORs and 4 NOTEs; two commits close them and each lists here what it carries. Commit 1 — the
activation: R4-M4, the artifact is staged and read back **before** the pause, so the pause is the
control plane's own seconds (L18, §2.2, §7.3 steps 4–5, K20, G-race, ST1, ST3, D1); R4-M3, the
reaper acts only on `staged` builds with no deploy row, the reconcile runs first and both take the
site's lease (§2.2, §4.2, K20); minor 5, "static only" on the pause and on the reaper's clause
(§2.2, §7.3 step 5); minor 6, the lock is a D1 lease row per site, no Durable Object (§2.2, §4.2);
minor 7, one conditional `UPDATE` for the pause, the trigger on INSERT, UPDATE and DELETE,
`generation` bumped by an `AFTER` trigger (§2.2, §4.2, K20, ST1); minor 8, Cloudflare's byte
read-back at 0 % with the version-override header on every host, and the live read-back's failure
branch (§7.3 step 5, K20, D1); minor 9, artifacts tagged with the build id and what cleans a
never-reported one, the call that sets `preview_urls: false`, G-46c's Version URL read-back (§2.2,
§3.2, §7.3 step 4, G-46c); minor 11, §8.2's "write fence" names the pause; NOTE 14, server ↔ static
flips are not designed here (§2.2); and, with them, the `withdrawals` table (§4.2),
`deploys.actor_sub` (§4.1, §7.3 step 5, K12), N1's row and K20's text (§9, §9.1, §11) — F5's
correction of R5's minor 10. Commit 2 — the withdrawal: R4-M1, a `withdrawals` row committed with
the forbidding write, run by the control plane's worker with backoff, acknowledged within a bound or
left pending (§2.2, §4.3, K5, the glossary); R4-M2, the inventory is every retained version, prefix
or image holding the page, and rollback never restores past a withdrawal (§2.2, K5, G-withdrawal,
ST3; §4.1 and D1 in commit 1); NOTE 12, the new deployment's asset manifest removes the page and the
propagation caveat (§2.2, G-withdrawal); NOTE 13, `deploys.actor_sub` on the withdrawal (§4.3); NOTE
15, a reader gets the page until the withdrawal completes (§2.2, K5).

**Revision note (F5, after R5's review of PR #59 at `1fc58ae`).** R5 found 0 BLOCKERs, 1 MAJOR, 9
MINORs and 5 NOTEs; two commits close them and each lists here what it carries. Commit 1 — the
activation: R5-MAJOR 1, the finalise moves the build to `active`
(`running → staged → switching → active`, or `failed` or `stale`) and the reaper's predicate is a
build `staged` with no deploy row of any kind — `switching`, `active` or `failed` — which it never
touches when it has one (§2.2, §4.1, K20, ST1, G-race); MINOR 2, ambiguous outcomes — a switch that
errors or times out is decided by the host's deployment state, a failed live read-back marks the
record `failed` before its redeploy is retried under the pause, and the reconcile finalises `active`
only on the recorded version and a passing live read-back (§2.2, §7.3 step 5, K20, G-race); MINOR 3,
every lease holder runs the reconcile first, the lease's TTL is the `switching` bound renewed at
each step, and L18 states the crash length (L18, §2.2, §4.1, §7.3 step 5, K20); MINOR 7, the version
witness `/_strata/build-id` — a read-back without it is inconclusive (§2.2, §7.3 steps 4–5, K20,
K21, ST1, D1, G-46c); MINOR 8, `site_lease` lives in the registry for both modes (§2.2, §4.1, §4.2,
§7.3 step 5, K20, the join map, N1, R1, ST1, the glossary); MINOR 9, only a projection-visible
change bumps the generation (§0.5, §2.2, §4.2, §6.1, K20, G-race, ST1, the glossary); NOTE 11, the
CLI retries a 409, bounded (§2.2, §7.3 step 5, K20); NOTE 12, the subdomain call's body
`{enabled, previews_enabled}` and §10 step 6 names the call (§3.2 step 6, §7.3 step 4, §10 step 6,
D1); NOTE 14, the lease's fencing epoch (§4.1, K20, ST1); the `running` row — a `running` build with
no report past the six-hour cap is `failed` (§2.2, K20, ST1). Commit 2 — the withdrawal: L19, fail
closed per #54 — a reclassifying write is acknowledged only when its withdrawal is `done`, else it
fails 503 (§0.3, §2.2, §2.3, §4.3, K5, K20, ST1, ST3, G-race, the glossary); MINOR 4, `done` is the
404 and the deletes confirmed, the withdrawal's `deploys` record is `pending` → `active` → `done` in
the registry and the reconcile covers it, the rollback target is defined on those records — the
withdrawal's own qualifies — and rollback is an operation under the lease (§2.2, §4.1, K20, ST1);
MINORs 5–6, an `AFTER` trigger on `pages` and `attachments` writes the intent with the page's key
list (§2.2, §4.2, K20, the join map, N1, ST1); NOTE 13, an alert on a `pending` withdrawal past 5
minutes (§2.2, §3.4); NOTE 15, G-withdrawal's fallback says what the reader gets and for how long;
MINOR 10, the F4 note's commit split corrected above.

### 0.1 Owner decisions

| # | Decision | Source |
|---|---|---|
| O1 | **Vocabulary.** A *site* is one deployable on one domain: one editor, one database, one reader sign-in, one site code. A *project* is a content source and its compile step inside a site, mounted at a path prefix; many per site; a project may carry a small TypeScript compiler for an arbitrary source, never site code. | #39 fifth amendment; #53 as corrected; #56 |
| O2 | **Two runtimes, equal from day one**, behind adapters: Cloudflare (Workers, D1, R2) and self-host on **Bun** (`Bun.serve`, `bun:sqlite`). Bun, not Node, wherever a runtime is chosen. | #39 comments 1 and 3 |
| O3 | **The site is a build output in two modes, chosen by the compiler from the content**: *static* only when every page is public; *server* the moment any page is classified. Classified pages stay first-class. | #39 amendment 3 |
| O4 | **One editor per site, inside the site's server as today** — no reader/writer route split. Only a static site, which has no server, runs its editor in the control plane against the site's database. | #53 as corrected |
| O5 | **One database and one reader sign-in per site; projects are namespaces in it** (`project_id` + path prefix). Readers, levels and the ladder belong to the site. | #40, partly settled |
| O6 | **The control panel provisions a new site with a Cloudflare operator token** held in the registry's secrets; one registry database per installation; any OIDC provider; on Bun a SQLite file and a files directory per site. The CLI registers nothing on its own. | #40, decided |
| O7 | **The build is `bunx @nevrlabs/strata build` on the user's machine first**; the package is published on npm with a `strata` bin and pinned per site; the hosted runner is an option, not the base; Workers Builds and GitHub Actions stay out. | #39 amendment 3; #55 |
| O8 | **Triggers.** A repository's push from its own GitHub Action (workload identity), a manual trigger in the panel, or a WYSIWYG publish start the project's ingest; in a static site the site build follows; a basic Markdown edit builds nothing. | #41 |
| O9 | **Sync.** Push is authenticated by GitHub OIDC workload identity; the cron pull **stays**; a plain `.md` source uploads from the panel or the CLI; a WYSIWYG space is in-app; every service-held credential lives in the registry's secrets. | #41; #43 as corrected by the owner |
| O10 | **Any source: a project may carry a TypeScript compiler**, written by a user or an agent, and Strata's operations are code-first MCP tools with per-tool policies and approvals, every operation audited. The reader-facing docs MCP stays deferred. | #56; #42 scope note |
| O11 | **The editor may edit a site's code** behind a site-level permission, audited, landed as a commit through a per-site GitHub credential, compiled with no deploy credential; packaging rejects reserved-path and unlisted artifacts. Widened by #56 to a project's compiler. | #48, widened |
| O12 | **Sign-in is OIDC only, on every surface**; no password, email-code or local-account login; agent tokens are issued to agents. Restricted pages, per site: *hidden* (default) or *teaser* (title + confidentiality level, never the body). | #57 |
| O13 | **K12 fails closed on both runtimes**: the Worker awaits the read audit inline; today's `waitUntil` goes away; an unauditable read is refused. | #32, the K12 comment of 2026-12-15 |
| O14 | **The personal wiki is adopted in place as the first site** — its D1, R2 and Worker become the site's, its sources its projects, no content moves; its site code lives in **its own repository**, the example site doubles as it; nothing changes live without the owner's separate go. | #44 |
| O15 | **Static exceptions, public static pages only**: no read audit (K12); a fixed anonymous `llms.txt`; mutable pages cache briefly or `no-store`, hashed assets immutable, a purge on publish and on reclassification; a host that cannot purge does not host reclassifiable content. Each with a test. | #54 |
| O16 | **AI-native scope**: the per-page Markdown twin, exactly as hidden as its HTML, advertised with `Link: rel="alternate"`; a request-time, reader-filtered `llms.txt`; the reader-facing MCP deferred; `robots.txt`/`ai.txt` are never access controls. | #42 |
| O17 | **The lease is per site**: §4.1's `site_lease` carries one row per site, keyed by `site_id`, so an activation, a withdrawal or a rollback on one site never waits on another's (§2.2, K20). The table's `id (one row)` was the error. | PR #74's F11 question; the owner's decision of 2026-12-22 |

### 0.2 Standing owner direction (`owner-direction.md`, every line binding)

The existing Cloudflare install is preserved and is not a prerequisite for other sites. The source
repository stays the source code (plugin, Worker, migrations, sync client); the example site is a
second repository. The landing page is a designed page in the site's own code, or the redirect to
the docs, chosen with one setting (`home`). Executable components and MDX live in the **site's**
code, never in stored Markdown; MDX in stored pages stays a non-goal. The dashboard is modelled on
Mintlify's; editing is near-WYSIWYG; the content is Markdown and stays Markdown. Hosts: the
product site is `strata.nevrlabs.com`; `wiki.entelechia.cloud` is the owner's personal wiki.
Impeccable styling is a requirement (mockups before site code; independent design review before
the owner's first look).

### 0.3 Engineering choices of this lane

Each is reversible, says why, and is the lane's, not the owner's.

| # | Choice | Why |
|---|---|---|
| L1 | **The build runner talks only to the control plane; the control plane is the only caller of a site's admin routes**, with that site's operator token unsealed from the registry's secrets (§3.3). The runner's authority is a **build credential** minted by the control plane per build: a short-lived bearer whose audience is the site, the build id and the build's project, good for that build's snapshot read and ingest relay only; the CLI's own bearer (L12) resolves the build, mints it, reports staging and activates, and never reaches the compile step. | One credential shape per site (`OPERATOR_TOKEN`, K15, already on every admin route), one verification point, and the runner never holds a secret that reaches a site's database (RESEARCH-09's CLI contract, step 4). The build credential is RESEARCH-09's narrow one: site code or a compiler that reads the build step's environment gains one build's relay of one site, never a panel session, and it dies with the build — re-minted on expiry while the build runs, six hours at the most, and safe only under three conditions: the re-mint requires the CLI's own bearer, never the expiring credential; the audience names the build's project; and the credential is **spent** when the build's ingest succeeds (K17, K21, K7). |
| L2 | **One per-site service secret — the site's `OPERATOR_TOKEN` — authenticates both directions**: the control plane → the site's `/_strata/admin/*`, and the site → the control plane's registry API (`/_strata/c/registry/*`). The registry keeps the plaintext sealed (L4) for its own calls to the site and the SHA-256 in `sites.operator_token_sha256` for verifying the site's; an unknown token is the one 404 (K15's rule). | The site must reach the registry for two things (its pull credentials at tick time, and "a change was accepted, queue a static build"); a second credential would be a second custody path. Minted at provisioning (O6). |
| L3 | **The site's database holds a read-only projection of its projects** (`projects` table, §4.2), written by the control plane — through `POST /_strata/admin/projects` in server mode, in process for a static site (§1); the push route verifies the workload token against that row, not against the registry at request time. The row is authoritative at the site until the control plane rewrites or deletes it; its deletion is the fail-closed revocation, and no `registry_version` is compared on the site's request path. | Push and ingest run where the database is held (§1, K1); a per-request registry read would make every sync depend on the control plane's availability, and binding the registry into a site Worker would expose sibling rows to a bad predicate (RESEARCH-05: "do not bind registry … to a site"). |
| L4 | **Registry secrets are sealed with AES-256-GCM (Web Crypto) under `STRATA_REGISTRY_KEY`** (32 bytes, the control plane's runtime secret); the decrypted value exists only inside the one function that uses it. | No new dependency (Web Crypto is native on both runtimes); the column never holds plaintext, so a registry export leaks nothing. |
| L5 | **Control-plane permissions** `site:create`, `site:admin`, `build:run` (operators) and **site-level code permissions** `site:code`, `project:code`, `build:run` (people and agents) come from the same claim mapping as `page:write` (`src/auth/claims.ts:79-83`), defined for any OIDC provider: a permission is granted by a role claim `strata:<name>` — `strata:site:code` → `site:code`, `strata:project:code` → `project:code`, `strata:build:run` → `build:run`, and on the control plane `strata:site:create` → `site:create`, `strata:site:admin` → `site:admin` — read from whichever claim the installation's preset names, as `page:write` reads `strata:page:write`; the Zitadel preset is one instance of it and gains those five roles. The first operator is seeded from `STRATA_OPERATORS` (a comma-separated list of subs) at the registry's first boot and exists as an `operators` row from then on. | One mechanism (design §5), OIDC only (O12), no local accounts. |
| L6 | **Retention is configuration, the MCP ledger included**: `AUDIT_RETENTION_DAYS` and `MCP_CALLS_RETENTION_DAYS`, each read by the process that holds the table from its own environment (the control plane's for `mcp_calls` and the static sites it holds; a server site's own — a Worker var set at provision, a line of the Bun site's `env` file); unset or 0 — the default — keeps every row for the install's life, as D-6 binds `audit`. When set, the **retention job runs where the table lives** (the §1 rule): `mcp_calls` and a static site's `audit` (the control plane holds its database, L11) from the control plane's timer; a server site's `audit` from that site's own scheduled tick — its server holds its database and the control plane has no binding to it. Each run opens a **maintenance window** on that table — `purging = 1` in that database's one-row `maintenance` table, whose absence refuses a delete as a closed window does — deletes the rows older than the configured days, closes it, all in one transaction that makes no host call and writes no content, so it takes no lease, and **records the run in the database it purged, in that same transaction**: an `audit_purge` row in the site's `audit` (the days, the deleted count), a `registry_audit` row for `mcp_calls` — there is no cross-database record, so a crash after the commit loses nothing. Outside the window the triggers reject every `DELETE` and any `UPDATE` but the end-of-call status write. | "Every operation is audited" (#56): reads, denied calls, failed bindings and approval requests exist only in `mcp_calls` — the evidence a fail-closed install keeps. D-6's letter (design §12.12) is about `audit`; P8 is decided (owner, chat, 2026-12-16): retention is configuration for both ledgers, kept by default. The job follows the database: the control plane holds no binding to a server site's D1, and the provisioning credential never becomes a recurring one (§3.2). |
| L7 | **A teaser visit answers 403** with the Restricted page; it is audited as `teaser_view` on every GET and every `HEAD` — a `HEAD` answers the same 403 and reveals the same existence — awaited inline, on both runtimes. | The one place existence is deliberately revealed; a 200 would be indexed and cached as if public. |
| L8 | **The workload-identity token's `iat` must be within 15 minutes**; `iss` is `https://token.actions.githubusercontent.com`, `aud` and `sub` are bound per **project** on `/_strata/sync/push` (the projection's `push_audience`/`push_subject`) and per **site** on `/_strata/c/registry/site-builds` (the `sites` row's, §6.2); `sub` must equal the bound subject exactly. | GitHub's tokens live 24 h; the ingest and the site-repository push are one-shot requests, so a short window bounds replay without a nonce store. |
| L9 | **Approvals expire after 15 minutes** and are single-use; the approval surface is the panel (browser mode only). | Executor's proven human-wait budget (RESEARCH-10 §1.2); `automatic` and `model` modes are rejected (L16). |
| L10 | **Projects are assigned by longest matching prefix**: the root project has the empty prefix; a page whose path starts with a non-root project's prefix belongs to that project, and an ingest naming another project for that path is refused. Prefixes are unique and non-overlapping. | Makes `project_id` a function of the path, so a wrong `project_id` can never land a page in a sibling's namespace. |
| L11 | **A static site's admin panel (`docs/design.md` §12), editor and `/_strata/*` handlers (§1) are served by the control plane against the site's database**, under `/_strata/c/sites/<id>/…`; the panel's screens are unchanged in scope. | The static-editor case (O4) generalised to the panel's screens and the site's own handlers; one shared-database mechanism, not two. |
| L12 | **The CLI signs in as the operator through an OIDC loopback redirect** (RFC 8252: `http://127.0.0.1:<port>/callback`, PKCE): the CLI generates a high-entropy `code_verifier` (32 random bytes, base64url) and opens `/_strata/c/login` with `code_challenge = SHA-256(verifier)`; the control plane's own `/callback` is the IdP's one registered redirect URI — never the loopback, which the IdP never sees — and it then sends the browser to the loopback with a single-use one-time code **bound to that challenge**; the CLI exchanges `POST /_strata/c/cli/token` (§3.1) with `{code, code_verifier}` — a code whose verifier's SHA-256 is not the bound challenge is refused and spent — for a **bearer**: audience `strata-cli`, one hour and renewable for the session's lifetime: re-minted on the CLI's request while the OIDC session that issued it lives, by re-opening the loopback with a fresh verifier, which a live session answers without a prompt — signed with the control plane's own keys, carrying the user's permissions at issue, and never a cookie (K7's row, §9). | The CLI needs the control plane's JSON routes (the generated site config, build rows, receipts); a device flow or a CLI token would be a second login path, and O12 forbids anything but OIDC; a panel session is a cookie, which K7 takes on no registry route. RFC 8252 §8.1's loopback race — another local process taking the port — is closed by the verifier: the code alone buys nothing. |
| L13 | **Bun layout**: `<data>/registry.db`; per site `<data>/sites/<id>/db.sqlite`, `files/`, `env` (mode 0600: the site's runtime secrets); per build `<data>/builds/<id>/` (removed after hand-off). One process per site; the control plane is its own process. | RESEARCH-09 §9; one process per site keeps the ladder and the session single-flight local (`src/plugin/middleware.ts:12-13`). |
| L14 | **The registry has its own access discipline**: `src/store/registry/` is the only code touching `env.REGISTRY`/the registry file, and every exported function takes an `Operator` (`{sub, perms}`) — a second `Reader`-shaped type, so AGENTS.md's rule holds unamended (all D1 access lives in `src/store/`); `code-edits.ts` lives there too, with exactly one unseal call, into `secrets.ts`; the K1 lint and guard are extended to it (§9, K1). | K1's shape, applied to the second database; the registry holds secrets and must not be readable from a route. |
| L15 | **The compiler contract**: `strata/compiler.ts` is the project's default export at its source repository, pinned by commit + file hash + runner version, declaring `api: 1` (any other value refused before a line runs); no runtime import; the compile is all-or-nothing through the ingest and capped at `MAX_COMPILE_PAGES = MAX_IMPORT = 50`. | The controller's resolution of research #58 (its comment of 2026-12-14), from executor.sh read at `39fbe4c`: commit ≠ deploy and the pinned program transfer; a runtime dependency path does not. Not an owner decision (L17). |
| L16 | **The operator surface**: seventeen tools over the existing bearer verification, a server-owned policy table (tool → permission and `read \| write \| approval`), approvals in the panel's browser mode only — single-use, 15 minutes (L9) — and the tables `mcp_bindings`, `mcp_calls`, `mcp_approvals`; executor.sh's ungated-by-default is rejected; no code-mode `execute`, `skills` or batched `call` in v0.8. | The same resolution (#58): a server-owned policy, never app-authored. The owner's words are #56's (O10); this is how the lane applies them. |
| L17 | **The compiler contract and the operator surface are the controller's resolution, not an owner decision.** The owner's words (#56) are code-first with proper MCP, per-tool policies and approvals, every operation audited (O10); what they resolve to — the compiler contract and its cap, the seventeen tools, the policy table, single-use browser-mode approvals — is this lane's, in L15 and L16. | The owner's words are #56's (O10); the resolution is #58's comment (`https://github.com/NevrLabs/strata/issues/58#issuecomment-7734174126`, from research #10). |
| L18 | **A static site's activation is a write pause.** While the control plane switches a static build's artifact — from the activate transaction to the finalise, seconds — every write transaction for that site waits up to 30 s, then is refused 503 with `Retry-After` (§2.2) — enforced by a trigger on every content table, so no write path skips it; the runner's staging and read-back (minutes) come first, outside it. **Without a crash the pause is seconds; a crash with the pause held leaves the site's writes at 503 until the lease expires — at most 15 minutes, the `switching` bound — and the reconcile then clears it.** | R3's own adjudication of its major 2: a per-site pause makes the mid-switch case impossible rather than detected, and it is the smaller design — the control plane is a static site's only writer (L11), so the write path and the activation are one process over one database; the marker state machine, its rollback branch and its closing transaction are gone. The owner sees the pause at approval: the seconds' wait, or a 503, on a static site's editor and ingest while a build activates — and, if the control plane dies mid-activation, 503s for up to 15 minutes. |
| L19 | **A reclassifying write is acknowledged only when its withdrawal is `done`** — the page 404 where it was served and the retained copies deleted. If the host cannot complete it, the write **fails** — 503 with `Retry-After`, the client retries — and the row stays `pending`, retried until it is `done`: the restriction never counts before the objects are gone (§2.2, §2.3, K5, K20, ST1). | #54: on reclassification the old objects must be **gone** — origin, aliases, caches, old releases — **before the restriction counts as effective** (K2). The earlier path acknowledged the write with the withdrawal pending after 30 s, which counted it while the old page was still served. The database's restriction still lands at the commit, so a failed acknowledgement never leaves the page public in the database; what fails is the acknowledgement, and the client retries. R5's sixth owner question, decided fail closed. |

### 0.4 Open items (each with its options and the trigger that closes it)

Nothing here is settled; the slice that needs one names it as a gate.

| # | Question | Options | Closed by |
|---|---|---|---|
| P1 | **The Cloudflare deploy from a Bun-only machine (#46c).** Wrangler under Bun hangs on `--version` and fails `types` (spike 46a); `deploy` is untested. | (a) the site's own CI (Node there, never on the user's machine); (b) the Cloudflare REST API from Bun — the three-phase asset upload, then `versions` + `deployments` (RESEARCH-04 §2.1); (c) the hosted runner. This document specifies `--target cloudflare` against the emitted `dist/server/wrangler.json` and that REST sequence, and leaves the executor to the slice (D1 in §11). | The #46c run on disposable Cloudflare resources (a worker name and a token scoped to it, from the owner); the owner chooses among (a)–(c) after it. No silent Node fallback. |
| P2 | **The dashboard's v0.8 scope (#45, provisional).** | Provisional: sites (create via provisioning, domain, sign-in, runtime, target), projects (source, prefix, compile step including the compiler editor, trigger), builds (runs, logs, deploy receipts), settings (operators, permissions, tokens); no billing, teams or analytics. Alternative: a merged surface with §12's panel. | The owner's answer on #45. The R5 slice builds the provisional scope and stops there. |
| P3 | **Does the repository's own toolchain (pnpm and Node in CI, `.github/workflows/ci.yml:25,63,119,259`, `deploy.yml:29`) move to Bun?** | Stay (CI keeps Node; the Bun matrix is added beside it — RESEARCH-09's estimate); or move (lockfile migration, scripts, guards, vitest pool, smoke, deploy). Not decided here either way. | The owner. Until then every Bun slice adds a no-Node CI job **beside** the existing gates and changes none of them. |
| P4 | **The Markdown twin's route, and whether a bearer may read it (#42, open).** | Default: `/docs/<slug>.md` on the cookie surface, the one 404 for hidden and missing, `Link: rel="alternate"` on the HTML; the bearer keeps reading Markdown through `/_strata/api/pages/<path>`'s `body_md`, and the twin route itself is not in bearer scope. If Astro 7's rest parameters take no suffix, `/_strata/docs/<slug>.md`. | A CI probe in the F1 slice (§11) decides the route shape; the bearer question stands as the default until the owner says otherwise. |
| P5 | **Retiring the legacy per-source bearer push** (`sync_sources.push_token_hash`, `migrations/0008_push_sync.sql:26`) for projects created before the cutover. | Keep it for those projects only (not creatable from v0.8's panel) and retire it at a named date; or retire at the cutover (every caller moves to workload identity first). | The owner, before X1 (§11): the default is the first, and X1 records which callers remain. |
| P6 | **The hosted runner** (a Bun child process in Docker; a Cloudflare Container) — in v0.8 or later. | Later (the default: it is an option, not the base, O7). | A user who cannot install Bun. Its design is RESEARCH-10 step 8 and RESEARCH-03 §4, unchanged. |
| P7 | **Does "OIDC only" (O12) permit the control plane to mint its own short-lived bearers after an OIDC login — the CLI's bearer (L12) and the per-build credential (L1) — or must the CLI present the IdP's own token?** | Provisional: the control plane mints them. "OIDC only" governs the login — no password, code or local account anywhere — and Strata is a token issuer for its own surfaces, not an OAuth authorization server (§8.3). Alternative: the CLI presents the IdP's own access token (a client registered for it at the installation's provider; the build credential then comes from the IdP too, or the runner's snapshot and ingest reads go back to the CLI bearer). | The owner's answer on #57 or this PR; until then the document specifies the provisional (L1, L12, §8.3). |
| P8 | **Does the no-purge rule (D-6, design §12.12) also bind the MCP call ledger `mcp_calls`, or may call logs age out?** | **Decided (owner, chat, 2026-12-16): retention is configuration, the MCP ledger included** — `AUDIT_RETENTION_DAYS` and `MCP_CALLS_RETENTION_DAYS`; unset or 0 = kept for the install's life (the default); set, a retention job per database inside a maintenance window, each run recorded where it ran (L6). | Closed by the post-merge amendment (L6, §4.1–§4.3, §8.3, N1, N3, C3). |
| P9 | **Does a classified draft or an old classified revision alone force server mode** (§2.2's strict predicate), or only published pages? | **Decided (owner, chat, 2026-12-16): published-only** — "public docs are statics; server-mode APIs only trigger when a user is logged in anyway, so it's easy to check when to go server mode." The test counts what the artifact emits: a published page that is not public forces server mode; a classified draft, history or archive does not (§2.2). | Closed by the post-merge amendment (§2.2, K20, ST1, the glossary). |

### 0.5 Vocabulary (binding)

**Site** — one deployable on one domain (`docs.domain.com`): one editor, one database, one reader
sign-in, one site code. **Project** — a content source and its compile step inside a site, mounted
at a path prefix (`docs.domain.com/X` is project X): a repository (push or pull), plain `.md`
uploaded, a WYSIWYG space, or any other source through a small TypeScript compiler; a project
carries its source, an optional compiler, never site code. **Control plane** (Strata) — the
dashboard, the registry, provisioning, the optional runner, and, for static sites, the editor, the
panel and every `/_strata/*` handler the site has (§1); one per installation, many sites. **Runner**
— the process that executes a build: `bunx @nevrlabs/strata build` on the user's machine, or the
hosted runner. **Ingest** — a project's compile step writing pages and files into the site's
database through `src/store/`. **Site build** — the Astro build of the site's code with its
projects' content as data (one per site). **Mode** — `static` or `server`, decided per build by the
compiler from the content (O3). **Operator** — a signed-in person or agent with control-plane
permissions (L5). **Generation** — the site database's monotonic counter, bumped by every
projection-visible change — published content, classification, attachment visibility, a `.md` twin,
a public file — never by a draft-only save (§4.2); a snapshot and a static build are each bound to
one, and a server build reads the database live and has none.

## 1. What Strata is in v0.8

Strata is a NevrLabs product and framework, used the way people use Docusaurus: an install is an
ordinary Starlight project that uses the plugin, and a site is built from its own code with its
projects' content as data. One Strata installation — the **control plane** — serves many sites.
The personal wiki `wiki.entelechia.cloud` is adopted in place as the first site (§10).

Three things change from v0.7's model and nothing else does: the deployable is the **site**, built
in one of two **modes**; content sources are **projects** namespaced inside the site's one
database; and the operations around them — provisioning, projects, builds, and the two executable
surfaces (site code and a project's compiler) — are **code-first over MCP** as well as in the
panel (O10). The K1–K15 controls keep their meaning; §9 re-scopes each and adds K16–K22.

```mermaid
flowchart LR
  RB["Reader browser"] -->|"HTML, Markdown twin, llms.txt"| S["Site server<br/>Astro + Starlight + Strata<br/>Cloudflare Worker | Bun"]
  S -->|"SQL via store/ only"| D[("Site database<br/>D1 | bun:sqlite")]
  S -->|"objects"| F[("Site files<br/>R2 | directory")]
  S -->|"OIDC"| I["IdP (any)"]
  GA["GitHub Action of a source repo"] -->|"OIDC workload token<br/>POST /_strata/sync/push"| S
  S -->|"cron | timer: pull"| GH["GitHub API"]
  ED["Editor (inside the site's server)<br/>static site: served by the control plane"] --> S
  OP["Operator | agent"] -->|"OIDC session | bearer + mcp_binding"| C["Control plane<br/>dashboard, registry, provisioning, runner<br/>Cloudflare Worker | Bun process"]
  C -->|"SQL via registry/ only"| R[("Registry<br/>D1 | bun:sqlite")]
  C -->|"Cloudflare operator token"| CF["Cloudflare API<br/>D1, R2, Worker, domain"]
  C -->|"per-site GitHub write credential: commit"| REP[("Site and project repositories")]
  C -->|"site operator token<br/>/_strata/admin/*"| S
  S -->|"site operator token<br/>/_strata/c/registry/*"| C
  RN["Runner<br/>bunx @nevrlabs/strata build<br/>local | hosted"] -->|"checkout"| REP
  C -.->|"start; inputs; receipt"| RN
  RN -->|"snapshot | compile output via the control plane"| C
  RN -->|"s3 | cloudflare | docker"| H["Static host | SSR Worker | container"]
```

**What runs where.** One rule: every `/_strata/*` handler belongs to the process that holds the
site's database binding — the site's server in server mode; the control plane in static mode, where
it holds `SITE_<ID>_DB` (L11) — and everything that writes the site's database does so through
`src/store/`, inside that process (K1). In server mode the site's server holds every reader route,
the editor, the ingest endpoints (push, upload, compile), the pull timer and the audit retention
(L6). In static mode the site has no server: the control plane runs those handlers against the
site's database — the push and upload routes under `/_strata/c/sites/<id>/…` (§6), the snapshot
export, the compile (§8.2), write pause and the activation in process (§2.2), and the pull and the
audit retention in the control plane's own timer (§6.3, L6); the static *output* contains no
handler. The control plane always holds the registry, the dashboard, provisioning and the MCP
route. The runner (the build runner) holds a scratch directory, the site's code, and nothing else
(§7.4). The diagram above shows server mode.

**Modes.** A build is `static` only when the compiler proves every page public (§2.2); otherwise
`server`. Server mode keeps today's whole control set: visibility in SQL, byte-identical 404s,
`private, no-store`, audit on read. Static mode is the public-only path with the exceptions of §2.3.

**Formats.** Every page is HTML and Markdown (O16): the twin `<page>.md` carries the visible
page's `body_md` with a small frontmatter (`title`, the canonical HTML URL, `level` only if
authorized), through the same `Reader`, `getPage` visibility and canonicalisation as the HTML
(`src/store/pages.ts:32-41`), the one 404 for hidden and missing, and `Link: <twin>; rel="alternate";
type="text/markdown"` on the HTML. `llms.txt` is built per request from the pages the reader can
see (`listPages`, `src/store/pages.ts:44`), `private, no-store`, one audit row per GET. In static
mode `llms.txt` is a fixed anonymous list of the public pages (§2.3). `robots.txt` and `ai.txt`
are never access controls.

## 2. The two runtimes and the two modes

### 2.1 Runtimes behind adapters

The same Strata code serves both; an install picks its runtime at provisioning (O2, O6).

| Concern | Cloudflare (today's install) | Bun (self-host) |
|---|---|---|
| Process | Workers, `@astrojs/cloudflare`, `output: 'server'` (`astro.config.mjs:13-18`) | `src/bun/adapter.js` + `src/bun/entry.ts` over `Bun.serve` + `app.render`; not `@astrojs/node` (spike 46b-2) |
| Content data | one D1 database (`wrangler.jsonc:12-19`) | `src/store/bun-db.ts`, a D1-shaped facade over `bun:sqlite`; `src/store/` untouched (spike 46b-1) |
| Attachments | one R2 bucket (`wrangler.jsonc:20`) | `src/store/bun-files.ts`, a private non-symlink tree keyed by digest |
| Bindings | `env` from `cloudflare:workers` | `src/store/bun-env.ts` exports the same names |
| Migrations | Wrangler's ledger (`d1_migrations`) | `src/store/bun-migrate.ts` (`strata_migrations`, name + checksum) |
| Scheduled tick | the Workers cron trigger (`wrangler.jsonc:22`, `src/worker.ts:11` for the wiki; provisioned for every server site, §3.2 step 6) — pull per source row, audit retention (L6); a static site's tick in the control plane's cron trigger | an in-process 10-minute timer (RESEARCH-09 §7) with the same two jobs; a static site's tick in the control plane's timer (§6.3) |
| Secrets | Worker secrets | the site's `env` file (L13) |
| Read audit | awaited inline (O13; `src/plugin/http.ts:32` changes) | awaited inline (the spike's fallback, now the rule) |
| Site addressing | a custom domain per site, or a path prefix (RESEARCH-04 §4) | the domain or prefix the reverse proxy routes |
| Control plane | a Worker with the registry D1 | a Bun process with `<data>/registry.db` |
| Deploy | `--target cloudflare` (P1) | `--target docker` (the image built in B3) |

**One database, one runtime.** A site database is migrated by one runtime's ledger. The Bun
ledger does not read Wrangler's (`SPIKE-46b-db.md`, divergences), so moving an existing D1 database
to Bun is not in v0.8; the first site stays on Cloudflare (§10). The Cloudflare install is
unchanged: the Bun files are additive, `astro.config.mjs` keeps Cloudflare as the default adapter
(`STRATA_ADAPTER` unset) and fails on an unknown value.

### 2.2 Static eligibility: the compiler proves it, then binds the build to a generation

A static file cannot run a permission check, so static is legal only when nothing the artifact would
emit is classified — **the published projection** (P9, decided): a published page that is not public
forces server mode; a classified draft, history or archive is never emitted and does not count. The
bearer API cannot prove that (one path per GET, agent clearance capped at
`src/auth/claims.ts:66-68`), so the proof is a **whole-site decision over a complete snapshot**,
taken in a Reader-gated store operation on the process that holds the site's database (§1) — never
in the CLI, a browser, or a sequence of agent requests (RESEARCH-09, static rules; owner-direction,
static eligibility review).

```sql
SELECT EXISTS(SELECT 1 FROM pages p JOIN revisions r ON r.id = p.published_revision_id
              WHERE p.status = 'published' AND r.level > 1)
    OR EXISTS(SELECT 1 FROM attachments a JOIN pages p ON p.id = a.page_id
              WHERE p.status = 'published' AND p.published_revision_id IS NOT NULL
                AND a.level > 1) AS requires_server;
```

- Before the query: every page's head pointer resolves to one of its own revisions, and so does
  every published pointer a page has — a never-published draft has none
  (`src/store/write.ts:213-216`) and that is not a defect; every level is an integer within the
  configured ladder, every attachment's owner is valid. A missing head pointer, a published pointer
  that resolves to nothing, an invalid level, a truncated or inconsistent snapshot, or an unknown
  content shape stops the build — **never** a blank public site. An empty snapshot is positively
  attested.
- `requires_server = 1` → server, whatever target was asked. `0` with a validated complete input →
  static-eligible. The test is exactly "is any published thing non-public?" (P9, the owner's
  decision): a published page whose published revision is above level 1, or that carries an
  attachment above level 1, is `requires_server`; drafts, non-published revisions and archived pages
  are not emitted by the static build and do not count. The server-mode APIs only ever answer a
  signed-in reader, so a draft's classification never reaches a file.
- The snapshot is the **anonymous published projection only**: path, title, order, description,
  status, `body_md`, the index-source flag, asset references; no drafts, history, audit, sessions,
  operator data, raw database or keys. Raw Markdown twins and asset URLs are checked for private
  references as well as HTML.
- **The generation binds a static build to its snapshot.** The export runs in one read transaction,
  records the site's `generation` (§4.2) and a SHA-256 over the canonical snapshot; the build
  carries both in its receipt and in `builds.generation` (static builds only). A reclassification,
  unpublish, archive, source removal or file revocation bumps the generation.
- **Static activation is a write pause** (L18). The control plane holds a static site's database
  (L11), so the write path and the activation are one process over one database and the
  cross-process ordering problem disappears. **The artifact is staged before any pause**: the staged
  copy is non-serving and owned by construction (§7.3 step 4), so nothing waits while it uploads. In
  order: (1) The runner **stages** the artifact without traffic — minutes, no pause held — **tagged
  with the build id at creation** and carrying its **version witness** `/_strata/build-id` (below),
  reads back the **staged** artifact, never a live page (§7.3 step 4), and reports it with its
  identifiers (`POST /_strata/c/registry/builds/<id>/staged`): the version id, the prefix or the
  digest. (2) `POST /_strata/c/registry/builds/<id>/activate` (the CLI's bearer, L12) compares the
  artifact's digest with the receipt's — a mismatch is refused — **takes the site's lease** (§4.1:
  one `site_lease` row per site in the registry, a compare-and-set with expiry; no Durable Object;
  held → 409, which the CLI retries with backoff, bounded by the activation deadline), **runs the
  reconcile first** — every lease holder does — and runs **the pause** on the site's database, in
  process (§1), as **one conditional
  `UPDATE site SET publishing_build_id = ? WHERE generation = ? AND publishing_build_id IS NULL`**
  (D1 has no interactive read-then-write), `changes` checked: 1 → the pause is held; 0 → read why,
  no pause held by this attempt — the generation moved → the candidate is `stale`, the staged
  artifact is discarded and the control plane re-queues the build (below); a pause already held by a
  live activation → 409; a pause whose holder's lease has expired → cleared by this attempt, which
  now holds the lease, and the `UPDATE` retried once. (3) From the pause until the activation ends,
  **every write transaction for that site waits** — the control plane's ingest, upload, compile
  relay, panel edits and pull — up to 30 s, then refuses 503 with `Retry-After`; the pause is
  enforced in the database (§4.2), so no write path skips it. (4) The control plane **reads back the
  staged bytes itself, on every host** (§7.3 step 5 — the runner's read-back is the runner's receipt
  against its own artifact, not the control's), (5) **records the deploy first** — a `deploys` row,
  `kind = deploy`, `state = switching`, with the host's version id and `actor_sub`; the build goes
  `switching` with it — (6) **switches** (deploys the version, moves the prefix to the serving one,
  routes the image), (7) **reads back the live artifact** and (8) **finalises** the row and the
  build `active` and clears the pause and the lease. **The pause is seconds**: the control plane's
  own steps (4)–(8); the lease's TTL is the `switching` bound, renewed at each step. A failure
  before the switch: the row and the build go `failed`, the staged artifact is discarded, the
  previous deployment keeps serving and the pause clears. **A switch that errors or times out may
  have landed**: the host's deployment state is read before deciding — the candidate live → the
  activation continues at the live read-back; only a host that says the previous version is serving
  is treated as before the switch. A live read-back that fails after the switch: **the row and the
  build go `failed` first**, then **the previous serving version is redeployed under the held
  pause** — safe, because no write landed — and a redeploy that fails is retried under the held
  pause; the artifact is discarded, the pause clears when the redeploy has landed. Because no write
  can land between the record and the switch, and every other write that forbids a page carries its
  withdrawal durably (next bullet), **no rollback can restore a forbidden page**. Two guards end
  what a crash leaves, both in the control plane, at its start and on its timer: **every lease
  holder — the activate, the withdrawal worker, a rollback, the reaper — runs the reconcile first**,
  then its own step. The **reconcile** reads the host for a `switching` deploy row past the
  **activation deadline, 15 minutes** (a lane value, measured from the row's last state transition):
  the recorded version serving **and a live read-back that passes** → `active`; anything else →
  `failed`, the previous serving version redeployed, the artifact discarded, the pause cleared; a
  `failed` row whose candidate is still serving → the redeploy it owes; it also runs every `pending`
  withdrawal row and its record (next bullet) and clears what a lease's dead holder left. The
  **reaper** then acts only on a build **`staged` with no deploy row of any kind for that build —
  `switching`, `active` or `failed`** — a build becomes the record's subject at the record, so the
  reaper's predicate excludes it from then on and it never touches a build that has one — past the
  same deadline, measured from its last state transition: `failed`, its staged artifact discarded,
  the pause cleared if one is held; the next activate then takes the pause, and the ended build's
  late report is refused as `stale`. The same timer, not the reaper's predicate, ends a **`running`
  build with no report past L1's six-hour credential cap**: `failed` — it can no longer re-mint, so
  cannot ingest — and what it staged is discarded by the build id. **Orphans.** An artifact is
  tagged with the build id at creation — a Cloudflare version annotation (`workers/tag`), the object
  prefix `staging/<build-id>/`, an image label — and the reaper lists by that tag to discard it; a
  never-reported artifact (a runner that died after the upload) is cleaned by the host's own rule:
  Cloudflare, unreferenced versions by age; an object store, a lifecycle rule on the staging prefix;
  Docker, untagged images by age. **The version witness.** The candidate carries
  `/_strata/build-id`, containing the build id — a file the runner writes into the artifact at
  staging, after step 3's verification: the one `/_strata/*` path an artifact carries, and a file,
  never a handler. **The read-back — staged and live — must return the candidate's witness**; one
  that does not is **inconclusive** and is retried until the deployment propagates, bounded by the
  activation deadline, and never recorded. G-46c proves the witness and the Version-URL refusal.
- **A projection-visible write during the build makes it `stale`, and it is re-queued** (NOTE 14's
  livelock, bounded; a draft-only save does not — §4.2). Such a write that lands before the activate
  moves the generation, so step (2) finds it unequal: the candidate is `stale`, its staged artifact
  is discarded, and the control plane re-queues the build with a fresh snapshot — at most three
  times in a row; a fourth `stale` waits for the next trigger and the dashboard shows it.
- **Withdrawal is a named control** (K2, K5, G-withdrawal). For a static site the control plane is
  the only writer. A write that forbids a page — a level raised, unpublished, archived, on any write
  path — **commits the intent with the change**: a `withdrawals` row in the site's database (§4.2),
  in the **same transaction** as the forbidding write — **written by an `AFTER` trigger on `pages`
  and `attachments`, no app code** — naming the page, the generation, the state `pending` and the
  page's **key list**: the HTML path, its `.md` twin, the public files it contributes (K10) and its
  attachment objects. No write path can forget it — not chunked ingest (`batched()`,
  `src/store/sync.ts:103`), not the standalone writers (`createAttachment`,
  `src/store/attachments.ts:41`) — so a later chunk refused by a pause leaves the earlier chunks'
  intents standing. The control plane's **withdrawal worker** runs each row after its commit: it
  takes the site's lease (§4.1, so it never crosses a live activation), **runs the reconcile first**
  — every lease holder does — **reads the serving version only after taking it**, deploys the
  version without the page, and retries with backoff until the read-back is 404; **`done` means the
  404 read-back and the deletes confirmed** — the page gone from every retained version, prefix or
  image (below). The handler runs it inline after the commit and waits up to 30 s (a lane value);
  **the write is acknowledged only when the withdrawal is `done`** — the page 404 where it was
  served and the retained copies deleted (L19). **If the host cannot complete it, the write fails**:
  503 with `Retry-After`, the client retries, and the row stays `pending`, retried by the worker and
  by the start-up reconcile until it is `done`; a retry lands idempotently and resumes the
  withdrawal before it answers. The control plane **alerts** on a row `pending` past 5 minutes (a
  lane value) — on the dashboard (§3.4) — until it is `done`. **A reader gets the page until the
  withdrawal completes** — it was public when the write began — and the restriction counts only when
  the objects are gone (L19): the database's restriction lands at the commit, the public copy
  follows, and the write is not acknowledged until it has. The act is recorded as a `deploys` row of
  `kind = withdrawal` naming the version without the page, with `actor_sub` (the write's actor) —
  **in the registry: `pending` at the commit** (the registry's own transaction, immediately after
  the site's; a row that reaches the worker or the reconcile without a record gets one `pending`
  first), **`active` at the 404 and `done` after the deletes**; every record the rollback rule
  orders by sits in that one database, and the reconcile runs a record left `pending` from the
  deploy and one left `active` from the deletes (§4.1). The pause makes the mid-switch case
  impossible; withdrawal handles every other case. **The inventory is full depth**: the page is
  removed from *every* retained version, prefix or image layer holding it — listed by the page's
  key, never "the previous one" — the serving deployment, its aliases and caches and every staged
  copy of the site (a staged copy is discarded by the activation's own failure path or by the
  reaper, and a withdrawal discards every one it finds — the write that caused it made each
  `stale`). Per host: Cloudflare — a new version **minted from the receipt's path → hash manifest
  minus the page's key** (the same content-addressed blobs, no re-upload) is deployed; a version's
  manifest is the whole mapping, so "if a request for that file reaches B, Cloudflare treats it as a
  missing asset, even if it has a cached copy from A" (Static Assets) — **the new deployment, not a
  deletion, removes the page**; then every version that held it is deleted (hygiene, and it closes
  the rollback path; undeleted, a version is kept 30 days unless deployed or among the 100 newest,
  and an operator may roll back to any of the 100 newest — RESEARCH-04 §2.2); a Worker that answers
  404 for the path is not enough for static assets, whose bytes stay with their version until it is
  deleted; what the edge cache does with a copy after the switch is G-withdrawal's to prove on a
  disposable Worker name — a static asset is served
  `Cache-Control: public, max-age=0, must-revalidate` by default (`_headers` can override it) and
  the zone's cache-purge API is not in §3.2's least-scope token — and a read-back that finds a
  cached copy makes the mutable pages `no-store` (§2.3 allows it) and adds Cache Purge to the token.
  An object store — the serving prefix copied to a new one minus the page's key, the alias moved,
  the CDN invalidated, every earlier prefix that held it deleted. Docker — a new image layer that
  overrides the page's path with the one 404 file the host rules serve, the container replaced,
  every earlier image that held it deleted. **Rollback never restores past a withdrawal**
  (`owner-direction.md`, publication review): **the latest completed withdrawal is the newest `done`
  withdrawal record by `activated_at`** (the moment of its 404); a rollback may target only a deploy
  record at or after it that is serving — `active`, or `done` for a withdrawal — and earlier than
  the one being replaced; the target is the newest such, and **the withdrawal's own record
  qualifies** (its manifest lacks the page); if there is none, the site is rebuilt, never restored.
  **Rollback is an operation**: it takes the site's lease (§4.1), runs the reconcile first and
  re-checks the target at decision time.
- **Server deploys have no fence.** A server build's artifact carries code only — content is read
  live from the site's database — so a server deploy activates on the digest and the migrations
  (§7.5) alone: no generation (`builds.generation` is NULL), no pause, no withdrawal; it serialises
  on the registry's lease (§4.1) for its record and switch; the `deploys` row is still recorded
  `switching` before the switch and finalised after it. The cutover (§10 step 6) is a server deploy.
  A server ↔ static flip is not designed here: during it the old server binary writes until it is
  replaced — the trigger refuses a paused write from it too, but as its raw error, not the 503 — an
  implementation item for ST1.
- A published change in a static site therefore **re-queues the build** (the SSR rule "content never
  triggers a build" holds for server mode only — RESEARCH-07's recommendation, narrowed by #41): a
  projection-visible change that lands during a build makes it `stale` and re-queues it (above); a
  draft edit builds nothing and waits for the next trigger (O8, §6.1). Reclassification in static
  mode additionally **withdraws** the old public objects — from the commit, durably, until the page
  is 404 and the retained copies are deleted; the write is acknowledged only then (L19; §2.3,
  K2/K5).

### 2.3 The static exceptions — public static pages only (O15)

| Control | Server mode (unchanged) | Static mode, public pages | Test that fails without it |
|---|---|---|---|
| **K12** read audit | every top-level body read is audited, awaited inline, on both runtimes (O13) | **no read audit** — the host's access log is the record; nothing confidential is read | the static build's *output* contains no `/_strata/*` handler (a static site's own handlers run in the control plane, §1) and the server build's smoke proves the inline audit (a failing trigger refuses the read) — ST2, B2 |
| **`llms.txt`** | request-time, reader-filtered, audited per GET | a fixed anonymous list of the public pages, from the same snapshot; `no-store` or a short `max-age` | a classified page's path appears in no static `llms.txt`; a server-mode `llms.txt` lists only the reader's pages — ST2, F1 |
| **K5** caching | `private, no-store` on everything but hashed assets (`src/plugin/middleware.ts:27`) | mutable pages (HTML, twins, `llms.txt`) cache briefly or go `no-store` **at the host**; hashed `_astro/*` immutable; a purge on every publish and on every reclassification — the **withdrawal** of §2.2, a `deploys` row; old public objects **gone from every retained version, prefix and cache — before the write is acknowledged** (L19): the write is acknowledged only when the withdrawal is `done`, and a host that cannot complete it fails the write (503) while the row is retried until it is (K2) | the withdrawal is proved by a read-back and the deletes (404 at the origin and at the alias, the retained copies deleted, after a reclassification — **before the write is acknowledged, never with the row `pending`**; a withdrawal not `done` within 30 s → the write fails 503 with `Retry-After`, the `withdrawals` row `pending` and retried until it is `done`, a retry resumes it; a control plane killed between the commit and the withdrawal leaves a `pending` row the start-up reconcile runs) — ST1, ST3, G-withdrawal; a host that cannot withdraw a page from every retained version refuses managed publication (`--target` fails closed) |
| **K2** | hidden and missing are one 404 | vacuous only for a genuinely public set with no stale copies: the emitted set is the anonymous projection (§2.2) | the emitted file list equals the snapshot's paths, one 404 file, no `/_strata/*`, no SSR artifacts — ST2 |

Nothing else is excepted: K1 and K3 hold at export and render (one visibility set, one sidebar),
K4 at render (the §8 headers from the host's `_headers`, not imaginary middleware), K10/K13 on any
file host (only verified anonymous level-1 objects of published parents under a reserved public
file namespace, or refuse files and require server hosting), K6–K9, K11, K14, K15 stay on the
editor and the server. Static bytes never authorize.

### 2.4 Where the editor lives (O4)

- **Server mode:** inside the site's server, as today (`src/plugin/index.js:108-111`); no route
  split, no second deployable. It writes the site's database through `src/store/write.ts`.
- **Static mode:** the site has no server, so the **control plane** serves the editor, the §12 panel
  (L11) and the site's `/_strata/*` handlers (§1) under `/_strata/c/sites/<id>/…` against the site's
  database — the one case where two deployables share a database: on Cloudflare the site's D1 is
  bound to the control-plane Worker as well (the binding is added at provisioning and the control
  plane is redeployed, a receipt step); on Bun the control plane opens the site's `db.sqlite` (WAL,
  one writer at a time: the control plane is the site's only writer because the site has no server).
- **Sessions and origin.** Sessions stay in the site's database (`sessions`,
  `migrations/0001_init.sql:49`); the control plane resolves the site from the URL before any
  session read, so a cookie minted at site A's editor, presented at site B's editor path, is looked
  up in B's database and is a miss — anonymous. The `__Host-` cookie is the control plane origin's;
  every editor POST is same-origin (K8, `src/auth/http.ts:3`); the OIDC redirect URIs for a static
  site are on the control plane's origin. A save in a static site is a draft until the next
  trigger's build; a publish is a trigger (O8, §6.1) — the write is live in the database, the public
  files are not.
- The near-WYSIWYG editor itself is another lane (`RESEARCH-02-editor.md`; v0.7 §8's slot stands).

## 3. The control plane

### 3.1 Shape

One deployable per installation: on Cloudflare a Worker (`src/control/worker.ts`) with the
registry D1 (`REGISTRY`) and, per static site, a `SITE_<ID>_DB` binding; on Bun a process
(`src/control/entry.ts` on the same `Bun.serve` adapter as B2) with `<data>/registry.db`. It
reuses `src/auth/*` for its own OIDC sign-in (operators, L5; O12) and the §8 headers. Its routes:

| Prefix | Auth | Serves |
|---|---|---|
| `/_strata/c/login`, `/callback`, `/logout` | OIDC BFF, as the site's (`src/auth/routes/*`) | the operator's session; `/login` takes the CLI's `code_challenge` (L12), and `/callback` — the IdP's one registered redirect URI — binds the one-time code to it before the browser is sent to the loopback |
| `POST /_strata/c/cli/token` | the loopback's single-use one-time code **and its `code_verifier`** (L12) — a code whose verifier does not hash to the bound challenge is refused and spent; no cookie, no bearer | mints the CLI's bearer (audience `strata-cli`, one hour, renewable while the OIDC session lives — L12) |
| `/_strata/c/` and `/_strata/c/sites/<id>/…` | cookie session, `site:create`/`site:admin` | the dashboard (R5) and, for static sites, the §12 panel and the editor (L11); every write of a static site waits under an activation's pause (§2.2); the site's ingest routes are the next row's (§1) |
| `/_strata/c/sites/<id>/sync/push`, `/admin/upload` | the GitHub workload token on the push (K19); an editor session with `page:write`, same-origin, on the upload (K8) | a static site's ingest routes (§6.2, §6.4): the site's own handlers, run by the control plane against the site's database (§1) |
| `/_strata/c/json/…` | cookie session (same-origin POSTs, K8) | the dashboard's data |
| `/_strata/c/registry/*` | **bearer only**, one kind per route (K7): a site's `OPERATOR_TOKEN` (L2), the CLI's bearer (audience `strata-cli`, L12), a build credential (audience = site + build id + the build's project, L1) or — on `site-builds` alone — the site repository's GitHub workload token (`audience=strata://<site-host>`, `sub` = `sites.push_subject`, K19); cookies never | the service API: project projection, the site-repository push (§6.1), credential release, build rows and the build credential, snapshot relay, compile relay, activation (the staging report and the activation; the pause, the staged read-back, the record, the switch and the finalise are the control plane's own steps, §2.2) |
| `/_strata/mcp` | **bearer = an agent token + `mcp_bindings`** (§8.3) | the operator MCP (C3–C6); cookies never accepted |

Per route, the bearer accepted is the narrowest that needs it: a site's token only on the routes a
site calls (`sites/self/events`, its pull credentials — §6.3); the CLI's only on the routes the CLI
calls (§7); a build credential only on its own build's snapshot read and ingest relay (L1); the site
repository's workload token only on `site-builds` (K19) — a token that fails K19's table is the one
404 before any bearer kind is told apart, a CLI bearer that verifies is the registry API's 401, a
token bound to a project its one 404; none of the other kinds on `/_strata/mcp` (K15).

The control plane holds no page content except transiently: a snapshot or a compile batch is
relayed to or from the runner and never stored (the receipt stores counts and hashes).

### 3.2 Provisioning (O6) and the operator token's custody (K16)

Creating a site in the panel (`site:create`) runs, in the control plane, as one **receipted
procedure** whose every step records the resource id it produced in the registry; a failed step
writes a `failed` receipt with the step's name and error category (never a secret, never a
response body that could carry one) and leaves no half-registered site (the `sites` row is written
last, with `provisioned_at`).

| Step | Cloudflare | Bun |
|---|---|---|
| 1. Database | `POST /accounts/{id}/d1/database` → `database_id` | `<data>/sites/<id>/db.sqlite`; migrations applied by the control plane now (`src/store/bun-migrate.ts`) and by the site server's first boot |
| 2. Files | `POST /accounts/{id}/r2/buckets` → bucket name | `<data>/sites/<id>/files/` |
| 3. Sign-in | an OIDC client on the installation's chosen provider, created by the operator or by API where the provider has one; issuer + client id/secret recorded (the secret as a registry secret, L4) | the same |
| 4. Site operator token (L2) | 32 random bytes; the plaintext sealed in `secrets` (kind `site_operator`, L4) and its SHA-256 in `sites.operator_token_sha256`; installed as the Worker secret `OPERATOR_TOKEN` (RESEARCH-04 §3: `secret_text` at deploy, or `wrangler secret put`) | written to the site's `env` (mode 0600) |
| 5. Site runtime secrets | `OIDC_CLIENT_SECRET`, `SESSION_SECRET` (≥ 32 chars, `src/auth/config.ts:30`) as Worker secrets; the `OIDC_*` vars in the generated config | the `env` file |
| 6. Worker / process | the first build deploys (D1); the receipt carries the version id; Version URLs are turned off once — the Worker's subdomain setting — `POST /accounts/{id}/workers/scripts/{worker}/subdomain` with `{enabled: <workers_dev>, previews_enabled: false}` (what Wrangler's `preview_urls: false` sends; `enabled` carries the site's `workers_dev` as it stands), read back; and a cron trigger for every server site, so the tick runs whether or not the site pulls (§6.3; v0.7's push-only entry had none — `docs/design-v0.7-sites.md:424`) | the service unit — the site server's in-process timer starts with it; the receipt carries the listening address |
| 7. Domain | `PUT /accounts/{id}/workers/domains` (custom domain; no wildcards — RESEARCH-04 §4), or a path prefix | the reverse-proxy route |
| 8. Migrations | the control plane applies them before activation (§7.5) | step 1 |
| 9. Register | the `sites` row with every resource id, `provisioned_at`, the receipt | the same |

**The Cloudflare operator token** is the registry's most privileged secret. It is created by the
owner with the least scope that passes the steps above on the chosen account — the calls are
D1 Write, R2 Write, Workers Scripts Write (deploy, secrets), Workers Domains (the custom-domain
call), and nothing for Zones beyond that — exercised once on disposable resources before it is
stored (v0.7's U6 rule, carried). It is sealed (L4), read only by the provisioning step and the
`--target cloudflare` hand-off when the control plane performs it (P1), and never enters a build
scratch, a command argument, a log, a receipt, a site's environment or the dashboard's JSON.

### 3.3 Secrets (O9, O11)

| Kind | Held by | Used by | Rotation |
|---|---|---|---|
| `cloudflare_operator` | registry | provisioning; the Cloudflare hand-off | replace + audit `secret_rotate`; the old value is gone |
| `site_operator` (sealed; its SHA-256 in `sites.operator_token_sha256`) | registry (`secrets`, L4) | the control plane → the site's admin routes, unsealed only by the call that uses it; the site → the registry API with its own installed copy, verified against the hash (L2) | mint again; install; audit |
| `oidc_client` (per site) | registry + the site's runtime (installed at provisioning/rotation) | the site's BFF | registry first, then the runtime; a mismatch fails sign-in closed (503, design §9) |
| `session` (per site) | the site's runtime only (never in the registry: it is not service-held) | cookie sealing | rotate = every session ends |
| `github_pull` (per source) | registry | the site's pull tick, fetched at tick start through `/_strata/c/registry/sites/self/sources/<id>/credential` and audited `credential_release` | replace + audit |
| `github_write` (per site) | registry | `src/store/registry/code-edits.ts` only, through its one unseal into `secrets.ts` — never a build (K22) | replace + audit |
| registry key (`STRATA_REGISTRY_KEY`) | the control plane's runtime | sealing (L4) | re-seal procedure, later lane |
| bearer keys (`STRATA_BEARER_KEYS`: a two-entry list of `kid:key` pairs — the current and the previous) | the control plane's runtime | signing the CLI's bearer and the build credentials (L12, L1; `jose`, HS256, the key's `kid` in every token) and verifying either entry | rotate by adding the new key as current and keeping the old as previous — both valid concurrently; drop the old once every token it signed has expired, one hour after the rotation |

A site's runtime therefore holds only its own OIDC client secret, its session secret and its
operator token; everything the *service* holds about many sites is in the registry (O9).

### 3.4 The dashboard (P2, provisional scope)

Modelled on Mintlify's dashboard (owner-direction). **Sites** (list; create → provisioning with the
step receipts; domain, sign-in, runtime, target; restricted mode; a link to the site's own panel in
server mode). **Projects** (per site: source kind and descriptor, prefix, compile step — the
built-in ingest or `strata/compiler.ts` with its editor (E1) — trigger, last ingest and build).
**Builds** (runs with phase, state and timestamps, the redacted log tail, deploy receipts, the
site's `pending` withdrawals — alerted past 5 minutes, §2.2 — and the activate action — a static
site's activation holds the write pause, §2.2). **Settings** (operators and their permissions,
tokens: MCP bindings, source credentials by name, rotation). No billing, teams or analytics. Members
and roles stay in the IdP (design §7 of v0.7: inviting belongs to the IdP's console).

## 4. Data model

Two databases per installation: the **registry** (one, control plane) and the **site database** (one
per site, as today plus the project dimension). Migrations are numbered, append-only and immutable
once applied in either — `ci.yml`'s "Migration history is immutable" job
(`.github/workflows/ci.yml:13`) covers both directories. The registry's live under
`migrations/registry/`, the site's under `migrations/` (today's `0001`–`0008`; `0009` and `0010` are
the admin panel's design's, `docs/design.md` §12.12 D-4 and §12.4, so v0.8's first is `0011`).

### 4.1 The registry (`REGISTRY`; `src/store/registry/` only, every function takes an `Operator`)

| Table | Key columns | Notes |
|---|---|---|
| `sites` | `id, slug UNIQUE, name, domain, runtime ('cloudflare'\|'bun'), target ('auto'\|'s3'\|'cloudflare'\|'docker'), repo (site code), push_subject, push_audience (the site's own repository, §6.1), home ('docs'\|'site'), restricted_mode ('hidden'\|'teaser'), db_ref, files_ref, oidc_issuer, oidc_client_ref, operator_token_sha256, provisioned_at, created_at` | `target` is the host, never the mode: `s3` takes static only, `cloudflare` and `docker` either mode, and `'auto'` leaves it to the runner's `--target`; `mode` is per build (`builds.mode`, O3), chosen by the compiler. `db_ref` is a D1 id or a file path; `files_ref` a bucket or a directory. `push_subject`/`push_audience` bind the site repository's Action the way `projects` binds a source's (K19, §6.1). The registry holds no content. |
| `projects` | `id, site_id, slug (path prefix), source_kind ('github_push'\|'github_pull'\|'upload'\|'wysiwyg'\|'compiler'), compiler_repo, compiler_path, compiler_commit, compiler_sha256, version, created_at` | `slug` unique per site and non-overlapping (L10). `compiler_*` are the last committed pin a build may read; `version` is copied onto the site's projection as `registry_version`, for the control plane's next re-projection; nothing on the site's request path compares it (L3). |
| `sources` | `id, project_id, kind, repo, ref, glob, path_prefix, push_subject, push_audience, credential_id NULL, last_ingest_at, last_commit` | One source per project in v0.8. `push_subject = repo:<owner>/<name>:ref:<ref>` (K19). Cursors and applied SHAs stay in the site's `sync_sources`; the registry mirrors only what the dashboard shows. |
| `builds` | `id, site_id, project_id NULL, kind ('ingest'\|'site'\|'deploy'), trigger ('push'\|'pull'\|'manual'\|'publish'\|'upload'\|'code_commit'), state ('queued'\|'running'\|'staged'\|'switching'\|'active'\|'failed'\|'refused'\|'stale'), generation (static builds only; NULL for a server build, §2.2), source_commit, compiler_commit, compiler_sha256, runner_version, runner ('local'\|'hosted'), mode ('static'\|'server'), log_tail, error_category, receipt_json, created_at, started_at, finished_at` | The build state of record (O7: build state lives in the registry): `running → staged → switching → active`, or `failed` or `stale` — the record step moves a `staged` build to `switching`, the finalise to `active`, a failed record to `failed` (§2.2). `log_tail` is bounded and redacted; `receipt_json` holds ids, counts and digests, never a secret. |
| `deploys` | `id, site_id, build_id NULL, kind ('deploy'\|'withdrawal'), state ('pending'\|'switching'\|'active'\|'done'\|'failed'), target, artifact_sha256, version_id, actor_sub, lease_epoch, receipt_json, activated_at, rolled_back_at` | A deploy's row (`kind = deploy`) is written `switching` **before** the switch and finalised `active` after it, or `failed` (§2.2); `actor_sub` is who acted — the CLI's operator for a deploy, the forbidding write's actor for a withdrawal (K12); `lease_epoch` is the lease epoch its holder wrote under (`site_lease`). The reaper acts on `staged` builds that have no row of any kind — `switching`, `active` or `failed` — and never on one that has; the start-up reconcile on `switching` rows and on `pending` or `active` withdrawal rows. `version_id` is the Cloudflare Worker version, the object prefix or the image digest — a rollback target only under §2.2's rule (never past a withdrawal). A `withdrawal` row (a page withdrawn from a static site, §2.2) has no build and names the version without the page: written `pending` at the commit, `active` at the 404 (`activated_at`), `done` after the deletes, and the reconcile runs a `pending` one from the deploy and an `active` one from the deletes; **the latest completed withdrawal is the newest `done` withdrawal row by `activated_at`** — every record the rollback rule orders by is in this one database. |
| `site_lease` | `site_id (one row per site), holder, epoch, expires_at` | The **lease** that serialises an activation, a withdrawal and a rollback on a runtime with no in-process lock (a Worker has many isolates); no Durable Object. **One row per site (O17).** **In the registry for both modes** — the control plane always has it; the pause and `generation` live in the site's database, static sites only (§4.2) — so a server deploy serialises on it and needs no pause. Taken by a compare-and-set with expiry, one statement with a `changes` check — `INSERT INTO site_lease (site_id, holder, epoch, expires_at) VALUES (?, ?, 1, ?) ON CONFLICT(site_id) DO UPDATE SET holder = excluded.holder, epoch = site_lease.epoch + 1, expires_at = excluded.expires_at WHERE site_lease.expires_at < ?` — an expired lease is free; a live one answers 409 to an activate (which the CLI retries, bounded by the activation deadline) and makes a withdrawal wait. **Its TTL is the `switching` bound — the activation deadline, 15 minutes — renewed by the holder at each step** and released at the end, so a dead holder's lease ends with the deadline; **every holder — the activate, the withdrawal worker, a rollback, the reaper — runs the reconcile first**, and what a dead holder left is the reconcile's (§2.2). **A fencing epoch**: `epoch` increments at every take, and a holder's writes name it: each renewal and each `deploys` transition is one conditional `UPDATE … WHERE epoch = ?` with `changes` checked, a holder whose renewal changes nothing stops before its host action, and the pause's set and clear are each one conditional `UPDATE` a holder makes only for its own build — so a stale epoch is refused and a zombie holder, one that resumed after its lease expired, cannot act. |
| `secrets` | `id, site_id NULL, project_id NULL, kind, name, ciphertext, key_version, created_at, rotated_at, revoked_at` | Sealed (L4); no plaintext column. |
| `operators` | `sub PRIMARY KEY, name, perms_json, created_at` | Control-plane permissions (L5). |
| `sessions` | `id_hash PRIMARY KEY, sub, clearance, perms_json, refresh_enc, id_token_enc, access_exp, refresh_lock_until, expires_at, name` | R2's (`0003_operator_sessions.sql`, §3.1 543–545): the operator's BFF session in the one database the control plane holds (L14) — the site's `sessions` columns (`migrations/0001_init.sql`, `0007_session_name.sql`), `src/auth/sessions.ts` reused unchanged. `src/auth/*` keeps reading it through `env.DB`; the control plane's `DB` and `REGISTRY` name the same database. The K1 exception (`docs/design.md` §7, K1) carries unchanged: `src/auth/sessions.ts` touches only `sessions`, before any Reader exists; a Worker deployment aliases the two bindings to one database (X1). |
| `cli_codes` | `code_hash PRIMARY KEY, challenge, session_id_hash, sub, perms_json, expires_at` | R2's (`0003_operator_sessions.sql`, L12): the CLI's one-time codes. Keyed by sha256(code) (the plaintext is never stored), bound to the PKCE `challenge`, the issuing session's `id_hash`, the `sub` and the bearer's `perms_json`; `expires_at` is Unix epoch seconds; spent by one `DELETE ... RETURNING` on every outcome (D4). |
| `mcp_bindings` | `id, issuer, client_id, sub, site_ids_json, perms_json, created_at, revoked_at` | §8.3. Changed only from the panel, audited. |
| `mcp_calls` | `id, at, actor_sub, client_id, binding_id NULL, site_id NULL, project_id NULL, tool, policy, status, error_type, approval_id NULL, args_digest, duration_ms, build_id NULL, trace_id` | One row per call; retention is configuration (L6) — kept for the install's life unless `MCP_CALLS_RETENTION_DAYS` is set; the triggers admit the end-of-call `UPDATE` and a `DELETE` only inside the maintenance window; no arguments, no results. |
| `mcp_approvals` | `id, at, actor_sub, binding_id, site_id, project_id, tool, args_digest, context_json, status ('pending'\|'approved'\|'denied'\|'cancelled'\|'expired'\|'consumed'), expires_at, decided_by, decided_at, consumed_at` | Claimed by one conditional `UPDATE` (§8.3). |
| `registry_audit` | `id, at, actor_sub NULL, site_id NULL, action, status, detail_json, trace_id` | The control plane's own audit table (§4.3): the site's `audit` columns (`at`, `actor_sub`, `action`, `detail_json`) plus `site_id`, `status` and `trace_id`; the same two append-only triggers as `migrations/0001_init.sql:78-84`, under the K12 guard. |
| `maintenance` | `id (one row), purging INTEGER NOT NULL DEFAULT 0` | The **retention window** (L6): the append-only triggers on `mcp_calls` admit a `DELETE` only while `purging = 1` — an absent row refuses one — which only the retention job sets, inside its own transaction; the migration inserts the row and a trigger refuses its deletion (C3's test: a delete refused with the row at 0 and with the table emptied by hand). |

The registry is never read by a site's request path (L3) and never bound to a site's Worker except
through the one service API (§3.1). A site's `projects` projection (§4.2) is authoritative at the
site until the control plane rewrites or deletes it: `project.configure` re-projects before it
answers, a deleted project's row goes with it, and that deletion is the fail-closed revocation — a
push for it gets the one 404. No `registry_version` is compared on the site's request path.

### 4.2 The site database — today's tables plus the project dimension

Today's schema is `docs/design.md` §4 (`pages`, `revisions`, `attachments`, `sessions`, `audit`,
`sync_sources`, `migrations/0001_init.sql`, `0008_push_sync.sql`). v0.8 adds:

- **`projects`** (the projection, L3): `id, slug UNIQUE, source_kind, push_subject, push_audience,
  push_token_hash (legacy, P5), compiler_repo, compiler_path, registry_id, registry_version,
  created_at`. Written only by the control plane — through `POST /_strata/admin/projects`
  (operator token, L2) in server mode, in process for a static site (§1) — and rewritten or
  deleted only by it (L3): the row is authoritative at the site until then, its deletion is the
  fail-closed revocation, and no `registry_version` is compared on the site's request path.
- **`site`** (one row): `id, registry_site_id, restricted_mode ('hidden'|'teaser'), home, generation
  INTEGER NOT NULL DEFAULT 1, publishing_build_id NULL`. `publishing_build_id` is the **write
  pause** of a static site's activation (§2.2), set and cleared by the control plane alone, each one
  conditional `UPDATE` with `changes` checked (a holder clears only the pause it set); `generation`
  is bumped by every **projection-visible** change — published content, classification, attachment
  visibility, a `.md` twin, a public file — and by nothing else: a draft-only save does not. **An
  `AFTER` trigger on every content table decides, not app code** (a `WHEN` clause comparing the
  row's before and after; a `sync_sources` cursor move alone is not a content write), so no write
  path can forget it and none can widen it. The pause is read by a `BEFORE` trigger on the same
  tables — `pages`, `revisions`, `attachments`, `sync_sources`, `projects`, never `sessions` or
  `audit` — firing **on INSERT, UPDATE and DELETE**, which raises while it is set, so a paused write
  is one refused batch (nothing of *that batch* lands) and no write path clears it; a chunked path's
  earlier chunks landed, each with its own `withdrawals` row (§2.2).
- **`withdrawals`**:
  `id, page_id, generation, state ('pending'|'done'), keys_json, created_at, done_at`. The durable
  intent of a withdrawal (§2.2), committed **in the same transaction** as the forbidding write —
  **written by an `AFTER` trigger on `pages` and `attachments`, never by app code**: a published
  page that stops being public (unpublished, archived, its published revision raised above level 1,
  deleted), or an attachment of a published page that stops being public (its level raised,
  deleted). `keys_json` is the page's **key list** — the HTML path, its `.md` twin, the public files
  it contributes (K10), its attachment objects — the inventory the worker withdraws (§2.2). The
  control plane's worker and the start-up reconcile run every `pending` row until the read-back is
  404 **and the deletes are confirmed** (`done`, §2.2); its `deploys` record (§4.1) is written
  `pending` at the commit and follows to `done`; the actor is that record's, not this row's.
- **`maintenance`** (one row): `id, purging INTEGER NOT NULL DEFAULT 0`. The **retention window**
  (L6) for the site's `audit` table: `audit_no_delete` (`migrations/0001_init.sql:82-84`) gains
  `WHEN (SELECT purging FROM maintenance) IS NOT 1` — an open window admits a delete and an absent
  row refuses one (NULL is not 1) — so only the retention job, which sets `purging = 1`, deletes
  and writes its `audit_purge` row in one transaction, can delete, and only rows older than
  `AUDIT_RETENTION_DAYS` when it is set; unset, nothing is ever deleted (D-6's default). The
  migration inserts the row (`id = 1, purging = 0`) and a trigger refuses its deletion. The job is
  the control plane's timer for a static site and the site's own tick for a server site (§1).
- **`project_id`** on `pages`, `revisions`, `attachments`, `sync_sources` (NOT NULL, FK to
  `projects`) and nullable on `audit` (site-level rows carry none). `pages` uniqueness becomes
  `(project_id, path)`; `revisions` `(project_id, page_id, base_revision_id)`; the pull and push
  unique indexes on `sync_sources` lead with `project_id` (`migrations/0008_push_sync.sql:43-49`).
  Attachments keep `r2_key` unique and gain the project in their key prefix.
- **The namespace rule** (RESEARCH-05, written for a shared database and applied here to the
  project dimension): every store function resolves the project from the page row it already
  reads, never from a submitted path, header or token; every join and subquery equates the
  project on both sides; every insert carries the project from its scoped parent; every batch
  guard and conflict is scoped. A row of another project behaves exactly like absence: same
  status, headers, body and JSON as the corresponding miss, no read audit, no 409
  (K2). **L10** makes the assignment a function of the path (longest matching prefix).
- **Readers do not carry a project.** Clearance, permissions and the ladder stay per site (O5);
  a reader sees every project's pages their clearance allows. The project is a namespace for
  ownership and ingest, not a compartment (compartments stay "later", design §11).

**Migrations for the first site** (§10): `0011_projects.sql` (`0009` and `0010` are reserved by the
admin panel's design, `docs/design.md` §12.12 D-4 and §12.4) creates the root project (empty
prefix), one project per existing `sync_sources` row (its `path_prefix` becomes the slug; an empty
prefix joins the root), stamps `project_id` on every existing row by that rule, adds the constraints
and the `generation` and `publishing_build_id` columns with the pause trigger (`BEFORE`), the
generation trigger (`AFTER`), the `withdrawals` table and its trigger (`AFTER` on `pages` and
`attachments`, §2.2), the `maintenance` table and the window clause on `audit_no_delete` (L6).
Existing pages keep their ids, paths and levels. The migration is written so each prefix is
old-code-compatible (the old binary may run between the migrate and the deploy — v0.7 §2.6 rule 5):
the new columns are added with defaults that the old code ignores, the pause trigger fires only
while `publishing_build_id` is set — which nothing sets until the control plane does — the
generation trigger bumps on the old binary's projection-visible writes too, which nothing reads
until the control plane does — the `withdrawals` trigger writes rows on the old binary's forbidding
writes too, which nothing runs until the control plane does — and the `(path)` uniqueness is
replaced in the same migration.

### 4.3 Audit rows v0.8 adds (same table, same append-only triggers, `migrations/0001_init.sql:78-84`)

`project_create`, `project_configure`, `project_project` (the projection), `project_trigger`,
`site_settings_change`, `teaser_view`, `llms_view`, `compile_import` (per page, in the ingest
batch), `source_upload`, `source_pull`, `build_queued`, `build_run`, `build_snapshot` (one per
export, with the generation and digest), `code_commit` (site or compiler: repo, commit sha, diff
hash, files count, approval id), `secret_rotate`, `credential_release`, `site_provision` (per step).
**Registry writes are recorded in the registry** — K12's rule, the row in the same transaction and
the same database as the change; a registry write never leans on a site's `audit` table:

| Registry write | Recorded in (same transaction) |
|---|---|
| `site_provision` (per step, §3.2); `sites.create` (registration only, R2) | `registry_audit` — `site_provision`, `site_register` |
| `project.create`, `project.configure` (the site's own `audit` keeps the projection's `project_project`), `project.trigger` and the panel's trigger — the `builds` row they write | `registry_audit` — `project_create`, `project_configure`, `project_trigger`, `build_queued` |
| the `site-builds` route's `builds` row (§6.2) | `registry_audit` — **`site_code_push`** (site, the repository and ref of the verified `sub`, the commit) |
| `secret_rotate`, `credential_release` (§3.3) | `registry_audit` — the same names |
| `mcp_bindings` created or revoked (§8.3) | `registry_audit` — `mcp_binding_change` (the binding id, the sites and permissions changed; never a token) |
| an approval's decision (§8.3) | its `mcp_approvals` row — status, `decided_by`, `decided_at`; no second row |
| every MCP call | `mcp_calls` (L6) |
| a static site's activation and withdrawal | `deploys` — the `switching` → `active`/`failed` row and the `withdrawal` row (`pending` → `active` → `done`), each with `actor_sub` (K12); the site's `withdrawals` row is the intent, written by its trigger (§2.2) |

Every write's row is written in the same transaction as the change it records, every audited read's
in the transaction that reads (K12); the K12 guard (`scripts/guards.mjs:39-45`) extends to
`mcp_calls` — no `DELETE` outside the maintenance window, no `UPDATE` outside the end-of-call
statement (L6) — and `registry_audit`. The retention delete is the **one** `DELETE FROM audit` the
guard admits, by file and statement text (N3's retention function in `src/store/audit.ts`); every
other is still reported (a fixture line), and the trigger stays the control (§4.2).

## 5. Identity

- **OIDC only, every surface (O12).** Readers, editors and operators sign in through the site's
  provider; the control plane through the installation's. No password, email-code or local
  account exists anywhere; agents get tokens from the IdP, never a person's login. The BFF,
  refresh, logout and bearer rules of design §5 are unchanged (`src/auth/*`).
- **Clearance and permissions** stay one claim mapping (design §5, `src/auth/claims.ts:71-92`).
  v0.8 adds the permissions of L5; an agent's clearance cap is unchanged
  (`src/auth/claims.ts:66-68`), and an agent's permissions are the token's ∩ its MCP binding's
  (§8.3) — a claim never widens a binding.
- **Restricted pages: hidden or teaser, per site (O12, L7).**

| Setting | Listings (sidebar, search, prev/next, `llms.txt`) | A direct visit | The body | Audit |
|---|---|---|---|---|
| `hidden` (default — K2 today) | no trace | the one 404, byte-identical to missing | never | none (nothing was read) |
| `teaser` | the page's **title and level**, marked with the level, for a published page whose published level is above the reader | **403** with the Restricted page: title, level, the sign-in link — nothing else | never | one `teaser_view` row per GET and per `HEAD` (the same 403, the same existence), awaited inline (K12) |

  In teaser mode the listing is the same visibility query plus one more select of `{title, level}`
  for published, non-archived pages above the clearance; a draft, an archived page and a page of
  another project the reader may not see stay absent. The Restricted page's bytes are checked
  against a seeded canary in the body (the test). K1 (SQL), K5 (`private, no-store`) and K12 are
  unchanged; the setting exists in server mode only (a static site is all-public). A change of the
  setting is `site_settings_change` and is a control-plane action (`site:admin`), projected like
  the projects. A teaser view of a page of one project reveals nothing of another.

- **Agents on the control plane.** An MCP caller presents the IdP access token as a bearer (verified
  by `verifyBearer`, `src/auth/bearer.ts:212-273`) **and** must hold an `mcp_bindings` row for its
  `(iss, client_id, sub)`: effective permission = token perms ∩ binding perms; no binding → the 401
  challenge, indistinguishable from an invalid token (fail closed). Cookies are never accepted on
  `/_strata/mcp` or `/_strata/c/registry/*`; the CLI's bearer (audience `strata-cli`, minted after
  its loopback login, L12) is verified the same way, against its own audience, on
  `/_strata/c/registry/*` only (K7 extended, §9). The single global legacy `OPERATOR_TOKEN` is
  accepted nowhere new; a site's own `OPERATOR_TOKEN` (per site, L2) is accepted on
  `/_strata/c/registry/*` only, as the service credential, and never on `/_strata/mcp` (K15).

## 6. Sync and triggers

### 6.1 What starts what (O8)

| Source | Trigger | What runs |
|---|---|---|
| A repository (push) | a push from the repository's own GitHub Action, authenticated by **GitHub OIDC workload identity** | the project's ingest (§6.2); in a static site the site build follows |
| A repository (pull) | the cron / timer tick | the project's ingest; the same follow-up |
| Any project | a manual trigger in the panel (`project.trigger`, `build:run`) | the same |
| A WYSIWYG space | **publish** (today's `publishRevision`, `src/store/write.ts:299`) | the same |
| A plain `.md` upload | the upload itself (§6.4) | the same |
| A project with a compiler | any of the above for its source | the compile (§8.2) then the ingest; the same follow-up |
| A basic Markdown edit (save) | nothing | live on save in server mode; a draft in a static site until the next trigger |
| Site code change (a commit) | a push to the site's repository: its Action sends a workload-identity token bound to the **site** to `POST /_strata/c/registry/site-builds` (K19 extended, §6.2) and the control plane writes the `builds` row (`trigger = 'push'`) and `registry_audit` `site_code_push` (§4.3); or a panel code edit (E1, `trigger = 'code_commit'`) | a site build, both modes; no ingest |

Per project: a trigger recompiles the project that changed, never its siblings. Per site: the site
build runs after a static site's trigger and after a code change in either mode; in server mode a
content change builds nothing. Every change that queues a build — a project's trigger in a static
site (its ingest, §6.2–§6.4), a site-code commit (a push or a panel edit), a manual trigger — writes
a `build_queued` audit row and notifies the control plane
(`POST /_strata/c/registry/sites/self/events`, L2, from the site's server; in process for a static
site, §1), which writes the `builds` row and its `registry_audit` row (§4.3); the runner picks it up
(§7). A basic Markdown edit queues nothing in either mode (O8). A static build made `stale` by a
projection-visible write during its run is re-queued by the control plane, bounded (§2.2).

### 6.2 Push: GitHub OIDC workload identity (K19)

The per-source bearer token is superseded for new projects (#41); the legacy hash stays only for
projects created before the cutover (P5). A project row carries either `push_subject` or
`push_token_hash`, never both.

- **The caller** is the repository's own Action: `permissions: id-token: write`, it requests the
  token from `ACTIONS_ID_TOKEN_REQUEST_URL` with `audience=strata://<site-host>/<project-slug>`, and
  sends `POST /_strata/sync/push` with `Authorization: Bearer <token>` and the same JSON body as
  today (`{head, files}` and `finish`, ≤ 50 files and ≤ 8 MB per request,
  `src/plugin/routes/push.ts:32,94`) — to the site's server in server mode, to the control plane's
  `/_strata/c/sites/<id>/sync/push` in static mode (§1). The reusable workflow
  `.github/workflows/sync.yml` gains this as a new major input; existing callers keep their pin
  (P5). **The site's own repository** pushes the same way (K19 extended): its Action's token has
  `audience=strata://<site-host>` and the same `sub` shape, bound to the `sites` row
  (`push_subject`, `push_audience`, §4.1); it calls `POST /_strata/c/registry/site-builds` — the one
  route that admits this bearer kind (§3.1, K7); the control plane verifies it with the table below
  and writes the `builds` row (`kind = 'site'`, `trigger = 'push'`, `source_commit = head`) and its
  `registry_audit` row `site_code_push` (§4.3), in one transaction; the order is K19's: a token that
  fails the table is the one 404 before any bearer kind is told apart, and only a token that
  verifies but is of another kind — a CLI bearer, an operator token — gets the registry API's 401
  (K7).
- **Verification, on both runtimes, with `jose`** (present, `package.json:36`): fetch GitHub's
  discovery document and JWKS (`https://token.actions.githubusercontent.com/.well-known/jwks`),
  cached per isolate/process for 10 minutes as `src/auth/oidc.ts:33` does for the IdP; require
  `iss = https://token.actions.githubusercontent.com`, `aud` = the bound `push_audience` — the
  project's on `/_strata/sync/push`, the `sites` row's on `site-builds` —
  `sub = repo:<owner>/<name>:ref:<ref>` equal to the bound `push_subject` **exactly** (no pattern),
  `exp`/`nbf` within 30 s, `iat` within 15 minutes (L8), `alg` = the JWK's, `kid` known; strict JSON
  parsing as the bearer path does (`src/auth/bearer.ts:35`). The repository and ref the `sub` names
  are bound to the project **in the panel** (O9) and projected (L3).
- **Fail closed**: any failure is the one 404 an unknown route gets — the same bytes as a missing
  route, no 401/403, no audit row naming the token, nothing parsed (the K15 shape). The order is
  fixed on every route that admits a workload token, `site-builds` included: a token that fails
  verification is the one 404 **before any bearer kind is distinguished**, so the 401 is never a
  token-kind oracle; only a token that verifies and is of another kind gets the registry API's 401
  (above). A verified token then runs today's push handler unchanged: ownership guards, K14,
  idempotent hashes, `upsertRepoPage`, finish rounds.
- The site-to-project mapping lives in the site's `projects` row, so the push route never reads the
  registry (L3) — in static mode the control plane reads its own projection; the control plane
  re-projects on every `project.configure` and deletes the row with the project (the fail-closed
  revocation).

### 6.3 Pull: kept (O9, #43 reversed)

Today's reconcile (`src/sync/reconcile.ts`, cap `MAX_SYNC_BATCH = 50`, `src/store/sync.ts:25`, fetch
budget 45, `src/sync/github.ts:22`) runs on the site's **scheduled tick** — the Workers cron
trigger, provisioned for every server site (§3.2 step 6; N3 gives the push-only entry
`src/push-worker.ts` its `scheduled` handler), or the Bun server's in-process timer — per source
row, none for a push-only site; the same tick runs the audit retention whenever
`AUDIT_RETENTION_DAYS` is set, whatever the site's sources (L6). For a static site both run in the
control plane's cron trigger or timer, one tick per static site (§1).
Changes: the `installationId` moves from a Worker secret onto the source row (`migrations/0008`'s
`sync_sources` gains `installation_id`; RESEARCH-07 §1a), the credential (`GITHUB_APP_ID`,
`GITHUB_APP_PRIVATE_KEY`, the installation id) is a registry secret per source fetched at tick start
— through the registry API (§3.3) from a site's server, read from the registry directly when the
tick runs in the control plane (§1) — and held in memory for the tick only; `syncConfig`
(`src/sync/reconcile.ts:41`) is built from the fetched values instead of `env`. One scheduler per
site (one cron trigger; one timer), skip if busy, stop and drain on shutdown.

### 6.4 Upload, WYSIWYG, manual trigger

- **Upload** — `POST /_strata/admin/upload` (editor session with `page:write`, same-origin, K8; the
  control plane's `/_strata/c/sites/<id>/admin/upload` for a static site, §1) and, through MCP,
  `source.upload` (C4): ≤ 50 files, ≤ 8 MB, the import path's validation (`importPages`,
  `src/store/import.ts`, `MAX_IMPORT = 50`, `:9`), all-or-nothing, audited as the operator import
  is. The source kind is `upload`; its project's prefix is the namespace.
- **WYSIWYG** — the editor's save and publish (`edit-write.ts`), unchanged; a WYSIWYG space is a
  project with source kind `wysiwyg` and no external credential.
- **Manual trigger** — `POST /_strata/c/json/sites/<id>/projects/<pid>/trigger` (panel, `build:run`)
  and `project.trigger` (MCP): writes the `builds` row (`trigger = 'manual'`) with its
  `registry_audit` rows (`project_trigger`, `build_queued`, §4.3) and runs the project's ingest as
  the push would — in the site's server, or in the control plane for a static site (§1) — from the
  source's current head (a repository source fetches its head through the pull credential; an upload
  or WYSIWYG project re-ingests nothing and, in a static site, queues only the site build).
  Rate-limited per project (one queued build of a kind at a time; a second request returns the
  existing row).

## 7. The build

### 7.1 The command and the package (O7)

`bunx @nevrlabs/strata build` — one scoped package on npm, published with the first tagged
release (#55), with `"bin": {"strata": "./cli/bin.ts"}`; `files` gains `cli/`. The bare `strata`
on npm is another project's (`RESEARCH-09` §6), so the one line is never `bunx strata`. Pins are
per site (`projects`/`sites.repo` + the generated config's package version). Bun is the only
runtime and package manager the CLI runs: `bun install --frozen-lockfile --ignore-scripts
--no-env-file` in the scratch, Astro's bin invoked explicitly (`bun ./node_modules/astro/bin/astro.mjs
build`, as spike 46a did). The CLI never executes a package resolved by fallback.

```text
strata login                                   # OIDC loopback (L12); a bearer for the control plane
strata build --site <slug> [--target s3|cloudflare|docker] [--runner local]
strata build status <build-id> | log <build-id> | receipt <build-id>
```

### 7.2 Inputs, resolved outside the site's code

The trusted parent (the CLI) resolves, from the control plane with its own bearer
(`GET /_strata/c/registry/builds/<id>`, L12), before any site code runs: the site id and its code
commit, the pinned `@nevrlabs/strata` version, the ladder and `home`, the origin/base, the requested
target, the project set (a compiler's source credential is released once beside them, audited
`credential_release` — §8.2); in server mode, the generated runtime config (bindings, `OIDC_*`
names, no secrets). Content for the Astro build comes from a **generation-bound snapshot export** or
a **whole git checkout at one commit** — never the bearer API, which cannot prove the site
all-public. The site's code is a checkout of `sites.repo` at `source_commit`; a project with a
repository source is compiled from the same commit the ingest read (the `builds` row's
`source_commit`), and a mixed-source site needs the snapshot, since one git source cannot certify
it. With the inputs resolved the CLI asks for the build's **build credential**
(`POST /_strata/c/registry/builds/<id>/credential`, L1) — still with its own bearer; the audience,
site + build id + the build's project, is known from the first call — a bearer accepted only while
the build is `running` and the credential unspent: minted for one hour, re-minted **with the CLI's
own bearer** on expiry while the build runs, six hours at the most, bound to the site, the build id
and the build's project, and spent when the build's ingest succeeds (L1). Only then, in static mode,
is the **snapshot** with its generation and digest (§2.2) read, **with the build credential**, from
the process that holds the site's database (§1): the site's `GET /_strata/build/snapshot` through
the control plane's relay (`GET /_strata/c/registry/builds/<id>/snapshot`), or the control plane's
own export for a site that has no server. One order, three steps: resolve with the CLI's bearer,
mint with the CLI's bearer, then read the snapshot and relay the ingest with the build credential
only. The CLI's own bearer is used after the inputs for exactly four things — issuing the build
credential, status, the receipt and activation (the staging report of §7.3 step 4 and the activation
of step 5) — and for nothing else.

### 7.3 The runner's steps (RESEARCH-09's CLI contract, restated as the rule)

1. **Scratch.** A fresh private directory per build: the site's code at the commit, the pinned
   package tarball or immutable source, the required `bun.lock` (its presence is checked; frozen
   mode alone is insufficient without one). No inherited shell environment, no `.env*`, no
   `.dev.vars*`, no credential-bearing config, no `.git` of the control plane.
2. **Install and build.** `bun install --frozen-lockfile --ignore-scripts --no-env-file`, then
   `Bun.spawn` with fixed argv, explicit cwd and a minimal environment. A missing native dependency
   fails the build; install scripts are never enabled. The compiler's mode decision (§2.2) selects
   the plugin's static or server branch; the runner sets `STRATA_ADAPTER` from the mode and the
   target, never from the site's code.
3. **Verify the output** before any credential is loaded: paths validated, no symlinks, no source
   maps, no SSR artifacts in static output, no private fixtures, no reserved `/_strata/*` path, no
   file outside the asset manifest (K21; `SPIKE-46b-http.md` divergence 3 is the model: Bun serves
   only manifest files, Workers Static Assets serves any file in `dist/client`). Record pins, the
   generation (static only), mode, target and checksums in the receipt outside the public tree.
4. **Stage, read back, report** — both modes, **before any pause**, with the target's credential
   loaded only now and only in the trusted process and the artifact **tagged with the build id at
   creation**: `s3` — upload the allowlisted `dist/client` objects under
   `staging/<build-id>/<random>/`, a prefix the bucket policy or the CDN denies and whose name is
   unguessable (static only; a server build refuses before any upload), read back through a signed
   URL only the control plane's credential mints; `cloudflare` — the `versions` upload with no
   deployment (the assets-only Worker version for static (`assets.directory = dist/client`, host
   policy via `_headers`) or the SSR Worker version with both trees and the emitted
   `dist/server/wrangler.json` — P1 names the executor), its annotation `workers/tag` the build id:
   a version that belongs to no deployment is not routed, and no version has a URL of its own
   because **Version URLs are off** — the Worker's subdomain setting —
   `POST /accounts/{id}/workers/scripts/{worker}/subdomain` with
   `{enabled: <workers_dev>, previews_enabled: false}`, what Wrangler's `preview_urls: false` sends
   (`wrangler@4.173.1` `deploy-helpers/src/triggers/deploy.ts:1118-1133`) — set once at provisioning
   (§3.2 step 6) and never a version upload's attribute — so the runner reads the staged version
   back as the API returns it (id, bindings); its **bytes** are read by the control plane at step 5,
   once the version is in a deployment; `docker` — the image pushed by digest, untagged, labelled
   with the build id and not routed, read back by running that digest locally: a static image
   (nginx, host rules) or the Bun server image with `dist/server`, `dist/client`, the entry and a
   mounted data volume. No credential or database in a layer; a staged artifact reports its version
   id, prefix or digest, never "live", and the runner reports it
   (`POST /_strata/c/registry/builds/<id>/staged`) — minutes, with every write of the site still
   landing. **Every target also carries the version witness** `/_strata/build-id` — the build id, a
   file the runner writes into the artifact after step 3's verification, the one `/_strata/*` path
   an artifact carries (§2.2). A report for a build the control plane has already ended (reaped,
   failed or `stale`) is `stale`, and what it staged is discarded by the build id (§2.2).
5. **Activate — the write pause** (§2.2), **static builds only**, with the CLI's bearer:
   `POST /_strata/c/registry/builds/<id>/activate` compares the artifact's digest with the receipt's
   (a mismatch is refused), takes the site's lease (§4.1, in the registry for both modes; held →
   409, which the CLI retries with backoff, bounded by the activation deadline), runs the reconcile
   first — every lease holder does — and runs the pause on the site's database, in process — one
   conditional
   `UPDATE site SET publishing_build_id = ? WHERE generation = ? AND publishing_build_id IS NULL`,
   `changes` checked: an unequal generation → `stale`, the staged artifact discarded, the build
   re-queued, no pause held; the pause already held → 409, or its holder's lease expired → cleared
   here and the `UPDATE` retried once. With the pause held — seconds, the lease renewed at each step
   — the control plane **reads back the staged bytes on every host**: `s3` through the signed URL;
   `cloudflare` by deploying the candidate **at 0 % beside the serving version** and requesting the
   site's own path with `Cloudflare-Workers-Version-Overrides: <worker>="<version-id>"` — bytes, no
   Version URL, no second credential (an override selects only a version in the current deployment,
   0 % included); `docker` by running the digest — and **each read-back must return the candidate's
   witness** (`/_strata/build-id`, the build id): one that does not is **inconclusive** and retried
   until the deployment propagates, bounded by the activation deadline, never recorded; then
   **records the deploy first** (the `deploys` row `switching`, with the version id, the prefix or
   the digest and `actor_sub`; the build `switching` with it), then **switches** (deploys the
   version at 100 %, moves the prefix to the serving one, routes the image) — **a switch that errors
   or times out may have landed, so the host's deployment state is read before deciding**: the
   candidate live → on to the live read-back; only a host that says the previous version is serving
   is before the switch — then **reads back the live artifact** (witness included), then
   **finalises** the row and the build `active` and clears the pause and the lease. A failure before
   the switch — the read-back, the record, the switch — fails the row and the build, discards the
   staged artifact (the version taken out of the deployment and deleted, the prefix deleted, the
   image deleted), leaves the previous deployment serving and clears the pause. A live read-back
   that fails after the switch: the row and the build go `failed` **first**, then the previous
   serving version is redeployed under the held pause (safe — no write landed), a redeploy that
   fails is retried under it, the artifact discarded. A server build's activation has no pause: the
   digest check, the migrations (§7.5) and the record-then-switch of this step, serialised on the
   registry's lease.
6. **Remove the scratch** on success and on failure, after the artifact has been handed off.
   The receipt is the registry's; the scratch holds nothing worth keeping.

### 7.4 The credential boundary (K21)

No bearer, git or App key, registry token, Worker secret, deploy key or cloud credential is ever
written to the scratch, a command argument, the output or the log. The generated Wrangler config,
paths, account, routes, bindings, build hooks and image context are validated against the trusted
inputs **before** a credentialed operation. Site code and compilers run with no deploy credential,
no registry credential and no sibling site's data in their environment (§8.1). The build credential
(L1) stays in the trusted parent's memory for its build's snapshot read and ingest relay, and the
CLI's bearer stays in the CLI's own store (mode 0600) and is passed to no child. On the user's own
machine the enforceable claim is "no credential and no secret file in the build step's environment
or arguments": the user's own files are not fenced against code the same OS user runs, and hard
network isolation there is not claimed (RESEARCH-10 UNVERIFIED 1). The hosted runner, when it
exists, is where the claim is a container's.

### 7.5 Migrations before activation

A deploy that carries a migration applies it before activation, against the site's database, with
v0.7 §2.6's rules carried: immutable names, the ledger consulted, no-migration releases verify the
ledger, each prefix old-code-compatible. On Cloudflare the control plane runs `d1 migrations apply`
(REST or Wrangler per P1) with the operator token; on Bun the control plane is the migrator — it
applies them to the site's `db.sqlite` before a server site's new process boots, and directly for a
static site, which has no process (§1). A failed migration stops before the switch; the previous
deployment keeps serving.

## 8. The two executable surfaces: site code and a project's compiler

Content (Markdown) is data and never executable; MDX in stored pages stays a non-goal. Two
surfaces are executable at build and may be written from the panel or by an agent over MCP: the
**site's code** (Starlight config, components, MDX — O11) and a **project's compiler**
(`strata/compiler.ts` — O10). Both follow one rule: a permission, an audit row, a commit, and no
deploy credential in the step (K17).

### 8.1 The trust table (K17, K22)

| | **Site code** (Starlight config, components, MDX) | **Project compiler** (`strata/compiler.ts`) |
|---|---|---|
| Who may edit | `site:code` (the site's owner/admin); every other editor sees the theme read-only; agents the same through a binding | `project:code`; content writers read-only; agents the same |
| Panel write | cookie + same-origin POST with `site:code` (K8) | cookie + same-origin POST with `project:code` |
| MCP write | `site.code.write` — **approval** policy | `project.write_compiler` — **approval** policy |
| Commit path | a commit to the **site repository** through the per-site `github_write` credential, compare-and-set on the expected commit; never an uncommitted buffer | a commit to the **project repository** through the same class of credential, compare-and-set |
| Audit row | `code_commit`: actor, site, commit sha, diff hash, files count, approval id; the build that compiled it links by receipt | `code_commit`: actor, project, commit sha, file sha256, diff hash, approval id; the ingest receipt records commit + hash + runner version |
| Where it runs | the site Astro build's scratch: pinned toolchain, the site's code, all its projects' content as data, locked dependencies | the runner's compiler sandbox: a child with a scrubbed environment, the compiler file, the source snapshot, and a fetch broker that holds the credential |
| Can reach | its scratch; package installs (locked, frozen, scripts off) | the snapshot, `ctx.pages`/`ctx.files`, `ctx.fetch` through the broker (source-host allow-list, broker-injected credential) |
| Cannot reach | deploy credentials, the registry (no credential in its environment; a network claim only on the hosted runner), the build credential (the trusted parent holds it in memory), sibling sites, the operator token; the CLI's bearer not in its environment or arguments — the sandbox's claim where one exists (the scrubbed child, the hosted runner's container), and on the user's own machine the OS user's 0600 store, an environment property of that user that site code of the same user can read (§7.4); packaging rejects `/_strata/*` and non-manifest artifacts | deploy credentials, registry rows and secrets, sibling projects and sites, the filesystem outside the scratch, host env, the source credential and the build credential (broker- and parent-held), hosts outside the allow-list |
| Kill switch | permission revoked; commit reverted; the build refuses reserved paths and non-manifest files | permission revoked; compiler commit reverted or removed; fail-closed on `api`, import, cap, timeout |

A binding is a permission (RESEARCH-05): site code runs inside the site's server with that site's
bindings, so **a site's code is reviewed code** — the owner's own sites; customer-supplied code
stays out of scope until an isolated rendering design exists (#48 (a), a release condition). The
two-site acceptance of RESEARCH-05 — replay site A's cookie, agent JWT, operator and push tokens
at site B; a swapped binding and an unknown host refused — runs before site 2 exists (§11, R4).

### 8.2 The compiler contract (O10, L17, K18)

**Home and pin.** `strata/compiler.ts` at the project's source repository, default export. A
project without a repository (an upload, a WYSIWYG space) has no compiler. There is no registry
copy and no panel-stored buffer; a panel or agent edit is a commit (§8.1) and a build compiles the
committed file only. The build receipt records `compiler_commit`, `compiler_sha256` and
`runner_version`; the file declares `api: 1` and the runner refuses any other value before
executing a line, and refuses every runtime `import` in the file (a type-only import of
`@nevrlabs/strata/compiler` is allowed): no dependency resolution, no install in the compiler
path. Widening to dependencies is a later lane.

**Where it runs.** In the runner's sandbox, as a step of the project's ingest, separate from the
site build: a child process with fixed argv, a scrubbed environment, a fresh cwd holding the
compiler file and the source snapshot, a 300 s timeout and a memory cap; the parent runs the **fetch
broker** — the child's `ctx.fetch` posts `{url, method, headers, body}` to it, the broker enforces
the source descriptor's host allow-list (panel-configured, never compiler-declared), injects the
source credential and relays the response. The credential is a registry secret per source (§3.3),
released to the trusted parent with the build's inputs (§7.2, audited `credential_release`), handed
by it to the broker before the compile step runs, and never written anywhere.

```ts
// strata/compiler.ts — the project's default export. No runtime imports.
// The types live in '@nevrlabs/strata/compiler' (type-only import allowed).
export interface Compiler {
  readonly api: 1;                                   // checked before the file runs
  compile(ctx: CompilerContext): Promise<void>;      // throw to fail the whole compile
}
export interface CompilerContext {
  readonly source: {                                 // non-secret; resolved before the write pause
    readonly kind: 'github' | 'upload';
    readonly name: string;                           // "owner/name" or the upload label
    readonly commit: string;                         // immutable sha, or the upload tree's hash
    readonly files: ReadonlyMap<string, Uint8Array>; // every selected file at that commit
  };
  readonly pages: { put(path: string, page: PageInput): void };   // source-relative paths
  readonly files: { put(path: string, file: FileInput): void };   // attachments of those pages
  fetch(url: string, init?: { method?: 'GET' | 'HEAD'; headers?: Readonly<Record<string, string>>; body?: string }):
    Promise<{ status: number; headers: Readonly<Record<string, string>>; text(): Promise<string>; bytes(): Promise<Uint8Array> }>;
  log(...values: readonly unknown[]): void;          // bounded, redacted; the log tail
}
export interface PageInput {
  readonly title: string; readonly body_md: string;  // Markdown as data, never MDX
  readonly level?: number; readonly order?: number; readonly description?: string; readonly draft?: boolean;
}
export interface FileInput { readonly bytes: Uint8Array; readonly type?: string }  // ≤ 1 MB; sniffed by the trusted side
```

**Output through the ingest.** Everything the program puts is validated by trusted code before one
write: the page path is derived with the existing pure helpers (`normalizePrefix`,
`pagePathFromRel`, `isIndex`, `canonicalPath`, `hasPercentEscape`,
`src/sync/reconcile.ts:67-81,173`, moved to `src/sync/content.ts` so the compiler path imports no
store); `title` non-empty, `level` an integer within `1..top` (absent = top, as `resolveLevel`,
`:157`), body ≤ 1 MB (`src/store/import.ts:11`), description ≤ 1000; **any two puts that derive one
page path (`x.md` and `x/index.md`) are a compile error**; a file is accepted only for a page of the
same compile, magic-sniffed by trusted code, stored under the project's private namespace. The write
is the import's shape — validate every entry, then one transaction with the page, revision, audit
and pointer statements per entry (`src/store/import.ts:80-118`) — capped at
`MAX_COMPILE_PAGES = MAX_IMPORT = 50` (L15); exceeding the cap is a compile error, not a partial
write. Each page writes a `compile_import` audit row carrying the source commit and the compiler
hash, in the batch.

**All-or-nothing (K18).** A throw, a syntax error, an `api` mismatch, an import, a timeout, a cap
overflow, a duplicate, an invalid level/path/size, a broker refusal or a failed ingest writes
**nothing** — no page, revision, attachment or half audit. The log tail carries the program's
redacted lines and a diagnostic (path and line only); a failure never echoes file bodies. The
compile never publishes to the site: it feeds the project's ingest; in static mode the site build
follows (§6.1).

**Transport.** The runner posts the validated batch to the control plane
(`POST /_strata/c/registry/builds/<id>/ingest`, ≤ 8 MB, the build credential, L1), which relays it
to the compile — in server mode the site's `POST /_strata/admin/compile` with the site's operator
token (L1; K15's route: the one 404 when unset or wrong), for a static site **in process, with no
route**: the control plane calls `src/store/compiler-ingest.ts` directly against the site's database
(§1). It runs against the site's database either way and answers the counts and the audit ids; the
control plane writes them into the receipt.

### 8.3 The operator MCP surface (O10, L17)

**Transport and auth.** One JSON-RPC 2.0 Streamable HTTP route, `POST /_strata/mcp`, answering
`application/json` (SSE only if a client requires it — a gate, §12): `initialize`,
`notifications/initialized`, `tools/list`, `tools/call`; sessions by `mcp-session-id`. Bearer only
(§5); `bearerScope` (`src/auth/index.ts:145`) gains the MCP and registry prefixes; an invalid or
unbound token gets `401` with `WWW-Authenticate: Bearer resource_metadata="…"`. No new dependency:
the JSON-RPC subset is written directly (`jose` and `markdown-it` are the only runtime dependencies,
`package.json:32-38`). OAuth 2.1 metadata/DCR is deferred: Strata is a token issuer for its own
surfaces — the CLI's bearer and the build credential (L12, L1) — not an OAuth authorization server
(no metadata, no DCR); agents send the IdP's bearer.

**Policy is a server table**, never code a compiler or site writes: tool name → `{permission,
policy: read | write | approval}`. The handler runs only after: valid bearer → binding includes
the site → permission held → (for `approval`) a consumed, matching approval. One gate.

| Tool | Policy | Permission | What it does |
|---|---|---|---|
| `site.list` | read | binding | the sites this token is bound to: id, name, the last build's mode, domains, project ids — never secrets |
| `site.get` | read | binding | one site: the last build's mode, projects, `home`, last build and receipt summary, site code revision |
| `site.code.read` | read | `site:code` | the site's committed file list at its current revision (no binary inline) |
| `site.code.write` | **approval** | `site:code` | commit a complete site file list to the site repository via `github_write`, CAS on the expected commit; audit `code_commit` |
| `project.get` | read | binding | config, source descriptor (secret refs redacted), compiler pin, last ingest |
| `project.create` | write | `project:code` | a registry project row (and its projection); audited `project_create` |
| `project.configure` | write | `project:code` | source kind/descriptor, prefix, glob; the host a credential is for is a panel-owner action; audited `project_configure` (changed keys, never values) |
| `project.write_compiler` | **approval** | `project:code` | commit `strata/compiler.ts` with CAS; audit `code_commit` with commit sha, file sha256, diff hash |
| `project.trigger` | write | `build:run` | run this project's ingest (§6.4); rate-limited; audited `project_trigger` |
| `build.run` | write | `build:run` | queue the site build (static) or the configured deployment build; audited |
| `build.status` | read | binding | job id, phase, state, timestamps, the commit pair, error category (no content) |
| `build.log` | read | binding | bounded, redacted log tail (byte cap, cursor) |
| `build.receipt` | read | binding | deploy receipt: target, commit, artifact digest, version, verification |
| `source.upload` | write | `page:write` | a plain-Markdown batch as §6.4; audited `source_upload` |
| `source.pull_now` | write | `build:run` | fetch the project's repository now with the stored read credential; audited `source_pull` |
| `approval.get` | read | binding | status of one request this token owns; arguments echoed only to the requester |
| `approval.resume` | write | binding | continue a pending `approval` call (below) |

Seventeen tools (the table's 17 rows; RESEARCH-10 §3.2 says "Sixteen" over the same 17 — a miscount
this document had inherited); no code-mode `execute`, `skills` or batched `call` in v0.8. The
reader-facing docs MCP (#42) stays out; `/_strata/api/*` is unchanged.

**What an approval means (L9).** An `approval`-policy tool does **not** execute on the first
call: the server freezes the decoded input, computes `args_digest` (SHA-256 over the canonical
JSON plus the target's current commit/version and the binding id), inserts an `mcp_approvals` row
(`pending`, 15-minute expiry) and returns `{status: 'approval-required', requestId, expiresAt}`
— never the approval link. The owner answers in the panel (`/_strata/c/sites/<id>/approvals`,
a signed-in `site:code`/`project:code` holder; the exact file list and diff for a code write;
Approve/Decline/Cancel by a same-origin POST). `approval.resume` claims the row with one
conditional `UPDATE` (`status = 'pending' AND expires_at > now`), re-computes the digest and
re-reads the target's commit; a mismatch is `approval-unavailable`, reason `context-changed`,
nothing executed; the claim is single-use and a second resume answers `answered`, never replays.
Approval is only a gate on that saved call: it never substitutes for permission or scope, never
covers a later call, and declining fails that call without undoing earlier ones. A `write` tool
never asks, and a caller can never turn one into an `approval` tool. A content writer without
the code permission sees no requests (denied equals missing).

**The ledger (L6).** One `mcp_calls` row per call — reads too, and failed auth/binding as a system
row with no site id and never the token — written at start with its `args_digest`, updated at end
with status, error type and duration; a second row per `approval.resume`. No arguments, no results,
no file bodies; retention configurable like `audit`'s (L6), kept for the install's life by default.
Reading the ledger for the panel applies the binding's site scope: a manager sees only their sites'
calls. The change's own audit row is written by the store inside the same transaction as the change
(§8.1), and for a code commit after the repository answers with its sha and before any build may
read it.

## 9. Controls

K1–K15 keep their meaning; each row says what v0.8 changes and names the test that fails without
the control. K16–K22 are new. "Scope" says server or static, and which runtime; a control with
no runtime named holds on both.

| ID | Rule in v0.8 | Scope | Test that fails without it |
|---|---|---|---|
| K1 | All D1 access through `src/store/`, every exported function takes a `Reader` (`docs/design.md` §7). The Bun facade is `src/store/bun-db.ts` and `src/store/` is untouched; **the registry has the same discipline**: `src/store/registry/` is the only code that touches `env.REGISTRY` or opens `registry.db`, and every exported function takes an `Operator` — a second `Reader`-shaped type, so AGENTS.md's rule needs no amendment (L14). The lint (`eslint.k1.mjs:11-17`) and the guard (`scripts/guards.mjs:29`) gain `env.REGISTRY` and a `bun:sqlite` import outside `src/store/bun-*.ts`. | both; server and static | the K1 fixture: every `// expect:` line still reported (`scripts/guards.mjs:49-69`), plus new fixture lines for `env.REGISTRY` in a route, a `bun:sqlite` import in `src/plugin/`, and a `.prepare(` in `src/control/` — B1, R1 |
| K2 | Unchanged: anything not visible gets the one 404, byte-identical to missing, nothing written (`docs/design.md` §7). **Teaser** is the explicit, per-site exception, scoped to a published page's title and level in listings and a 403 Restricted page carrying title, level and the sign-in link — never the body (O12). In static mode K2 is vacuous only because the emitted set is the anonymous projection. | server (both runtimes); teaser server only; static | the five-object contract test on each runtime (spike 46b-2's `k2-page-hidden-vs-missing` and `k2-api-hidden-vs-missing` probes become CI); teaser: a level-1 reader lists a level-2 page's title and level and no body canary, gets a 403 page with the canary absent, and in `hidden` mode the same request is the byte-identical 404; static: the emitted file list equals the snapshot's paths and the one 404 exists — B2, N1, F1, ST2 |
| K3 | Unchanged: nav, search, prev/next and links from the same `store/` queries. The teaser listing is one more `{title, level}` select **over the same visibility query**; the Markdown twin's links reuse `visiblePaths` (`src/store/pages.ts:60`); `llms.txt` is `listPages` for the reader. | server; static (the public set) | seeded top-level terms are never returned; a teaser listing never includes a draft, an archived page or a page above the reader of a project they may not list; a twin's link to a hidden page is plain text — N1, F1 |
| K4 | Unchanged for stored pages. A site's own `.astro` pages are reviewed code (K4's line). The Bun entry applies `public/_headers` to `/_astro/*` (spike 46b-2 divergence 2); a static host serves the §8 headers from `_headers`, never from middleware. | both; server and static | the hostile corpus; the Bun asset-header probe (CSP, `nosniff`, `no-referrer` on `/_astro/*`); the static artifact's `_headers` carries the §8 block — B2, ST2 |
| K5 | Unchanged in server mode: `private, no-store` on everything but hashed assets (`src/plugin/middleware.ts:27`). **Static exception, public pages only** (O15): mutable pages cache briefly or `no-store` at the host; hashed `_astro/*` immutable; a purge on publish and on reclassification — the withdrawal of §2.2, a `deploys` row; old objects gone from **every retained version, prefix and cache — before the write is acknowledged** (L19): the withdrawal is `done` only when the page is 404 where it was served and the retained copies are deleted, the write is acknowledged only then, and a host that cannot complete it fails the write (503, retried) while the row is retried until it is `done`. | server (both); static at the host | the deployed check (raise a level, GET → 404) on each runtime; ST3's read-back: after a reclassification the path is 404 at the origin and at the alias and the retained copies are deleted — **before the write is acknowledged, never with the row `pending`**; a withdrawal not `done` within 30 s → the write fails 503 with `Retry-After`, the `withdrawals` row is retried until it is `done`, and the page is gone from every earlier retained version — by the withdrawal of §2.2, and a host that cannot withdraw a page refuses managed publication — B2, ST1, ST3 |
| K6 | Unchanged: refresh-time recompute, single-flight refresh. The facade keeps the refresh-lock case (`sessions-refresh-lock`, spike 46b-1). | server (both) | 5 parallel requests at expiry → 1 token call, run through the Bun facade too — B1 |
| K7 | Extended. A bearer is verified only under `/_strata/api/` (sites), and on the control plane under `/_strata/mcp` and `/_strata/c/registry/*` (`bearerScope`, `src/auth/index.ts:145`); cookies are never accepted there, and each route takes one bearer kind, checked against its own audience — an IdP agent token with a binding (`/_strata/mcp`), the CLI's control-plane-issued bearer (audience `strata-cli`, minted from a one-time code bound to the CLI's PKCE challenge after the loopback login, and carrying the user's permissions, L12) or a site's operator token (L2, the registry API) or a build credential (audience = site + build id + the build's project, accepted only while its build is `running` and the credential unspent — L1) or, on `/_strata/c/registry/site-builds` alone, the site repository's GitHub workload token (`audience=strata://<site-host>`, `sub` = `sites.push_subject`, verified per K19); the single global legacy token is accepted nowhere new (§5); the operator token is never accepted on MCP; an agent's effective permission is the token's ∩ its `mcp_bindings` row's; the clearance cap is unchanged (`src/auth/claims.ts:66-68`). | control plane (both); sites (both) | a cookie on `/_strata/mcp` → 401; a valid token with no binding → 401; a binding without the tool's permission → `denied`, nothing executed; a claim wider than the binding does not widen; an operator token on `/_strata/mcp` → 401; a CLI bearer on `/_strata/mcp` → 401; a CLI bearer on `site-builds` → 401; a CLI bearer on `GET …/builds/<id>/snapshot` or `POST …/builds/<id>/ingest` → 401; a one-time code presented with the wrong `code_verifier` → refused and spent, no bearer; a cookie beside a valid CLI bearer on the registry API → 401; a CLI bearer on `GET /_strata/c/registry/builds/<id>` → 200; a build credential on any route but its own build's snapshot read and ingest relay → 401, on those once its build ended or its ingest succeeded → 401, and a re-mint presented with the expiring credential instead of the CLI's bearer → 401 — C3, R2, ST1 |
| K8 | Unchanged, and extended to every new cookie POST: the dashboard's JSON writes, the approvals page, the code editor, and a static site's editor and panel served by the control plane (`isSameOrigin`, `src/auth/http.ts:3`). | control plane (both); sites (both) | a cross-origin POST → 403 on each new route; a cookie minted at site A's editor is anonymous at site B's editor path — R2, R5, C5, E1, ST1 |
| K9 | Unchanged: `IS ?` compare-and-swap plus UNIQUE, now `(project_id, path)`; a code commit (site or compiler) is a compare-and-set on the repository's expected commit. | both | concurrent saves → one 200, one 409 through the facade (spike 46b-1 `unique-collision`); a code commit whose expected commit moved → 409 and no commit — B1, C6 |
| K10 | Unchanged: type sniffed at upload, inline only for png/jpeg/gif/webp, `sandbox` CSP, `nosniff` (`src/plugin/routes/files.ts`). A static build emits no attachment unless it is a verified anonymous level-1 object of a published parent under the reserved public file namespace; otherwise it refuses files. | server (both); static | an html or svg upload never renders inline; a static build whose snapshot carries a level-2 attachment is `requires_server`; a non-C1 file path never appears in the artifact — ST2 |
| K11 | Unchanged for IdP tokens (`docs/design.md` §7's table), and the same strictness for the workload token (K19). | both | the bearer table (`src/auth/bearer.ts` tests) plus K19's table — N2 |
| K12 | **Rewritten (O13).** No page is served without its audit row: `auditTopRead` awaits the audit inline on every runtime — `src/plugin/http.ts:32` loses `waitUntil`, the Bun fallback becomes the only path. Writes are audited in the same transaction as the write (unchanged). v0.8 reads: `teaser_view` (every GET and HEAD), `llms_view` (every GET), each twin read (as its HTML), `build_snapshot` (one per export, a service read). v0.8 writes: `compile_import`, `code_commit`, `project_*` (create, configure, the projection, trigger), `site_settings_change`, `build_queued`, `build_run`, `source_upload`, `source_pull`, `credential_release`, `secret_rotate`, `site_provision`, `site_register`, `site_code_push`, `mcp_binding_change` (the registry's writes in `registry_audit`, §4.3), `audit_purge` (the retention run's own record, written in the purged database with the purge — L6); an approval's decision is its `mcp_approvals` row (§8.3). Every MCP call is a `mcp_calls` row (L6). A static site's activation and withdrawal are `deploys` rows carrying `actor_sub` — the CLI's operator for the one, the forbidding write's actor for the other (§4.1, §4.3). The panel's `admin_audit_read` attempt stays best-effort as `docs/design.md` §12.5 states (the owner's rule, not changed by O13). **Static exception**: no read audit on public static pages (O15) — the output has no handler to audit with; a static site's handlers, run by the control plane, audit as this row says. | server (both); control plane (both); static excepted | on each runtime a failing audit trigger refuses the read (spike 46b-2's `k12-audit-awaited-inline`: `audit_insert_failure_status=404 (not 200)`) and the Worker smoke gains the same probe; the K12 guard (`scripts/guards.mjs:39-45`) covers `mcp_calls` — no `DELETE` outside the maintenance window, no `UPDATE` outside the end-of-call statement (L6) — and `registry_audit`; one row per top-level view, none per lower view; a teaser GET writes one row and a teaser `HEAD` one too; a static build's output has no audit path — B2, C3, F1, N1 |
| K13 | Unchanged: the attachment rule of §2 (an attachment outlives neither its page's visibility nor its own level). | server (both); static (none emitted) | a level-2 attachment on a page raised to level 4 or archived → the K2 404 for a level-2 reader; the attachment's own level raised to 4 on an unchanged page → the same 404; both through the Bun facade — B1 |
| K14 | Unchanged: a sync never overwrites a `web` page and audits `sync_conflict`; the collision test is within the site — a file of one source colliding with a page another source or the web owns, in any project. | server (both) | the existing K14 test plus a cross-project collision: a push of `x/y.md` to project `a` where project `x` owns `x/y` is `sync_conflict`, nothing written — N1 |
| K15 | Unchanged: `OPERATOR_TOKEN` compared in constant time, the one 404 when unset or wrong (`src/plugin/routes/sync-sources.ts:21`). Per site in v0.8; it is also the site → control-plane service credential (L2), verified by the registry against `sites.operator_token_sha256` the same way; the single global legacy token is accepted nowhere new (§5); it is never accepted on `/_strata/mcp`. | sites (both); control plane's registry API | unset → 404; wrong → 404; nothing written; the same three on `/_strata/c/registry/*`; an operator token on `/_strata/mcp` → 401 — R2, C3 |
| **K16** | **Provisioning credential custody.** The Cloudflare operator token and each site's operator token (§3.2 step 4) live only as sealed registry secrets (L4; a site token's SHA-256 sits beside it in `sites` for verification, never its plaintext) and are read only by the steps that use them — provisioning and the Cloudflare hand-off; the control plane's calls to a site — and neither enters a build scratch, a command argument, a log, a receipt, a site's environment or a dashboard payload. The Cloudflare one has the least scope that passes §3.2's calls (exercised once on disposable resources before it is stored). A receipt records resource ids only. | control plane (both) | a canary token (the Cloudflare one, and a minted site one) in CI's provisioning test: the receipt, the log, the registry's non-secret columns, the site's row (hash only) and the scratch contain none of its bytes; a `secrets` read through any dashboard JSON route returns names and dates only; a call outside the rehearsed scope list fails the disposable rehearsal — R4 |
| **K17** | **The two code surfaces.** Site code and a project's compiler are each written only with their permission, leave an audit row, land as a **commit** (never an uncommitted buffer), and run with no deploy credential, no registry credential and no sibling site's data in their environment (§8.1) — the local claim; the hosted runner adds the network claim. Neither surface's step carries the CLI's bearer in its environment or arguments: asserted at the sandbox boundary where one exists (the compiler's child, the hosted runner's container) and named as the OS user's 0600 store where none does (§7.4, §8.1). A build reads a commit sha. | control plane (writes); runner (execution) | a write without the permission → denied and no commit (panel 404; MCP `denied`); an MCP write without a consumed, matching approval → no execution; the sandbox's environment carries no deploy credential or registry key (a compiler that reads `process.env.CLOUDFLARE_API_TOKEN` sees `undefined`, and a build whose site code reads it fails K21's check); a build row without `source_commit` is refused; a commit writes its `code_commit` row with the sha and the diff hash after the repository answers and before any build reads it; the build step's environment and arguments carry neither the CLI's bearer nor the build credential — asserted at the compiler sandbox's boundary (C2) and, when it exists, the hosted runner's container; on the user's own machine the assertion covers the environment and arguments alone, and the store's exposure to the same OS user is named (§7.4) — C2, C6, E1 |
| **K18** | **The compile is all-or-nothing and capped.** A failing, throwing, timed-out, capped, duplicate or invalid compile writes nothing; at most `MAX_COMPILE_PAGES = 50` pages per compile, ≤ 8 MB per batch; every page's audit row is in the same transaction. | site (ingest), both runtimes | F3 for compiles: an invalid 51st page, an `x.md`/`x/index.md` pair, a throw, `api: 2`, a runtime import and a timeout each leave zero rows (pages, revisions, attachments, audit); a valid 50-page compile writes its 4 statements per page and the audit rows in one transaction — C1, C2 |
| **K19** | **Push by workload identity.** A push is accepted only with a GitHub OIDC token verified with `jose` against GitHub's JWKS on both runtimes: `iss`, `aud` = the project's `push_audience`, `sub` = the project's `push_subject` exactly — for the **site's own repository**, the `sites` row's (`sub` → site, §6.2) — `exp`/`nbf` ±30 s, `iat` ≤ 15 min, `alg` = the JWK's, `kid` known, strict JSON. The order is fixed: a token that fails verification is the unknown route's 404 **before any bearer kind is distinguished** — nothing is parsed or audited with the token — and only a token that verifies but is of another kind gets the registry API's 401 (§6.2, K7). | site (push) and the control plane (`site-builds`), both runtimes | the table: bad signature; `iss` not GitHub; `aud` miss; `sub` of another repository; `sub` of another ref; `sub` bound to another project; `iat` 16 minutes old; `exp` passed; a legacy hash token on a workload project; the site repository's token with the `sub` of another repository; a token bound to a project, or to another site, on `site-builds` — each the one 404, nothing written, no row naming the token; a CLI bearer that verifies on `site-builds` → 401, after the 404 order — an unverifiable token is never answered 401; a valid token runs today's handler; the site repository's valid token writes the `builds` row — N2 |
| **K20** | **Static eligibility and the write pause.** Static only when a complete, validated snapshot proves no **published** page's revision or attachment above level 1 — drafts and history do not count (§2.2, P9); a static build is bound to the snapshot's generation and digest, and a server build has no fence (§2.2). `generation` is bumped by a **projection-visible** change alone — published content, classification, attachment visibility, a `.md` twin, a public file — never by a draft-only save: the `AFTER` trigger's `WHEN` decides (§4.2). A static activation is **staged first, paused second**: the runner stages the artifact without serving it, tagged with the build id and carrying its **version witness** `/_strata/build-id` (the build id; the one `/_strata/*` path an artifact carries), reads it back and reports it — minutes, no pause held. Then the activate takes the site's lease (§4.1 — in the registry for both modes, with a fencing epoch), compares the digest, **runs the reconcile first** (every lease holder does: the activate, the withdrawal worker, a rollback, the reaper) and holds the **write pause** with one conditional `UPDATE site SET publishing_build_id = ? WHERE generation = ? AND publishing_build_id IS NULL` (`changes` checked; an unequal generation → `stale`, the staged artifact discarded, re-queued; the lease or the pause held → 409, which the CLI retries with backoff, bounded by the activation deadline — a pause whose holder's lease has expired is cleared and the `UPDATE` retried once); from then until the activation ends every write transaction of the site waits up to 30 s, then is refused 503 with `Retry-After` — enforced by a `BEFORE` trigger on every content table on INSERT, UPDATE and DELETE, so no write path skips it — and the pause is seconds: the control plane's own steps, the lease's TTL the `switching` bound, renewed at each step. Under it the control plane **reads back the staged bytes on every host** (§7.3 step 5) **and the candidate's witness** — a read-back without it is inconclusive, retried until the deployment propagates, never recorded; the deploy is **recorded `switching` before the switch** (the build with it), the switch moves traffic, the live artifact is read back (witness included), the record and the build are finalised `active` and the pause and the lease cleared. A failure before the switch fails the record and the build, discards the staged artifact, leaves the previous deployment serving and clears the pause; **a switch that errors or times out may have landed** — the host's deployment state is read first: the candidate live → on to the live read-back, only the previous version serving → a failure before the switch; a live read-back that fails after the switch **fails the record first**, then **redeploys the previous serving version under the held pause** (safe — no write landed), the redeploy retried under it. A write that forbids a page **commits its withdrawal intent with the change** (a `withdrawals` row in the same transaction, written by an `AFTER` trigger on `pages` and `attachments`), run by the control plane's worker until the page is 404 **and** the retained copies are deleted — `done` — and **acknowledged only then** (L19): a host that cannot complete it fails the write, 503, and the row is retried; it removes the page from **every** retained version, prefix or image holding it; rollback never restores past a completed withdrawal — the newest `done` withdrawal record by `activated_at`, its own record a valid target — and is an operation under the lease. **Every lease holder runs the reconcile first, and the reaper only after it**: a `switching` row past the activation deadline is reconciled against the host — `active` only when the recorded version is serving **and** the live read-back passes, otherwise `failed` and the previous serving version redeployed — and the reaper acts only on a build `staged` with **no deploy row of any kind for that build — `switching`, `active` or `failed`** past the same deadline measured from its last state transition — its artifact discarded by the build id; it never touches a build that has one. A `running` build with no report past L1's six-hour credential cap is `failed` (it can no longer re-mint). An incomplete or inconsistent snapshot stops the build, never a blank public site. | the process that holds the site's database (the export; for a static site the triggers and the activate transaction — the control plane); the registry (`site_lease`, both modes); the runner (staging with the witness, its read-back and its report); the control plane (the pause, the staged read-back, the record, the switch, the live read-back, the finalise, the discard, the withdrawal worker, the reconcile and the reaper); both | a level-2 **published** revision → `requires_server`; a level-2 draft or history revision → not `requires_server` (P9); a level-2 attachment of a published page → the same; a never-published draft with no published pointer → no error and not `requires_server`; a dangling published pointer → an error, no output; a generation moved between export and the activate transaction → `stale`, the staged artifact discarded, the build re-queued with a fresh snapshot (a fourth `stale` left for the next trigger); no pause is held before the staging report and none after the finalise (asserted around each); a write during the pause → waits, then 503 with `Retry-After`, and nothing of that batch lands (the trigger's refusal rolls the batch back — asserted on each write path: push, upload, compile relay, panel edit, pull, the standalone writers); a write whose app code bumps no generation still moves it (the `AFTER` trigger — a fixture with no bump call), and a draft-only save during a build does not move it (the trigger's `WHEN` — a fixture that saves a draft); a second activate while one is live → 409, retried by the CLI; the `deploys` row and the build are `switching` before the switch and `active` after it; a control plane killed between the record and the switch → the reconcile finalises it only when the host serves the recorded version and the live read-back passes, and otherwise fails it and redeploys the previous serving version; a switch that times out with the candidate live → on to the live read-back, the artifact never discarded; a failed live read-back whose redeploy fails → the record `failed` first, the redeploy retried under the pause, the pause still held; a `staged` build with no deploy row of any kind past the deadline → `failed`, its staged artifact gone by the build id, the pause cleared; one with a row of any kind is never reaped — the reaper run against a `switching` row and against an `active` build leaves both untouched; a `running` build with no report past the six-hour cap → `failed`; a zombie holder — its renewal naming an epoch the lease has moved past → refused, nothing changed and no host call made; a tampered artifact digest is refused before the activate transaction; the read-back of the staged **bytes** on every host (§7.3 step 5: the override header at 0 %, the denied staging prefix through a signed URL, the local image) gates the record, and a read-back without the candidate's witness is inconclusive — retried, never recorded; a staged read-back that fails → no record, the previous deployment serving; a live read-back that fails after the switch → the previous serving version redeployed under the pause, the record `failed`; a write that forbids a page in a static site → a `withdrawals` row in the same transaction with the page's key list, written by the trigger (a fixture whose app code inserts none), and its `deploys` row `pending`; then the page 404 at the origin and at the alias (`active`) and the retained copies deleted (`done`) **before the write is acknowledged** — never with the row `pending`; a withdrawal not `done` within 30 s → the write fails 503 with `Retry-After`, the row `pending` and retried until it is `done`, a retry resumes it; a `pending` row past 5 minutes → alerted; a control plane killed between the commit and the withdrawal → the row `pending`, run by the start-up reconcile; the page gone from every earlier retained version, prefix or image (a fixture with two); a rollback whose only candidates predate the withdrawal → a rebuild, never a restore, and the withdrawal's own record → a valid target; a withdrawal and an activation at once → one waits for the lease; a server build's activation runs with no pause and a NULL `builds.generation`; an empty snapshot without a positive attestation is refused — ST1, ST3 |
| **K21** | **The build scratch boundary.** No credential — a deploy one, the registry key, the CLI's bearer or the build credential — is written to the scratch, a command argument, the output or the log; the build step's environment is a whitelist; the output is verified before any credential is loaded; reserved `/_strata/*` paths, non-manifest files, symlinks, source maps, SSR artifacts in static output and private fixtures fail the build (the runner's version witness of §2.2, `/_strata/build-id`, is written after that verification and is the one exception). | runner (local; hosted when it exists) | a site checkout carrying `.env`, `.dev.vars`, a `/_strata/x` output, a stray file in `dist/client` and a symlink fails at verification; the child's environment equals the whitelist; a canary deploy token in the runner's environment appears in no log, receipt or scratch file, and the build step runs in a process whose environment lacks it; a canary build credential likewise — B3, ST2 |
| **K22** | **The per-site GitHub write credential.** One credential per site, scoped to that site's and its projects' repositories (Contents read/write), sealed in the registry, unsealed only inside `src/store/registry/code-edits.ts` — its one unseal call into `secrets.ts` (L14) — used only for the commit path, never by a build; every use leaves a `code_commit` row with the commit sha and the diff hash; rotation replaces and audits. | control plane (both) | a guard fixture: any other file referencing the credential's secret name, or a second unseal of it, fails `pnpm guards`; a build's environment never carries it; a commit records `code_commit` with the sha and diff hash; a revoked credential → no commit and a `code_commit` row with `status: failed` — C6 |

### 9.1 Join map

Every rule above and the one place each surface enforces it. "Both" means both runtimes.

| Rule | Where it is enforced | Surfaces |
|---|---|---|
| **K1** all D1 access through the store | `eslint.k1.mjs:11-17`, `scripts/guards.mjs:29` (`env.DB`), extended to `env.REGISTRY` and `bun:sqlite` (L14); the Bun facade `src/store/bun-db.ts` | every store call; the registry (`src/store/registry/`) |
| **K2** visible = published level ≤ clearance (or a writer's draft head) | `VISIBLE_WHERE`/`VISIBLE_FROM` (`src/store/pages.ts:15-24`) and the one renderer (`src/plugin/routes/NotFound.astro`) | wiki, twin, `llms.txt`, API, panel, search, history, diff, files |
| **K2 teaser** | the listing's extra `{title, level}` select over `listPages`; `Restricted.astro` (title, level, sign-in link) | wiki listings, `llms.txt`, the 403 page |
| **K3** one visibility set | `listPages`, `visiblePaths`, `searchPages` | sidebar, prev/next, links, twin links, `llms.txt`, static projection |
| **K4** stored Markdown is data | the `html:false` renderer (`src/render/markdown.ts:11`); the §8 CSP (`src/csp.ts`); the Bun entry's `_headers` on `/_astro/*`; a static host's `_headers` | wiki, twin, compile output, static output |
| **K5** `private, no-store` | `src/plugin/middleware.ts:27`; the static host's cache rules, the `AFTER` trigger on `pages` and `attachments` that writes the `withdrawals` row in the write's transaction, the `withdrawals` worker — the retries, the 404 read-back, the deletes — and its `deploys` row (§2.2, §2.3) | every server response; static hosts |
| **K6** refresh single-flight | the in-flight map (`src/auth/index.ts:37-46`); the cross-isolate lock (`src/auth/sessions.ts:115`) | sessions on both runtimes |
| **K7** bearer scope and bindings | `bearerScope` (`src/auth/index.ts:145`) on the site's routes; the control plane's gate `authenticateRegistryRequest` (`src/control/auth.ts`) — bearer only, a cookie refused, the CLI's bearer or a site's operator token, one kind per route, and `builds/<id>` additionally requires `build:run`; `src/store/registry/mcp.ts` binding lookup (C3) | `/_strata/api/*` (sites), `/_strata/c/registry/*` (R2), `/_strata/mcp` (C3) |
| **K8** same-origin cookie POSTs | `isSameOrigin` (`src/auth/http.ts:3`) on every cookie POST | editor, panel, dashboard, approvals, code editor, static-site editor |
| **K9** compare-and-swap | `IS ?` + UNIQUE (`src/store/write.ts:223,253,327,341`); the repository CAS in `src/store/registry/code-edits.ts` | saves; code commits |
| **K10** attachments | the inline set over the sniffed type (`src/plugin/routes/files.ts:28`); the static export's file rule (`src/store/build-snapshot.ts`) | files; static output |
| **K11** token strictness | `src/auth/bearer.ts:212-273`; `src/auth/workload.ts` (K19) | the bearer API; the push route |
| **K12** no read without its row; no write without its row | `auditTopRead` inline (`src/plugin/http.ts`); `audit()` inside every write batch (`src/store/write.ts`, `import.ts`, `sync.ts`, `compiler-ingest.ts`) | every page, twin, `llms.txt`, teaser view; every write; `mcp_calls` per call |
| **K13** an attachment outlives neither its page nor its level | `readAttachment` (`src/store/attachments.ts:16-28`) | files; static output (none emitted) |
| **K14** a sync never overwrites a `web` page | the ownership guard and `sync_conflict` (`src/plugin/routes/push.ts:153`, `src/sync/reconcile.ts:321`) | push; pull |
| **K15** the site operator token | the site: constant-time compare, the one 404 (`src/plugin/routes/sync-sources.ts:21`); the control plane: compare with `sites.operator_token_sha256`; the control plane → site direction unseals the plaintext in `src/store/registry/secrets.ts` alone | site admin routes (← the control plane, with the sealed plaintext); `/_strata/c/registry/*` (← the site, its own installed copy) |
| **K16** operator token custody | `src/store/registry/secrets.ts` (seal/unseal), the provisioning step | dashboard (receipts only) |
| **K17/K22** code writes | the tool/permission table (`src/mcp/tools.ts`), `src/store/registry/code-edits.ts`, the runner's verification | panel code editor, `site.code.write`, `project.write_compiler`, the build |
| **K18** all-or-nothing compile | `src/store/compiler-ingest.ts` (validate all, one transaction) | `POST /_strata/admin/compile` (server mode); the control plane's in-process call for a static site (§8.2); the compile receipt |
| **K19** workload identity | `src/auth/workload.ts` (verify) + the `projects` projection row, or the `sites` row for the site repository | `POST /_strata/sync/push`; `POST /_strata/c/registry/site-builds` |
| **K20** eligibility and the write pause | `src/store/build-snapshot.ts` (the query, the generation, the digest) and the site's write gate — the `BEFORE` pause trigger, the `AFTER` generation trigger (a projection-visible change alone) on every content table, the `AFTER` trigger on `pages` and `attachments` that writes the `withdrawals` row in each forbidding write's transaction, and the activate transaction's one conditional `UPDATE` (§2.2, §4.2); the registry's `site_lease` with its epoch (§4.1); the control plane's activation operation — the staged read-back and the witness, the record before the switch, the switch, the live read-back, the finalise, the reconcile and the reaper — and the withdrawal worker | `GET /_strata/build/snapshot` (the site's server in server mode; the control plane's own export for a static site, §1), `POST /_strata/c/registry/builds/<id>/staged` (the runner's call) and `/activate` (the CLI's); every write of a static site, in the control plane (§1); the lease on every deploy and withdrawal, both modes |
| **K21** scratch boundary | the runner (`cli/build.ts`, `cli/artifact.ts`) | every build |
| OIDC only | `src/auth/routes/*`, the claim mapping (`src/auth/claims.ts`) | every surface; no other login route is injected |
| Content is data, never executable | `html:false` renderer (`src/render/markdown.ts`); the compile's `body_md` is Markdown; MDX only in site code | wiki, twin, compile output, static output |
| A basic edit builds nothing (server) / a draft until the next trigger (static) | `saveRevision` writes only; the static site's trigger queues the build | editor, triggers |

## 10. The cutover: the live wiki becomes the first site (O14)

`wiki.entelechia.cloud`'s Worker `strata-wiki`, D1 `strata-wiki`, R2 `strata-wiki-files`, its custom
domain, its OIDC client and its sources become **site 1**, in place; no content moves. Its Starlight
code (`astro.config.mjs`, `src/pages`, `public/_headers`, the `src/worker.ts` shim) moves to the
site's own repository — the example site repository, which #44 does not name: **the owner names it
at the cutover** — with the package pinned to the first tagged release. The root of this repository
stays the product's source and CI fixture. **Nothing below changes anything live before the owner's
go.**

| Step | What | Live? | Receipt |
|---|---|---|---|
| 1 | **Record the baseline**: the serving Worker's current version id, the D1 migration ledger (`0001`–`0008`), the R2 bucket name and jurisdiction, the custom domain, the cron, the OIDC client id and redirect URIs, the secret *names*. | no | `deploys` row 0 in the registry; the X1 pull request body |
| 2 | **Register site 1** in the registry with those resource ids: `runtime = cloudflare`, `restricted_mode = hidden`, `repo = <the site repository the owner names>`. Worker secrets are write-only, so neither existing secret can be read back: a **new site operator token is minted** (§3.2 step 4), sealed as `site_operator` with its hash as `operator_token_sha256`, and installed on the Worker at step 6 — a rotation at provisioning; the **OIDC client secret is rotated the same way** — the owner supplies the plaintext through the panel's form (never a chat message), it is sealed as `oidc_client` (§3.3) and installed as the Worker's `OIDC_CLIENT_SECRET` at step 6. | no (the registry is new) | the `sites` row |
| 3 | **Build the candidate**: `strata build --site wiki --target cloudflare` from the site repository at its reviewed commit, on a clean Bun machine in CI — **after P1 is answered**: the hand-off's executor is P1's choice, and `wrangler` does not run under Bun (§12.1), so a `--dry-run` bundle size, if wanted, comes from the Node CI, not from this machine. | no | the `builds` row (`runner = local`), the artifact digest |
| 4 | **The owner's go/no-go** — see below. | — | the owner's recorded answer |
| 5 | **Migrate**: apply `0011_projects.sql` to the live D1 (old-code-compatible: the running Worker ignores the new columns; the `(path)` uniqueness is replaced in the same migration); verify the ledger row and an empty `foreign_key_check`. | **yes** | the ledger read-back |
| 6 | **Deploy the candidate** — a server deploy, no fence (§2.2): the subdomain call of §3.2 step 6 made once for the adopted site — `POST /accounts/{id}/workers/scripts/{worker}/subdomain` `{enabled, previews_enabled: false}`, Version URLs off, read back — then the version uploaded, deployed at 0 % beside the baseline and read back with the override header, the `deploys` row `switching`, the deployment at 100 %, the row `active` — version id recorded; the Worker secrets are the two step 2 rotated (`OPERATOR_TOKEN`, `OIDC_CLIENT_SECRET`), `SESSION_SECRET` untouched. | **yes** | the `deploys` row with `version_id` |
| 7 | **Read back**: a public page 200 with the §8 headers; `/docs/` 200; `/_strata/login` 302; K2 hidden vs missing byte-identical; a read audit row present after the response (K12); the cron registered; the smoke's guarded-route hashes. | read-only | the read-back list |
| 8 | **Projects**: the migration created one project per existing source; verify each source's page count is unchanged and the next push lands in its project; the existing push callers keep working on the legacy hash (P5). | read-only, then the callers' own runs | the per-source counts |
| 9 | **Retire the old deploy path**: `.github/workflows/deploy.yml` is disabled after the candidate served a full day, active runs drained first (read by status, then by job); the next deploys come from the new path. | **yes** | the workflow's disabled state read back |

**Rollback.** Precondition: P1 answered — the rollback runs the executor family P1 chose (the
deployments call from the control plane, or `wrangler rollback` on Node CI; never under Bun, §12.1).
A deployment at 100 % of the baseline version id (step 1) — `wrangler rollback` with that id or the
deployments call (RESEARCH-04 §2.2; never the id-less form). The migration is append-only and
ignored by the old binary; the secrets step 2 rotated stay — the OIDC client secret the owner
supplied and the new operator token, which the old binary reads the same way, the legacy token's
callers having moved to it (X1's list); the registry row stays (it describes resources that still
exist). Steps 5–7 are rehearsed once on a disposable Worker name and a D1 copy (Time Travel export)
before the live run; the rehearsal's receipt is part of the go/no-go.

**Go/no-go point.** The owner's explicit go precedes step 5. The owner sees: the rehearsal
receipt, the baseline record, the migration's dry run on the copy, the read-back list and the
list of legacy callers (P5). A "no" leaves steps 1–3 in place — a registry row and a built
artifact, nothing live — and the old deploy path keeps deploying.

## 11. Build order

**Order: B1, B2, B3 · N1 · R1, R2, R3, R4, R5 · N2, N3 · F1 · C1, C2, C3, C4, C5, C6, E1 · ST1, ST2,
ST3 · D1 · X1.** Each is one pull request to `main`, cross-family reviewed, CI green; eight also
stop at a gate that waits on an owner-supplied resource or answer and name it in their row — N2, R4,
C3, C6, ST1, ST3, D1, X1. **The Bun target first** (proved by spikes 46a/46b), **the registry,
provisioning and the panel next**, **the operator MCP and the compilers after**, **the static mode
and the cutover last**. Sizes are planning ranges in changed lines from RESEARCH-09's and
RESEARCH-10's tables, with the spikes' measured counts where a file already exists; none is a
measured diff of a slice.

**The gate every slice passes.** This host runs no builds; CI is the only executor. Each slice's
test is written first and is red on the base commit and green on the slice (AGENTS.md: every control
a lane owns ships with a test that fails without it). CI stays as it is — typecheck, the K1 lint,
the guards, `vitest`, build, smoke (`.github/workflows/ci.yml:63-96`) — and, until P3 is answered,
every Bun slice adds its tests to a **no-Node matrix job beside those gates**, in `oven/bun:1.4.5`
digest-pinned with the image's `node` shim stripped from PATH (`node: no-node` on every step), as
the spike workflows did; none of the existing Node jobs changes. The gates that need something
outside CI are G-mcp (the owner's client), G-oidc and G-github (a disposable repository), G-46c,
G-token-scope and G-static-binding (the owner's disposable Cloudflare resources and token),
G-withdrawal (a real static host) and P1 (the owner's choice after G-46c); a slice that depends on
one names it and stops there (§12.3).

| Slice | Scope | Controls owned — the test that fails without each | Depends on | Size |
|---|---|---|---|---|
| **B1** Bun store | Land `src/store/bun-db.ts` (176, measured), `bun-migrate.ts` (96), `bun-files.ts` (77), `bun-env.ts` (88); `tsconfig.bun.json` and the ambient D1/R2 shapes; the K1 lint and guard scoped for `bun:sqlite` and the new files; the Bun test job in `ci.yml` | K1 (fixture lines for a `bun:sqlite` import in `src/plugin/`); K9 (`unique-collision`); K12 (`audit-k12`); K6 (`sessions-refresh-lock`); K13 — the 15 parity cases and the 50 existing D1 tests through the facade, unchanged (`test/bun/db.test.ts`, 758) | — | 1,200–1,500 |
| **B2** Bun server | `src/bun/adapter.js` (60), `entry.ts` (121), `bindings.ts` (15); `STRATA_ADAPTER` in `astro.config.mjs` (+12/−2); **`src/plugin/http.ts` awaits the audit inline on every runtime** (O13); the entry applies `public/_headers` to `/_astro/*`; the Bun HTTP probes as a CI script; the Worker smoke gains the fail-closed audit probe | K2 (`k2-page-hidden-vs-missing`, `k2-api-hidden-vs-missing`, body and headers identical); K5 (headers on `/`, `/docs/`, assets); K12 (a failing audit trigger → the read is refused on **both** runtimes); K4 (asset headers on Bun); K21's model (a non-manifest file is 404, never served) | B1 | 700–900 |
| **B3** The CLI and the Docker target | `"bin"` and `files` in `package.json`; `cli/bin.ts`, `cli/login.ts` (loopback OIDC with PKCE, L12 — tested here against a stub of the control plane's `/login` and `/cli/token`; R2 tests the real routes), `cli/build.ts`, `cli/source.ts`, `cli/artifact.ts`, `cli/deploy-docker.ts`; `Dockerfile` (the Bun server image) and `Dockerfile.runner`; a server-mode build from a git checkout with `--target docker`; the packed consumer built under Bun in CI | K21 (the verification refusals: `.env`, `.dev.vars`, `/_strata/*`, a stray file, a symlink, a source map; the environment whitelist; the canary token in no log/receipt/scratch); K17 (a build row without `source_commit` is refused); K12 (the built image's smoke: a read audit row present after a response, and the fail-closed audit probe against the container) | B2 | 500–800 |
| **N1** Projects as namespaces | `migrations/0011_projects.sql` (the root project, one per existing source, `project_id` everywhere, `(project_id, path)` uniqueness, `generation` with its `AFTER` trigger, the pause trigger, `withdrawals` with its `AFTER` trigger on `pages` and `attachments`; the `maintenance` table and the window clause on `audit_no_delete` — L6); the namespace rule through the 53 prepare sites (RESEARCH-05's 18 rows, applied per project); longest-prefix assignment (L10); `POST /_strata/admin/projects` (the projection); the teaser listing and `Restricted.astro` behind `site.restricted_mode` | K2 (two projects with the same path; a reader of A never sees B's rows in page, search, sidebar, links, history, audit, files — same bytes as a miss; the teaser cases); K3 (the teaser listing's exclusions); K14 (a cross-project collision); K9 (`(project_id, path)`); K12 (`audit_no_delete`'s window clause: a delete refused with `purging = 0` and with the `maintenance` table emptied by hand — a fixture; the row's own deletion refused); K8 (the projection route is operator-token only) | B1 | 700–1,100 |
| **R1** The registry store | `migrations/registry/0001_*.sql` (§4.1); `src/store/registry/*.ts` — sites, projects, sources, builds, deploys, `site_lease`, operators, `registry_audit`; `src/store/registry/secrets.ts` (AES-256-GCM, L4); `env.REGISTRY` behind the Bun env; the K1 lint/guard extension | K1 (`env.REGISTRY` and `.prepare(` outside `src/store/registry/` are reported — fixture lines; `src/store/` keeps AGENTS.md's rule unamended); K12 (`registry_audit` under the append-only guard); L4 (a `secrets` row holds no plaintext: a test reads the column) | B1 | 600–1,000 |
| **R2** The control plane | `src/control/worker.ts` and `src/control/entry.ts` (the same Bun adapter); operator OIDC (reuse `src/auth/*`), `operators` seeding (L5); the service API `/_strata/c/registry/*` with the site operator token both ways (L2) and the CLI bearer's mint route `POST /_strata/c/cli/token` (L12); `bearerScope` extended; the §8 headers; `sites.create` without provisioning (registration only, for site 1) | K15 (unset/wrong on the registry API → the one 404); K7 (cookies never accepted on the registry API; an operator token never on `/mcp` — the negative case lands here, the positive in C3; the CLI bearer minted from a single-use code bound to a PKCE challenge — a replayed code and a wrong `code_verifier` are refused, L12); K8 (the dashboard's POSTs); K16's half (the registry key is read only by `secrets.ts`, the bearer keys only by the signing and verifying function — fixture lines) | R1 | 800–1,200 |
| **R3** Provisioning on Bun | §3.2's Bun column as one receipted procedure; the site's `env` file (0600), migrations on first boot, the service unit, the site operator token minted, sealed and its hash stored; the two-site acceptance rehearsal on Bun (RESEARCH-05: site A's cookie, agent JWT and operator token at site B → nothing; a swapped `env` and an unknown host refused) | K16 (the receipt carries ids only; the canary operator token appears nowhere); K2 across sites (A's session at B is anonymous — the token is looked up in B's registry row and is a miss); the procedure's failed-step case leaves no `sites` row | R2, B3 | 450–700 |
| **R4** Provisioning on Cloudflare | §3.2's Cloudflare column through the REST API with the operator token (D1, R2, secrets, domain); the OIDC client step; the least-scope rehearsal on disposable resources; the `SITE_<ID>_DB` binding step for static sites (L11) | K16 (the canary token; the scope list: a call outside it fails the rehearsal); K15 (the minted site token verified both ways); K12 (`site_provision` per step in `registry_audit`) | R2, R3; **P1 not needed** (resource creation is REST today); **waits on G-token-scope** (disposable Cloudflare resources and a scoped token — the owner's) | 550–900 |
| **R5** The dashboard | P2's provisional scope: sites (list, create → receipts, domain, sign-in, runtime, target, restricted mode), projects (source, prefix, compile step, trigger, last ingest), builds (runs, log tail, receipts, activate), settings (operators, permissions, tokens and rotation) — `src/plugin/routes/control-*.astro`, `src/components/Control*.astro`, the JSON routes | K8 (every POST same-origin); K2's panel rules carried (`docs/design.md` §12.1's gate: a reader without `site:admin` gets the one 404 bytes); K16 (no secret value in any JSON payload — a sweep like A7's); K12 (`admin_audit_read` is **not** attempted here: the dashboard reads the registry, not the site's audit) | R3, R4 | 1,000–1,800 |
| **N2** Push by workload identity | `src/auth/workload.ts` (`jose`, GitHub JWKS cached 10 min, the claim table, L8); the push route's second authenticator (K19); `sync.yml`'s new major (`id-token: write`, the audience, the bearer header, a retry on 503 + `Retry-After` — a static site's write pause, §2.2, or a reclassifying write whose withdrawal is not yet `done`, L19); the projection rewritten and deleted by the control plane (L3); the legacy hash path left intact (P5); the site repository's caller (the same reusable major) and the `site-builds` route | K19 (the table); K14/K2 unchanged through the handler; the CI probe against a **real** token from a disposable repository's Action (G-oidc: the claim names and the 24 h `exp` are confirmed there, not assumed) | N1, R2; **waits on G-oidc** (a disposable repository's real token — the owner's) | 450–700 |
| **N3** Pull, upload, triggers, build rows | `installation_id` on `sync_sources`; the `scheduled` handler on the push-only entry `src/push-worker.ts` (every server site's tick — today only `./worker/pull` has one, v0.7 §2.5) and the cron trigger's provisioning read-back (§3.2 step 6); the tick's credential fetch from the registry (§3.3) and `syncConfig` from it; the Bun timer; the tick's audit-retention step (L6 — a server site's `audit` when `AUDIT_RETENTION_DAYS` is set: the window, the delete and the `audit_purge` row in one transaction; unset → no delete); `POST /_strata/admin/upload`; the manual trigger (panel JSON + the ingest it runs); `build_queued` + the event to the control plane → a `builds` row; one queued build per project and kind | K15 (the credential release is operator-token only); K12 (`credential_release`, `build_queued`, the upload's audit, `audit_purge` written with the purge — a delete outside the window refused by the trigger, and with the `maintenance` table empty; the guard admits exactly that one `DELETE FROM audit` — a second one anywhere is reported, a fixture); K14 (the pull's cases, run through the facade too); K18's upload twin (an invalid second file writes nothing) | N1, R2 | 700–1,100 |
| **F1** Formats | The Markdown twin (P4's default route), `Link: rel="alternate"` on the HTML, the request-time `llms.txt`, their audit rows | K2 (hidden and missing twins byte-identical; a twin of a level-2 page for a level-1 reader is the one 404); K3 (`llms.txt` lists only the reader's pages; a twin's hidden link is plain text); K5 (`private, no-store` on both); K12 (`llms_view`, the twin's read row); K7 (a bearer on the twin route is anonymous — P4's default) | B2, N1 | 200–400 |
| **C1** The compiler ingest | `src/sync/content.ts` (the pure helpers moved from `reconcile.ts`); `src/store/compiler-ingest.ts`; `POST /_strata/admin/compile`; the control plane's relay (`/_strata/c/registry/builds/<id>/ingest`); `@nevrlabs/strata/compiler` types | K18 (F3 for compiles: the 51st page, the duplicate pair, the throw, the cap, the invalid level — zero rows; a valid 50 writes one transaction); K1 (the compile route touches the store only); K12 (`compile_import` per page, in the batch); K15 (the route's 404s) | N1, R2 | 500–850 |
| **C2** The local compiler runner | `cli/compiler.ts` (load at commit, `api: 1`, no runtime import, the sandbox child, 300 s, the log scrub) and `cli/fetch-broker.ts` (allow-list, injection, relay); the receipt's commit + hash + runner version | K17 (the sandbox environment: `CLOUDFLARE_API_TOKEN`, the registry key, the source credential, the CLI's bearer and the build credential are `undefined` to the compiler; a runtime import fails closed; a build reads a commit, never a buffer); K18 (a throw or timeout relays nothing); K21 (no secret in the scratch — the broker holds it) | C1, B3 | 400–700 |
| **C3** MCP transport and read tools | `src/mcp/server.ts`, `src/mcp/tools.ts` (the read half: `site.list/get`, `site.code.read`, `project.get`, `build.status/log/receipt`, `approval.get`), `src/store/registry/mcp.ts` (bindings, `mcp_calls`), `migrations/registry/0004_mcp.sql`, the 401 challenge | K7 (the four cases); K15 (an operator token → 401); K12 (`mcp_calls` per call, no arguments; the guard's extension — no `DELETE`, no `UPDATE` outside the end-of-call write — and the triggers that enforce it, L6; the control plane's retention job — `mcp_calls`, and a static site's `audit` from the same timer, each off unless its variable is set, each run recorded in the purged database with the purge, no lease taken — P8, L6); a site-scoped manager sees only their sites' calls | R2, R5; **waits on G-mcp** (the owner's client) | 800–1,200 |
| **C4** MCP write tools without code | `project.create/configure` (and the projection), `project.trigger`, `build.run`, `source.upload`, `source.pull_now`; the rate limit | K17's permission half (a write without the permission → `denied`, nothing written, a `mcp_calls` row); K12 (`project_*`, `source_*` audit rows in the change's transaction); K18 (the upload twin); a `write` tool never asks for approval | C3, N3 | 300–450 |
| **C5** Approvals and the panel page | `src/mcp/approvals.ts` (freeze, digest, expiry, the conditional claim, the context re-check); `mcp_approvals`; `approval.resume`; the panel page `/_strata/c/sites/<id>/approvals` | K17's approval half (single use; `context-changed` executes nothing; expiry; approval never substitutes for permission; a `write` tool cannot be made `approval`); K8 (the page's POSTs); K12 (the approval rows and the call rows); a content writer sees no requests | C4, R5 | 350–500 |
| **C6** Code writes over MCP | `src/store/registry/code-edits.ts` (the per-site `github_write` credential, its one unseal, compare-and-set, the diff hash); `site.code.write`, `project.write_compiler`, the read tools' content; the guard fixture for K22 | K22 (the fixture; a revoked credential → no commit); K17 (no approval → no execution; the commit sha recorded); K9 (a moved expected commit → 409); K12 (`code_commit` after the repository answers) | C5; **waits on G-github** (a disposable repository — the owner's) | 300–450 |
| **E1** The code editor in the panel | The site-code and compiler editor (`site:code`/`project:code`): file list at the revision, edit, diff, commit through `code-edits.ts`; read-only for everyone else; the compiler editor linked from the project's page (O11's own slice) | K17 (a writer without the permission sees the theme read-only and a POST is the one 404; an edit is a commit — no buffer is ever built); K8; K4 (the editor's own page under the §8 CSP: no new inline script, or its hash added to `src/csp.ts`); K12 (`code_commit`) | C6, R5 | 500–900 |
| **ST1** Static eligibility and the snapshot | `src/store/build-snapshot.ts` (the validation, the published-only query (P9), the generation, the digest); `GET /_strata/build/snapshot` — the site's route in server mode, the control plane's own export in static mode (§1); `generation` bumped by the `AFTER` trigger; the write pause — the `BEFORE` trigger on every content table (INSERT, UPDATE, DELETE) and the handler's wait, then 503 + `Retry-After`; the registry's `site_lease` with its epoch (§2.2, §4.1); the control plane's activation (`POST /_strata/c/registry/builds/<id>/staged` and `/activate`; the staged read-back and its witness, the record before the switch, the switch, the live read-back, the finalise, the reconcile and the reaper) and the withdrawal worker with its `withdrawals` row, its trigger and its `deploys` record | K20 (every case: a projection-visible write during the build → `stale` and re-queued, a draft-only save during it → not; a write during the pause → waits, then 503, nothing of that batch lands; no pause before the staging report; a second activate → 409, retried by the CLI; the staged bytes and the candidate's witness read back before the record — a read-back without the witness is inconclusive, retried, never recorded; the record `switching` before the switch; a control plane killed between the record and the switch → reconciled against the host, never reaped (the reaper against a `switching` build leaves it) — `active` only on the recorded version and a passing live read-back, else `failed` and the previous serving version redeployed; the reaper against an `active` build leaves it untouched; a `staged` build with no deploy row of any kind past the deadline → reaped, its artifact discarded by the build id; a `running` build with no report past the six-hour cap → `failed`; a switch that times out with the candidate live → on to the live read-back; a zombie holder — its renewal naming an epoch the lease has moved past → refused, nothing changed and no host call made; a tampered digest; a forbidding write → a `withdrawals` row in the same transaction with the page's key list, written by the trigger, and its `deploys` record `pending`; then the page 404 at the origin and the alias and the retained copies deleted before the write is acknowledged — never with the row `pending` (L19); a withdrawal not `done` within 30 s → the write fails 503, the row retried; a kill between the commit and the withdrawal leaves a `pending` row the start-up reconcile runs; the withdrawal's own record → a rollback target; a withdrawal and an activation at once → one waits for the lease); K12 (the snapshot read is a service read, not audited per page; the export writes one `build_snapshot` row with the generation and digest); K1 (the export lives in the store) | N1, N3, R5; **waits on G-static-binding** (a disposable database — the owner's) | 550–900 |
| **ST2** The static build | The plugin's static branch (`STRATA_ADAPTER=static` chosen by the runner from the mode): `StaticPage.astro`, `Static404.astro`, `StaticHome.astro`, `getStaticPaths` from the snapshot, twins and the fixed anonymous `llms.txt`, `_headers`; no `/_strata/*` handler in the output (a static site's run in the control plane, §1); `cli/artifact.ts`'s static verification | K2 (the emitted list equals the snapshot; one 404; no `/_strata/*`); K12 (no audit path exists in the output — its route table is asserted); K5 (the `_headers` block: mutable `no-store`/short, `_astro/*` immutable); K4 (the §8 block); K10 (no non-C1 file); K21 (the refusals) | ST1, B3 | 450–700 |
| **ST3** The `s3` and static `docker` targets | `cli/deploy-s3.ts` (upload, routing, MIME, headers, invalidation), the static `docker` image; the staging prefixes (denied, unguessable, a lifecycle rule for the never-reported) and the withdrawal worker's host steps with its read-back and deletes (the page's key gone from every retained prefix, the aliases and caches) on each host; a host that cannot withdraw a page refuses | K5 (the read-back after a reclassification); K2 (a reclassified page is gone from every retained version by the withdrawal before the write is acknowledged — never with the row `pending`, L19); K20 (a stale candidate is never switched — its staged prefix deleted by the build id; a report after the reaper → `stale` and the prefix likewise; a withdrawal removes the page from every earlier prefix); K21 (the bucket credential loaded only after verification) | ST2; **waits on G-withdrawal** (a real static host — the owner's) | 350–550 |
| **D1** The `cloudflare` target | `cli/deploy-cloudflare.ts`: the assets-only Worker (static) and the SSR Worker with `dist/server/wrangler.json` (server); the executor per **P1** — the REST three-phase upload + `versions`/`deployments` from Bun, or CI, or the hosted runner; migrations before activation (§7.5); the record-then-switch activation of both modes (§2.2) | K16 (the operator token, if the control plane performs the hand-off, is loaded only in that process and appears in no receipt); K21 (the credential loaded after verification); the staged version with no URL of its own (Version URLs off — the subdomain call, `{enabled, previews_enabled: false}`), read back at 0 % with the override header, its witness `/_strata/build-id` returned, before the record, and a public page 200 with the §8 headers and the one 404 after the switch; the withdrawal — a version minted from the manifest minus the page, read back until 404, then every version that held it deleted — on a disposable Worker name (G-46c, G-withdrawal) | ST2; **blocked on P1** and **waits on G-46c** (a disposable Worker name and a scoped token — the owner's) | 150–600 |
| **X1** The cutover | §10: the site repository — **named by the owner** — holds the wiki's code (prepared in the example-site lane, reviewed); steps 1–9 with the owner's go before step 5 and the owner-supplied OIDC client secret at step 2 (the panel's form, never chat); `.github/workflows/deploy.yml` disabled after a day; the legacy callers recorded (P5) | K12 (the live read-back: a read audit row after a response); K2 (the live hidden-vs-missing probe); K14 (the next push lands in its project); K16 (the registry's `sites` row holds only the hash; the plaintext is sealed in `secrets` and appears in no receipt); the rollback rehearsal's receipt | D1, N2, N3, P5; **waits on the owner** (the go, the OIDC client secret of §10 step 2, the site repository's name) | 200–400 (code) + the rehearsal |

**What lands when.** After B3 the Bun target is a self-host install that builds with one line.
After R5 an operator provisions a site on either runtime, configures projects and reads builds.
After N3 every source kind ingests and every trigger is recorded. After F1 every page is HTML and
Markdown. After E1 both code surfaces are writable from the panel and by an agent, with the
ledger and approvals. After ST3 a public site is static on S3/R2 or in a container; after D1 on
Cloudflare too. After X1 the wiki is site 1 on the new path and the old deploy path is off.

## 12. What is proven, and what stays a gate

### 12.1 Proven by the spikes (CI runs, no Node on PATH)

| Claim | Evidence |
|---|---|
| Bun alone builds the Cloudflare SSR target and the packed consumer | spike 46a, run 49360164322, job 151904742468: `Server built in 2.18s` (repo) / `1.80s` (consumer); wall 4.6 s / 4.2 s; peak RSS 588 / 740 MiB; frozen installs 3.20 s / 2.04 s; `node: no-node` on every step, no Node child seen at 100 Hz |
| `wrangler` does not run under Bun (4.173.1) | same run: `--version` prints and hangs (rc 124 at 60 s, three runs); `types` fails on `dummy.invalid` with Wrangler's own "does not support the Bun runtime" warning; `deploy` **untested** (P1) |
| The D1-shaped facade over `bun:sqlite` leaves `src/store/` untouched | spike 46b-1, run 49446583495: 15/15 parity cases, 50 existing D1 tests unchanged; `bun-db.ts` 176 lines, `bun-migrate.ts` 96 |
| The Bun server matches the Worker's HTTP behaviour | spike 46b-2, run 49449894371: boot 243 ms, 88 MiB; K2 body and headers identical (page and API); K5; login 302 with the transaction cookie; manifest-only assets; SIGTERM exit 0 — with the two divergences B2 resolves (K12 inline is now the rule; `_headers` on assets is B2's) |
| Bun fails closed on the read audit by construction | same run: `audit_insert_failure_status=404 (not 200)`, recovered to 200 with the trigger dropped — the behaviour O13 makes the rule on both runtimes |

### 12.2 Proven by reading, within bounds

- The D1 surface the facade must keep: 53 `.prepare(` sites in 10 files, no `.exec`/`.raw`/
  `.transaction`/`.withSession` (RESEARCH-09 §1; reproduced at `3093d1e` for this document).
- The emitted Cloudflare config is `dist/server/wrangler.json` with the `.wrangler/deploy/config.json`
  redirect, and `wrangler deploy` reads it; the REST alternative is the three-phase asset upload
  then `versions` + `deployments` (RESEARCH-04 §1–2, at the pinned tags).
- Strata's bearer verification and its scope (`src/auth/bearer.ts:212-273`, `src/auth/index.ts:145`),
  the agent clearance cap (`src/auth/claims.ts:66-68`), the import's batch shape and cap
  (`src/store/import.ts:9,80-118`), the audit helper and its inline fallback (`src/plugin/http.ts:24-34`),
  the pure path helpers (`src/sync/reconcile.ts:67-81,173`), the push route's caps
  (`src/plugin/routes/push.ts:32,94`), the pull's cap and budget (`src/store/sync.ts:25`,
  `src/sync/github.ts:22`) — all at `3093d1e`.
- executor.sh's approval and commit/deploy shapes, at `39fbe4c` (RESEARCH-10 §1): what transfers and
  what is rejected (L17's resolution, L15–L16).

### 12.3 Named gates

| # | Claim | Settled by | Fallback |
|---|---|---|---|
| G-46c | `wrangler deploy` (or the REST sequence) works from a Bun-only machine against disposable Cloudflare resources, read back (version, bindings, assets, cron, headers); the read-back returns the candidate's version witness `/_strata/build-id` and requests a Version URL of the staged version, which must be refused (Version URLs off, §7.3 step 4; the witness, §2.2). | The owner's disposable worker name and scoped token; the D1 author runs it and the owner chooses P1's option. | No silent Node fallback; the Cloudflare target stays off and X1 waits. |
| G-oidc | GitHub's OIDC token's claim names, the `sub` format and the token's lifetime as this design assumes (from #41's text, not from a token this document read). | N2's CI probe with a real token from a disposable repository's Action. | The verification table changes to the observed claims; nothing else moves. |
| G-mcp | A real MCP client connects to a JSON-only Streamable HTTP endpoint with the `mcp-session-id` header and the 401 challenge. | C3's probe with the owner's client. | SSE is added for that client; the tools do not change. |
| G-sandbox | The compiler sandbox denies the environment, the filesystem outside the scratch and non-allow-listed hosts under Bun on the local runner. | C2's tests (`test/compiler/sandbox.test.ts`); a container on the hosted runner when it exists. | The local claim stays "no deploy credential and no secret file in the step" (RESEARCH-10 UNVERIFIED 1). |
| G-single | Bun runs a typed `strata/compiler.ts` with a type-only import stripped and fails closed on a runtime import. | C2's CI probe. | The contract drops the type-only import and ships its types as a `.d.ts` the file cannot import. |
| G-batch | A 50-page compile (≈ 200 statements in the import's shape) fits one D1 batch and one Bun transaction, `max(id)` alike. | C1's tests on both runtimes. | The cap drops to the measured bound; the contract does not change. |
| G-github | The per-site GitHub write credential's mechanics (a fine-grained PAT or an App installation token) and the compare-and-set commit call. | C6's probe against a disposable repository. | The commit path is the GitHub Contents API with `sha` as the CAS; a credential class that cannot express it is not used. |
| G-two-sites | RESEARCH-05's two-site acceptance (A's cookie, agent JWT, operator and push tokens at B; a swapped binding and an unknown host refused) on both runtimes. | R3 (Bun) and R4 (Cloudflare) rehearsals. | No site 2 is provisioned until it passes. |
| G-suffix | Whether Astro 7's rest parameters take a `.md` suffix (P4). | F1's CI probe. | The twin moves to `/_strata/docs/<slug>.md`. |
| G-race | A classification change racing a static build never serves a stale candidate, and a write during a static activation never lands between the record and the switch (spike #46's item 5). | ST1's test of the write pause (§2.2: a projection-visible write during the build → `stale` and re-queued, a draft-only save during it → not; a write during the pause → waits, then 503; the staging report precedes the pause and the record precedes the switch; a kill between the record and the switch → reconciled against the host, `active` only on the recorded version and a passing live read-back; a switch that times out with the candidate live → on to the live read-back; a `staged` build with no deploy row of any kind past the deadline → reaped, its artifact discarded by the build id, and one with a row never; `test/static.test.ts`), both runtimes, and ST3's withdrawal read-back (G-withdrawal: the `withdrawals` row retried until the 404 and the deletes, the write unacknowledged until then — L19). | Static mode does not ship. |
| G-withdrawal | On each proposed static host, the withdrawal of §2.2 removes a reclassified or unpublished page from **every** retained version, prefix or image that holds it, its aliases and caches — on Cloudflare a version minted from the receipt's manifest minus the page (no re-upload), a 404 read back after the deployment's propagation, then every version that held it deleted. What the read-back proves: one location's answer at one moment — "deployment changes take up to a few seconds to reach every location" and "waiting a fixed time or testing one location does not prove that every location has the change" (Version skew and static assets). | ST3's read-back per host; D1's on a disposable Worker name (G-46c's resources), where the propagation bound the final read-back waits is measured. | That host does not host reclassifiable content (O15); on Cloudflare a surviving cached copy makes the mutable pages `no-store` by `_headers` and adds Cache Purge to the operator token; a version that cannot be minted from the manifest alone → the withdrawal queues a site build and the `withdrawals` row stays `pending` until that build's activation, then the deletes make it `done`; the page is gone at the switch either way. **What the reader gets, and for how long:** the page, until that build's switch — a build's duration, minutes — and never after it; the write is not acknowledged until the deletes are confirmed (L19). |
| G-token-scope | The Cloudflare operator token's least scope (v0.7's U6, carried). | R4's rehearsal on disposable resources. | The broader credential stays operator-only and is never a fallback. |
| G-static-binding | The control-plane Worker's `SITE_<ID>_DB` binding per static site (L11) redeploys cleanly and reads the site's D1. | ST1's probe on a disposable database. | Static sites wait — editor, handlers and snapshot export alike (§1); a server site's export runs on its own server meanwhile. |
| G-types | The new Bun files typecheck and lint under the repository's `astro check`/ESLint (`@types/bun` is not in the tree; adding a dev dependency is P3's question). | B1's CI; P3's answer decides the toolchain. | Bun's test runner transpiles without typechecking (spike 46b-1); the files carry `@ts-expect-error` until then — not a permanent state. |
| G-ledger | Cross-runtime ledger reuse (a Wrangler-migrated database read by the Bun runner) — **not in v0.8**; a site's database has one runtime (§2.1). | A later lane, if a site moves. | None needed in v0.8. |

**Owner-supplied.** G-46c, G-token-scope and G-static-binding need the owner's disposable Cloudflare
resources and token; G-oidc and G-github a disposable repository; G-withdrawal a real static host;
G-mcp the owner's client; X1 the OIDC client secret (§10 step 2, through the panel's form — never
chat) and the site repository's name. The slices that wait on them are named in §11; every other
slice's gate is CI, apart from the owner's own decisions (P1 before D1, the go before §10 step 5).

## 13. Later

Billing and limits at N sites (500 Workers per Paid account, 100 custom domains per zone; Workers
for Platforms beyond — RESEARCH-04 §4.1, RESEARCH-05's ceilings); preview deployments per branch;
the hosted runner (P6); the version block in a site's Settings (v0.7's S4 — what it means once
Strata builds); backup, export and deletion of a site; moving a site between runtimes (G-ledger);
compartments; compiler dependencies and large-compile generation tables; code-mode `execute`,
`skills` and batched `call`; OAuth 2.1 metadata/DCR; analytics; the reader-facing docs MCP; a
narrower static predicate (published-only — P9's alternative); the near-WYSIWYG editor and the
landing page (their own lanes).

## Glossary

One glossary for the document; the vocabulary of §0.5 is binding.

| Term | Meaning |
|---|---|
| Site | One deployable on one domain: one editor, one database, one reader sign-in, one site code. The unit Strata builds and deploys. |
| Project | A content source and its compile step inside a site, mounted at a path prefix; a namespace in the site's database. Many per site. |
| Root project | The project whose prefix is empty — the site's own pages (web-edited, WYSIWYG, uploaded without a prefix). |
| Compiler | A project's `strata/compiler.ts` (`api: 1`): a small TypeScript program that turns an arbitrary source into pages and files through the ingest. Never site code. |
| Ingest | A project's compile step writing pages and files into the site's database through `src/store/` (push, pull, upload, WYSIWYG, or a compiler's output). |
| Site build | The Astro build of the site's code with its projects' content as data; one per site; static or server. |
| Mode | `static` (every published page public; plain files) or `server` (any published page not public; a Worker or the Bun server), decided per build by the compiler — drafts and history never decide it (P9). |
| Control plane | Strata's one deployable per installation: the dashboard, the registry, provisioning, the runner's API, and for static sites the editor, the panel and every `/_strata/*` handler (§1). |
| Registry | The control plane's database: sites, projects, sources, builds, deploys, `site_lease`, secrets, operators, `mcp_*`, `registry_audit`. |
| Site database | The per-site D1 database or `bun:sqlite` file: today's tables plus `projects`, `site`, `withdrawals`, `project_id`. |
| Projection | The site database's copy of its projects' descriptors, written, rewritten or deleted by the control plane; authoritative at the site until then and compared by nothing on the request path (L3). |
| Runner | The process that executes a build — `bunx @nevrlabs/strata build` locally, or the hosted runner later. |
| Generation | The site database's counter, bumped by an `AFTER` trigger on every projection-visible change — published content, classification, attachment visibility, a `.md` twin, a public file — never by a draft-only save; a snapshot and a static build are each bound to one; a server build reads the database live and has none (§2.2). |
| Snapshot | The anonymous published projection of a whole site at one generation, with a digest — the static build's content input and the proof of eligibility. |
| Activation | A static build's switch of the serving artifact: the runner stages and reports first — the artifact tagged with the build id and carrying its version witness — then the write pause from the activate transaction to the finalise, under the registry's lease with the reconcile run first — read back the staged bytes and the witness, record `switching`, switch, read back the live artifact, finalise the row and the build `active`, clear the pause — seconds, or 503s for up to 15 minutes if the control plane dies mid-activation; or, for a server build, the digest, the migrations, the record and the switch under the lease, with no pause (§2.2). |
| Withdrawal | A static site's removal of a page the database now forbids: the intent (`withdrawals`) committed with the forbidding write by its trigger, run by the control plane's worker after the commit — the page 404 where it was served and the retained copies deleted, `done` — from every retained version, prefix and image layer; **the write is acknowledged only when it is `done`** (L19), else it fails 503 and the row is retried; recorded as a `deploys` row of kind `withdrawal`, `pending` → `active` → `done` (§2.2). |
| Operator | A signed-in person or agent with control-plane permissions (`site:create`, `site:admin`, `build:run`). |
| Binding (`mcp_bindings`) | The row that scopes an agent token to sites and permissions; effective permission = token ∩ binding. |
| Approval | The owner's answer to an `approval`-policy MCP call, given in the panel within 15 minutes; single-use; re-verified on resume. |
| Site operator token | A site's `OPERATOR_TOKEN` (K15): authenticates the control plane to the site's admin routes and the site to the registry API. |
| Build credential | A control-plane-minted bearer for one build (audience = site + build id + the build's project; minted for one hour, re-minted with the CLI's bearer on expiry while the build runs, six hours at the most; spent when the build's ingest succeeds): its snapshot read and ingest relay only (L1). |
| CLI bearer | The CLI's credential after its loopback login: a control-plane-issued bearer (audience `strata-cli`, one hour, re-minted while the OIDC session lives) carrying the user's permissions; never a cookie (L12, K7). |
| Workload identity | GitHub's OIDC token from a repository's Action, verified with `jose` against GitHub's JWKS — by the site for a project's push, by the control plane for the site repository's `site-builds` call — and bound to a project or a site by its `aud` and `sub`. |
| Teaser | A site's restricted-page mode that lists title and level and answers a direct visit with a 403 Restricted page; the scoped exception to K2. |
| Twin | A page's Markdown representation at `<page>.md`, exactly as hidden as its HTML. |
| Scratch | A build's private working directory: the site's code at a commit, the pinned package, nothing else. |

## Sources

**Issues (NevrLabs/strata), read 2026-12-15:** the map #32 and its five comments; #39 (five
amendments), #53 (corrected), #54, #55, #41, #43 (reversed), #40, #44, #48 (widened), #56, #57, #42,
#46 (spike, with the three spike comments), #45, #47, #51, #58 (its resolution comment, cited in
L17).

**Research** (`/home/rpw/.cache/strata-lanes/research/`, read 2026-12-15):
`RESEARCH-03-build-runtime.md`, `RESEARCH-04-project-artifact-deploy.md`,
`RESEARCH-05-project-data-identity.md`, `RESEARCH-06-ai-native.md`,
`RESEARCH-07-sync-and-triggers.md`, `RESEARCH-08-v07-inventory.md`, `RESEARCH-09-bun-target.md` (§5
static rules, §6 the CLI, the adapter design, the diff table), `RESEARCH-10-compilers-mcp.md` (the
compiler contract, the tool table, the trust table, the size table). Each names its external sources
with the version or date read; this document adds the Cloudflare pages of §2.2's withdrawal and §7.3
steps 4–5, read 2026-12-16: the Workers API's Versions (Delete Worker Version), Version URLs,
Versions & deployments, Version overrides, Version skew and static assets, Workers Static Assets
(its manifest and caching behaviour) and its Headers page, the Wrangler configuration
(`preview_urls`) and the multipart upload metadata; and Wrangler's source at `wrangler@4.173.1`,
`packages/deploy-helpers/src/triggers/deploy.ts:224,1118-1133` (the call that sets it).

**Spikes** (`/home/rpw/.cache/strata-lanes/spike/`, read 2026-12-15): `SPIKE-46a-bun-build.md`
(run 49360164322, job 151904742468; branch `lane/spike-46a-bun-build` @ `efc10c9`),
`SPIKE-46b-db.md` (run 49446583495; `lane/spike-46b-bun-db` @ `f5c3428`),
`SPIKE-46b-http.md` (run 49449894371, job 152220455947; `lane/spike-46b-bun-http` @ `47b7ae1`).

**The skill** (`/home/rpw/.hermes/skills/strata-wiki-operations/`): `SKILL.md`,
`references/owner-direction.md` (the standing decisions), `references/design-closure-loop.md`.

**Product, at `3093d1e`:** `docs/design.md` (§2, §4–§8, §12.5, §12.10–§12.12),
`docs/design-v0.7-sites.md` (§0, §2.6, §6, §9, §10, §12), `docs/decisions/0001-routing.md`,
`package.json`, `wrangler.jsonc`, `astro.config.mjs`, `migrations/0001_init.sql`,
`migrations/0008_push_sync.sql`, `src/plugin/index.js`, `src/plugin/http.ts`,
`src/plugin/middleware.ts`, `src/plugin/routes/{api,push,sync-sources,import,edit-write,Page.astro}.ts`,
`src/auth/{index,bearer,claims,config,http,oidc}.ts`, `src/store/{pages,audit,import,sync,write}.ts`,
`src/sync/{reconcile,github}.ts`, `src/worker.ts`, `src/push-worker.ts`, `src/env.d.ts`,
`src/csp.ts`, `public/_headers`, `scripts/guards.mjs`, `eslint.k1.mjs`, `.github/workflows/{ci,deploy,sync}.yml`.
