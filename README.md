# Strata Wiki

Docs where every page has a classification level, and each reader sees only what their identity provider clears them for.

Strata is a [Starlight](https://starlight.astro.build) plugin. Pages are stored in Cloudflare D1, edited in the browser, and go live on save, with no rebuild. Readers sign in through any OIDC provider. The theme, layout, components and i18n all come from Starlight configuration.

Status: design. See [docs/design.md](docs/design.md). Work is tracked in GitHub issues.

## Sync from a git repo

A docs repo keeps its Markdown where it is and pushes it — one reusable workflow, a per-source token, no GitHub App, no extra permissions:

```yaml
# .github/workflows/sync.yml in the docs repo
jobs:
  sync:
    uses: NevrLabs/strata/.github/workflows/sync.yml@main
    with: { docs-dir: docs/, path-prefix: docs/ }
    secrets:
      STRATA_URL: ${{ secrets.STRATA_URL }}
      STRATA_SYNC_TOKEN: ${{ secrets.STRATA_SYNC_TOKEN }}
```

Create the source once with the operator token — `POST /_strata/admin/sync-sources` with `{ "name": "acme", "path_prefix": "docs/" }` — and store the returned token as the repo secret `STRATA_SYNC_TOKEN` (it is shown once; only its hash is kept). `STRATA_URL` is the wiki's origin. A file without a `level:` in its frontmatter publishes at the top level, so only top-clearance readers see it.

License: [FSL-1.1-ALv2](LICENSE) (becomes Apache-2.0 two years after each release).
