import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, '../../../.env') });

export interface ApiConfig {
  port: number;
  databaseUrl: string;
  redisUrl: string;
  syncInternalUrl: string;
  jwtSecret: string;
  internalApiSecret: string;
  enableEvalHooks: boolean;
  publicAppUrl: string;
}

export function loadApiConfig(env: NodeJS.ProcessEnv = process.env): ApiConfig {
  return {
    port: Number(env.API_PORT ?? 4000),
    databaseUrl:
      env.DATABASE_URL ?? 'postgresql://mirro:mirro_dev_password@localhost:5432/mirro',
    redisUrl: env.REDIS_URL ?? 'redis://localhost:6379',
    syncInternalUrl: env.SYNC_INTERNAL_URL ?? 'http://localhost:4001',
    jwtSecret: env.JWT_SECRET ?? 'mirro-dev-jwt-secret-change-in-prod',
    internalApiSecret: env.INTERNAL_API_SECRET ?? 'mirro-dev-internal-secret',
    enableEvalHooks: env.ENABLE_EVAL_HOOKS === 'true',
    publicAppUrl: (env.PUBLIC_APP_URL ?? 'http://localhost:5173').replace(/\/$/, ''),
  };
}
