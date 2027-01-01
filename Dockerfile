FROM node:22.24.0-bookworm-slim AS base

ENV PNPM_HOME=/pnpm
ENV PATH=$PNPM_HOME:$PATH

RUN corepack enable && corepack prepare pnpm@10.17.1 --activate
WORKDIR /app

FROM base AS deps
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY patches/ patches/
COPY packages/contracts/package.json packages/contracts/
COPY packages/agent/package.json packages/agent/
RUN pnpm install --frozen-lockfile

FROM deps AS build
COPY . .
RUN pnpm build

FROM base AS runner
COPY LICENSE ./
ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=3000
ENV COREPACK_HOME=/app/.corepack

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY patches/ patches/
COPY packages/contracts/ packages/contracts/
COPY packages/agent/package.json packages/agent/
COPY --from=build /app/.output/public .output/public
COPY --from=build /app/.output/server/index.mjs .output/server/index.mjs
COPY --from=build /app/packages/server/db/migrations packages/server/db/migrations
RUN mkdir -p /app/.data /app/.corepack \
  && corepack prepare pnpm@10.17.1 --activate \
  && pnpm install --prod --frozen-lockfile --store-dir /tmp/production-store \
  && rm -rf /tmp/production-store \
  && chown -R node:node /app/.data /app/.corepack

# A restrictive checkout umask must not prevent the runtime user reading app files.
RUN chmod -R a+rX packages .output package.json
USER node

EXPOSE 3000
ENV CLASSY_VOLUME=/app/.data
CMD ["node", ".output/server/index.mjs"]
