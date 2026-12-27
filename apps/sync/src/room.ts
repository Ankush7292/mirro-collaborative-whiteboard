import type { MirroDb } from '@mirro/db';
import {
  ORIGIN_AI,
  ORIGIN_API,
  ORIGIN_RESTORE,
  WS_MSG_AWARENESS,
  WS_MSG_SYNC,
  applyBatchMutationsInDoc,
  applyDiffRestore,
  canEditBoard,
  deleteObjectInDoc,
  docToObjects,
  encodeErrorMessage,
  encodeEventMessage,
  encodeTaggedUpdateMessage,
  getNextZIndex,
  getObjectFromDoc,
  isAiOrigin,
  normalizeNewObject,
  patchObjectInDoc,
  upsertObjectInDoc,
  type BatchMutationOp,
  type BoardObject,
  type BoardRole,
  type CreateObjectInput,
  type PatchObjectInput,
} from '@mirro/shared';
import * as decoding from 'lib0/decoding';
import * as encoding from 'lib0/encoding';
import { nanoid } from 'nanoid';
import * as awarenessProtocol from 'y-protocols/awareness';
import * as syncProtocol from 'y-protocols/sync';
import * as Y from 'yjs';
import type { WebSocket } from 'ws';
import type { SyncConfig } from './config.js';
import {
  appendBoardUpdate,
  boardExists,
  compactBoardSnapshot,
  createBoardVersion,
  getBoardVersionSnapshot,
  listBoardVersions,
  loadBoardState,
  type BoardVersionSummary,
} from './persistence.js';

export interface ClientConnection {
  ws: WebSocket;
  userId: string;
  userName: string;
  avatarColor: string;
  role: BoardRole;
  awarenessClientIds: Set<number>;
}

interface UpdateOriginMeta {
  source: 'ws' | 'api' | 'ai' | 'restore';
  conn?: ClientConnection;
  actorId?: string | null;
  originTag?: string;
}

interface PendingUpdate {
  update: Uint8Array;
  actorId: string | null;
  origin: string;
}

/**
 * Checks whether a Yjs binary update payload is an empty no-op update ([0, 0]).
 */
function isEmptyYjsUpdate(update: Uint8Array): boolean {
  return update.byteLength === 0 || (update.byteLength === 2 && update[0] === 0 && update[1] === 0);
}

export class BoardRoom {
  public readonly boardId: string;
  public readonly doc: Y.Doc;
  public readonly awareness: awarenessProtocol.Awareness;
  public readonly clients = new Set<ClientConnection>();

  private readonly db: MirroDb;
  private readonly config: SyncConfig;
  private readonly onEvict: (boardId: string) => void;

  private lastUpdateId: number;
  private uncompactedCount: number;
  private lastAutoVersionAt: number = Date.now();
  private dirtySinceLastAutoVersion = false;

  private pendingUpdates: PendingUpdate[] = [];
  private flushTimer: NodeJS.Timeout | null = null;
  private idleTimer: NodeJS.Timeout | null = null;
  private persistChain: Promise<void> = Promise.resolve();
  private destroyed = false;

