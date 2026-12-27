import { PGlite } from '@electric-sql/pglite';
import {
  boardMembers,
  boardSnapshots,
  boardUpdates,
  boards,
  eq,
  users,
  workspaceMembers,
  workspaces,
  type MirroDb,
} from '@mirro/db';
import { setupPgliteDb } from '@mirro/db/testing';
import {
  ORIGIN_AI,
  ORIGIN_LOCAL,
  ORIGIN_REMOTE,
  WS_MSG_AWARENESS,
  WS_MSG_ERROR,
  WS_MSG_SYNC,
  WS_MSG_TAGGED_UPDATE,
  decodeErrorPayload,
  decodeTaggedUpdatePayload,
  docToObjects,
  getObjectFromDoc,
  getObjectsMap,
  isAiOrigin,
  normalizeNewObject,
  patchObjectInDoc,
  upsertObjectInDoc,
  type BoardRole,
} from '@mirro/shared';
import jwt from 'jsonwebtoken';
import * as decoding from 'lib0/decoding';
import * as encoding from 'lib0/encoding';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import * as awarenessProtocol from 'y-protocols/awareness';
import * as syncProtocol from 'y-protocols/sync';
import * as Y from 'yjs';
import type { SyncConfig } from '../config.js';
import { createSyncServer, type SyncServerHandle } from '../server.js';

const JWT_SECRET = 'sync-test-jwt-secret';
const INTERNAL_SECRET = 'sync-test-internal-secret';

function makeSyncTestConfig(overrides: Partial<SyncConfig> = {}): SyncConfig {
  return {
    port: 0,
    databaseUrl: 'postgresql://mirro:mirro@localhost:5432/mirro',
    redisUrl: 'redis://localhost:6379',
    jwtSecret: JWT_SECRET,
    internalApiSecret: INTERNAL_SECRET,
    flushIntervalMs: 30,
    compactAfterUpdates: 500,
    autoVersionIntervalMs: 600_000,
    idleRoomEvictMs: 0,
    ...overrides,
  };
}

function waitForCondition(
  predicate: () => boolean,
  timeoutMs = 5000,
  intervalMs = 15,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const check = () => {
      if (predicate()) {
        resolve();
        return;
      }
      if (Date.now() - start >= timeoutMs) {
        reject(new Error(`Timed out after ${timeoutMs}ms waiting for condition`));
        return;
      }
      setTimeout(check, intervalMs);
    };
    check();
  });
}

class TestWsYjsClient {
  public readonly doc: Y.Doc;
  public readonly awareness: awarenessProtocol.Awareness;
  public readonly undoManager: Y.UndoManager;
  public readonly errors: Array<{ code: string; message: string }> = [];
  public ws: WebSocket | null = null;
  public synced = false;

  private readonly url: string;
  private readonly updateHandler: (update: Uint8Array, origin: unknown) => void;

  constructor(wsBaseUrl: string, boardId: string, token: string, existingDoc?: Y.Doc) {
    this.url = `${wsBaseUrl}/ws/boards/${boardId}?token=${encodeURIComponent(token)}`;
    this.doc = existingDoc ?? new Y.Doc();
    this.awareness = new awarenessProtocol.Awareness(this.doc);
    this.undoManager = new Y.UndoManager(getObjectsMap(this.doc), {
      trackedOrigins: new Set([ORIGIN_LOCAL, ORIGIN_AI]),
      captureTimeout: 0,
    });

    this.updateHandler = (update: Uint8Array, origin: unknown) => {
      if (origin === ORIGIN_LOCAL || origin === this.undoManager) {
        this.sendDocUpdate(update);
      }
    };
    this.doc.on('update', this.updateHandler);
  }

  public connect(): Promise<void> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(this.url);
      ws.binaryType = 'arraybuffer';
      this.ws = ws;
      this.synced = false;

      ws.once('open', () => {
        // Send SyncStep1 with our state vector so server sends missing updates
        const enc = encoding.createEncoder();
        encoding.writeVarUint(enc, WS_MSG_SYNC);
        syncProtocol.writeSyncStep1(enc, this.doc);
        ws.send(encoding.toUint8Array(enc));
        resolve();
      });

      ws.once('error', (err) => reject(err));

