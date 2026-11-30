# syntax=docker/dockerfile:1.7
# The bundle is plain JS, so it is built once on the build host for every target platform.
FROM --platform=$BUILDPLATFORM oven/bun:1.4.3 AS build
WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile
COPY . .
RUN bun run build

FROM oven/bun:1.4.3-alpine
ARG VERSION=dev
LABEL org.opencontainers.image.title="llamaamp" \
      org.opencontainers.image.version="${VERSION}" \
      org.opencontainers.image.description="LlamaAmp: music and audiobook player with a shared jukebox for Plex"
WORKDIR /app
# Server bundle is self-contained (hono bundled); only static web assets ship alongside
COPY --from=build /app/dist ./dist
RUN mkdir -p /data && chown bun:bun /data
ENV NODE_ENV=production PORT=3006 DATA_DIR=/data WEB_DIR=/app/dist/web
EXPOSE 3006
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -q --spider http://127.0.0.1:${PORT}/api/health || exit 1
USER bun
CMD ["bun", "dist/server/index.js"]
