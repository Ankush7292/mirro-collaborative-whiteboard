import type { AnchorSide, BoardObject } from '@mirro/shared';
import RBush from 'rbush';

export interface RectBounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface SpatialItem extends RectBounds {
  id: string;
  object: BoardObject;
  order: number;
}

export type ResizeHandle = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w';

export function getAnchorPoint(obj: BoardObject, side: AnchorSide): { x: number; y: number } {
  const cx = obj.x + obj.w / 2;
  const cy = obj.y + obj.h / 2;
  switch (side) {
    case 'top':
      return { x: cx, y: obj.y };
    case 'right':
      return { x: obj.x + obj.w, y: cy };
    case 'bottom':
      return { x: cx, y: obj.y + obj.h };
    case 'left':
      return { x: obj.x, y: cy };
    case 'center':
    default:
      return { x: cx, y: cy };
  }
}

export function pickClosestAnchorSide(
  obj: BoardObject,
  targetX: number,
  targetY: number,
): AnchorSide {
  const cx = obj.x + obj.w / 2;
  const cy = obj.y + obj.h / 2;
  const dx = targetX - cx;
  const dy = targetY - cy;
  const nx = obj.w > 0 ? dx / (obj.w / 2) : dx;
  const ny = obj.h > 0 ? dy / (obj.h / 2) : dy;
  if (Math.abs(nx) >= Math.abs(ny)) {
    return nx >= 0 ? 'right' : 'left';
  }
  return ny >= 0 ? 'bottom' : 'top';
}

export function getConnectorEndpoints(
  conn: BoardObject,
  byId: Map<string, BoardObject>,
): { x1: number; y1: number; x2: number; y2: number } {
  const fromObj = conn.fromId ? byId.get(conn.fromId) : undefined;
  const toObj = conn.toId ? byId.get(conn.toId) : undefined;

  const fallbackX2 = conn.endX ?? conn.x + (conn.w || 160);
  const fallbackY2 = conn.endY ?? conn.y + conn.h;

  const fromCenter = fromObj
    ? { x: fromObj.x + fromObj.w / 2, y: fromObj.y + fromObj.h / 2 }
    : { x: conn.x, y: conn.y };
  const toCenter = toObj
    ? { x: toObj.x + toObj.w / 2, y: toObj.y + toObj.h / 2 }
    : { x: fallbackX2, y: fallbackY2 };

  const start = fromObj
    ? getAnchorPoint(
        fromObj,
        conn.fromAnchor ?? pickClosestAnchorSide(fromObj, toCenter.x, toCenter.y),
      )
    : { x: conn.x, y: conn.y };

  const end = toObj
    ? getAnchorPoint(
        toObj,
        conn.toAnchor ?? pickClosestAnchorSide(toObj, fromCenter.x, fromCenter.y),
      )
    : { x: fallbackX2, y: fallbackY2 };

  return { x1: start.x, y1: start.y, x2: end.x, y2: end.y };
}

export function getObjectBounds(
  obj: BoardObject,
  byId: Map<string, BoardObject>,
): RectBounds {
  if (obj.type === 'connector') {
    const { x1, y1, x2, y2 } = getConnectorEndpoints(obj, byId);
    return {
      minX: Math.min(x1, x2) - 12,
      minY: Math.min(y1, y2) - 12,
      maxX: Math.max(x1, x2) + 12,
      maxY: Math.max(y1, y2) + 12,
    };
  }
  return {
    minX: obj.x,
    minY: obj.y,
    maxX: obj.x + Math.max(obj.w, 1),
    maxY: obj.y + Math.max(obj.h, 1),
  };
}

export function pointToSegmentDistance(
  px: number,
  py: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return Math.hypot(px - x1, py - y1);
  let t = ((px - x1) * dx + (py - y1) * dy) / lenSq;
  t = Math.max(0, Math.min(1, t));
  const projX = x1 + t * dx;
  const projY = y1 + t * dy;
  return Math.hypot(px - projX, py - projY);
}

export function getSelectionBounds(
  selectedIds: Set<string>,
  byId: Map<string, BoardObject>,
): RectBounds | null {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let found = false;

  for (const id of selectedIds) {
    const obj = byId.get(id);
    if (!obj) continue;
    const b = getObjectBounds(obj, byId);
    if (b.minX < minX) minX = b.minX;
    if (b.minY < minY) minY = b.minY;
    if (b.maxX > maxX) maxX = b.maxX;
    if (b.maxY > maxY) maxY = b.maxY;
    found = true;
  }

  return found ? { minX, minY, maxX, maxY } : null;
}

export function getResizeHandlePositions(
  b: RectBounds,
): Array<{ handle: ResizeHandle; x: number; y: number; cursor: string }> {
  const mx = (b.minX + b.maxX) / 2;
  const my = (b.minY + b.maxY) / 2;
  return [
    { handle: 'nw', x: b.minX, y: b.minY, cursor: 'nwse-resize' },
    { handle: 'n', x: mx, y: b.minY, cursor: 'ns-resize' },
    { handle: 'ne', x: b.maxX, y: b.minY, cursor: 'nesw-resize' },
    { handle: 'e', x: b.maxX, y: my, cursor: 'ew-resize' },
    { handle: 'se', x: b.maxX, y: b.maxY, cursor: 'nwse-resize' },
    { handle: 's', x: mx, y: b.maxY, cursor: 'ns-resize' },
    { handle: 'sw', x: b.minX, y: b.maxY, cursor: 'nesw-resize' },
    { handle: 'w', x: b.minX, y: my, cursor: 'ew-resize' },
  ];
}

