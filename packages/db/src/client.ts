import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import * as schema from './schema.js';

export function createDbPool(connectionString?: string): Pool {
  const url =
    connectionString ??
    process.env.DATABASE_URL ??
    'postgresql://mirro:mirro_dev_password@localhost:5432/mirro';

  return new Pool({
    connectionString: url,
    max: 20,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
  });
}

export function createDb(connectionString?: string) {
  const pool = createDbPool(connectionString);
  const db = drizzle(pool, { schema });
  return { db, pool };
}

export type MirroDb = ReturnType<typeof createDb>['db'];
