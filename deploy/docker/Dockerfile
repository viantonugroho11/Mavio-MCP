FROM node:24-bookworm-slim AS build
WORKDIR /app

RUN corepack enable

COPY pnpm-workspace.yaml pnpm-lock.yaml package.json tsconfig.base.json turbo.json ./
COPY patches ./patches
COPY apps ./apps
COPY packages ./packages

RUN pnpm install --frozen-lockfile
RUN pnpm --filter @mavio/server... build

# Deploy prunes down to server-only production tree
RUN pnpm --filter @mavio/server --prod deploy /out

FROM node:24-bookworm-slim AS runtime
WORKDIR /app

COPY --from=build --chown=node:node /out /app
USER node

# MAVIO_HTTP_HOST: listen on all interfaces inside the container; publish the
# port on 127.0.0.1 from the host if it must stay local.
ENV NODE_ENV=production \
    MAVIO_HTTP_PORT=4000 \
    MAVIO_HTTP_HOST=0.0.0.0 \
    MAVIO_CONFIG_PATH=/etc/mavio/mavio.config.yaml

EXPOSE 4000
HEALTHCHECK --interval=10s --timeout=3s --start-period=20s --retries=5 \
  CMD node -e "fetch('http://127.0.0.1:4000/readyz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "dist/main.js"]
