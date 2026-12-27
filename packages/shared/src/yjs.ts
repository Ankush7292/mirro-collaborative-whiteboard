import { generateKeyBetween } from 'fractional-indexing';
import * as Y from 'yjs';
import {
  DEFAULT_OBJECT_STYLE,
  type AnchorSide,
  type BoardObject,
  type BoardObjectType,
  type PatchObjectInput,
} from './objects.js';

export const Y_OBJECTS_KEY = 'objects';

export type YObjectMap = Y.Map<unknown>;
export type YObjectsRoot = Y.Map<YObjectMap>;

export function getObjectsMap(doc: Y.Doc): YObjectsRoot {
  return doc.getMap<YObjectMap>(Y_OBJECTS_KEY);
}

function isValidFractionalKey(key: string): boolean {
  try {
    generateKeyBetween(key, null);
    return true;
  } catch {
    return false;
  }
}

/**
 * Generates `count` valid, strictly ascending fractional-indexing keys.
 * Pass `isFrame = true` to allocate keys below the default `'a0'` foreground baseline.
 */
export function generateSequentialZIndices(
  count: number,
  options: { isFrame?: boolean; startAfter?: string | null } = {},
): string[] {
  const keys: string[] = [];
  if (count <= 0) return keys;

  if (options.isFrame) {
    // Generate `count` keys strictly below 'a0' (frames render underneath foreground objects)
    let prev: string | null = generateKeyBetween(null, 'a0');
    // Step down once per key, then reverse so keys are strictly ascending
    const desc: string[] = [prev];
    for (let i = 1; i < count; i++) {
      prev = generateKeyBetween(null, prev);
      desc.push(prev);
    }
    return desc.reverse();
  }

  let prev: string | null =
    options.startAfter && isValidFractionalKey(options.startAfter) ? options.startAfter : null;
  for (let i = 0; i < count; i++) {
    prev = generateKeyBetween(prev, null);
    keys.push(prev);
  }
  return keys;
}

/**
 * Generates the next fractional-indexing zIndex strictly greater than all existing
 * objects on the board (frames stay below non-frames unless explicitly positioned).
 * Resilient against arbitrary external zIndex strings sent via REST API.
 */
export function getNextZIndex(doc: Y.Doc, type?: BoardObjectType): string {
  const objectsMap = getObjectsMap(doc);
  let highest: string | null = null;
  let lowest: string | null = null;

  objectsMap.forEach((yObj) => {
    const z = yObj.get('zIndex');
    if (typeof z === 'string' && z.length > 0 && isValidFractionalKey(z)) {
      if (highest === null || z > highest) highest = z;
      if (lowest === null || z < lowest) lowest = z;
    }
  });

  try {
    if (type === 'frame') {
      return generateKeyBetween(null, lowest);
    }
    return generateKeyBetween(highest, null);
  } catch {
    return type === 'frame' ? generateKeyBetween(null, 'a0') : generateKeyBetween('a0', null);
  }
}

const SCALAR_KEYS: ReadonlyArray<keyof Omit<BoardObject, 'text'>> = [
  'id',
  'type',
  'x',
  'y',
  'w',
  'h',
  'color',
  'strokeColor',
  'textColor',
  'fontSize',
  'rotation',
  'zIndex',
  'parentId',
  'fromId',
  'toId',
  'fromAnchor',
  'toAnchor',
  'endX',
  'endY',
  'createdBy',
  'updatedAt',
];

/**
 * Creates a nested Y.Map for a single board object, storing `text` as a Y.Text
 * so concurrent character-level edits merge cleanly via YATA, and storing all other
 * properties as individual Y.Map keys so concurrent edits to different fields never clobber.
 */
export function createObjectYMap(obj: BoardObject): YObjectMap {
  const yObj = new Y.Map<unknown>();

  for (const key of SCALAR_KEYS) {
    const val = obj[key];
    if (val !== undefined) {
      yObj.set(key, val);
    }
  }

  const yText = new Y.Text();
  if (obj.text.length > 0) {
    yText.insert(0, obj.text);
  }
  yObj.set('text', yText);

  return yObj;
}

/**
 * Applies a minimal prefix/suffix diff to an existing Y.Text so PATCH updates preserve
 * concurrent character edits wherever possible.
 */
export function setYTextValue(yText: Y.Text, nextText: string): void {
  const current = yText.toString();
  if (current === nextText) return;

  let prefix = 0;
  const minLen = Math.min(current.length, nextText.length);
  while (prefix < minLen && current.charCodeAt(prefix) === nextText.charCodeAt(prefix)) {
    prefix++;
  }

  let currentEnd = current.length;
  let nextEnd = nextText.length;
  while (
    currentEnd > prefix &&
    nextEnd > prefix &&
    current.charCodeAt(currentEnd - 1) === nextText.charCodeAt(nextEnd - 1)
  ) {
    currentEnd--;
    nextEnd--;
  }

  const deleteCount = currentEnd - prefix;
  if (deleteCount > 0) {
    yText.delete(prefix, deleteCount);
  }
  const inserted = nextText.slice(prefix, nextEnd);
  if (inserted.length > 0) {
    yText.insert(prefix, inserted);
  }
}

