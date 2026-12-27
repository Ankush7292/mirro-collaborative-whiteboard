import type { BoardObject } from '@mirro/shared';
import type { PeerPresence } from '../lib/yjsClient';
import {
  getConnectorEndpoints,
  getObjectBounds,
  getResizeHandlePositions,
  getSelectionBounds,
  type BoardSpatialIndex,
  type RectBounds,
} from './spatialIndex';

export interface Camera {
  x: number; // world x at screen origin (0, 0)
  y: number; // world y at screen origin (0, 0)
  zoom: number;
}

export interface ConnectorDraft {
  fromId: string | null;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  hoverTargetId: string | null;
}

export interface RenderState {
  camera: Camera;
  width: number;
  height: number;
  spatialIndex: BoardSpatialIndex;
  selectedIds: Set<string>;
  editingId: string | null;
  hoveredId: string | null;
  marquee: RectBounds | null;
  connectorDraft: ConnectorDraft | null;
  peers: PeerPresence[];
  commentCounts?: Map<string, number>;
  isExport?: boolean;
}

export function screenToWorld(sx: number, sy: number, camera: Camera): { x: number; y: number } {
  return {
    x: sx / camera.zoom + camera.x,
    y: sy / camera.zoom + camera.y,
  };
}

export function worldToScreen(wx: number, wy: number, camera: Camera): { x: number; y: number } {
  return {
    x: (wx - camera.x) * camera.zoom,
    y: (wy - camera.y) * camera.zoom,
  };
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function wrapTextLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
): string[] {
  if (!text) return [];
  const paragraphs = text.split('\n');
  const lines: string[] = [];

  for (const para of paragraphs) {
    if (para.length === 0) {
      lines.push('');
      continue;
    }
    const words = para.split(/\s+/);
    let current = '';

    for (const word of words) {
      const test = current ? `${current} ${word}` : word;
      if (ctx.measureText(test).width <= maxWidth || !current) {
        current = test;
      } else {
        lines.push(current);
        current = word;
      }
    }
    if (current) lines.push(current);
  }

  return lines;
}

function drawGrid(ctx: CanvasRenderingContext2D, camera: Camera, width: number, height: number) {
  ctx.fillStyle = '#F8FAFC';
  ctx.fillRect(0, 0, width, height);

  // Pick adaptive grid spacing so dots stay clean at every zoom level
  let step = 24;
  while (step * camera.zoom < 18) step *= 2;
  while (step * camera.zoom > 72) step /= 2;

  const worldLeft = camera.x;
  const worldTop = camera.y;
  const worldRight = camera.x + width / camera.zoom;
  const worldBottom = camera.y + height / camera.zoom;

  const startX = Math.floor(worldLeft / step) * step;
  const startY = Math.floor(worldTop / step) * step;

  ctx.fillStyle = '#CBD5E1';
  const dotRadius = Math.max(1, Math.min(1.8, camera.zoom * 1.1));

  for (let wx = startX; wx <= worldRight; wx += step) {
    const sx = (wx - camera.x) * camera.zoom;
    for (let wy = startY; wy <= worldBottom; wy += step) {
      const sy = (wy - camera.y) * camera.zoom;
      ctx.fillRect(sx - dotRadius / 2, sy - dotRadius / 2, dotRadius, dotRadius);
    }
  }
}

