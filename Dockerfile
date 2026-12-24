# One image, two services (compose.yaml): `web` runs `next start`, `collab` runs the Hocuspocus/meetings process.
FROM node:22-bookworm-slim AS base
# Corepack keeps the pnpm download here, not in root's home, so the non-root user of the final stage can run it.
ENV COREPACK_HOME=/usr/local/share/corepack
# ffmpeg: audio conversion in the collab process. glibc (not Alpine): sherpa-onnx-node's native addon needs it.
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg ca-certificates \
    && rm -rf /var/lib/apt/lists/* && corepack enable && corepack prepare pnpm@9.12.0 --activate \
    && chmod -R a+rX /usr/local/share/corepack
WORKDIR /app

FROM base AS build
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile
COPY . .
# NEXT_PUBLIC_* values are inlined into the browser bundle here, so they are build arguments, not runtime settings.
ARG NEXT_PUBLIC_COLLAB_URL=ws://127.0.0.1:1234
ARG NEXT_PUBLIC_SENTRY_DSN=
# No default on purpose: when it is not passed, the variable does not exist and the browser uses <this host>:1235 (live/capture.ts).
ARG NEXT_PUBLIC_REALTIME_URL
# The type check needs more than Node's default on a machine with 8 GB (2 GB): it ran out of memory on 24 Dec 2026.
RUN NODE_OPTIONS=--max-old-space-size=4096 pnpm build && rm -rf .next/cache

FROM base
ENV NEXT_TELEMETRY_DISABLED=1
# Speech engine: faster-whisper in its own venv; the collab process starts it per meeting (server/stt/whisper-server.ts) through this launcher.
# Slow PyPI: put linux aarch64 cp311 wheels in docker/stt-faster-whisper/wheels/ (pip download, see docs/HANDOFF.md §8) and the
# build installs from them offline. ponytail: the copied wheels stay in a layer (~90 MB); a BuildKit cache mount would avoid that.
COPY docker/stt-faster-whisper/requirements.txt /tmp/fw.txt
COPY docker/stt-faster-whisper/wheels/ /tmp/fwwheels/
RUN apt-get update && apt-get install -y --no-install-recommends python3 python3-venv && rm -rf /var/lib/apt/lists/* \
    && python3 -m venv /opt/fw \
    && if ls /tmp/fwwheels/*.whl >/dev/null 2>&1; then /opt/fw/bin/pip install --no-cache-dir --no-index --find-links /tmp/fwwheels -r /tmp/fw.txt; \
       else /opt/fw/bin/pip install --no-cache-dir --timeout 120 --retries 10 -r /tmp/fw.txt; fi \
    && rm -rf /tmp/fw.txt /tmp/fwwheels \
    && printf '#!/bin/sh\nexec /opt/fw/bin/python -u /app/docker/stt-faster-whisper/server.py "$@"\n' > /usr/local/bin/faster-whisper-server && chmod +x /usr/local/bin/faster-whisper-server
COPY --from=build /app /app
# Not root: the app only writes to uploads and data (compose bind-mounts both; on Linux hosts chown them to uid 1000).
RUN mkdir -p /app/uploads /app/data && chown -R node:node /app/uploads /app/data /app/.next
USER node
EXPOSE 3100 1234 1235 8179
CMD ["pnpm", "exec", "next", "start", "-p", "3100"]
