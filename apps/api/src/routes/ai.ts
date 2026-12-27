import type { FastifyInstance } from 'fastify';
import { aiJobs, and, desc, eq, type MirroDb } from '@mirro/db';
import {
  AiDiagramRequestSchema,
  AiInversePatchSchema,
  AiSummaryRequestSchema,
  type AiJobType,
  type BatchMutationOp,
} from '@mirro/shared';
import { z } from 'zod';
import type { ApiConfig } from '../config.js';
import type { AiQueuePublisher } from '../lib/aiQueue.js';
import { requireAuthUser } from '../lib/auth.js';
import { HttpError, assertUuid } from '../lib/errors.js';
import { requireBoardAccess } from '../lib/permissions.js';
import type { SyncClient } from '../lib/syncClient.js';

const ClusterInputSchema = z.object({
  objectIds: z.array(z.string().min(1)).optional(),
});

export function registerAiRoutes(
  app: FastifyInstance,
  db: MirroDb,
  config: ApiConfig,
  syncClient: SyncClient,
  aiQueue: AiQueuePublisher,
): void {
  async function enqueueAiJob(
    boardId: string,
    userId: string,
    type: AiJobType,
    inputJson: Record<string, unknown>,
  ) {
    const [job] = await db
      .insert(aiJobs)
      .values({
        boardId,
        userId,
        type,
        status: 'queued',
        progress: 5,
        progressMessage: 'Queued for AI facilitator...',
        inputJson,
      })
      .returning();

    await aiQueue.enqueue({
      jobId: job!.id,
      boardId,
      userId,
      type,
    });

    void syncClient
      .broadcastEvent(boardId, {
        type: 'ai:progress',
        job: job!,
      })
      .catch(() => undefined);

    return job!;
  }

  // (a) Cluster selected sticky notes into labelled theme frames
  app.post('/api/boards/:boardId/ai/cluster', async (request, reply) => {
    const auth = requireAuthUser(request, config.jwtSecret);
    const { boardId } = request.params as { boardId: string };

    await requireBoardAccess(db, boardId, auth.sub, 'editor');
    const body = ClusterInputSchema.parse(request.body ?? {});

    const job = await enqueueAiJob(boardId, auth.sub, 'cluster', {
      objectIds: body.objectIds ?? [],
    });
    reply.status(202).send({ job });
  });

  // (b) Text-to-diagram as editable shapes & bound connectors
  app.post('/api/boards/:boardId/ai/diagram', async (request, reply) => {
    const auth = requireAuthUser(request, config.jwtSecret);
    const { boardId } = request.params as { boardId: string };

    await requireBoardAccess(db, boardId, auth.sub, 'editor');
    const body = AiDiagramRequestSchema.parse(request.body);

    const job = await enqueueAiJob(boardId, auth.sub, 'diagram', {
      prompt: body.prompt,
      anchorX: body.anchorX,
      anchorY: body.anchorY,
    });
    reply.status(202).send({ job });
  });

  // (c) Board summary with themes, decisions, and action items
  app.post('/api/boards/:boardId/ai/summary', async (request, reply) => {
    const auth = requireAuthUser(request, config.jwtSecret);
    const { boardId } = request.params as { boardId: string };

    await requireBoardAccess(db, boardId, auth.sub, 'editor');
    const body = AiSummaryRequestSchema.parse(request.body ?? {});

    const job = await enqueueAiJob(boardId, auth.sub, 'summary', {
      objectIds: body.objectIds ?? [],
      placeOnCanvas: body.placeOnCanvas ?? true,
    });
    reply.status(202).send({ job });
  });

  // List AI jobs for a board
  app.get('/api/boards/:boardId/ai/jobs', async (request, reply) => {
    const auth = requireAuthUser(request, config.jwtSecret);
    const { boardId } = request.params as { boardId: string };

    await requireBoardAccess(db, boardId, auth.sub, 'viewer');

    const jobs = await db
      .select()
      .from(aiJobs)
      .where(eq(aiJobs.boardId, boardId))
      .orderBy(desc(aiJobs.createdAt))
      .limit(30);

    reply.send({ jobs });
  });

  // Get single AI job status & progress
  app.get('/api/boards/:boardId/ai/jobs/:jobId', async (request, reply) => {
    const auth = requireAuthUser(request, config.jwtSecret);
    const { boardId, jobId } = request.params as { boardId: string; jobId: string };

    assertUuid(jobId, 'jobId');
    await requireBoardAccess(db, boardId, auth.sub, 'viewer');

    const [job] = await db
      .select()
      .from(aiJobs)
      .where(and(eq(aiJobs.id, jobId), eq(aiJobs.boardId, boardId)))
      .limit(1);

    if (!job) {
      throw new HttpError(404, 'AI_JOB_NOT_FOUND', 'AI job not found');
    }

    reply.send({ job });
  });

  /**
   * Persistent AI Action Revert (complements wire-tagged Ctrl+Z Y.UndoManager):
   * Allows ANY editor — even one who opened or refreshed the tab after the AI job ran —
   * to cleanly undo the AI edit across all collaborators via a forward CRDT inverse batch.
   */
  app.post('/api/boards/:boardId/ai/jobs/:jobId/revert', async (request, reply) => {
    const auth = requireAuthUser(request, config.jwtSecret);
    const { boardId, jobId } = request.params as { boardId: string; jobId: string };

    assertUuid(jobId, 'jobId');
    await requireBoardAccess(db, boardId, auth.sub, 'editor');

    const [job] = await db
      .select()
      .from(aiJobs)
      .where(and(eq(aiJobs.id, jobId), eq(aiJobs.boardId, boardId)))
      .limit(1);

    if (!job) {
      throw new HttpError(404, 'AI_JOB_NOT_FOUND', 'AI job not found');
    }
    if (job.status !== 'completed' || !job.inversePatchJson) {
      throw new HttpError(400, 'NOT_REVERTIBLE', 'This AI job has no applied canvas changes to revert');
    }
    if (job.revertedAt) {
      reply.send({ reverted: true, job });
      return;
    }

    const parsedInverse = AiInversePatchSchema.parse(job.inversePatchJson);
    const ops: BatchMutationOp[] = [];

    // 1. Delete all objects created by the AI action
    for (const id of parsedInverse.createdIds) {
      ops.push({ op: 'delete', id });
    }

    // 2. Restore original fields on objects modified/moved by the AI action (e.g. clustered stickies)
    for (const prev of parsedInverse.previousObjects) {
      ops.push({
        op: 'patch',
        id: prev.id,
        patch: {
          x: prev.x,
          y: prev.y,
          w: prev.w,
          h: prev.h,
          color: prev.color,
          strokeColor: prev.strokeColor,
          parentId: prev.parentId ?? null,
        },
      });
    }

    if (ops.length > 0) {
      await syncClient.applyBatch(boardId, ops, {
        actorId: auth.sub,
        originTag: `api:ai-revert:${jobId}`,
      });
    }

    const [updated] = await db
      .update(aiJobs)
      .set({ revertedAt: new Date(), updatedAt: new Date() })
      .where(eq(aiJobs.id, jobId))
      .returning();

    void syncClient
      .broadcastEvent(boardId, {
        type: 'ai:progress',
        job: updated!,
      })
      .catch(() => undefined);

    reply.send({ reverted: true, job: updated });
  });
}