      ws.on('message', (raw) => {
        const bytes =
          raw instanceof ArrayBuffer
            ? new Uint8Array(raw)
            : raw instanceof Uint8Array
              ? raw
              : new Uint8Array(Buffer.concat(raw as Buffer[]));
        this.handleMessage(bytes);
      });
    });
  }

  public disconnect(): Promise<void> {
    return new Promise((resolve) => {
      if (!this.ws || this.ws.readyState === WebSocket.CLOSED) {
        this.ws = null;
        resolve();
        return;
      }
      const ws = this.ws;
      this.ws = null;
      ws.once('close', () => resolve());
      ws.close();
    });
  }

  public async destroy(): Promise<void> {
    await this.disconnect();
    this.doc.off('update', this.updateHandler);
    this.awareness.destroy();
    this.doc.destroy();
  }

  public sendDocUpdate(update: Uint8Array): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    const enc = encoding.createEncoder();
    encoding.writeVarUint(enc, WS_MSG_SYNC);
    syncProtocol.writeUpdate(enc, update);
    this.ws.send(encoding.toUint8Array(enc));
  }

  private handleMessage(bytes: Uint8Array): void {
    const decoder = decoding.createDecoder(bytes);
    const msgType = decoding.readVarUint(decoder);

    if (msgType === WS_MSG_SYNC) {
      const encoder = encoding.createEncoder();
      encoding.writeVarUint(encoder, WS_MSG_SYNC);
      const syncType = syncProtocol.readSyncMessage(decoder, encoder, this.doc, ORIGIN_REMOTE);
      if (syncType === syncProtocol.messageYjsSyncStep2) {
        this.synced = true;
      }
      if (encoding.length(encoder) > 1 && this.ws?.readyState === WebSocket.OPEN) {
        this.ws.send(encoding.toUint8Array(encoder));
      }
      return;
    }

    if (msgType === WS_MSG_TAGGED_UPDATE) {
      const { originTag, update } = decodeTaggedUpdatePayload(decoder);
      const localOrigin = isAiOrigin(originTag) ? ORIGIN_AI : ORIGIN_REMOTE;
      Y.applyUpdate(this.doc, update, localOrigin);
      return;
    }

    if (msgType === WS_MSG_AWARENESS) {
      const update = decoding.readVarUint8Array(decoder);
      awarenessProtocol.applyAwarenessUpdate(this.awareness, update, 'remote');
      return;
    }

    if (msgType === WS_MSG_ERROR) {
      this.errors.push(decodeErrorPayload(decoder));
    }
  }
}

interface SeededBoard {
  boardId: string;
  tokens: Record<BoardRole, string>;
  outsiderToken: string;
  userIds: Record<BoardRole, string>;
}

async function seedBoardWithUsers(db: MirroDb, suffix: string): Promise<SeededBoard> {
  const roles: BoardRole[] = ['owner', 'editor', 'commenter', 'viewer'];
  const tokens = {} as Record<BoardRole, string>;
  const userIds = {} as Record<BoardRole, string>;

  for (const role of roles) {
    const [u] = await db
      .insert(users)
      .values({
        email: `${role}-${suffix}@mirro.test`,
        name: `User ${role}`,
        passwordHash: 'test-hash',
        avatarColor: '#4F46E5',
      })
      .returning();
    userIds[role] = u!.id;
    tokens[role] = jwt.sign(
      { sub: u!.id, email: u!.email, name: u!.name, avatarColor: u!.avatarColor },
      JWT_SECRET,
    );
  }

  const [outsider] = await db
    .insert(users)
    .values({
      email: `outsider-${suffix}@mirro.test`,
      name: 'Outsider',
      passwordHash: 'test-hash',
      avatarColor: '#EF4444',
    })
    .returning();
  const outsiderToken = jwt.sign(
    { sub: outsider!.id, email: outsider!.email, name: outsider!.name },
    JWT_SECRET,
  );

  const [ws] = await db
    .insert(workspaces)
    .values({ name: `WS ${suffix}`, ownerId: userIds.owner })
    .returning();
  await db.insert(workspaceMembers).values({
    workspaceId: ws!.id,
    userId: userIds.owner,
    role: 'owner',
  });

  const [board] = await db
    .insert(boards)
    .values({ workspaceId: ws!.id, title: `Board ${suffix}`, createdBy: userIds.owner })
    .returning();

  await db.insert(boardMembers).values(
    roles.map((role) => ({
      boardId: board!.id,
      userId: userIds[role],
      role,
    })),
  );

  return { boardId: board!.id, tokens, outsiderToken, userIds };
}

