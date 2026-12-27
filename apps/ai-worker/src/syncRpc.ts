import type { BatchMutationOp, BoardObject } from '@mirro/shared';
import type { WorkerConfig } from './config.js';

export interface WorkerSyncRpc {
  getBoardObjects(boardId: string): Promise<BoardObject[]>;
  applyAiBatch(
    boardId: string,
    ops: BatchMutationOp[],
    actorId: string,
    jobId: string,
  ): Promise<{ createdIds: string[]; updatedIds: string[]; deletedIds: string[] }>;
  broadcastEvent(boardId: string, event: unknown): Promise<void>;
}

export function createWorkerSyncRpc(
  config: Pick<WorkerConfig, 'syncInternalUrl' | 'internalApiSecret'>,
): WorkerSyncRpc {
  async function call<T>(
    method: string,
    path: string,
    body?: unknown,
    actorId?: string,
  ): Promise<T> {
    const headers: Record<string, string> = {
      'x-internal-secret': config.internalApiSecret,
    };
    if (actorId) headers['x-actor-id'] = actorId;
    if (body !== undefined) headers['content-type'] = 'application/json';

    const res = await fetch(`${config.syncInternalUrl}${path}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });

    const text = await res.text();
    if (!res.ok) {
      throw new Error(`Sync RPC ${method} ${path} failed (${res.status}): ${text}`);
    }
    return text.length > 0 ? (JSON.parse(text) as T) : (undefined as T);
  }

  return {
    async getBoardObjects(boardId) {
      const res = await call<{ objects: BoardObject[] }>(
        'GET',
        `/internal/boards/${boardId}/objects`,
      );
      return res.objects;
    },

    async applyAiBatch(boardId, ops, actorId, jobId) {
      return call<{ createdIds: string[]; updatedIds: string[]; deletedIds: string[] }>(
        'POST',
        `/internal/boards/${boardId}/batch`,
        {
          actorId,
          // Tagged with "ai:<jobId>" so apps/sync broadcasts WS_MSG_TAGGED_UPDATE
          // and every connected browser pushes this transaction onto Y.UndoManager!
          originTag: `ai:${jobId}`,
          ops,
        },
        actorId,
      );
    },

    async broadcastEvent(boardId, event) {
      await call('POST', `/internal/boards/${boardId}/events`, event).catch(() => undefined);
    },
  };
}
