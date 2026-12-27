import type { FastifyInstance } from 'fastify';
import type { MirroDb } from '@mirro/db';
import {
  BoardObjectSchema,
  CreateObjectInputSchema,
  ORIGIN_API,
  PatchObjectInputSchema,
  type BatchMutationOp,
} from '@mirro/shared';
import { z } from 'zod';
import type { ApiConfig } from '../config.js';
import { requireAuthUser } from '../lib/auth.js';
import { requireBoardAccess } from '../lib/permissions.js';
import type { SyncClient } from '../lib/syncClient.js';

const BatchApiSchema = z.object({
  originTag: z.string().min(1).optional(),
  ops: z.array(
    z.discriminatedUnion('op', [
      z.object({ op: z.literal('create'), object: BoardObjectSchema }),
      z.object({ op: z.literal('patch'), id: z.string().min(1), patch: PatchObjectInputSchema }),
      z.object({ op: z.literal('delete'), id: z.string().min(1) }),
    ]),
  ),
});

export function registerObjectRoutes(
  app: FastifyInstance,
  db: MirroDb,
  config: ApiConfig,
  syncClient: SyncClient,
): void {
  /**
   * Eval Test Hook & Canvas API:
   * GET /api/boards/:boardId/objects -> { objects: [{ id, type, x, y, w, h, text, ... }] }
   * Reads directly from the live Yjs CRDT via apps/sync.
   */
  app.get('/api/boards/:boardId/objects', async (request, reply) => {
    const auth = requireAuthUser(request, config.jwtSecret);
    const { boardId } = request.params as { boardId: string };

    await requireBoardAccess(db, boardId, auth.sub, 'viewer');

    const objects = await syncClient.listObjects(boardId);
    reply.send({ objects });
  });

  /**
   * Eval Test Hook & Canvas API:
   * POST /api/boards/:boardId/objects -> { id, object }
   * Requires editor+ role. Mutates live Yjs CRDT so connected browsers see it instantly.
   */
  app.post('/api/boards/:boardId/objects', async (request, reply) => {
    const auth = requireAuthUser(request, config.jwtSecret);
    const { boardId } = request.params as { boardId: string };

    await requireBoardAccess(db, boardId, auth.sub, 'editor');
    const input = CreateObjectInputSchema.parse(request.body);

    const created = await syncClient.createObject(boardId, input, auth.sub);
    reply.status(201).send(created);
  });

  /**
   * Eval Test Hook & Canvas API:
   * PATCH /api/boards/:boardId/objects/:objectId -> updated BoardObject
   * Requires editor+ role. Patches fields on nested Y.Map in live Yjs CRDT.
   */
  app.patch('/api/boards/:boardId/objects/:objectId', async (request, reply) => {
    const auth = requireAuthUser(request, config.jwtSecret);
    const { boardId, objectId } = request.params as { boardId: string; objectId: string };

    await requireBoardAccess(db, boardId, auth.sub, 'editor');
    const patch = PatchObjectInputSchema.parse(request.body);

    const updated = await syncClient.patchObject(boardId, objectId, patch, auth.sub);
    reply.status(200).send(updated);
  });

  app.delete('/api/boards/:boardId/objects/:objectId', async (request, reply) => {
    const auth = requireAuthUser(request, config.jwtSecret);
    const { boardId, objectId } = request.params as { boardId: string; objectId: string };

    await requireBoardAccess(db, boardId, auth.sub, 'editor');

    await syncClient.deleteObject(boardId, objectId, auth.sub);
    reply.status(204).send();
  });

  app.post('/api/boards/:boardId/objects/batch', async (request, reply) => {
    const auth = requireAuthUser(request, config.jwtSecret);
    const { boardId } = request.params as { boardId: string };

    await requireBoardAccess(db, boardId, auth.sub, 'editor');
    const body = BatchApiSchema.parse(request.body);

    const result = await syncClient.applyBatch(boardId, body.ops as BatchMutationOp[], {
      actorId: auth.sub,
      originTag: body.originTag ?? ORIGIN_API,
    });
    reply.status(200).send(result);
  });
}
