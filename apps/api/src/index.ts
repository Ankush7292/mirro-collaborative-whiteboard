import { createDb } from '@mirro/db';
import { buildApiApp } from './app.js';
import { loadApiConfig } from './config.js';

async function start() {
  const config = loadApiConfig();
  const { db, pool } = createDb(config.databaseUrl);
  const app = await buildApiApp({ db, config, logger: true });

  const shutdown = async () => {
    await app.close();
    await pool.end();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  await app.listen({ port: config.port, host: '0.0.0.0' });
}

start().catch((err) => {
  console.error('[api] Fatal startup error:', err);
  process.exit(1);
});
