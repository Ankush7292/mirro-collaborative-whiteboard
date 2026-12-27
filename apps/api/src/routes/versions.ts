import type { FastifyInstance } from 'fastify';
import type { MirroDb } from '@mirro/db';
import { z } from 'zod';
import type { ApiConfig } from '../config.js';
import { requireAuthUser } from '../lib/auth.js';
import { assertUuid } from '../lib/errors.js';
import { requireBoardAccess } from '../lib/permissions.js';
import type { SyncClient } from '../lib/syncClient.js';

const CreateVersionSchema = z.object({
  label: z.string().trim().min(1).max(160).default('Manual snapshot'),
});

export function registerVersionRoutes(
  app: FastifyInstance,
  db: MirroDb,
  config: ApiConfig,
  syncClient: SyncClient,
): void {
  app.get('/api/boards/:boardId/versions', async (request, reply) => {
    const auth = requireAuthUser(request, config.jwtSecret);
    const { boardId } = request.params as { boardId: string };

    await requireBoardAccess(db, boardId, auth.sub, 'viewer');

    const versions = await syncClient.listVersions(boardId);
    reply.send({ versions });
  });

  app.post('/api/boards/:boardId/versions', async (request, reply) => {
    const auth = requireAuthUser(request, config.jwtSecret);
    const { boardId } = request.params as { boardId: string };

    await requireBoardAccess(db, boardId, auth.sub, 'editor');
    const body = CreateVersionSchema.parse(request.body ?? {});

    const version = await syncClient.createVersion(boardId, body.label, auth.sub);
    reply.status(201).send({ version });
  });

  app.post('/api/boards/:boardId/versions/:versionId/restore', async (request, reply) => {
    const auth = requireAuthUser(request, config.jwtSecret);
    const { boardId, versionId } = request.params as { boardId: string; versionId: string };

    assertUuid(versionId, 'versionId');
    await requireBoardAccess(db, boardId, auth.sub, 'editor');

    const restored = await syncClient.restoreVersion(boardId, versionId, auth.sub);
    reply.status(200).send(restored);
  });

  app.post('/api/boards/:boardId/compact', async (request, reply) => {
    const auth = requireAuthUser(request, config.jwtSecret);
    const { boardId } = request.params as { boardId: string };

    await requireBoardAccess(db, boardId, auth.sub, 'editor');

    const stats = await syncClient.compactBoard(boardId);
    reply.status(200).send(stats);
  });
}