describe('Mirro Sync Server — Phase 3 (Realtime CRDT, WS RBAC, Compaction, Restore, 2k Perf)', () => {
  let pg: PGlite;
  let db: MirroDb;
  let sync: SyncServerHandle;
  let httpUrl: string;
  let wsUrl: string;

  beforeAll(async () => {
    pg = new PGlite();
    db = await setupPgliteDb(pg);
    sync = createSyncServer({ db, config: makeSyncTestConfig() });
    const bound = await sync.listen(0, '127.0.0.1');
    httpUrl = bound.url;
    wsUrl = bound.wsUrl;
  }, 30_000);

  afterAll(async () => {
    await sync.close();
    await pg.close();
  });

  async function internalFetch(path: string, init: RequestInit = {}) {
    return fetch(`${httpUrl}${path}`, {
      ...init,
      headers: {
        'x-internal-secret': INTERNAL_SECRET,
        ...(init.body ? { 'content-type': 'application/json' } : {}),
        ...(init.headers ?? {}),
      },
    });
  }

  it('rejects unauthorized WS upgrades and blocks read-only viewer/commenter CRDT writes', async () => {
    const seeded = await seedBoardWithUsers(db, 'rbac');

    // 1. Outsider rejected at upgrade with 403
    await expect(
      new Promise<void>((resolve, reject) => {
        const ws = new WebSocket(
          `${wsUrl}/ws/boards/${seeded.boardId}?token=${seeded.outsiderToken}`,
        );
        ws.once('open', () => {
          ws.close();
          resolve();
        });
        ws.once('unexpected-response', (_req, res) => {
          reject(new Error(`HTTP_${res.statusCode}`));
        });
      }),
    ).rejects.toThrow('HTTP_403');

    // 2. Owner and Viewer connect
    const ownerClient = new TestWsYjsClient(wsUrl, seeded.boardId, seeded.tokens.owner);
    const viewerClient = new TestWsYjsClient(wsUrl, seeded.boardId, seeded.tokens.viewer);
    await ownerClient.connect();
    await viewerClient.connect();
    await waitForCondition(() => ownerClient.synced && viewerClient.synced);

    // Owner creates an object -> Viewer receives it live
    upsertObjectInDoc(
      ownerClient.doc,
      normalizeNewObject({ type: 'sticky', x: 50, y: 60, text: 'Owner Note' }, 'n-1', 'a0'),
      ORIGIN_LOCAL,
    );
    await waitForCondition(() => getObjectFromDoc(viewerClient.doc, 'n-1')?.text === 'Owner Note');

    // Viewer attempts a malicious CRDT write over WS -> server blocks it and sends FORBIDDEN error
    upsertObjectInDoc(
      viewerClient.doc,
      normalizeNewObject({ type: 'sticky', x: 999, y: 999, text: 'Viewer Hack' }, 'hack-1', 'a1'),
      ORIGIN_LOCAL,
    );

    await waitForCondition(() => viewerClient.errors.some((e) => e.code === 'FORBIDDEN'));

    // Server & owner doc MUST NOT contain viewer's unauthorized edit
    const listRes = await internalFetch(`/internal/boards/${seeded.boardId}/objects`);
    const { objects } = (await listRes.json()) as { objects: Array<{ id: string }> };
    expect(objects.map((o) => o.id)).toEqual(['n-1']);
    expect(getObjectFromDoc(ownerClient.doc, 'hack-1')).toBeNull();

    await ownerClient.destroy();
    await viewerClient.destroy();
  });

  it('propagates REST object POST/PATCH live through the same CRDT to all connected browsers', async () => {
    const seeded = await seedBoardWithUsers(db, 'rest-bridge');
    const browserA = new TestWsYjsClient(wsUrl, seeded.boardId, seeded.tokens.owner);
    const browserB = new TestWsYjsClient(wsUrl, seeded.boardId, seeded.tokens.viewer);
    await browserA.connect();
    await browserB.connect();
    await waitForCondition(() => browserA.synced && browserB.synced);

    // Create via internal REST endpoint (mirroring POST /api/boards/:id/objects)
    const createRes = await internalFetch(`/internal/boards/${seeded.boardId}/objects`, {
      method: 'POST',
      headers: { 'x-actor-id': seeded.userIds.editor },
      body: JSON.stringify({ type: 'rect', x: 100, y: 200, w: 240, h: 120, text: 'API Box' }),
    });
    expect(createRes.status).toBe(201);
    const { id } = (await createRes.json()) as { id: string };

    // Both browsers see the created object live
    await waitForCondition(
      () =>
        getObjectFromDoc(browserA.doc, id)?.text === 'API Box' &&
        getObjectFromDoc(browserB.doc, id)?.x === 100,
    );

    // Patch via internal REST endpoint (mirroring PATCH /api/boards/:id/objects/:id)
    const patchRes = await internalFetch(`/internal/boards/${seeded.boardId}/objects/${id}`, {
      method: 'PATCH',
      headers: { 'x-actor-id': seeded.userIds.owner },
      body: JSON.stringify({ x: 350, text: 'API Box Updated' }),
    });
    expect(patchRes.status).toBe(200);

    await waitForCondition(
      () =>
        getObjectFromDoc(browserA.doc, id)?.x === 350 &&
        getObjectFromDoc(browserB.doc, id)?.text === 'API Box Updated',
    );

    await browserA.destroy();
    await browserB.destroy();
  });

  it('handles 10 concurrent WS editors + 20 concurrent HTTP writes with zero lost edits', async () => {
    const seeded = await seedBoardWithUsers(db, 'concurrent-10');
    const clients = Array.from({ length: 10 }, () =>
      new TestWsYjsClient(wsUrl, seeded.boardId, seeded.tokens.editor),
    );
    await Promise.all(clients.map((c) => c.connect()));
    await waitForCondition(() => clients.every((c) => c.synced));

    // Fire 10 WS writes + 20 concurrent HTTP writes simultaneously
    const wsTasks = clients.map((client, idx) =>
      Promise.resolve().then(() => {
        upsertObjectInDoc(
          client.doc,
          normalizeNewObject(
            { type: 'sticky', x: idx * 50, y: 10, text: `WS Editor ${idx}` },
            `ws-${idx}`,
            `a${idx}`,
          ),
          ORIGIN_LOCAL,
        );
      }),
    );

    const httpTasks = Array.from({ length: 20 }, (_, idx) =>
      internalFetch(`/internal/boards/${seeded.boardId}/objects`, {
        method: 'POST',
        headers: { 'x-actor-id': seeded.userIds.owner },
        body: JSON.stringify({
          id: `http-${idx}`,
          type: 'sticky',
          x: idx * 30,
          y: 250,
          text: `HTTP Note ${idx}`,
        }),
      }),
    );

    await Promise.all([...wsTasks, ...httpTasks]);

    // Every single one of the 10 WS clients MUST converge to all 30 objects
    await waitForCondition(() => clients.every((c) => docToObjects(c.doc).length === 30), 8000);

    const serverList = (
      (await (await internalFetch(`/internal/boards/${seeded.boardId}/objects`)).json()) as {
        objects: Array<{ id: string }>;
      }
    ).objects;
    expect(serverList).toHaveLength(30);

    await Promise.all(clients.map((c) => c.destroy()));
  });

  it('merges offline edits cleanly upon reconnect without losing online edits', async () => {
    const seeded = await seedBoardWithUsers(db, 'offline-merge');
    const clientA = new TestWsYjsClient(wsUrl, seeded.boardId, seeded.tokens.owner);
    const clientB = new TestWsYjsClient(wsUrl, seeded.boardId, seeded.tokens.editor);
    await clientA.connect();
    await clientB.connect();
    await waitForCondition(() => clientA.synced && clientB.synced);

    upsertObjectInDoc(
      clientA.doc,
      normalizeNewObject({ type: 'sticky', x: 10, y: 10, text: 'Shared' }, 'shared-1', 'a0'),
      ORIGIN_LOCAL,
    );
    await waitForCondition(() => getObjectFromDoc(clientB.doc, 'shared-1')?.text === 'Shared');

    // Client A goes offline
    await clientA.disconnect();

    // While offline, A moves shared-1 AND creates a new offline sticky
    patchObjectInDoc(clientA.doc, 'shared-1', { x: 777, y: 888 }, ORIGIN_LOCAL);
    upsertObjectInDoc(
      clientA.doc,
      normalizeNewObject({ type: 'sticky', x: 20, y: 20, text: 'Created Offline' }, 'off-1', 'a1'),
      ORIGIN_LOCAL,
    );

    // Meanwhile online, B updates text of shared-1 AND creates an online sticky
    patchObjectInDoc(clientB.doc, 'shared-1', { text: 'Edited Online By B' }, ORIGIN_LOCAL);
    upsertObjectInDoc(
      clientB.doc,
      normalizeNewObject({ type: 'rect', x: 40, y: 40, text: 'Created Online' }, 'on-1', 'a2'),
      ORIGIN_LOCAL,
    );

    // Client A reconnects -> state vectors exchange -> both converge with zero lost edits!
    await clientA.connect();

    await waitForCondition(() => {
      const aShared = getObjectFromDoc(clientA.doc, 'shared-1');
      const bShared = getObjectFromDoc(clientB.doc, 'shared-1');
      return (
        aShared?.x === 777 &&
        aShared?.text === 'Edited Online By B' &&
        bShared?.x === 777 &&
        bShared?.text === 'Edited Online By B' &&
        getObjectFromDoc(clientB.doc, 'off-1')?.text === 'Created Offline' &&
        getObjectFromDoc(clientA.doc, 'on-1')?.text === 'Created Online'
      );
    });

    await clientA.destroy();
    await clientB.destroy();
  });

  it('compacts updates into snapshots, reloads cold cleanly, and restores versions via forward CRDT', async () => {
    const seeded = await seedBoardWithUsers(db, 'history-compact');
    const client = new TestWsYjsClient(wsUrl, seeded.boardId, seeded.tokens.owner);
    await client.connect();
    await waitForCondition(() => client.synced);

    // Create initial state via REST
    await internalFetch(`/internal/boards/${seeded.boardId}/objects`, {
      method: 'POST',
      body: JSON.stringify({ id: 'v1-obj', type: 'sticky', x: 10, y: 20, text: 'Version 1' }),
    });
    await waitForCondition(() => getObjectFromDoc(client.doc, 'v1-obj')?.text === 'Version 1');

    // Save named version v1
    const verRes = await internalFetch(`/internal/boards/${seeded.boardId}/versions`, {
      method: 'POST',
      headers: { 'x-actor-id': seeded.userIds.owner },
      body: JSON.stringify({ label: 'Initial Milestone' }),
    });
    expect(verRes.status).toBe(201);
    const { version } = (await verRes.json()) as { version: { id: string } };

    // Mutate and add a second object after v1
    await internalFetch(`/internal/boards/${seeded.boardId}/objects/v1-obj`, {
      method: 'PATCH',
      body: JSON.stringify({ text: 'Version 2 Mutated', x: 500 }),
    });
    await internalFetch(`/internal/boards/${seeded.boardId}/objects`, {
      method: 'POST',
      body: JSON.stringify({ id: 'v2-extra', type: 'ellipse', x: 300, y: 300, text: 'Extra' }),
    });
    await waitForCondition(() => docToObjects(client.doc).length === 2);

    // Compact snapshot and verify board_updates pruned to 0
    const compactRes = await internalFetch(`/internal/boards/${seeded.boardId}/compact`, {
      method: 'POST',
    });
    expect(compactRes.status).toBe(200);

    const remainingUpdates = await db
      .select()
      .from(boardUpdates)
      .where(eq(boardUpdates.boardId, seeded.boardId));
    expect(remainingUpdates).toHaveLength(0);

    const [snap] = await db
      .select()
      .from(boardSnapshots)
      .where(eq(boardSnapshots.boardId, seeded.boardId));
    expect(snap?.objectCount).toBe(2);

    // Restore v1 while client is connected -> forward CRDT update syncs live!
    const restoreRes = await internalFetch(
      `/internal/boards/${seeded.boardId}/versions/${version.id}/restore`,
      {
        method: 'POST',
        headers: { 'x-actor-id': seeded.userIds.owner },
        body: JSON.stringify({ actorId: seeded.userIds.owner }),
      },
    );
    expect(restoreRes.status).toBe(200);

    await waitForCondition(() => {
      const objs = docToObjects(client.doc);
      return objs.length === 1 && objs[0]?.id === 'v1-obj' && objs[0]?.text === 'Version 1';
    });

    // Evict room completely and cold-reload from Postgres -> restored v1 state persists!
    await client.destroy();
    await sync.roomManager.evictRoom(seeded.boardId, true);

    const coldRes = await internalFetch(`/internal/boards/${seeded.boardId}/objects`);
    const coldBody = (await coldRes.json()) as { objects: Array<{ id: string; text: string }> };
    expect(coldBody.objects).toHaveLength(1);
    expect(coldBody.objects[0]).toMatchObject({ id: 'v1-obj', text: 'Version 1' });
  });

  it('broadcasts tagged AI batch edits so ANY connected editor can Ctrl+Z undo them globally', async () => {
    const seeded = await seedBoardWithUsers(db, 'ai-undo');
    const editorA = new TestWsYjsClient(wsUrl, seeded.boardId, seeded.tokens.owner);
    const editorB = new TestWsYjsClient(wsUrl, seeded.boardId, seeded.tokens.editor);
    await editorA.connect();
    await editorB.connect();
    await waitForCondition(() => editorA.synced && editorB.synced);

    // AI Worker applies a batch of objects with originTag = 'ai:job-77'
    const batchRes = await internalFetch(`/internal/boards/${seeded.boardId}/batch`, {
      method: 'POST',
      body: JSON.stringify({
        actorId: seeded.userIds.owner,
        originTag: 'ai:job-77',
        ops: [
          {
            op: 'create',
            object: normalizeNewObject({ type: 'frame', x: 0, y: 0, text: 'AI Frame' }, 'ai-f1', 'a0'),
          },
          {
            op: 'create',
            object: normalizeNewObject({ type: 'rect', x: 40, y: 60, text: 'API Gateway' }, 'ai-r1', 'a1'),
          },
        ],
      }),
    });
    expect(batchRes.status).toBe(200);

    await waitForCondition(
      () => docToObjects(editorA.doc).length === 2 && docToObjects(editorB.doc).length === 2,
    );

    // Editor B (who did NOT trigger the AI job) presses Undo -> reverts AI edits for EVERYONE!
    editorB.undoManager.undo();

    await waitForCondition(
      () => docToObjects(editorA.doc).length === 0 && docToObjects(editorB.doc).length === 0,
    );

    // Creating a new object after AI batch + undo + DELETE room eviction works cleanly
    const afterAiRes = await internalFetch(`/internal/boards/${seeded.boardId}/objects`, {
      method: 'POST',
      body: JSON.stringify({ type: 'sticky', x: 50, y: 50, text: 'Post AI Sticky' }),
    });
    expect(afterAiRes.status).toBe(201);

    const evictRes = await internalFetch(`/internal/boards/${seeded.boardId}`, {
      method: 'DELETE',
    });
    expect(evictRes.status).toBe(204);
    expect(sync.roomManager.hasRoom(seeded.boardId)).toBe(false);

    await editorA.destroy();
    await editorB.destroy();
  });

  it('loads a 2,000-object board cold from snapshot and syncs over WebSocket in under 2 seconds', async () => {
    const seeded = await seedBoardWithUsers(db, 'perf-2000');

    const ops = Array.from({ length: 2000 }, (_, i) => ({
      op: 'create' as const,
      object: normalizeNewObject(
        {
          type: i % 3 === 0 ? 'sticky' : i % 3 === 1 ? 'rect' : 'ellipse',
          x: (i % 50) * 240,
          y: Math.floor(i / 50) * 180,
          w: 200,
          h: 120,
          text: `Item #${i + 1}`,
        },
        `obj-${i}`,
        `a${String(i).padStart(5, '0')}`,
      ),
    }));

    const batchRes = await internalFetch(`/internal/boards/${seeded.boardId}/batch`, {
      method: 'POST',
      body: JSON.stringify({ actorId: seeded.userIds.owner, originTag: 'seed', ops }),
    });
    expect(batchRes.status).toBe(200);

    await internalFetch(`/internal/boards/${seeded.boardId}/compact`, { method: 'POST' });
    await sync.roomManager.evictRoom(seeded.boardId, false);
    expect(sync.roomManager.hasRoom(seeded.boardId)).toBe(false);

    // Measure full cold load: DB snapshot read + Yjs hydration + WS handshake + client decode
    const startMs = performance.now();
    const coldClient = new TestWsYjsClient(wsUrl, seeded.boardId, seeded.tokens.viewer);
    await coldClient.connect();
    await waitForCondition(() => docToObjects(coldClient.doc).length === 2000, 4000);
    const elapsedMs = performance.now() - startMs;

    console.log(`[perf] 2,000-object cold load + WS sync completed in ${elapsedMs.toFixed(1)}ms`);
    expect(elapsedMs).toBeLessThan(2000);

    await coldClient.destroy();
  });
});
