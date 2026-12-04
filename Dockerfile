# syntax = docker/dockerfile:1

# The one place Bun's version is pinned; the Nix dev shell reads it too.
# Change it with scripts/update-bun.sh, which also updates nix/bun-hashes.json.
ARG BUN_VERSION=1.4.5
FROM docker.io/oven/bun:${BUN_VERSION} AS base

LABEL fly_launch_runtime="Bun"

WORKDIR /app

ENV NODE_ENV="production"

FROM base AS build

COPY --link bun.lock package.json ./
COPY --link patches ./patches
RUN bun install --frozen-lockfile

COPY --link . .
RUN bun run build

# Only what the server imports at runtime, without the build and test tools.
FROM base AS deps

COPY --link bun.lock package.json ./
COPY --link patches ./patches
RUN bun install --frozen-lockfile --production

FROM base
ARG HOST=0.0.0.0
ARG PORT=4321

COPY --from=build /app/dist /app/dist
COPY --from=build /app/public /app/public
COPY --from=deps /app/node_modules /app/node_modules
COPY --from=build /app/src/db/migrations /app/src/db/migrations
COPY --from=build /app/src/assets/fonts /app/src/assets/fonts
COPY --from=build /app/package.json /app/package.json

ENV HOST=${HOST}
ENV PORT=${PORT}

# BUN_JSC_forceGCSlowPaths=1 makes garbage collection more aggressive, which
# helps prevent OOM in memory-constrained containers.
ENV BUN_JSC_forceGCSlowPaths=1

EXPOSE ${PORT}
# --smol trades some speed for a smaller heap.
CMD [ "bun", "--smol", "dist/main.bun.js" ]
