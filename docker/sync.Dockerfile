FROM node:22-alpine
WORKDIR /app
RUN corepack enable && corepack prepare pnpm@12.30.1 --activate

COPY package.json pnpm-workspace.yaml pnpm-lock.yaml* tsconfig.base.json ./
COPY packages ./packages
COPY apps/sync ./apps/sync

RUN pnpm install --filter @mirro/sync... --frozen-lockfile || pnpm install --filter @mirro/sync...

EXPOSE 4001
CMD ["pnpm", "--filter", "@mirro/sync", "start"]
