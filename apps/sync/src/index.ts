import { createDb } from '@mirro/db';
import { loadSyncConfig } from './config.js';
import { createSyncServer } from './server.js';

async function start() {
  const config = loadSyncConfig();
  const { db, pool } = createDb(config.databaseUrl);
  const sync = createSyncServer({ db, config });

  const shutdown = async () => {
    console.log('[sync] Shutting down gracefully...');
    await sync.close();
    await pool.end();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  const info = await sync.listen(config.port, '0.0.0.0');
  console.log(`[sync] Mirro Realtime Sync Server listening on ${info.url} (WS: ${info.wsUrl})`);
}

start().catch((err) => {
  console.error('[sync] Fatal startup error:', err);
  process.exit(1);
});
