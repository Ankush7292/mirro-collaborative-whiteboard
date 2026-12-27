import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { drizzle } from 'drizzle-orm/pglite';
import type { MirroDb } from './client.js';
import * as schema from './schema.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export interface PgliteLike {
  exec(query: string): Promise<unknown>;
  query: unknown;
}

/**
 * Applies all generated Drizzle SQL migrations to an in-process PGlite PostgreSQL
 * engine and returns a typed MirroDb instance for integration tests.
 */
export async function setupPgliteDb<T extends PgliteLike>(pg: T): Promise<MirroDb> {
  const drizzleDir = path.resolve(__dirname, '../drizzle');
  const sqlFiles = fs
    .readdirSync(drizzleDir)
    .filter((f) => f.endsWith('.sql'))
    .sort();

  for (const file of sqlFiles) {
    const rawSql = fs.readFileSync(path.join(drizzleDir, file), 'utf8');
    const statements = rawSql
      .split('--> statement-breakpoint')
      .map((s) => s.trim())
      .filter(Boolean);
    for (const stmt of statements) {
      await pg.exec(stmt);
    }
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return drizzle(pg as any, { schema }) as unknown as MirroDb;
}
