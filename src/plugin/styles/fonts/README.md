# Fonts

The Handbook theme's two faces, self-hosted so the install needs no font CDN and the
CSP stays `default-src 'self'` (design §8). Both are variable WOFF2, latin subset,
normal axis (`font-display: swap` in `../theme.css`).

| File | Family | Weights | Source (pinned) | Version | SHA-256 |
|---|---|---|---|---|---|
| `inter-latin-wght-normal.woff2` | Inter | 400–700 | https://cdn.jsdelivr.net/npm/@fontsource-variable/inter@5.3.2/files/inter-latin-wght-normal.woff2 | 5.3.2 | `7607354f1c7c3affaa83d5efbc70b35528d5f4a9d2976f5537c21a5ffc9caa90` |
| `jetbrains-mono-latin-wght-normal.woff2` | JetBrains Mono | 400–500 | https://cdn.jsdelivr.net/npm/@fontsource-variable/jetbrains-mono@5.3.1/files/jetbrains-mono-latin-wght-normal.woff2 | 5.3.1 | `18be452724bfdc236c074ca94a249a7f41a86752c7d04ab258ce9ed5651f6a7e` |

Both files start with the WOFF2 signature `wOF2`. They are the files of the
`@fontsource-variable/inter@5.3.2` and `@fontsource-variable/jetbrains-mono@5.3.1`
packages (`files/*-latin-wght-normal.woff2`). Licences: SIL Open Font License 1.1,
the packages' `LICENSE` copied beside the fonts as `OFL-Inter.txt` and
`OFL-JetBrainsMono.txt`.
