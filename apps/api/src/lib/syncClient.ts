import type {
  BatchMutationOp,
  BoardObject,
  CreateObjectInput,
  PatchObjectInput,
} from '@mirro/shared';
import type { ApiConfig } from '../config.js';
import { HttpError } from './errors.js';

export interface VersionSummaryDto {
  id: string;
  boardId: string;
  label: string;
  isAuto: boolean;
  objectCount: number;
  createdBy: string | null;
  createdByName: string | null;
  createdAt: string;
}

export class SyncClient {
  private readonly baseUrl: string;
  private readonly internalSecret: string;

  constructor(config: Pick<ApiConfig, 'syncInternalUrl' | 'internalApiSecret'>) {
    this.baseUrl = config.syncInternalUrl.replace(/\/$/, '');
    this.internalSecret = config.internalApiSecret;
  }

  private async request<T>(
    method: string,
    path: string,
    options: { body?: unknown; actorId?: string } = {},
  ): Promise<T> {
    const headers: Record<string, string> = {
      'x-internal-secret': this.internalSecret,
    };
    if (options.actorId) {
      headers['x-actor-id'] = options.actorId;
    }
    if (options.body !== undefined) {
      headers['content-type'] = 'application/json';
    }

    let response: Response;
    try {
      response = await fetch(`${this.baseUrl}${path}`, {
        method,
        headers,
        body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      });
    } catch {
      throw new HttpError(
        503,
        'SYNC_UNAVAILABLE',
        'Realtime sync server is currently unavailable',
      );
    }

    if (response.status === 204) {
      return undefined as T;
    }

    const text = await response.text();
    const parsed = text.length > 0 ? (JSON.parse(text) as Record<string, unknown>) : {};

    if (!response.ok) {
      const msg =
        typeof parsed.error === 'string'
          ? parsed.error
          : `Sync server returned HTTP ${response.status}`;
      if (response.status === 404) {
        throw new HttpError(404, 'NOT_FOUND', msg);
      }
      if (response.status === 400) {
        throw new HttpError(400, 'BAD_REQUEST', msg, parsed.details);
      }
      throw new HttpError(502, 'SYNC_ERROR', msg);
    }

    return parsed as T;
  }

  public async listObjects(boardId: string): Promise<BoardObject[]> {
    const res = await this.request<{ objects: BoardObject[] }>(
      'GET',
      `/internal/boards/${boardId}/objects`,
    );
    return res.objects;
  }

  public async createObject(
    boardId: string,
    input: CreateObjectInput,
    actorId: string,
  ): Promise<{ id: string; object: BoardObject }> {
    return this.request<{ id: string; object: BoardObject }>(
      'POST',
      `/internal/boards/${boardId}/objects`,
      { body: input, actorId },
    );
  }

  public async patchObject(
    boardId: string,
    objectId: string,
    patch: PatchObjectInput,
    actorId: string,
  ): Promise<BoardObject> {
    const res = await this.request<{ object: BoardObject }>(
      'PATCH',
      `/internal/boards/${boardId}/objects/${encodeURIComponent(objectId)}`,
      { body: patch, actorId },
    );
    return res.object;
  }

  public async deleteObject(
    boardId: string,
    objectId: string,
    actorId: string,
  ): Promise<void> {
    await this.request<void>(
      'DELETE',
      `/internal/boards/${boardId}/objects/${encodeURIComponent(objectId)}`,
      { actorId },
    );
  }

  public async applyBatch(
    boardId: string,
    ops: BatchMutationOp[],
    options: { actorId: string; originTag: string },
  ): Promise<{ createdIds: string[]; updatedIds: string[]; deletedIds: string[] }> {
    return this.request<{ createdIds: string[]; updatedIds: string[]; deletedIds: string[] }>(
      'POST',
      `/internal/boards/${boardId}/batch`,
      {
        body: { ops, actorId: options.actorId, originTag: options.originTag },
        actorId: options.actorId,
      },
    );
  }

  public async listVersions(boardId: string): Promise<VersionSummaryDto[]> {
    const res = await this.request<{ versions: VersionSummaryDto[] }>(
      'GET',
      `/internal/boards/${boardId}/versions`,
    );
    return res.versions;
  }

  public async createVersion(
    boardId: string,
    label: string,
    actorId: string,
  ): Promise<VersionSummaryDto> {
    const res = await this.request<{ version: VersionSummaryDto }>(
      'POST',
      `/internal/boards/${boardId}/versions`,
      { body: { label, actorId }, actorId },
    );
    return res.version;
  }

  public async restoreVersion(
    boardId: string,
    versionId: string,
    actorId: string,
  ): Promise<{ restoredVersionId: string; created: number; updated: number; deleted: number }> {
    return this.request(
      'POST',
      `/internal/boards/${boardId}/versions/${versionId}/restore`,
      { body: { actorId }, actorId },
    );
  }

  public async compactBoard(
    boardId: string,
  ): Promise<{ objectCount: number; stateBytes: number; prunedThroughId: number }> {
    return this.request('POST', `/internal/boards/${boardId}/compact`);
  }

  public async broadcastEvent(boardId: string, event: unknown): Promise<void> {
    await this.request('POST', `/internal/boards/${boardId}/events`, { body: event });
  }

  public async evictBoard(boardId: string): Promise<void> {
    await this.request('DELETE', `/internal/boards/${boardId}`).catch(() => undefined);
  }
}