  constructor(
    boardId: string,
    doc: Y.Doc,
    lastUpdateId: number,
    uncompactedCount: number,
    db: MirroDb,
    config: SyncConfig,
    onEvict: (boardId: string) => void,
  ) {
    this.boardId = boardId;
    this.doc = doc;
    this.lastUpdateId = lastUpdateId;
    this.uncompactedCount = uncompactedCount;
    this.db = db;
    this.config = config;
    this.onEvict = onEvict;

    this.awareness = new awarenessProtocol.Awareness(this.doc);
    this.awareness.setLocalState(null);

    this.awareness.on(
      'update',
      (
        changes: { added: number[]; updated: number[]; removed: number[] },
        origin: unknown,
      ) => {
        const changedClients = [...changes.added, ...changes.updated, ...changes.removed];
        if (changedClients.length === 0) return;

        // Track which awareness IDs belong to which WebSocket client for disconnect cleanup
        if (origin && typeof origin === 'object' && 'awarenessClientIds' in origin) {
          const client = origin as ClientConnection;
          for (const id of changes.added) client.awarenessClientIds.add(id);
          for (const id of changes.updated) client.awarenessClientIds.add(id);
          for (const id of changes.removed) client.awarenessClientIds.delete(id);
        }

        const encoder = encoding.createEncoder();
        encoding.writeVarUint(encoder, WS_MSG_AWARENESS);
        encoding.writeVarUint8Array(
          encoder,
          awarenessProtocol.encodeAwarenessUpdate(this.awareness, changedClients),
        );
        const msg = encoding.toUint8Array(encoder);

        for (const client of this.clients) {
          if (client !== origin) {
            this.sendRaw(client.ws, msg);
          }
        }
      },
    );

    this.doc.on('update', (update: Uint8Array, origin: unknown) => {
      if (origin === 'db-load' || this.destroyed) return;

      const meta =
        origin && typeof origin === 'object' ? (origin as UpdateOriginMeta) : undefined;
      const originTag =
        meta?.originTag ?? (typeof origin === 'string' ? origin : meta?.source ?? 'ws');
      const actorId = meta?.actorId ?? null;

      // 1. Broadcast live update to connected WebSocket clients
      if (isAiOrigin(originTag)) {
        const taggedFrame = encodeTaggedUpdateMessage(originTag, update);
        for (const client of this.clients) {
          this.sendRaw(client.ws, taggedFrame);
        }
      } else {
        const encoder = encoding.createEncoder();
        encoding.writeVarUint(encoder, WS_MSG_SYNC);
        syncProtocol.writeUpdate(encoder, update);
        const frame = encoding.toUint8Array(encoder);

        for (const client of this.clients) {
          if (client !== meta?.conn) {
            this.sendRaw(client.ws, frame);
          }
        }
      }

      // 2. Buffer incremental delta for batched PostgreSQL persistence
      this.pendingUpdates.push({ update, actorId, origin: originTag });
      this.dirtySinceLastAutoVersion = true;
      this.scheduleFlush();
    });

    this.scheduleIdleCheck();
  }

  private sendRaw(ws: WebSocket, payload: Uint8Array): void {
    if (ws.readyState === ws.OPEN) {
      ws.send(payload);
    }
  }

  public addClient(client: ClientConnection): void {
    this.cancelIdleCheck();
    this.clients.add(client);

    // 1. Send SyncStep1 (server's state vector) so client sends back any missing offline edits
    //    and send SyncStep2 (server's current full state) immediately for instant hydration
    const step1Encoder = encoding.createEncoder();
    encoding.writeVarUint(step1Encoder, WS_MSG_SYNC);
    syncProtocol.writeSyncStep1(step1Encoder, this.doc);
    this.sendRaw(client.ws, encoding.toUint8Array(step1Encoder));

    const step2Encoder = encoding.createEncoder();
    encoding.writeVarUint(step2Encoder, WS_MSG_SYNC);
    syncProtocol.writeSyncStep2(step2Encoder, this.doc);
    this.sendRaw(client.ws, encoding.toUint8Array(step2Encoder));

    // 2. Send existing peers' awareness states (live cursors & selections)
    const awarenessStates = this.awareness.getStates();
    if (awarenessStates.size > 0) {
      const awarenessEncoder = encoding.createEncoder();
      encoding.writeVarUint(awarenessEncoder, WS_MSG_AWARENESS);
      encoding.writeVarUint8Array(
        awarenessEncoder,
        awarenessProtocol.encodeAwarenessUpdate(
          this.awareness,
          Array.from(awarenessStates.keys()),
        ),
      );
      this.sendRaw(client.ws, encoding.toUint8Array(awarenessEncoder));
    }
  }

  public removeClient(client: ClientConnection): void {
    this.clients.delete(client);

    if (client.awarenessClientIds.size > 0) {
      awarenessProtocol.removeAwarenessStates(
        this.awareness,
        Array.from(client.awarenessClientIds),
        'disconnect',
      );
      client.awarenessClientIds.clear();
    }

    if (this.clients.size === 0) {
      this.scheduleIdleCheck();
    }
  }

