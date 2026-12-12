# BotCamp v0.7 Multi-Stage Container Image (Node 24 Alpine)
# Builds all workspaces once; runtime image serves `services/api/dist/cli.js`
# (+ offline `apps/web/public` UI) and supports `services/worker/dist/cli.js` command override.

FROM node:24-alpine AS builder
WORKDIR /app

RUN corepack enable

# Copy lockfile and workspace manifests first for deterministic layer caching
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml tsconfig.base.json tsconfig.json ./
COPY apps/runner/package.json ./apps/runner/package.json
COPY apps/web/package.json ./apps/web/package.json
COPY services/api/package.json ./services/api/package.json
COPY services/worker/package.json ./services/worker/package.json
COPY packages/agent-adapter/package.json ./packages/agent-adapter/package.json
COPY packages/content/package.json ./packages/content/package.json
COPY packages/contracts/package.json ./packages/contracts/package.json
COPY packages/oar-host/package.json ./packages/oar-host/package.json
COPY packages/policy/package.json ./packages/policy/package.json
COPY packages/provider-clients/package.json ./packages/provider-clients/package.json
COPY packages/runtime-extensions/package.json ./packages/runtime-extensions/package.json
COPY packages/sync/package.json ./packages/sync/package.json
COPY packages/task-core/package.json ./packages/task-core/package.json
COPY packages-optional/characters/package.json ./packages-optional/characters/package.json
COPY packages-optional/presentation/package.json ./packages-optional/presentation/package.json
COPY packages-optional/rewards/package.json ./packages-optional/rewards/package.json

RUN pnpm install --frozen-lockfile

COPY apps ./apps
COPY services ./services
COPY packages ./packages
COPY packages-optional ./packages-optional
COPY docs/a2a-openapi-v1.json ./docs/

RUN pnpm build

FROM node:24-alpine AS runtime
WORKDIR /app

ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=4020
ENV BOTCAMP_DISABLE_DEMO_SEED=true
ENV BOTCAMP_PLATFORM_DB_PATH=/app/.botcamp-data/platform.sqlite

COPY --from=builder /app/package.json /app/pnpm-workspace.yaml ./
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/packages ./packages
COPY --from=builder /app/services ./services
COPY --from=builder /app/apps/web/package.json ./apps/web/package.json
COPY --from=builder /app/apps/web/dist ./apps/web/dist
COPY --from=builder /app/apps/web/public ./apps/web/public
COPY --from=builder /app/apps/runner/package.json ./apps/runner/package.json
COPY --from=builder /app/apps/runner/dist ./apps/runner/dist
COPY --from=builder /app/apps/runner/node_modules ./apps/runner/node_modules

RUN mkdir -p /app/.botcamp-data && chown -R node:node /app/.botcamp-data

USER node

EXPOSE 4020

CMD ["node", "services/api/dist/cli.js"]
