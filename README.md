# Strata Wiki

Docs where every page has a classification level, and each reader sees only what their identity provider clears them for.

Strata is a [Starlight](https://starlight.astro.build) plugin. Pages are stored in Cloudflare D1, edited in the browser, and go live on save, with no rebuild. Readers sign in through any OIDC provider. The theme, layout, components and i18n all come from Starlight configuration.

Status: design. See [docs/design.md](docs/design.md). Work is tracked in GitHub issues.

## Sync from a git repo

A docs repo keeps its Markdown where it is and pushes it: one reusable workflow, a per-source token, no GitHub App, and no permission beyond reading its own repository.

```yaml
# .github/workflows/sync.yml in the docs repo
on:
  push:
    branches: [main]
jobs:
  sync:
    # Pin the commit. The pin covers the workflow and the script it runs with the token.
    uses: NevrLabs/strata/.github/workflows/sync.yml@<commit>
    with: { docs-dir: docs/, path-prefix: docs/ }
    secrets:
      STRATA_URL: ${{ secrets.STRATA_URL }}
      STRATA_SYNC_TOKEN: ${{ secrets.STRATA_SYNC_TOKEN }}
```

Create the source once with the operator token: `POST /_strata/admin/sync-sources` with `{ "name": "acme", "path_prefix": "docs/" }`. Store the returned token as the repo secret `STRATA_SYNC_TOKEN`. It is shown once; only its hash is kept. `STRATA_URL` is the wiki's origin. A file without a `level:` in its frontmatter publishes at the top level, so only top-clearance readers see it.

To rotate a token, revoke the source (`DELETE /_strata/admin/sync-sources/<id>`) and create it again with the same name and prefix. It keeps its id, so its pages stay its own, and it keeps its `glob` and `allow_empty` unless you send new ones. A second live source with the same name and prefix is refused with a 409.

An empty directory would archive every page of the source. The run fails on it unless the source was created with `"allow_empty": true`.

License: [FSL-1.1-ALv2](LICENSE) (becomes Apache-2.0 two years after each release).