  public handleWsMessage(client: ClientConnection, data: Uint8Array): void {
    if (this.destroyed) return;

    try {
      const decoder = decoding.createDecoder(data);
      const messageType = decoding.readVarUint(decoder);

      if (messageType === WS_MSG_SYNC) {
        const syncSubType = decoding.readVarUint(decoder);

        if (syncSubType === syncProtocol.messageYjsSyncStep1) {
          // Read-only allowed: client sends its state vector, server replies with missing delta
          const encoder = encoding.createEncoder();
          encoding.writeVarUint(encoder, WS_MSG_SYNC);
          syncProtocol.readSyncStep1(decoder, encoder, this.doc);
          if (encoding.length(encoder) > 1) {
            this.sendRaw(client.ws, encoding.toUint8Array(encoder));
          }
          return;
        }

        if (
          syncSubType === syncProtocol.messageYjsSyncStep2 ||
          syncSubType === syncProtocol.messageYjsUpdate
        ) {
          const updateBytes = decoding.readVarUint8Array(decoder);

          // Server-side RBAC enforcement: viewers and commenters CANNOT mutate CRDT state
          if (!canEditBoard(client.role)) {
            if (!isEmptyYjsUpdate(updateBytes)) {
              this.sendRaw(
                client.ws,
                encodeErrorMessage(
                  'FORBIDDEN',
                  `Role "${client.role}" has read-only canvas permissions`,
                ),
              );
            }
            return;
          }

          if (!isEmptyYjsUpdate(updateBytes)) {
            const origin: UpdateOriginMeta = {
              source: 'ws',
              conn: client,
              actorId: client.userId,
            };
            Y.applyUpdate(this.doc, updateBytes, origin);
          }
          return;
        }

        return;
      }

      if (messageType === WS_MSG_AWARENESS) {
        const awarenessUpdate = decoding.readVarUint8Array(decoder);
        awarenessProtocol.applyAwarenessUpdate(this.awareness, awarenessUpdate, client);
      }
    } catch (err) {
      this.sendRaw(
        client.ws,
        encodeErrorMessage(
          'INVALID_MESSAGE',
          err instanceof Error ? err.message : 'Malformed sync protocol frame',
        ),
      );
    }
  }

  public broadcastEvent(eventPayload: unknown): void {
    const frame = encodeEventMessage(eventPayload);
    for (const client of this.clients) {
      this.sendRaw(client.ws, frame);
    }
  }