export function hitTestResizeHandle(
  wx: number,
  wy: number,
  bounds: RectBounds,
  zoom: number,
): ResizeHandle | null {
  const threshold = 9 / zoom;
  for (const h of getResizeHandlePositions(bounds)) {
    if (Math.abs(wx - h.x) <= threshold && Math.abs(wy - h.y) <= threshold) {
      return h.handle;
    }
  }
  return null;
}

/**
 * Returns non-frame objects belonging to a frame (explicit parentId or spatially inside it)
 * so dragging a frame moves its grouped children seamlessly.
 */
export function getFrameChildIds(frame: BoardObject, objects: BoardObject[]): string[] {
  const ids: string[] = [];
  for (const obj of objects) {
    if (obj.id === frame.id || obj.type === 'frame' || obj.type === 'connector') continue;
    if (obj.parentId === frame.id) {
      ids.push(obj.id);
      continue;
    }
    const cx = obj.x + obj.w / 2;
    const cy = obj.y + obj.h / 2;
    if (cx >= frame.x && cx <= frame.x + frame.w && cy >= frame.y && cy <= frame.y + frame.h) {
      ids.push(obj.id);
    }
  }
  return ids;
}

export class BoardSpatialIndex {
  private readonly tree = new RBush<SpatialItem>();
  public byId = new Map<string, BoardObject>();
  private ordered: BoardObject[] = [];

  public rebuild(objects: BoardObject[]): void {
    this.tree.clear();
    this.byId.clear();

    // Draw order: frames first, then connectors, then shapes/stickies/text sorted by zIndex
    const frames: BoardObject[] = [];
    const connectors: BoardObject[] = [];
    const foreground: BoardObject[] = [];

    for (const obj of objects) {
      this.byId.set(obj.id, obj);
      if (obj.type === 'frame') frames.push(obj);
      else if (obj.type === 'connector') connectors.push(obj);
      else foreground.push(obj);
    }

    this.ordered = [...frames, ...connectors, ...foreground];

    const items: SpatialItem[] = this.ordered.map((obj, idx) => {
      const b = getObjectBounds(obj, this.byId);
      return {
        ...b,
        id: obj.id,
        object: obj,
        order: idx,
      };
    });

    this.tree.load(items);
  }

  public getOrderedObjects(): BoardObject[] {
    return this.ordered;
  }

  public queryViewport(viewport: RectBounds): BoardObject[] {
    const hits = this.tree.search(viewport);
    hits.sort((a, b) => a.order - b.order);
    return hits.map((h) => h.object);
  }

  public queryMarquee(rect: RectBounds): string[] {
    const normalized: RectBounds = {
      minX: Math.min(rect.minX, rect.maxX),
      minY: Math.min(rect.minY, rect.maxY),
      maxX: Math.max(rect.minX, rect.maxX),
      maxY: Math.max(rect.minY, rect.maxY),
    };
    const hits = this.tree.search(normalized);
    return hits.map((h) => h.id);
  }

  public hitTestPoint(wx: number, wy: number, zoom: number): BoardObject | null {
    const tol = Math.max(6 / zoom, 2);
    const candidates = this.tree.search({
      minX: wx - tol,
      minY: wy - tol,
      maxX: wx + tol,
      maxY: wy + tol,
    });

    // Test top-most (highest draw order) first so shapes inside frames win over frames
    candidates.sort((a, b) => b.order - a.order);

    for (const item of candidates) {
      const obj = item.object;
      if (obj.type === 'connector') {
        const { x1, y1, x2, y2 } = getConnectorEndpoints(obj, this.byId);
        if (pointToSegmentDistance(wx, wy, x1, y1, x2, y2) <= Math.max(8 / zoom, 4)) {
          return obj;
        }
        continue;
      }
      if (obj.type === 'ellipse') {
        const rx = Math.max(obj.w / 2, 1);
        const ry = Math.max(obj.h / 2, 1);
        const cx = obj.x + rx;
        const cy = obj.y + ry;
        const norm = ((wx - cx) * (wx - cx)) / (rx * rx) + ((wy - cy) * (wy - cy)) / (ry * ry);
        if (norm <= 1.05) return obj;
        continue;
      }
      // Sticky, rect, text, frame (also allow clicking the top frame label pill above y)
      const topExtra = obj.type === 'frame' ? 28 / Math.max(zoom, 0.5) : 0;
      if (
        wx >= obj.x &&
        wx <= obj.x + obj.w &&
        wy >= obj.y - topExtra &&
        wy <= obj.y + obj.h
      ) {
        return obj;
      }
    }

    return null;
  }

  public getAllObjectsBounds(): RectBounds | null {
    if (this.ordered.length === 0) return null;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const obj of this.ordered) {
      const b = getObjectBounds(obj, this.byId);
      if (b.minX < minX) minX = b.minX;
      if (b.minY < minY) minY = b.minY;
      if (b.maxX > maxX) maxX = b.maxX;
      if (b.maxY > maxY) maxY = b.maxY;
    }
    return { minX, minY, maxX, maxY };
  }
}