export function yMapToBoardObject(yObj: YObjectMap, fallbackId?: string): BoardObject | null {
  const rawType = yObj.get('type');
  if (typeof rawType !== 'string') return null;

  const type = rawType as BoardObjectType;
  const defaults = DEFAULT_OBJECT_STYLE[type] ?? DEFAULT_OBJECT_STYLE.rect;
  const rawId = yObj.get('id');
  const id = typeof rawId === 'string' && rawId.length > 0 ? rawId : (fallbackId ?? '');
  if (!id) return null;

  const rawText = yObj.get('text');
  const text = rawText instanceof Y.Text ? rawText.toString() : typeof rawText === 'string' ? rawText : '';

  const num = (key: string, fallback: number): number => {
    const v = yObj.get(key);
    return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
  };

  const optNum = (key: string): number | null | undefined => {
    const v = yObj.get(key);
    if (v === null) return null;
    return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
  };

  const optStr = (key: string): string | undefined => {
    const v = yObj.get(key);
    return typeof v === 'string' ? v : undefined;
  };

  const optNullableStr = (key: string): string | null | undefined => {
    const v = yObj.get(key);
    if (v === null) return null;
    return typeof v === 'string' ? v : undefined;
  };

  return {
    id,
    type,
    x: num('x', 0),
    y: num('y', 0),
    w: num('w', defaults.w),
    h: num('h', defaults.h),
    text,
    color: optStr('color') ?? defaults.color,
    strokeColor: optStr('strokeColor') ?? defaults.strokeColor,
    textColor: optStr('textColor') ?? defaults.textColor,
    fontSize: num('fontSize', defaults.fontSize),
    rotation: num('rotation', 0),
    zIndex: optStr('zIndex') ?? 'a0',
    parentId: optNullableStr('parentId') ?? null,
    fromId: optNullableStr('fromId') ?? null,
    toId: optNullableStr('toId') ?? null,
    fromAnchor: (optNullableStr('fromAnchor') as AnchorSide | null | undefined) ?? null,
    toAnchor: (optNullableStr('toAnchor') as AnchorSide | null | undefined) ?? null,
    endX: optNum('endX') ?? null,
    endY: optNum('endY') ?? null,
    createdBy: optStr('createdBy'),
    updatedAt: typeof yObj.get('updatedAt') === 'number' ? (yObj.get('updatedAt') as number) : undefined,
  };
}

export function docToObjects(doc: Y.Doc): BoardObject[] {
  const objectsMap = getObjectsMap(doc);
  const result: BoardObject[] = [];

  objectsMap.forEach((yObj, key) => {
    if (yObj instanceof Y.Map) {
      const obj = yMapToBoardObject(yObj, key);
      if (obj) result.push(obj);
    }
  });

  result.sort((a, b) => {
    const za = a.zIndex ?? 'a0';
    const zb = b.zIndex ?? 'a0';
    if (za < zb) return -1;
    if (za > zb) return 1;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });

  return result;
}

export function getObjectFromDoc(doc: Y.Doc, id: string): BoardObject | null {
  const yObj = getObjectsMap(doc).get(id);
  if (!(yObj instanceof Y.Map)) return null;
  return yMapToBoardObject(yObj, id);
}

export function upsertObjectInDoc(doc: Y.Doc, obj: BoardObject, origin: unknown): void {
  doc.transact(() => {
    const objectsMap = getObjectsMap(doc);
    objectsMap.set(obj.id, createObjectYMap(obj));
  }, origin);
}

export function patchObjectInDoc(
  doc: Y.Doc,
  id: string,
  patch: PatchObjectInput,
  origin: unknown,
): BoardObject | null {
  let updated: BoardObject | null = null;

  doc.transact(() => {
    const objectsMap = getObjectsMap(doc);
    const yObj = objectsMap.get(id);
    if (!(yObj instanceof Y.Map)) return;

    for (const [key, value] of Object.entries(patch)) {
      if (value === undefined) continue;
      if (key === 'text' && typeof value === 'string') {
        const existing = yObj.get('text');
        if (existing instanceof Y.Text) {
          setYTextValue(existing, value);
        } else {
          const yText = new Y.Text();
          if (value.length > 0) yText.insert(0, value);
          yObj.set('text', yText);
        }
      } else {
        yObj.set(key, value);
      }
    }

    yObj.set('updatedAt', Date.now());
    updated = yMapToBoardObject(yObj, id);
  }, origin);

  return updated;
}