  private scheduleFlush(): void {
    if (this.flushTimer || this.destroyed) return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      void this.flush();
    }, this.config.flushIntervalMs);
  }

  public flush(): Promise<void> {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }

    this.persistChain = this.persistChain
      .then(async () => {
        if (this.pendingUpdates.length === 0) return;

        const batch = this.pendingUpdates;
        this.pendingUpdates = [];

        const merged =
          batch.length === 1
            ? batch[0]!.update
            : Y.mergeUpdates(batch.map((item) => item.update));
        const lastActorId = batch[batch.length - 1]?.actorId ?? null;
        const lastOrigin = batch[batch.length - 1]?.origin ?? 'ws';

        const insertedId = await appendBoardUpdate(
          this.db,
          this.boardId,
          merged,
          lastActorId,
          lastOrigin,
        );

        this.lastUpdateId = Math.max(this.lastUpdateId, insertedId);
        this.uncompactedCount += 1;

        // Auto-compact once incremental log exceeds configured threshold
        if (this.uncompactedCount >= this.config.compactAfterUpdates) {
          await compactBoardSnapshot(this.db, this.boardId, this.doc, this.lastUpdateId);
          this.uncompactedCount = 0;
        }

        // Periodic automatic version checkpoint
        const now = Date.now();
        if (
          this.dirtySinceLastAutoVersion &&
          now - this.lastAutoVersionAt >= this.config.autoVersionIntervalMs
        ) {
          await createBoardVersion(
            this.db,
            this.boardId,
            this.doc,
            `Auto-checkpoint ${new Date(now).toISOString().slice(11, 16)} UTC`,
            true,
            lastActorId,
          );
          this.lastAutoVersionAt = now;
          this.dirtySinceLastAutoVersion = false;
        }
      })
      .catch((err) => {
        console.error(`[sync] Persistence error on board ${this.boardId}:`, err);
      });

    return this.persistChain;
  }

  public async compactNow(): Promise<{
    objectCount: number;
    stateBytes: number;
    prunedThroughId: number;
  }> {
    await this.flush();
    let result = { objectCount: 0, stateBytes: 0, prunedThroughId: this.lastUpdateId };
    this.persistChain = this.persistChain.then(async () => {
      result = await compactBoardSnapshot(this.db, this.boardId, this.doc, this.lastUpdateId);
      this.uncompactedCount = 0;
    });
    await this.persistChain;
    return result;
  }

  // ---- Internal RPC Operations (REST API & AI Worker) ----

  public listObjects(): BoardObject[] {
    return docToObjects(this.doc);
  }

  public async createObject(input: CreateObjectInput, actorId: string | null): Promise<BoardObject> {
    this.touchIdle();
    const id = input.id ?? nanoid(12);
    const zIndex = input.zIndex ?? getNextZIndex(this.doc, input.type);
    const obj = normalizeNewObject(input, id, zIndex, actorId ?? undefined);

    const origin: UpdateOriginMeta = { source: 'api', actorId, originTag: ORIGIN_API };
    upsertObjectInDoc(this.doc, obj, origin);
    await this.flush();
    return obj;
  }

  public async patchObject(
    objectId: string,
    patch: PatchObjectInput,
    actorId: string | null,
  ): Promise<BoardObject | null> {
    this.touchIdle();
    if (!getObjectFromDoc(this.doc, objectId)) {
      return null;
    }
    const origin: UpdateOriginMeta = { source: 'api', actorId, originTag: ORIGIN_API };
    const updated = patchObjectInDoc(this.doc, objectId, patch, origin);
    await this.flush();
    return updated;
  }

  public async deleteObject(objectId: string, actorId: string | null): Promise<boolean> {
    this.touchIdle();
    const origin: UpdateOriginMeta = { source: 'api', actorId, originTag: ORIGIN_API };
    const existed = deleteObjectInDoc(this.doc, objectId, origin);
    if (existed) {
      await this.flush();
    }
    return existed;
  }

  public async applyBatch(
    ops: BatchMutationOp[],
    options: { actorId: string | null; originTag: string },
  ): Promise<{ createdIds: string[]; updatedIds: string[]; deletedIds: string[] }> {
    this.touchIdle();
    const origin: UpdateOriginMeta = {
      source: isAiOrigin(options.originTag) ? 'ai' : 'api',
      actorId: options.actorId,
      originTag: options.originTag || ORIGIN_AI,
    };
    const result = applyBatchMutationsInDoc(this.doc, ops, origin);
    await this.flush();
    return result;
  }

  public async createVersion(label: string, actorId: string | null): Promise<BoardVersionSummary> {
    this.touchIdle();
    await this.flush();
    return createBoardVersion(this.db, this.boardId, this.doc, label, false, actorId);
  }

  public async listVersions(): Promise<BoardVersionSummary[]> {
    return listBoardVersions(this.db, this.boardId);
  }

  public async restoreVersion(
    versionId: string,
    actorId: string | null,
  ): Promise<{ restoredVersionId: string; created: number; updated: number; deleted: number } | null> {
    this.touchIdle();
    const target = await getBoardVersionSnapshot(this.db, this.boardId, versionId);
    if (!target) return null;

    await this.flush();

    // Save a safety checkpoint before restoring so users can always step back
    await createBoardVersion(
      this.db,
      this.boardId,
      this.doc,
      `Before restoring "${target.label}"`,
      true,
      actorId,
    );

    const origin: UpdateOriginMeta = {
      source: 'restore',
      actorId,
      originTag: ORIGIN_RESTORE,
    };
    const diff = applyDiffRestore(this.doc, target.snapshotData, origin);
    await this.flush();

    return {
      restoredVersionId: target.id,
      ...diff,
    };
  }

  private touchIdle(): void {
    if (this.clients.size === 0) {
      this.scheduleIdleCheck();
    }
  }

  private scheduleIdleCheck(): void {
    this.cancelIdleCheck();
    if (this.config.idleRoomEvictMs <= 0 || this.destroyed) return;
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null;
      if (this.clients.size === 0 && !this.destroyed) {
        // Notify RoomManager synchronously BEFORE awaiting async flush/compact so no new
        // client or RPC call can attach to a room that is currently tearing down.
        this.onEvict(this.boardId);
      }
    }, this.config.idleRoomEvictMs);
  }

  private cancelIdleCheck(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
  }

  public async destroy(compactBeforeDestroy = false, skipFlush = false): Promise<void> {
    if (this.destroyed) return;
    this.destroyed = true;
    this.cancelIdleCheck();
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }

    if (skipFlush) {
      this.pendingUpdates = [];
    } else {
      await this.flush();
      if (compactBeforeDestroy && this.uncompactedCount > 0) {
        await this.compactNow();
      }
    }

    for (const client of this.clients) {
      client.ws.close(1001, 'Room closed');
    }
    this.clients.clear();
    this.awareness.destroy();
    this.doc.destroy();
  }
}

