FROM node:22-alpine
WORKDIR /app
RUN corepack enable && corepack prepare pnpm@12.30.1 --activate

COPY package.json pnpm-workspace.yaml pnpm-lock.yaml* tsconfig.base.json ./
COPY packages ./packages
COPY apps/api ./apps/api

RUN pnpm install --filter @mirro/api... --frozen-lockfile || pnpm install --filter @mirro/api...

EXPOSE 4000
CMD ["pnpm", "--filter", "@mirro/api", "start"]
