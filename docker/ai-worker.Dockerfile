FROM node:22-alpine
WORKDIR /app
RUN corepack enable && corepack prepare pnpm@12.30.1 --activate

COPY package.json pnpm-workspace.yaml pnpm-lock.yaml* tsconfig.base.json ./
COPY packages ./packages
COPY apps/ai-worker ./apps/ai-worker

RUN pnpm install --filter @mirro/ai-worker... --frozen-lockfile || pnpm install --filter @mirro/ai-worker...

CMD ["pnpm", "--filter", "@mirro/ai-worker", "start"]
