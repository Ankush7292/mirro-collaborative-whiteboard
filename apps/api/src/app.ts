import cors from '@fastify/cors';
import Fastify, { type FastifyInstance } from 'fastify';
import type { MirroDb } from '@mirro/db';
import type { ApiConfig } from './config.js';
import { createBullMqAiQueue, type AiQueuePublisher } from './lib/aiQueue.js';
import { HttpError, apiErrorHandler } from './lib/errors.js';
import { SyncClient } from './lib/syncClient.js';
import { registerAiRoutes } from './routes/ai.js';
import { registerAuthRoutes } from './routes/auth.js';
import { registerBoardRoutes } from './routes/boards.js';
import { registerCommentRoutes } from './routes/comments.js';
import { registerEvalRoutes } from './routes/eval.js';
import { registerObjectRoutes } from './routes/objects.js';
import { registerShareRoutes } from './routes/share.js';
import { registerVersionRoutes } from './routes/versions.js';
import { registerWorkspaceRoutes } from './routes/workspaces.js';

export interface BuildApiAppOptions {
  db: MirroDb;
  config: ApiConfig;
  syncClient?: SyncClient;
  aiQueue?: AiQueuePublisher;
  logger?: boolean;
}

export async function buildApiApp(options: BuildApiAppOptions): Promise<FastifyInstance> {
  const { db, config, logger = true } = options;
  const syncClient = options.syncClient ?? new SyncClient(config);
  const ownedQueue = !options.aiQueue;
  const aiQueue = options.aiQueue ?? createBullMqAiQueue(config.redisUrl);

  const app = Fastify({ logger });
  await app.register(cors, { origin: true, credentials: true });

  // Gracefully accept empty bodies when Content-Type: application/json is sent
  // (common in Python/curl/httpx test clients calling POST /api/eval/session or /restore).
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (_req, body, done) => {
    const raw = typeof body === 'string' ? body.trim() : '';
    if (raw.length === 0) {
      done(null, {});
      return;
    }
    try {
      done(null, JSON.parse(raw));
    } catch {
      done(new HttpError(400, 'INVALID_JSON', 'Request body is not valid JSON'));
    }
  });

  app.setErrorHandler(apiErrorHandler);

  if (ownedQueue) {
    app.addHook('onClose', async () => {
      await aiQueue.close();
    });
  }

  app.get('/api/health', async () => ({
    status: 'ok',
    service: 'mirro-api',
    evalHooksEnabled: config.enableEvalHooks,
  }));

  registerAuthRoutes(app, db, config);
  registerWorkspaceRoutes(app, db, config);
  registerBoardRoutes(app, db, config, syncClient);
  registerShareRoutes(app, db, config);
  registerObjectRoutes(app, db, config, syncClient);
  registerVersionRoutes(app, db, config, syncClient);
  registerCommentRoutes(app, db, config, syncClient);
  registerAiRoutes(app, db, config, syncClient, aiQueue);
  registerEvalRoutes(app, db, config);

  return app;
}
