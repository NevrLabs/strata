# The Bun server image (design v0.8 §7.3, §11 B3): the pinned runtime, a
# non-root user, the built `dist/` trees, locked runtime dependencies and an
# empty data volume. No credential and no database in any layer.
FROM oven/bun:1.4.5@sha256:3aa040e5445efa09d75bb428a64ba50db13e2b3ac9b6b0c7f145615f62b2ee18

RUN useradd --system --uid 10001 --user-group --no-create-home --home-dir /app strata

WORKDIR /app
COPY package.json ./package.json
COPY dist ./dist
COPY node_modules ./node_modules

RUN mkdir -p /data && chown strata:strata /data && chmod 700 /data

ENV STRATA_DATA_DIR=/data HOST=0.0.0.0 PORT=4321
VOLUME /data
EXPOSE 4321
USER strata

# The built server entry carries Astro's portable manifest: its relative
# `buildClientDir` resolves against the chunk's own URL (`../client/`), so the
# same `dist/server/entry.mjs` runs from `/app/dist` wherever it was built.
CMD ["bun", "./dist/server/entry.mjs"]
