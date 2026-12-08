# Agent rules for NevrLabs/strata

Read `docs/design.md` first. It is the spec; if code and spec disagree, raise it in the PR and do not silently diverge.

## Hard rules
- Stack: Astro 7 (`output: 'server'`), `@astrojs/starlight` (`prerender: false`), `@astrojs/cloudflare`, TypeScript strict, pnpm, vitest. Libraries already chosen: `markdown-it`, `jose`. Do not add a dependency when a few lines do the job.
- All D1 access lives in `src/store/` and every exported function takes a `Reader` (design §2, K1). Nothing else touches `env.DB`.
- Keep it small. No abstraction with one implementation, no config for a value that never changes.
- No secrets in code, commits, PR bodies or logs. Cloudflare credentials exist only as GitHub Actions secrets.
- Never push to `main`. Work on `lane/<name>`, open a PR to `main`, and let CI decide.
- The local host cannot run pnpm/node builds. Do not try to install toolchains locally; **CI is the build and test gate**. Push, read the CI logs (`gh run view --log-failed`), fix, and push again until green.
- Every security control (K-number in design §7) that your lane owns ships with a test that fails without the control.

## Layout
```
astro.config.mjs        install config (this repo is also the demo install for wiki.entelechia.cloud)
wrangler.jsonc          Worker, D1 binding DB, R2 binding FILES, cron
migrations/             D1 SQL migrations (numbered, append-only)
src/plugin/index.ts     strata() Starlight plugin: injects routes + middleware
src/middleware.ts       builds Reader, sets headers
src/store/              the only D1 access
src/auth/               OIDC BFF, sessions, bearer verification, clearance mapping
src/render/             markdown-it setup
src/pages/_strata/      Strata routes
src/components/         Strata UI (Search override, badge, editor, history)
test/                   vitest
```

## PR contract
- Title `[Pn] …`; body: what changed, which K-controls are covered and by which test, anything deferred.
- Last line of your final message: `PR <url>, head <sha>, checks <state>`.