export function deleteObjectInDoc(doc: Y.Doc, id: string, origin: unknown): boolean {
  let existed = false;
  doc.transact(() => {
    const objectsMap = getObjectsMap(doc);
    if (objectsMap.has(id)) {
      objectsMap.delete(id);
      existed = true;
    }
  }, origin);
  return existed;
}

export type BatchMutationOp =
  | { op: 'create'; object: BoardObject }
  | { op: 'patch'; id: string; patch: PatchObjectInput }
  | { op: 'delete'; id: string };

/**
 * Executes an atomic batch of create/patch/delete mutations in a single Yjs transaction.
 * Used by AI facilitator actions (cluster, diagram, summary), templates, and multi-object drags.
 */
export function applyBatchMutationsInDoc(
  doc: Y.Doc,
  ops: BatchMutationOp[],
  origin: unknown,
): { createdIds: string[]; updatedIds: string[]; deletedIds: string[] } {
  const createdIds: string[] = [];
  const updatedIds: string[] = [];
  const deletedIds: string[] = [];

  doc.transact(() => {
    const objectsMap = getObjectsMap(doc);

    for (const item of ops) {
      if (item.op === 'create') {
        objectsMap.set(item.object.id, createObjectYMap(item.object));
        createdIds.push(item.object.id);
      } else if (item.op === 'patch') {
        const yObj = objectsMap.get(item.id);
        if (!(yObj instanceof Y.Map)) continue;
        for (const [key, value] of Object.entries(item.patch)) {
          if (value === undefined) continue;
          if (key === 'text' && typeof value === 'string') {
            const existing = yObj.get('text');
            if (existing instanceof Y.Text) {
              setYTextValue(existing, value);
            } else {
              const yText = new Y.Text();
              if (value.length > 0) yText.insert(0, value);
              yObj.set('text', yText);
            }
          } else {
            yObj.set(key, value);
          }
        }
        yObj.set('updatedAt', Date.now());
        updatedIds.push(item.id);
      } else if (item.op === 'delete') {
        if (objectsMap.has(item.id)) {
          objectsMap.delete(item.id);
          deletedIds.push(item.id);
        }
      }
    }
  }, origin);

  return { createdIds, updatedIds, deletedIds };
}

/**
 * Forward-CRDT version restore:
 * Instead of replacing the Y.Doc bytes (which breaks convergence with connected/offline
 * peers that hold higher logical clocks), we decode the target snapshot into an isolated
 * Y.Doc, diff every object & field against `liveDoc`, and emit forward CRDT mutations in
 * one atomic transaction with new higher clocks.
 */
export function applyDiffRestore(
  liveDoc: Y.Doc,
  targetSnapshotBytes: Uint8Array,
  origin: unknown,
): { created: number; updated: number; deleted: number } {
  const targetDoc = new Y.Doc();
  if (targetSnapshotBytes.byteLength > 0) {
    Y.applyUpdate(targetDoc, targetSnapshotBytes);
  }

  const targetObjects = new Map<string, BoardObject>();
  for (const obj of docToObjects(targetDoc)) {
    targetObjects.set(obj.id, obj);
  }

  let created = 0;
  let updated = 0;
  let deleted = 0;

  liveDoc.transact(() => {
    const liveMap = getObjectsMap(liveDoc);

    // 1. Delete objects that no longer exist in the target snapshot
    const toDelete: string[] = [];
    liveMap.forEach((_val, id) => {
      if (!targetObjects.has(id)) {
        toDelete.push(id);
      }
    });
    for (const id of toDelete) {
      liveMap.delete(id);
      deleted++;
    }

    // 2. Create missing objects or forward-patch modified objects
    for (const [id, targetObj] of targetObjects.entries()) {
      const existingYMap = liveMap.get(id);
      if (!(existingYMap instanceof Y.Map)) {
        liveMap.set(id, createObjectYMap(targetObj));
        created++;
        continue;
      }

      const currentObj = yMapToBoardObject(existingYMap, id);
      if (!currentObj) {
        liveMap.set(id, createObjectYMap(targetObj));
        updated++;
        continue;
      }

      let changed = false;
      for (const key of SCALAR_KEYS) {
        if (key === 'updatedAt') continue;
        const nextVal = targetObj[key];
        const prevVal = currentObj[key];
        if (nextVal !== prevVal) {
          if (nextVal === undefined) {
            existingYMap.delete(key);
          } else {
            existingYMap.set(key, nextVal);
          }
          changed = true;
        }
      }

      if (currentObj.text !== targetObj.text) {
        const existingText = existingYMap.get('text');
        if (existingText instanceof Y.Text) {
          setYTextValue(existingText, targetObj.text);
        } else {
          const yText = new Y.Text();
          if (targetObj.text.length > 0) yText.insert(0, targetObj.text);
          existingYMap.set('text', yText);
        }
        changed = true;
      }

      if (changed) {
        existingYMap.set('updatedAt', Date.now());
        updated++;
      }
    }
  }, origin);

  targetDoc.destroy();
  return { created, updated, deleted };
}
