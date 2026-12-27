import {
  and,
  asc,
  boardSnapshots,
  boardUpdates,
  boardVersions,
  boards,
  desc,
  eq,
  gt,
  lte,
  users,
  type MirroDb,
} from '@mirro/db';
import { getObjectsMap } from '@mirro/shared';
import * as Y from 'yjs';

export interface LoadedBoardState {
  doc: Y.Doc;
  lastSnapshotUpdateId: number;
  lastUpdateId: number;
  uncompactedCount: number;
}

export interface BoardVersionSummary {
  id: string;
  boardId: string;
  label: string;
  isAuto: boolean;
  objectCount: number;
  createdBy: string | null;
  createdByName: string | null;
  createdAt: Date;
}

export async function boardExists(db: MirroDb, boardId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: boards.id })
    .from(boards)
    .where(eq(boards.id, boardId))
    .limit(1);
  return Boolean(row);
}

/**
 * Fast cold-load path:
 * Reads 1 compacted snapshot + at most ~N incremental updates, merges them in memory
 * with Y.mergeUpdates, and applies in a single transaction so even a 2,000-object board
 * hydrates in tens of milliseconds.
 */
export async function loadBoardState(db: MirroDb, boardId: string): Promise<LoadedBoardState> {
  const [snapshot] = await db
    .select()
    .from(boardSnapshots)
    .where(eq(boardSnapshots.boardId, boardId))
    .limit(1);

  const lastSnapshotUpdateId = snapshot?.lastUpdateId ?? 0;

  const incrementalRows = await db
    .select({
      id: boardUpdates.id,
      updateData: boardUpdates.updateData,
    })
    .from(boardUpdates)
    .where(and(eq(boardUpdates.boardId, boardId), gt(boardUpdates.id, lastSnapshotUpdateId)))
    .orderBy(asc(boardUpdates.id));

  const doc = new Y.Doc();
  const chunks: Uint8Array[] = [];

  if (snapshot && snapshot.stateData.byteLength > 0) {
    chunks.push(new Uint8Array(snapshot.stateData));
  }

  let lastUpdateId = lastSnapshotUpdateId;
  for (const row of incrementalRows) {
    if (row.updateData.byteLength > 0) {
      chunks.push(new Uint8Array(row.updateData));
    }
    if (row.id > lastUpdateId) {
      lastUpdateId = row.id;
    }
  }

  if (chunks.length === 1) {
    Y.applyUpdate(doc, chunks[0]!, 'db-load');
  } else if (chunks.length > 1) {
    const merged = Y.mergeUpdates(chunks);
    Y.applyUpdate(doc, merged, 'db-load');
  }

  return {
    doc,
    lastSnapshotUpdateId,
    lastUpdateId,
    uncompactedCount: incrementalRows.length,
  };
}

export async function appendBoardUpdate(
  db: MirroDb,
  boardId: string,
  updateBytes: Uint8Array,
  actorId: string | null,
  origin: string,
): Promise<number> {
  const [inserted] = await db
    .insert(boardUpdates)
    .values({
      boardId,
      updateData: Buffer.from(updateBytes),
      actorId,
      origin,
    })
    .returning({ id: boardUpdates.id });

  await db
    .update(boards)
    .set({ updatedAt: new Date() })
    .where(eq(boards.id, boardId));

  return inserted!.id;
}

/**
 * Snapshot compaction:
 * Encodes the full current Y.Doc into a single compacted BYTEA state, upserts
 * board_snapshots, and prunes incremental board_updates <= maxUpdateId atomically
 * inside one transaction so concurrent newer updates are never deleted.
 */
export async function compactBoardSnapshot(
  db: MirroDb,
  boardId: string,
  doc: Y.Doc,
  maxUpdateId: number,
): Promise<{ objectCount: number; stateBytes: number; prunedThroughId: number }> {
  const encoded = Y.encodeStateAsUpdate(doc);
  const objectCount = getObjectsMap(doc).size;
  const now = new Date();

  await db.transaction(async (tx) => {
    await tx
      .insert(boardSnapshots)
      .values({
        boardId,
        stateData: Buffer.from(encoded),
        lastUpdateId: maxUpdateId,
        objectCount,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: boardSnapshots.boardId,
        set: {
          stateData: Buffer.from(encoded),
          lastUpdateId: maxUpdateId,
          objectCount,
          updatedAt: now,
        },
      });

    if (maxUpdateId > 0) {
      await tx
        .delete(boardUpdates)
        .where(and(eq(boardUpdates.boardId, boardId), lte(boardUpdates.id, maxUpdateId)));
    }
  });

  return {
    objectCount,
    stateBytes: encoded.byteLength,
    prunedThroughId: maxUpdateId,
  };
}

export async function createBoardVersion(
  db: MirroDb,
  boardId: string,
  doc: Y.Doc,
  label: string,
  isAuto: boolean,
  createdBy: string | null,
): Promise<BoardVersionSummary> {
  const snapshotBytes = Y.encodeStateAsUpdate(doc);
  const objectCount = getObjectsMap(doc).size;

  const [created] = await db
    .insert(boardVersions)
    .values({
      boardId,
      label,
      isAuto,
      snapshotData: Buffer.from(snapshotBytes),
      objectCount,
      createdBy,
    })
    .returning();

  let createdByName: string | null = null;
  if (createdBy) {
    const [u] = await db
      .select({ name: users.name })
      .from(users)
      .where(eq(users.id, createdBy))
      .limit(1);
    createdByName = u?.name ?? null;
  }

  return {
    id: created!.id,
    boardId: created!.boardId,
    label: created!.label,
    isAuto: created!.isAuto,
    objectCount: created!.objectCount,
    createdBy: created!.createdBy,
    createdByName,
    createdAt: created!.createdAt,
  };
}

export async function listBoardVersions(
  db: MirroDb,
  boardId: string,
): Promise<BoardVersionSummary[]> {
  const rows = await db
    .select({
      id: boardVersions.id,
      boardId: boardVersions.boardId,
      label: boardVersions.label,
      isAuto: boardVersions.isAuto,
      objectCount: boardVersions.objectCount,
      createdBy: boardVersions.createdBy,
      createdByName: users.name,
      createdAt: boardVersions.createdAt,
    })
    .from(boardVersions)
    .leftJoin(users, eq(boardVersions.createdBy, users.id))
    .where(eq(boardVersions.boardId, boardId))
    .orderBy(desc(boardVersions.createdAt))
    .limit(100);

  return rows.map((r) => ({
    ...r,
    createdByName: r.createdByName ?? null,
  }));
}

export async function getBoardVersionSnapshot(
  db: MirroDb,
  boardId: string,
  versionId: string,
): Promise<{ id: string; label: string; snapshotData: Uint8Array } | null> {
  const [row] = await db
    .select({
      id: boardVersions.id,
      label: boardVersions.label,
      snapshotData: boardVersions.snapshotData,
    })
    .from(boardVersions)
    .where(and(eq(boardVersions.id, versionId), eq(boardVersions.boardId, boardId)))
    .limit(1);

  if (!row) return null;
  return {
    id: row.id,
    label: row.label,
    snapshotData: new Uint8Array(row.snapshotData),
  };
}