export function drawBoardObject(
  ctx: CanvasRenderingContext2D,
  obj: BoardObject,
  byId: Map<string, BoardObject>,
  options: { skipText: boolean; lodLow: boolean; isHovered?: boolean },
): void {
  const fill = obj.color ?? '#FEF08A';
  const stroke = obj.strokeColor ?? '#94A3B8';
  const textColor = obj.textColor ?? '#0F172A';
  const fontSize = obj.fontSize ?? 16;

  if (obj.type === 'frame') {
    ctx.save();
    drawRoundedRect(ctx, obj.x, obj.y, obj.w, obj.h, 12);
    ctx.fillStyle = fill === 'transparent' ? 'rgba(248, 250, 252, 0.7)' : fill;
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = stroke;
    ctx.setLineDash([8, 5]);
    ctx.stroke();
    ctx.setLineDash([]);

    // Frame header badge above top-left corner
    if (!options.lodLow && !options.skipText) {
      const label = obj.text || 'Frame';
      ctx.font = `600 13px Inter, system-ui, sans-serif`;
      const metrics = ctx.measureText(label);
      const pillW = Math.min(Math.max(metrics.width + 20, 64), Math.max(obj.w, 120));
      const pillH = 24;
      drawRoundedRect(ctx, obj.x, obj.y - pillH - 6, pillW, pillH, 6);
      ctx.fillStyle = stroke;
      ctx.fill();

      ctx.fillStyle = '#FFFFFF';
      ctx.textBaseline = 'middle';
      ctx.textAlign = 'left';
      ctx.fillText(label, obj.x + 10, obj.y - pillH / 2 - 6, pillW - 18);
    }
    ctx.restore();
    return;
  }

  if (obj.type === 'connector') {
    const { x1, y1, x2, y2 } = getConnectorEndpoints(obj, byId);
    ctx.save();
    ctx.strokeStyle = stroke;
    ctx.fillStyle = stroke;
    ctx.lineWidth = 2.5;
    ctx.lineCap = 'round';

    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();

    // Arrowhead at (x2, y2)
    const angle = Math.atan2(y2 - y1, x2 - x1);
    const headLen = 12;
    ctx.beginPath();
    ctx.moveTo(x2, y2);
    ctx.lineTo(
      x2 - headLen * Math.cos(angle - Math.PI / 6),
      y2 - headLen * Math.sin(angle - Math.PI / 6),
    );
    ctx.lineTo(
      x2 - headLen * Math.cos(angle + Math.PI / 6),
      y2 - headLen * Math.sin(angle + Math.PI / 6),
    );
    ctx.closePath();
    ctx.fill();

    // Optional midpoint label
    if (obj.text && !options.lodLow && !options.skipText) {
      const mx = (x1 + x2) / 2;
      const my = (y1 + y2) / 2;
      ctx.font = `500 ${fontSize}px Inter, system-ui, sans-serif`;
      const tw = ctx.measureText(obj.text).width;
      drawRoundedRect(ctx, mx - tw / 2 - 8, my - 12, tw + 16, 24, 6);
      ctx.fillStyle = '#FFFFFF';
      ctx.fill();
      ctx.lineWidth = 1;
      ctx.strokeStyle = '#CBD5E1';
      ctx.stroke();

      ctx.fillStyle = textColor;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(obj.text, mx, my);
    }

    ctx.restore();
    return;
  }

  if (obj.type === 'sticky') {
    ctx.save();
    if (!options.lodLow) {
      ctx.shadowColor = 'rgba(15, 23, 42, 0.14)';
      ctx.shadowBlur = 12;
      ctx.shadowOffsetY = 4;
    }
    drawRoundedRect(ctx, obj.x, obj.y, obj.w, obj.h, 8);
    ctx.fillStyle = fill;
    ctx.fill();
    ctx.shadowColor = 'transparent';

    // Subtle top accent strip
    ctx.fillStyle = 'rgba(0,0,0,0.06)';
    ctx.fillRect(obj.x, obj.y, obj.w, 10);

    ctx.lineWidth = 1.5;
    ctx.strokeStyle = stroke;
    drawRoundedRect(ctx, obj.x, obj.y, obj.w, obj.h, 8);
    ctx.stroke();

    if (obj.text && !options.lodLow && !options.skipText) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(obj.x + 12, obj.y + 16, Math.max(obj.w - 24, 4), Math.max(obj.h - 24, 4));
      ctx.clip();

      ctx.font = `500 ${fontSize}px Inter, system-ui, sans-serif`;
      ctx.fillStyle = textColor;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';

      const lineHeight = fontSize * 1.35;
      const lines = wrapTextLines(ctx, obj.text, Math.max(obj.w - 24, 20));
      lines.forEach((line, idx) => {
        ctx.fillText(line, obj.x + 12, obj.y + 18 + idx * lineHeight);
      });
      ctx.restore();
    }
    ctx.restore();
    return;
  }

  if (obj.type === 'rect') {
    ctx.save();
    drawRoundedRect(ctx, obj.x, obj.y, obj.w, obj.h, 10);
    ctx.fillStyle = fill;
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = stroke;
    ctx.stroke();

    if (obj.text && !options.lodLow && !options.skipText) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(obj.x + 10, obj.y + 8, Math.max(obj.w - 20, 4), Math.max(obj.h - 16, 4));
      ctx.clip();

      ctx.font = `600 ${fontSize}px Inter, system-ui, sans-serif`;
      ctx.fillStyle = textColor;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      const lineHeight = fontSize * 1.3;
      const lines = wrapTextLines(ctx, obj.text, Math.max(obj.w - 24, 20));
      const totalH = lines.length * lineHeight;
      const startY = obj.y + obj.h / 2 - totalH / 2 + lineHeight / 2;
      lines.forEach((line, idx) => {
        ctx.fillText(line, obj.x + obj.w / 2, startY + idx * lineHeight);
      });
      ctx.restore();
    }
    ctx.restore();
    return;
  }

  if (obj.type === 'ellipse') {
    ctx.save();
    const cx = obj.x + obj.w / 2;
    const cy = obj.y + obj.h / 2;
    ctx.beginPath();
    ctx.ellipse(cx, cy, Math.max(obj.w / 2, 1), Math.max(obj.h / 2, 1), 0, 0, Math.PI * 2);
    ctx.fillStyle = fill;
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = stroke;
    ctx.stroke();

    if (obj.text && !options.lodLow && !options.skipText) {
      ctx.save();
      ctx.clip();
      ctx.font = `600 ${fontSize}px Inter, system-ui, sans-serif`;
      ctx.fillStyle = textColor;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      const lineHeight = fontSize * 1.3;
      const lines = wrapTextLines(ctx, obj.text, Math.max(obj.w * 0.72, 20));
      const totalH = lines.length * lineHeight;
      const startY = cy - totalH / 2 + lineHeight / 2;
      lines.forEach((line, idx) => {
        ctx.fillText(line, cx, startY + idx * lineHeight);
      });
      ctx.restore();
    }
    ctx.restore();
    return;
  }

  if (obj.type === 'text') {
    ctx.save();
    if (options.isHovered) {
      ctx.strokeStyle = '#94A3B8';
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 4]);
      ctx.strokeRect(obj.x, obj.y, obj.w, obj.h);
      ctx.setLineDash([]);
    }
    if (!options.lodLow && !options.skipText) {
      const displayText = obj.text || 'Text';
      ctx.font = `600 ${fontSize}px Inter, system-ui, sans-serif`;
      ctx.fillStyle = obj.text ? textColor : '#94A3B8';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      const lineHeight = fontSize * 1.35;
      const lines = wrapTextLines(ctx, displayText, Math.max(obj.w - 8, 40));
      lines.forEach((line, idx) => {
        ctx.fillText(line, obj.x + 4, obj.y + 4 + idx * lineHeight);
      });
    }
    ctx.restore();
  }
}

