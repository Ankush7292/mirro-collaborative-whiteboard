import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, '../../../.env') });

export interface SyncConfig {
  port: number;
  databaseUrl: string;
  redisUrl: string;
  jwtSecret: string;
  internalApiSecret: string;
  flushIntervalMs: number;
  compactAfterUpdates: number;
  autoVersionIntervalMs: number;
  idleRoomEvictMs: number;
}

export function loadSyncConfig(env: NodeJS.ProcessEnv = process.env): SyncConfig {
  return {
    port: Number(env.SYNC_PORT ?? 4001),
    databaseUrl:
      env.DATABASE_URL ?? 'postgresql://mirro:mirro_dev_password@localhost:5432/mirro',
    redisUrl: env.REDIS_URL ?? 'redis://localhost:6379',
    jwtSecret: env.JWT_SECRET ?? 'mirro-dev-jwt-secret-change-in-prod',
    internalApiSecret: env.INTERNAL_API_SECRET ?? 'mirro-dev-internal-secret',
    flushIntervalMs: Number(env.SYNC_FLUSH_INTERVAL_MS ?? 200),
    compactAfterUpdates: Number(env.SYNC_COMPACT_AFTER_UPDATES ?? 200),
    autoVersionIntervalMs: Number(env.SYNC_AUTO_VERSION_INTERVAL_MS ?? 600_000),
    idleRoomEvictMs: Number(env.SYNC_IDLE_ROOM_EVICT_MS ?? 60_000),
  };
}