export class RoomManager {
  private readonly rooms = new Map<string, BoardRoom>();
  private readonly loading = new Map<string, Promise<BoardRoom | null>>();
  private readonly destroying = new Map<string, Promise<void>>();

  constructor(
    private readonly db: MirroDb,
    private readonly config: SyncConfig,
  ) {}

  /**
   * Single-flight room hydration: concurrent WebSocket upgrades or REST calls for the
   * same cold board share one DB load promise so only one Y.Doc is ever created per board.
   * Awaits any in-flight teardown of the same room before reloading from PostgreSQL.
   */
  public async getOrLoadRoom(boardId: string): Promise<BoardRoom | null> {
    const existing = this.rooms.get(boardId);
    if (existing) return existing;

    const pendingDestroy = this.destroying.get(boardId);
    if (pendingDestroy) {
      await pendingDestroy;
      const reloaded = this.rooms.get(boardId);
      if (reloaded) return reloaded;
    }

    const inflight = this.loading.get(boardId);
    if (inflight) return inflight;

    const loadPromise = (async (): Promise<BoardRoom | null> => {
      const exists = await boardExists(this.db, boardId);
      if (!exists) return null;

      const loaded = await loadBoardState(this.db, boardId);
      const room = new BoardRoom(
        boardId,
        loaded.doc,
        loaded.lastUpdateId,
        loaded.uncompactedCount,
        this.db,
        this.config,
        (evictedId) => {
          void this.evictRoom(evictedId, true, false);
        },
      );
      this.rooms.set(boardId, room);
      return room;
    })();

    this.loading.set(boardId, loadPromise);
    try {
      return await loadPromise;
    } finally {
      this.loading.delete(boardId);
    }
  }

  public getLoadedRoom(boardId: string): BoardRoom | null {
    return this.rooms.get(boardId) ?? null;
  }

  public getActiveRoomCount(): number {
    return this.rooms.size;
  }

  public hasRoom(boardId: string): boolean {
    return this.rooms.has(boardId);
  }

  public async evictRoom(
    boardId: string,
    compactFirst = false,
    skipFlush = false,
  ): Promise<void> {
    const room = this.rooms.get(boardId);
    if (!room) return;
    this.rooms.delete(boardId);

    const teardown = room.destroy(compactFirst, skipFlush).finally(() => {
      if (this.destroying.get(boardId) === teardown) {
        this.destroying.delete(boardId);
      }
    });
    this.destroying.set(boardId, teardown);
    await teardown;
  }

  public async closeAll(): Promise<void> {
    const ids = Array.from(this.rooms.keys());
    await Promise.all(ids.map((id) => this.evictRoom(id, true, false)));
  }
}
