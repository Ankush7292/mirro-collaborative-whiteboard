import { aiJobs, eq, type MirroDb } from '@mirro/db';
import type { AiInversePatch, BatchMutationOp } from '@mirro/shared';
import { UnrecoverableError } from 'bullmq';
import type { WorkerConfig } from './config.js';
import {
  buildClusterMutationPlan,
  buildDiagramMutationPlan,
  buildSummaryMutationPlan,
} from './layout.js';
import {
  generateBoardSummary,
  generateDiagramFromText,
  generateStickyClusters,
} from './llm.js';
import type { WorkerSyncRpc } from './syncRpc.js';

export interface ProcessAiJobDeps {
  db: MirroDb;
  config: WorkerConfig;
  syncRpc: WorkerSyncRpc;
}

export async function processAiJob(jobId: string, deps: ProcessAiJobDeps): Promise<void> {
  const { db, config, syncRpc } = deps;

  const [job] = await db.select().from(aiJobs).where(eq(aiJobs.id, jobId)).limit(1);
  if (!job) {
    throw new UnrecoverableError(`AI job ${jobId} not found in database`);
  }
  if (job.status === 'completed') {
    return;
  }

  const reportProgress = async (
    progress: number,
    progressMessage: string,
    extra: Partial<typeof aiJobs.$inferInsert> = {},
  ) => {
    const [updated] = await db
      .update(aiJobs)
      .set({
        status: 'processing',
        progress,
        progressMessage,
        updatedAt: new Date(),
        ...extra,
      })
      .where(eq(aiJobs.id, jobId))
      .returning();

    if (updated) {
      await syncRpc.broadcastEvent(job.boardId, {
        type: 'ai:progress',
        job: updated,
      });
    }
  };

  try {
    await reportProgress(15, 'Reading live board state from CRDT...');
    const allObjects = await syncRpc.getBoardObjects(job.boardId);
    const input = (job.inputJson ?? {}) as Record<string, unknown>;

    let ops: BatchMutationOp[] = [];
    let inversePatch: AiInversePatch = { createdIds: [], previousObjects: [] };
    let resultJson: unknown = null;

    if (job.type === 'cluster') {
      const requestedIds = Array.isArray(input.objectIds) ? (input.objectIds as string[]) : [];
      const stickies =
        requestedIds.length > 0
          ? allObjects.filter((o) => o.type === 'sticky' && requestedIds.includes(o.id))
          : allObjects.filter((o) => o.type === 'sticky');

      if (stickies.length === 0) {
        throw new UnrecoverableError(
          'No sticky notes found to cluster. Add or select sticky notes first.',
        );
      }

      await reportProgress(45, `Clustering ${stickies.length} sticky note(s) into themes...`);
      const clusterResult = await generateStickyClusters(config, stickies);

      await reportProgress(75, 'Computing theme frame layout...');
      const plan = buildClusterMutationPlan(stickies, clusterResult, job.userId);
      ops = plan.ops;
      inversePatch = plan.inversePatch;
      resultJson = clusterResult;
    } else if (job.type === 'diagram') {
      const prompt = typeof input.prompt === 'string' ? input.prompt : '';
      if (!prompt.trim()) {
        throw new UnrecoverableError('Diagram prompt is required');
      }

      await reportProgress(45, 'Designing editable diagram structure...');
      const diagramResult = await generateDiagramFromText(config, prompt);

      await reportProgress(75, 'Running Dagre graph auto-layout...');
      const plan = buildDiagramMutationPlan(
        allObjects,
        diagramResult,
        {
          x: typeof input.anchorX === 'number' ? input.anchorX : undefined,
          y: typeof input.anchorY === 'number' ? input.anchorY : undefined,
        },
        job.userId,
      );
      ops = plan.ops;
      inversePatch = plan.inversePatch;
      resultJson = diagramResult;
    } else if (job.type === 'summary') {
      const requestedIds = Array.isArray(input.objectIds) ? (input.objectIds as string[]) : [];
      const targetObjects =
        requestedIds.length > 0
          ? allObjects.filter((o) => requestedIds.includes(o.id))
          : allObjects;
      const placeOnCanvas = input.placeOnCanvas !== false;

      await reportProgress(45, `Summarizing ${targetObjects.length} board object(s)...`);
      const summaryResult = await generateBoardSummary(config, targetObjects);

      await reportProgress(75, 'Formatting summary & action items...');
      const plan = buildSummaryMutationPlan(allObjects, summaryResult, placeOnCanvas, job.userId);
      ops = plan.ops;
      inversePatch = plan.inversePatch;
      resultJson = summaryResult;
    }

    if (ops.length > 0) {
      await reportProgress(90, 'Applying AI edits to live CRDT canvas...');
      await syncRpc.applyAiBatch(job.boardId, ops, job.userId, job.id);
    }

    const [completed] = await db
      .update(aiJobs)
      .set({
        status: 'completed',
        progress: 100,
        progressMessage: 'Done — synced to all collaborators (Ctrl+Z to undo)',
        resultJson,
        inversePatchJson: inversePatch,
        error: null,
        updatedAt: new Date(),
      })
      .where(eq(aiJobs.id, jobId))
      .returning();

    if (completed) {
      await syncRpc.broadcastEvent(job.boardId, {
        type: 'ai:progress',
        job: completed,
      });
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : 'AI facilitator job failed';
    const [failed] = await db
      .update(aiJobs)
      .set({
        status: 'failed',
        progress: 100,
        progressMessage: message,
        error: message,
        updatedAt: new Date(),
      })
      .where(eq(aiJobs.id, jobId))
      .returning();

    if (failed) {
      await syncRpc.broadcastEvent(job.boardId, {
        type: 'ai:progress',
        job: failed,
      });
    }
    throw err;
  }
}
