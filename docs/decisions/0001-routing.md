# 0001 — Page route lives under `/docs/`

## Decision

The plugin injects `Page.astro` at `/docs/[...slug]`. `/` redirects to `/docs/`.
`astro.config.mjs` sets Starlight's `disable404Route: true`; Strata injects `/404`
(`NotFound.astro`) and renders it through `<StarlightPage>`, so every 404 has one producer.

## Why

Starlight always injects its own `[...slug]` page route. Two identical rest-parameter
patterns tie, and Starlight's route wins, so a Strata route at `[...slug]` would never run.
Astro sorts a static first segment ahead of a dynamic one, so `/docs/...` reaches Strata
and `/...` stays with Starlight.

## Consequences

- Stored page URLs start with `/docs/`. The `docs` content collection stays empty.
- Pages can never shadow `/`, `/_strata/*`, `/404`, or Starlight's own `/...` routes.
- Proof: CI runs the built Worker and asserts `/docs/` returns the seeded D1 body
  (`scripts/smoke.sh`), not Starlight's empty 404.
