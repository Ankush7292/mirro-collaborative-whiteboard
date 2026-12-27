import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { createDb } from './client.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, '../../../.env') });

async function main() {
  const { db, pool } = createDb();
  try {
    const migrationsFolder = path.resolve(__dirname, '../drizzle');
    console.log(`[db] Running migrations from ${migrationsFolder}...`);
    await migrate(db, { migrationsFolder });
    console.log('[db] Migrations completed successfully.');
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  console.error('[db] Migration failed:', err);
  process.exit(1);
});
