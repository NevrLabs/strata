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
    with: { docs-dir: docs/, path-prefix: acme/ }
    secrets:
      STRATA_URL: ${{ secrets.STRATA_URL }}
      STRATA_SYNC_TOKEN: ${{ secrets.STRATA_SYNC_TOKEN }}
```

Create the source once with the operator token: `POST /_strata/admin/sync-sources` with `{ "name": "acme", "path_prefix": "" }`. Store the returned token as the repo secret `STRATA_SYNC_TOKEN`. It is shown once; only its hash is kept. `STRATA_URL` is the wiki's origin.

**The path the workflow sends is the page's path.** `path-prefix` is put in front of every file, so with `acme/` the file `docs/install.md` is the page `/acme/install`, served at `/docs/acme/install`. Use one prefix per repository: a page at the same path from two sources is a conflict, and the page that is already there wins. On the push path a source's `path_prefix` only narrows what it accepts, to paths under it, and the caller's `path-prefix` must then keep every file under it. Leave both empty unless two sources share a repository. (The optional cron pull removes the prefix instead.)

A file without a `level:` in its frontmatter publishes at the top level, so only top-clearance readers see it.

A run ends by sending the full list of the files it pushed, as it pushed them. The wiki works out each listed file's page with the push's own rule and archives the source's pages at any other path (one exception is described below). Archiving every page of the source needs the operator's allowance, however the listing gets there: an empty folder, or a listing that names none of the source's pages (a caller that forgot the source's prefix, say), is rejected and archives nothing. The workflow sends that allowance only for an empty folder, so a source is emptied on purpose only by emptying the folder, or by a request sent by hand.

A source that pushed under an earlier version, which removed the prefix, keeps its old pages where that rule put them. Its next run archives each one once the same file has arrived under its full path, or once its file is gone from the listing (it was deleted). A file that run refused leaves its old page in place until a later run accepts it. Such a page counts when the wiki decides whether a listing would archive everything, so a listing that names none of the source's pages is refused while one is live.

Link pages the way the repository links its files (`./adr/001.md`, and `index.md` for a folder) or the way Starlight does (`./adr/001.html`). Both open the page. A link to a page the reader may not see is plain text. A relative link starts next to the page's file; a page that comes from an `index.md` is its folder, so its links to pages start inside that folder. Any other relative link is read as a link to a page that does not exist, so it is plain text. An image address, or a relative link that leads outside `/docs/`, is left as written, and the browser resolves it against the page's address, which has no trailing slash even for such a page: give those an absolute path.

To rotate a token, revoke the source (`DELETE /_strata/admin/sync-sources/<id>`) and create it again with the same name and prefix. It keeps its id, so its pages stay its own, and it keeps its `glob` and `allow_empty` unless you send new ones. A second live source with the same name and prefix is refused with a 409.

An empty directory would archive every page of the source. The run fails on it unless the source was created with `"allow_empty": true`.

License: [FSL-1.1-ALv2](LICENSE) (becomes Apache-2.0 two years after each release).
