import {
  ORIGIN_AI,
  ORIGIN_LOCAL,
  ORIGIN_REMOTE,
  WS_MSG_AWARENESS,
  WS_MSG_ERROR,
  WS_MSG_EVENT,
  WS_MSG_SYNC,
  WS_MSG_TAGGED_UPDATE,
  applyBatchMutationsInDoc,
  canEditBoard,
  decodeErrorPayload,
  decodeEventPayload,
  decodeTaggedUpdatePayload,
  deleteObjectInDoc,
  docToObjects,
  getNextZIndex,
  getObjectsMap,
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
import { IndexeddbPersistence } from 'y-indexeddb';
import * as awarenessProtocol from 'y-protocols/awareness';
import * as syncProtocol from 'y-protocols/sync';
import * as Y from 'yjs';

export type ConnectionStatus = 'connecting' | 'online' | 'offline' | 'syncing';

export interface PeerPresence {
  clientId: number;
  userId: string;
  name: string;
  color: string;
  cursor: { x: number; y: number } | null;
  selectedIds: string[];
}

export interface BoardSyncCallbacks {
  onObjectsChange: (objects: BoardObject[]) => void;
  onPeersChange: (peers: PeerPresence[]) => void;
  onStatusChange: (status: ConnectionStatus) => void;
  onUndoStateChange: (canUndo: boolean, canRedo: boolean) => void;
  onError?: (code: string, message: string) => void;
  onEvent?: (payload: unknown) => void;
}

export class BoardSyncClient {
  public readonly doc: Y.Doc;
  public readonly awareness: awarenessProtocol.Awareness;
  public readonly undoManager: Y.UndoManager;
  public readonly role: BoardRole;

  private readonly boardId: string;
  private readonly token: string;
  private readonly user: { id: string; name: string; avatarColor: string };
  private readonly callbacks: BoardSyncCallbacks;
  private readonly idb: IndexeddbPersistence;

  private ws: WebSocket | null = null;
  private reconnectTimer: number | null = null;
  private reconnectAttempts = 0;
  private destroyed = false;
  private manualOffline = false;
  private status: ConnectionStatus = 'connecting';

  private lastCursorSentAt = 0;
  private pendingCursor: { x: number; y: number } | null = null;
  private cursorFlushTimer: number | null = null;

  constructor(options: {
    boardId: string;
    token: string;
    role: BoardRole;
    user: { id: string; name: string; avatarColor: string };
    callbacks: BoardSyncCallbacks;
  }) {
    this.boardId = options.boardId;
    this.token = options.token;
    this.role = options.role;
    this.user = options.user;
    this.callbacks = options.callbacks;

    this.doc = new Y.Doc();
    this.awareness = new awarenessProtocol.Awareness(this.doc);

    // Track BOTH local human edits AND tagged AI edits so:
    //  - Human edits remain strictly per-user
    //  - AI facilitator edits are undoable via Ctrl+Z by EVERY connected editor
    this.undoManager = new Y.UndoManager(getObjectsMap(this.doc), {
      trackedOrigins: new Set([ORIGIN_LOCAL, ORIGIN_AI]),
      captureTimeout: 400,
    });

    // Offline persistence in IndexedDB
    this.idb = new IndexeddbPersistence(`mirro-board-${this.boardId}`, this.doc);
    this.idb.on('synced', () => {
      this.emitObjects();
      // If IndexedDB finished hydrating offline edits AFTER the WebSocket handshake
      // already ran, immediately push our merged state so offline edits survive reload!
      if (this.ws && this.ws.readyState === WebSocket.OPEN && this.canEdit) {
        const update = Y.encodeStateAsUpdate(this.doc);
        if (update.byteLength > 2) {
          this.sendDocUpdate(update);
        }
      }
    });

    // Set initial awareness identity
    this.awareness.setLocalState({
      user: {
        id: this.user.id,
        name: this.user.name,
        color: this.user.avatarColor,
      },
      cursor: null,
      selectedIds: [],
    });

    // Listen for local & remote Yjs updates
    this.doc.on('update', this.handleDocUpdate);
    getObjectsMap(this.doc).observeDeep(this.handleObjectsDeepChange);
    this.awareness.on('update', this.handleAwarenessUpdate);
    this.undoManager.on('stack-item-added', this.emitUndoState);
    this.undoManager.on('stack-item-popped', this.emitUndoState);
    this.undoManager.on('stack-cleared', this.emitUndoState);

    window.addEventListener('online', this.handleBrowserOnline);
    window.addEventListener('offline', this.handleBrowserOffline);

    this.connect();
  }

  public get canEdit(): boolean {
    return canEditBoard(this.role);
  }

  private setStatus(next: ConnectionStatus): void {
    if (this.status === next) return;
    this.status = next;
    this.callbacks.onStatusChange(next);
  }

  private emitObjects(): void {
    this.callbacks.onObjectsChange(docToObjects(this.doc));
  }

  private emitUndoState = (): void => {
    this.callbacks.onUndoStateChange(this.undoManager.canUndo(), this.undoManager.canRedo());
  };

  private emitPeers(): void {
    const peers: PeerPresence[] = [];
    this.awareness.getStates().forEach((state, clientId) => {
      if (clientId === this.doc.clientID) return;
      const u = state?.user as { id?: string; name?: string; color?: string } | undefined;
      if (!u?.name) return;
      const cursor = state?.cursor as { x: number; y: number } | null | undefined;
      const selectedIds = Array.isArray(state?.selectedIds)
        ? (state.selectedIds as string[])
        : [];
      peers.push({
        clientId,
        userId: u.id ?? String(clientId),
        name: u.name,
        color: u.color ?? '#6366F1',
        cursor: cursor ?? null,
        selectedIds,
      });
    });
    this.callbacks.onPeersChange(peers);
  }

  private handleObjectsDeepChange = (): void => {
    this.emitObjects();
  };

  private handleDocUpdate = (update: Uint8Array, origin: unknown): void => {
    // Only send locally originated edits (and local undo/redo) to the sync server
    if (origin === ORIGIN_LOCAL || origin === this.undoManager) {
      if (this.canEdit) {
        this.sendDocUpdate(update);
      }
    }
  };

  private handleAwarenessUpdate = (
    changes: { added: number[]; updated: number[]; removed: number[] },
    origin: unknown,
  ): void => {
    this.emitPeers();
    if (origin === 'remote') return;

    const changed = [...changes.added, ...changes.updated, ...changes.removed];
    if (changed.length === 0) return;

    const enc = encoding.createEncoder();
    encoding.writeVarUint(enc, WS_MSG_AWARENESS);
    encoding.writeVarUint8Array(
      enc,
      awarenessProtocol.encodeAwarenessUpdate(this.awareness, changed),
    );
    this.sendRaw(encoding.toUint8Array(enc));
  };

  private handleBrowserOnline = (): void => {
    if (!this.manualOffline && !this.destroyed) {
      this.reconnectAttempts = 0;
      this.connect();
    }
  };

  private handleBrowserOffline = (): void => {
    this.setStatus('offline');
    if (this.ws) {
      this.ws.close();
    }
  };

  public setManualOffline(offline: boolean): void {
    this.manualOffline = offline;
    if (offline) {
      if (this.reconnectTimer !== null) {
        window.clearTimeout(this.reconnectTimer);
        this.reconnectTimer = null;
      }
      if (this.ws) {
        this.ws.close();
        this.ws = null;
      }
      this.setStatus('offline');
    } else {
      this.reconnectAttempts = 0;
      this.connect();
    }
  }

  private buildWsUrl(): string {
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    return `${proto}//${window.location.host}/ws/boards/${this.boardId}?token=${encodeURIComponent(this.token)}`;
  }

  private connect(): void {
    if (this.destroyed || this.manualOffline) return;
    if (!navigator.onLine) {
      this.setStatus('offline');
      return;
    }

    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
      return;
    }

    this.setStatus(this.reconnectAttempts > 0 ? 'syncing' : 'connecting');

    const ws = new WebSocket(this.buildWsUrl());
    ws.binaryType = 'arraybuffer';
    this.ws = ws;

    ws.onopen = () => {
      if (this.destroyed || this.ws !== ws) {
        ws.close();
        return;
      }
      this.reconnectAttempts = 0;
      this.setStatus('syncing');

      // 1. Send SyncStep1 (client state vector)
      const syncEnc = encoding.createEncoder();
      encoding.writeVarUint(syncEnc, WS_MSG_SYNC);
      syncProtocol.writeSyncStep1(syncEnc, this.doc);
      ws.send(encoding.toUint8Array(syncEnc));

      // 2. Broadcast our awareness state immediately
      const awEnc = encoding.createEncoder();
      encoding.writeVarUint(awEnc, WS_MSG_AWARENESS);
      encoding.writeVarUint8Array(
        awEnc,
        awarenessProtocol.encodeAwarenessUpdate(this.awareness, [this.doc.clientID]),
      );
      ws.send(encoding.toUint8Array(awEnc));
    };

    ws.onmessage = (event) => {
      if (!(event.data instanceof ArrayBuffer)) return;
      this.handleMessage(new Uint8Array(event.data));
    };

    ws.onclose = () => {
      if (this.ws === ws) {
        this.ws = null;
      }
      if (this.destroyed) return;
      this.setStatus('offline');
      if (!this.manualOffline) {
        this.scheduleReconnect();
      }
    };

    ws.onerror = () => {
      // onclose handles backoff reconnect cleanly
    };
  }

  private scheduleReconnect(): void {
    if (this.destroyed || this.manualOffline || this.reconnectTimer !== null) return;
    const delay = Math.min(500 * Math.pow(1.6, this.reconnectAttempts), 5000);
    this.reconnectAttempts += 1;
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, delay);
  }

  private sendRaw(bytes: Uint8Array): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(bytes);
    }
  }

  private sendDocUpdate(update: Uint8Array): void {
    const enc = encoding.createEncoder();
    encoding.writeVarUint(enc, WS_MSG_SYNC);
    syncProtocol.writeUpdate(enc, update);
    this.sendRaw(encoding.toUint8Array(enc));
  }

  private handleMessage(bytes: Uint8Array): void {
    const decoder = decoding.createDecoder(bytes);
    const msgType = decoding.readVarUint(decoder);

    if (msgType === WS_MSG_SYNC) {
      const encoder = encoding.createEncoder();
      encoding.writeVarUint(encoder, WS_MSG_SYNC);
      const syncType = syncProtocol.readSyncMessage(decoder, encoder, this.doc, ORIGIN_REMOTE);

      if (syncType === syncProtocol.messageYjsSyncStep2) {
        this.setStatus('online');
      }

      // Only reply with SyncStep2 (our local/offline diffs) if we have edit permissions
      if (encoding.length(encoder) > 1) {
        if (this.canEdit || syncType !== syncProtocol.messageYjsSyncStep1) {
          this.sendRaw(encoding.toUint8Array(encoder));
        }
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
      const { code, message } = decodeErrorPayload(decoder);
      this.callbacks.onError?.(code, message);
      return;
    }

    if (msgType === WS_MSG_EVENT) {
      const payload = decodeEventPayload(decoder);
      this.callbacks.onEvent?.(payload);
    }
  }

  // ---- Presence helpers ----

  public setCursor(cursor: { x: number; y: number } | null): void {
    const now = performance.now();
    if (cursor === null) {
      this.pendingCursor = null;
      if (this.cursorFlushTimer !== null) {
        window.clearTimeout(this.cursorFlushTimer);
        this.cursorFlushTimer = null;
      }
      this.awareness.setLocalStateField('cursor', null);
      return;
    }

    // Throttle cursor broadcasts to ~30 Hz for smooth presence without flooding WS
    if (now - this.lastCursorSentAt >= 33) {
      this.lastCursorSentAt = now;
      this.awareness.setLocalStateField('cursor', cursor);
    } else {
      this.pendingCursor = cursor;
      if (this.cursorFlushTimer === null) {
        this.cursorFlushTimer = window.setTimeout(() => {
          this.cursorFlushTimer = null;
          if (this.pendingCursor) {
            this.lastCursorSentAt = performance.now();
            this.awareness.setLocalStateField('cursor', this.pendingCursor);
            this.pendingCursor = null;
          }
        }, 33);
      }
    }
  }

  public setSelection(selectedIds: string[]): void {
    this.awareness.setLocalStateField('selectedIds', selectedIds);
  }

  // ---- Canvas CRDT mutations ----

  public createObject(input: CreateObjectInput): BoardObject | null {
    if (!this.canEdit) return null;
    const id = input.id ?? nanoid(12);
    const zIndex = input.zIndex ?? getNextZIndex(this.doc, input.type);
    const obj = normalizeNewObject(input, id, zIndex, this.user.id);
    upsertObjectInDoc(this.doc, obj, ORIGIN_LOCAL);
    return obj;
  }

  public patchObject(id: string, patch: PatchObjectInput): BoardObject | null {
    if (!this.canEdit) return null;
    return patchObjectInDoc(this.doc, id, patch, ORIGIN_LOCAL);
  }

  public applyBatch(ops: BatchMutationOp[]): void {
    if (!this.canEdit || ops.length === 0) return;
    applyBatchMutationsInDoc(this.doc, ops, ORIGIN_LOCAL);
  }

  public deleteObjects(ids: string[]): void {
    if (!this.canEdit || ids.length === 0) return;
    this.doc.transact(() => {
      for (const id of ids) {
        deleteObjectInDoc(this.doc, id, ORIGIN_LOCAL);
      }
    }, ORIGIN_LOCAL);
  }

  public undo(): void {
    if (!this.canEdit) return;
    this.undoManager.undo();
  }

  public redo(): void {
    if (!this.canEdit) return;
    this.undoManager.redo();
  }

  public stopUndoCapture(): void {
    this.undoManager.stopCapturing();
  }

  public destroy(): void {
    this.destroyed = true;
    window.removeEventListener('online', this.handleBrowserOnline);
    window.removeEventListener('offline', this.handleBrowserOffline);
    if (this.reconnectTimer !== null) window.clearTimeout(this.reconnectTimer);
    if (this.cursorFlushTimer !== null) window.clearTimeout(this.cursorFlushTimer);

    awarenessProtocol.removeAwarenessStates(this.awareness, [this.doc.clientID], 'local');

    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }

    this.doc.off('update', this.handleDocUpdate);
    getObjectsMap(this.doc).unobserveDeep(this.handleObjectsDeepChange);
    this.awareness.off('update', this.handleAwarenessUpdate);
    this.undoManager.destroy();
    this.awareness.destroy();
    void this.idb.destroy();
    this.doc.destroy();
  }
}
