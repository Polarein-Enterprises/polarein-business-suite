# One image, two services (compose.yaml): `web` runs `next start`, `collab` runs the Hocuspocus/meetings process.
FROM node:22-bookworm-slim AS base
# ffmpeg: audio conversion in the collab process. glibc (not Alpine): sherpa-onnx-node's native addon needs it.
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg ca-certificates \
    && rm -rf /var/lib/apt/lists/* && corepack enable && corepack prepare pnpm@9.12.0 --activate
WORKDIR /app

FROM base AS build
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile
COPY . .
# NEXT_PUBLIC_* values are inlined into the browser bundle here, so they are build arguments, not runtime settings.
ARG NEXT_PUBLIC_COLLAB_URL=ws://127.0.0.1:1234
ARG NEXT_PUBLIC_SENTRY_DSN=
RUN pnpm build && rm -rf .next/cache

FROM base
ENV NEXT_TELEMETRY_DISABLED=1
COPY --from=build /app /app
EXPOSE 3100 1234 1235 8179
CMD ["pnpm", "exec", "next", "start", "-p", "3100"]
