# 7.3 MT-23: the Polarein Notetaker: Node and Debian's small Chromium, nothing else (no packages from npm, no secrets).
FROM node:22-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends chromium-headless-shell ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY server/notetaker ./
RUN mkdir -p /profile /data && chown node /profile /data && chmod 700 /profile
USER node
ENV NODE_NO_WARNINGS=1
CMD ["node", "run.ts"]
