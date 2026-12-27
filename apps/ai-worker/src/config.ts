import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, '../../../.env') });

export type AiProviderKind = 'mock' | 'gemini' | 'openai_compatible';

export interface WorkerConfig {
  databaseUrl: string;
  redisUrl: string;
  syncInternalUrl: string;
  internalApiSecret: string;
  aiProvider: AiProviderKind;
  aiApiKey: string;
  aiBaseUrl: string;
  aiModel: string;
}

export function loadWorkerConfig(env: NodeJS.ProcessEnv = process.env): WorkerConfig {
  const rawProvider = (env.AI_PROVIDER ?? 'mock').toLowerCase();
  const aiProvider: AiProviderKind =
    rawProvider === 'gemini' || rawProvider === 'openai_compatible' ? rawProvider : 'mock';

  return {
    databaseUrl:
      env.DATABASE_URL ?? 'postgresql://mirro:mirro_dev_password@localhost:5432/mirro',
    redisUrl: env.REDIS_URL ?? 'redis://localhost:6379',
    syncInternalUrl: (env.SYNC_INTERNAL_URL ?? 'http://localhost:4001').replace(/\/$/, ''),
    internalApiSecret: env.INTERNAL_API_SECRET ?? 'mirro-dev-internal-secret',
    aiProvider,
    aiApiKey: env.AI_API_KEY ?? '',
    aiBaseUrl: (env.AI_BASE_URL ?? 'https://api.openai.com/v1').replace(/\/$/, ''),
    aiModel: env.AI_MODEL ?? (aiProvider === 'gemini' ? 'gemini-3.5-flash-lite' : 'gpt-4o-mini'),
  };
}
