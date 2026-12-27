import { createDb } from '@mirro/db';
import { Worker } from 'bullmq';
import { Redis } from 'ioredis';
import { loadWorkerConfig } from './config.js';
import { processAiJob } from './processor.js';
import { createWorkerSyncRpc } from './syncRpc.js';

const AI_QUEUE_NAME = 'mirro-ai-jobs';

async function start() {
  const config = loadWorkerConfig();
  const { db, pool } = createDb(config.databaseUrl);
  const syncRpc = createWorkerSyncRpc(config);

  const connection = new Redis(config.redisUrl, {
    maxRetriesPerRequest: null,
    enableReadyCheck: false,
  });

  const worker = new Worker<{ jobId: string; boardId: string; type: string }>(
    AI_QUEUE_NAME,
    async (bullJob) => {
      console.log(
        `[ai-worker] Processing job ${bullJob.data.jobId} (type=${bullJob.data.type}, board=${bullJob.data.boardId})`,
      );
      await processAiJob(bullJob.data.jobId, { db, config, syncRpc });
      console.log(`[ai-worker] Completed job ${bullJob.data.jobId}`);
    },
    {
      connection,
      concurrency: 4,
    },
  );

  worker.on('failed', (job, err) => {
    console.error(`[ai-worker] Job ${job?.id ?? 'unknown'} failed:`, err.message);
  });

  const shutdown = async () => {
    console.log('[ai-worker] Shutting down gracefully...');
    await worker.close();
    connection.disconnect();
    await pool.end();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  console.log(
    `[ai-worker] Listening on BullMQ queue "${AI_QUEUE_NAME}" (provider=${config.aiProvider}, model=${config.aiModel})`,
  );
}

start().catch((err) => {
  console.error('[ai-worker] Fatal startup error:', err);
  process.exit(1);
});