export function renderBoardScene(ctx: CanvasRenderingContext2D, state: RenderState): void {
  const { camera, width, height, spatialIndex, selectedIds, editingId, hoveredId } = state;

  // 1. Background + adaptive dot grid
  if (state.isExport) {
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, width, height);
  } else {
    drawGrid(ctx, camera, width, height);
  }

  // 2. Viewport culling via RBush spatial index (O(log N))
  const pad = 120 / camera.zoom;
  const visible = spatialIndex.queryViewport({
    minX: camera.x - pad,
    minY: camera.y - pad,
    maxX: camera.x + width / camera.zoom + pad,
    maxY: camera.y + height / camera.zoom + pad,
  });

  const lodLow = !state.isExport && camera.zoom < 0.22;

  ctx.save();
  ctx.scale(camera.zoom, camera.zoom);
  ctx.translate(-camera.x, -camera.y);

  // 3. Draw visible objects
  for (const obj of visible) {
    drawBoardObject(ctx, obj, spatialIndex.byId, {
      skipText: !state.isExport && obj.id === editingId,
      lodLow,
      isHovered: !state.isExport && obj.id === hoveredId,
    });

    // Optional comment count badge on top-right corner
    if (!state.isExport && !lodLow && state.commentCounts) {
      const count = state.commentCounts.get(obj.id);
      if (count && count > 0) {
        const b = getObjectBounds(obj, spatialIndex.byId);
        const bx = b.maxX - 4;
        const by = b.minY - 4;
        ctx.save();
        ctx.beginPath();
        ctx.arc(bx, by, 10 / Math.max(camera.zoom, 0.7), 0, Math.PI * 2);
        ctx.fillStyle = '#4F46E5';
        ctx.fill();
        ctx.fillStyle = '#FFFFFF';
        ctx.font = `700 ${10 / Math.max(camera.zoom, 0.7)}px Inter, sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(String(count), bx, by);
        ctx.restore();
      }
    }
  }

  if (!state.isExport) {
    // 4. Remote peers' selection highlights
    for (const peer of state.peers) {
      if (peer.selectedIds.length === 0) continue;
      for (const id of peer.selectedIds) {
        const obj = spatialIndex.byId.get(id);
        if (!obj) continue;
        const b = getObjectBounds(obj, spatialIndex.byId);
        ctx.save();
        ctx.strokeStyle = peer.color;
        ctx.lineWidth = 2 / camera.zoom;
        ctx.setLineDash([5 / camera.zoom, 4 / camera.zoom]);
        ctx.strokeRect(
          b.minX - 3 / camera.zoom,
          b.minY - 3 / camera.zoom,
          b.maxX - b.minX + 6 / camera.zoom,
          b.maxY - b.minY + 6 / camera.zoom,
        );
        ctx.restore();
      }
    }

    // 5. Connector draft preview
    if (state.connectorDraft) {
      const d = state.connectorDraft;
      ctx.save();
      ctx.strokeStyle = '#4F46E5';
      ctx.lineWidth = 2.5 / camera.zoom;
      ctx.setLineDash([6 / camera.zoom, 4 / camera.zoom]);
      ctx.beginPath();
      ctx.moveTo(d.x1, d.y1);
      ctx.lineTo(d.x2, d.y2);
      ctx.stroke();
      ctx.setLineDash([]);

      if (d.hoverTargetId) {
        const target = spatialIndex.byId.get(d.hoverTargetId);
        if (target) {
          ctx.strokeStyle = '#4F46E5';
          ctx.lineWidth = 2.5 / camera.zoom;
          ctx.strokeRect(target.x - 4, target.y - 4, target.w + 8, target.h + 8);
        }
      }
      ctx.restore();
    }

    // 6. Local selection box & 8 resize handles
    const selBounds = getSelectionBounds(selectedIds, spatialIndex.byId);
    if (selBounds) {
      ctx.save();
      ctx.strokeStyle = '#4F46E5';
      ctx.lineWidth = 1.75 / camera.zoom;
      ctx.strokeRect(
        selBounds.minX,
        selBounds.minY,
        selBounds.maxX - selBounds.minX,
        selBounds.maxY - selBounds.minY,
      );

      // Show resize handles when a single non-connector object is selected
      if (selectedIds.size === 1) {
        const soleId = Array.from(selectedIds)[0]!;
        const soleObj = spatialIndex.byId.get(soleId);
        if (soleObj && soleObj.type !== 'connector') {
          const hs = 8 / camera.zoom;
          for (const h of getResizeHandlePositions(selBounds)) {
            ctx.fillStyle = '#FFFFFF';
            ctx.strokeStyle = '#4F46E5';
            ctx.lineWidth = 1.75 / camera.zoom;
            ctx.fillRect(h.x - hs / 2, h.y - hs / 2, hs, hs);
            ctx.strokeRect(h.x - hs / 2, h.y - hs / 2, hs, hs);
          }
        }
      }
      ctx.restore();
    }

    // 7. Marquee selection box
    if (state.marquee) {
      const m = state.marquee;
      const rx = Math.min(m.minX, m.maxX);
      const ry = Math.min(m.minY, m.maxY);
      const rw = Math.abs(m.maxX - m.minX);
      const rh = Math.abs(m.maxY - m.minY);
      ctx.save();
      ctx.fillStyle = 'rgba(79, 70, 229, 0.1)';
      ctx.strokeStyle = '#4F46E5';
      ctx.lineWidth = 1.25 / camera.zoom;
      ctx.fillRect(rx, ry, rw, rh);
      ctx.strokeRect(rx, ry, rw, rh);
      ctx.restore();
    }
  }

  ctx.restore();

  // 8. Remote live cursors (drawn in crisp screen-space coordinates)
  if (!state.isExport) {
    for (const peer of state.peers) {
      if (!peer.cursor) continue;
      const pos = worldToScreen(peer.cursor.x, peer.cursor.y, camera);
      if (pos.x < -80 || pos.y < -80 || pos.x > width + 80 || pos.y > height + 80) continue;

      ctx.save();
      ctx.translate(pos.x, pos.y);

      // Pointer arrow polygon
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.lineTo(0, 17);
      ctx.lineTo(4.5, 13);
      ctx.lineTo(9, 19);
      ctx.lineTo(11.5, 17.5);
      ctx.lineTo(7, 11.5);
      ctx.lineTo(13, 11);
      ctx.closePath();
      ctx.fillStyle = peer.color;
      ctx.fill();
      ctx.lineWidth = 1.25;
      ctx.strokeStyle = '#FFFFFF';
      ctx.stroke();

      // Name label pill
      ctx.font = '600 11px Inter, system-ui, sans-serif';
      const tw = ctx.measureText(peer.name).width;
      const pillX = 12;
      const pillY = 14;
      const pillW = tw + 12;
      const pillH = 20;
      drawRoundedRect(ctx, pillX, pillY, pillW, pillH, 6);
      ctx.fillStyle = peer.color;
      ctx.fill();

      ctx.fillStyle = '#FFFFFF';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(peer.name, pillX + 6, pillY + pillH / 2);

      ctx.restore();
    }
  }
}
