import { describe, expect, it } from 'vitest';
import * as decoding from 'lib0/decoding';
import * as Y from 'yjs';
import {
  ORIGIN_AI,
  ORIGIN_LOCAL,
  ORIGIN_REMOTE,
  ORIGIN_RESTORE,
  PatchObjectInputSchema,
  WS_MSG_TAGGED_UPDATE,
  applyBatchMutationsInDoc,
  applyDiffRestore,
  decodeTaggedUpdatePayload,
  docToObjects,
  encodeTaggedUpdateMessage,
  generateSequentialZIndices,
  getNextZIndex,
  getObjectFromDoc,
  getObjectsMap,
  normalizeNewObject,
  patchObjectInDoc,
  upsertObjectInDoc,
} from '../index.js';

function syncTwoDocs(a: Y.Doc, b: Y.Doc): void {
  const diffForB = Y.encodeStateAsUpdate(a, Y.encodeStateVector(b));
  const diffForA = Y.encodeStateAsUpdate(b, Y.encodeStateVector(a));
  Y.applyUpdate(b, diffForB, ORIGIN_REMOTE);
  Y.applyUpdate(a, diffForA, ORIGIN_REMOTE);
}

describe('@mirro/shared CRDT helpers', () => {
  it('merges concurrent edits to different fields of the same object with zero lost edits', () => {
    const docA = new Y.Doc();
    const docB = new Y.Doc();

    const sticky = normalizeNewObject(
      { type: 'sticky', x: 100, y: 100, text: 'Initial note' },
      'sticky-1',
      'a0',
    );
    upsertObjectInDoc(docA, sticky, ORIGIN_LOCAL);
    syncTwoDocs(docA, docB);

    // Offline concurrent edits: A moves (x, y) while B edits text and color
    patchObjectInDoc(docA, 'sticky-1', { x: 450, y: 320 }, ORIGIN_LOCAL);
    patchObjectInDoc(docB, 'sticky-1', { text: 'Updated by User B', color: '#FBCFE8' }, ORIGIN_LOCAL);

    // Reconnect and merge via state vectors
    syncTwoDocs(docA, docB);

    const objA = getObjectFromDoc(docA, 'sticky-1');
    const objB = getObjectFromDoc(docB, 'sticky-1');

    expect(objA).toMatchObject({
      id: 'sticky-1',
      x: 450,
      y: 320,
      text: 'Updated by User B',
      color: '#FBCFE8',
    });
    expect(objB).toMatchObject({
      id: 'sticky-1',
      x: 450,
      y: 320,
      text: 'Updated by User B',
      color: '#FBCFE8',
    });
  });

  it('converges deterministically when two users edit the same field offline', () => {
    const docA = new Y.Doc();
    const docB = new Y.Doc();

    upsertObjectInDoc(
      docA,
      normalizeNewObject({ type: 'rect', x: 10, y: 10, text: 'Box' }, 'box-1', 'a0'),
      ORIGIN_LOCAL,
    );
    syncTwoDocs(docA, docB);

    patchObjectInDoc(docA, 'box-1', { x: 200 }, ORIGIN_LOCAL);
    patchObjectInDoc(docB, 'box-1', { x: 800 }, ORIGIN_LOCAL);

    syncTwoDocs(docA, docB);

    const objA = getObjectFromDoc(docA, 'box-1');
    const objB = getObjectFromDoc(docB, 'box-1');
    expect(objA?.x).toBe(objB?.x);
    expect([200, 800]).toContain(objA?.x);
  });

  it('keeps human undo strictly per-user while making AI edits undoable by EVERY editor', () => {
    const serverDoc = new Y.Doc();
    const clientA = new Y.Doc();
    const clientB = new Y.Doc();

    const undoA = new Y.UndoManager(getObjectsMap(clientA), {
      trackedOrigins: new Set([ORIGIN_LOCAL, ORIGIN_AI]),
      captureTimeout: 0,
    });
    const undoB = new Y.UndoManager(getObjectsMap(clientB), {
      trackedOrigins: new Set([ORIGIN_LOCAL, ORIGIN_AI]),
      captureTimeout: 0,
    });

    // Wire server broadcast simulation
    const broadcastHuman = (source: Y.Doc, update: Uint8Array) => {
      Y.applyUpdate(serverDoc, update, ORIGIN_REMOTE);
      if (source !== clientA) Y.applyUpdate(clientA, update, ORIGIN_REMOTE);
      if (source !== clientB) Y.applyUpdate(clientB, update, ORIGIN_REMOTE);
    };

    clientA.on('update', (update, origin) => {
      if (origin === ORIGIN_LOCAL || origin === undoA) broadcastHuman(clientA, update);
    });
    clientB.on('update', (update, origin) => {
      if (origin === ORIGIN_LOCAL || origin === undoB) broadcastHuman(clientB, update);
    });

    // 1. User A creates a sticky note
    upsertObjectInDoc(
      clientA,
      normalizeNewObject({ type: 'sticky', x: 50, y: 50, text: 'User A note' }, 'a-1', 'a0'),
      ORIGIN_LOCAL,
    );
    expect(docToObjects(clientB)).toHaveLength(1);

    // User B pressing undo MUST NOT undo User A's sticky
    undoB.undo();
    expect(getObjectFromDoc(clientA, 'a-1')).not.toBeNull();
    expect(getObjectFromDoc(clientB, 'a-1')).not.toBeNull();

    // 2. AI worker runs on server and broadcasts a tagged AI update
    let aiUpdateBytes: Uint8Array | null = null;
    const captureAi = (update: Uint8Array, origin: unknown) => {
      if (origin === ORIGIN_AI) aiUpdateBytes = update;
    };
    serverDoc.on('update', captureAi);
    applyBatchMutationsInDoc(
      serverDoc,
      [
        {
          op: 'create',
          object: normalizeNewObject({ type: 'frame', x: 0, y: 0, text: 'AI Cluster' }, 'ai-frame-1', 'Zz'),
        },
        {
          op: 'patch',
          id: 'a-1',
          patch: { x: 120, y: 120, parentId: 'ai-frame-1' },
        },
      ],
      ORIGIN_AI,
    );
    serverDoc.off('update', captureAi);

    expect(aiUpdateBytes).not.toBeNull();

    // Encode & decode over tagged wire protocol, then apply on BOTH clients under ORIGIN_AI
    const wireFrame = encodeTaggedUpdateMessage('ai:job-42', aiUpdateBytes!);
    const dec = decoding.createDecoder(wireFrame);
    expect(decoding.readVarUint(dec)).toBe(WS_MSG_TAGGED_UPDATE);
    const decoded = decodeTaggedUpdatePayload(dec);
    expect(decoded.originTag).toBe('ai:job-42');

    Y.applyUpdate(clientA, decoded.update, ORIGIN_AI);
    Y.applyUpdate(clientB, decoded.update, ORIGIN_AI);

    expect(getObjectFromDoc(clientB, 'ai-frame-1')).not.toBeNull();
    expect(getObjectFromDoc(clientB, 'a-1')?.x).toBe(120);

    // 3. User B (who did NOT author a-1 or trigger AI) hits Ctrl+Z -> reverts the AI edit globally!
    undoB.undo();

    expect(getObjectFromDoc(clientA, 'ai-frame-1')).toBeNull();
    expect(getObjectFromDoc(clientB, 'ai-frame-1')).toBeNull();
    expect(getObjectFromDoc(clientA, 'a-1')?.x).toBe(50);
    expect(getObjectFromDoc(clientB, 'a-1')?.x).toBe(50);
  });

  it('restores an earlier snapshot via forward CRDT mutations so live & offline peers converge', () => {
    const serverDoc = new Y.Doc();
    const peerDoc = new Y.Doc();

    // Version 1 state
    upsertObjectInDoc(
      serverDoc,
      normalizeNewObject({ type: 'sticky', x: 10, y: 20, text: 'v1 text' }, 's-1', 'a0'),
      ORIGIN_LOCAL,
    );
    const v1Snapshot = Y.encodeStateAsUpdate(serverDoc);
    syncTwoDocs(serverDoc, peerDoc);

    // Later edits after v1 (both on server and synced to peer)
    patchObjectInDoc(serverDoc, 's-1', { x: 999, text: 'v2 mutated' }, ORIGIN_LOCAL);
    upsertObjectInDoc(
      serverDoc,
      normalizeNewObject({ type: 'rect', x: 300, y: 300, text: 'added in v2' }, 'r-2', 'a1'),
      ORIGIN_LOCAL,
    );
    syncTwoDocs(serverDoc, peerDoc);

    expect(docToObjects(peerDoc)).toHaveLength(2);

    // Restore v1 using forward CRDT diff
    const summary = applyDiffRestore(serverDoc, v1Snapshot, ORIGIN_RESTORE);
    expect(summary).toEqual({ created: 0, updated: 1, deleted: 1 });

    // Sync with peer that still had v2 clocks -> peer MUST converge to restored v1 state!
    syncTwoDocs(serverDoc, peerDoc);

    const peerObjects = docToObjects(peerDoc);
    expect(peerObjects).toHaveLength(1);
    expect(peerObjects[0]).toMatchObject({
      id: 's-1',
      x: 10,
      y: 20,
      text: 'v1 text',
    });
  });

  it('strips unknown fields in PatchObjectInputSchema and generates valid zIndex keys even with noisy existing keys', () => {
    const parsed = PatchObjectInputSchema.parse({
      id: 'sticky-1',
      x: 250,
      text: 'Updated',
      updatedAt: 123456,
      customMeta: 'ignored',
    });
    expect(parsed).toEqual({ x: 250, text: 'Updated' });

    const frameZs = generateSequentialZIndices(5, { isFrame: true });
    const fgZs = generateSequentialZIndices(10);
    for (let i = 1; i < frameZs.length; i++) {
      expect(frameZs[i]! > frameZs[i - 1]!).toBe(true);
    }
    for (let i = 1; i < fgZs.length; i++) {
      expect(fgZs[i]! > fgZs[i - 1]!).toBe(true);
    }
    expect(frameZs[frameZs.length - 1]! < fgZs[0]!).toBe(true);

    // Even if a doc contains invalid hand-crafted zIndex keys ("Z00", "a000"), getNextZIndex must never throw
    const doc = new Y.Doc();
    upsertObjectInDoc(
      doc,
      normalizeNewObject({ type: 'frame', x: 0, y: 0, text: 'F' }, 'f1', 'Z00'),
      ORIGIN_LOCAL,
    );
    upsertObjectInDoc(
      doc,
      normalizeNewObject({ type: 'sticky', x: 10, y: 10, text: 'S' }, 's1', 'a000'),
      ORIGIN_LOCAL,
    );
    expect(() => getNextZIndex(doc, 'sticky')).not.toThrow();
    expect(() => getNextZIndex(doc, 'frame')).not.toThrow();
  });
});
