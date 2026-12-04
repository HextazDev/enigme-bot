# TypeScript 7 ships its compiler as a per-platform optional dependency, which the
# native build stage below omits: compile in a dedicated stage that keeps optional
# dependencies and skips install scripts (no native addon is needed to run tsc).
FROM node:24-bookworm-slim AS compile
WORKDIR /app
COPY package*.json ./
RUN npm ci --include=dev --ignore-scripts
COPY tsconfig.json deploy-commands.ts ./
COPY scripts ./scripts
COPY src ./src
RUN npm run build

FROM node:24-bookworm-slim AS build
RUN apt-get update && apt-get install -y --no-install-recommends \
    python3 make g++ libcairo2-dev libpango1.0-dev libjpeg-dev libgif-dev librsvg2-dev \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package*.json ./
# sqlite3@6 prebuilt binaries require GLIBC_2.38 but the runtime stage is
# node:24-bookworm-slim (glibc 2.36) -> ERR_DLOPEN_FAILED at boot.
# Build native modules from source inside the bookworm build stage so the
# compiled bindings match the runtime glibc. Omit sqlite3's optional node-gyp
# so builds use npm's bundled node-gyp (compatible with tar@8 override).
RUN npm_config_build_from_source=true npm ci --include=dev --omit=optional
RUN npm prune --omit=dev --omit=optional

FROM node:24-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends \
    libcairo2 libpango-1.0-0 libpangocairo-1.0-0 libjpeg62-turbo libgif7 librsvg2-2 \
    fonts-dejavu-core fontconfig \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=build /app/package*.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=compile /app/dist ./dist
RUN mkdir -p /app/data && chown node:node /app/data
ENV NODE_ENV=production DATA_DIR=/app/data
USER node
HEALTHCHECK --interval=60s --timeout=5s --start-period=30s --retries=3 \
  CMD node -e "const fs=require('node:fs'); process.exit(fs.existsSync('/proc/1/cmdline') ? 0 : 1)"
CMD ["node", "--enable-source-maps", "dist/src/index.js"]
