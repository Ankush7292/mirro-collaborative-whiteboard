import { normalizeNewObject, type BoardObject } from '@mirro/shared';
import { describe, expect, it } from 'vitest';
import { buildTemplateOps } from '../../lib/templates';
import {
  BoardSpatialIndex,
  getConnectorEndpoints,
  getFrameChildIds,
} from '../spatialIndex';

describe('BoardSpatialIndex & Canvas Geometry', () => {
  it('rebuilds and viewport-culls 2,000 objects in milliseconds for 60 FPS pan/zoom', () => {
    const objects: BoardObject[] = Array.from({ length: 2000 }, (_, i) =>
      normalizeNewObject(
        {
          type: 'sticky',
          x: (i % 50) * 260,
          y: Math.floor(i / 50) * 220,
          w: 200,
          h: 180,
          text: `Note ${i}`,
        },
        `n-${i}`,
        `a${String(i).padStart(5, '0')}`,
      ),
    );

    const index = new BoardSpatialIndex();
    const t0 = performance.now();
    index.rebuild(objects);
    const rebuildMs = performance.now() - t0;

    const t1 = performance.now();
    const visible = index.queryViewport({ minX: 0, minY: 0, maxX: 1200, maxY: 800 });
    const queryMs = performance.now() - t1;

    expect(rebuildMs).toBeLessThan(150);
    expect(queryMs).toBeLessThan(15);
    expect(visible.length).toBeGreaterThan(0);
    expect(visible.length).toBeLessThan(40);
  });

  it('prefers shapes inside a frame during hit-testing and resolves frame children & dynamic connectors', () => {
    const frame = normalizeNewObject(
      { type: 'frame', x: 0, y: 0, w: 500, h: 400, text: 'Group A' },
      'f-1',
      'Z0',
    );
    const boxA = normalizeNewObject(
      { type: 'rect', x: 40, y: 50, w: 120, h: 80, text: 'Box A' },
      'r-1',
      'a0',
    );
    const boxB = normalizeNewObject(
      { type: 'rect', x: 300, y: 50, w: 120, h: 80, text: 'Box B' },
      'r-2',
      'a1',
    );
    const conn = normalizeNewObject(
      { type: 'connector', x: 0, y: 0, w: 10, h: 2, text: 'calls', fromId: 'r-1', toId: 'r-2' },
      'c-1',
      'b0',
    );

    const index = new BoardSpatialIndex();
    index.rebuild([frame, boxA, boxB, conn]);

    // Clicking inside Box A hits Box A, not the underlying frame
    expect(index.hitTestPoint(90, 90, 1)?.id).toBe('r-1');
    // Clicking empty frame interior hits Frame
    expect(index.hitTestPoint(220, 320, 1)?.id).toBe('f-1');

    // Frame children include both contained boxes
    expect(getFrameChildIds(frame, [frame, boxA, boxB, conn]).sort()).toEqual(['r-1', 'r-2']);

    // Connector endpoints dynamically attach right side of Box A (160, 90) to left side of Box B (300, 90)
    const pts = getConnectorEndpoints(conn, index.byId);
    expect(pts).toEqual({ x1: 160, y1: 90, x2: 300, y2: 90 });
  });

  it('builds valid batch ops for Retro, User Journey, and System Design templates', () => {
    for (const id of ['retro', 'user-journey', 'system-design'] as const) {
      const ops = buildTemplateOps(id, 0, 0, 'user-1');
      expect(ops.length).toBeGreaterThanOrEqual(8);
    }
  });
});
