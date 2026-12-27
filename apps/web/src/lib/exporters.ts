import type { BoardObject } from '@mirro/shared';
import { jsPDF } from 'jspdf';
import { renderBoardScene } from '../canvas/renderer';
import { BoardSpatialIndex, getConnectorEndpoints } from '../canvas/spatialIndex';

function sanitizeFilename(title: string): string {
  return (
    title
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '') || 'mirro-board'
  );
}

function triggerDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function renderToOffscreenCanvas(
  objects: BoardObject[],
  scale = 2,
): { canvas: HTMLCanvasElement; width: number; height: number } {
  const index = new BoardSpatialIndex();
  index.rebuild(objects);
  const bounds = index.getAllObjectsBounds() ?? { minX: 0, minY: 0, maxX: 800, maxY: 600 };

  const pad = 64;
  const worldW = Math.max(200, bounds.maxX - bounds.minX + pad * 2);
  const worldH = Math.max(200, bounds.maxY - bounds.minY + pad * 2);

  // Clamp extreme dimensions so browser canvas memory never overflows
  const maxDim = 4096;
  const fitScale = Math.min(scale, maxDim / worldW, maxDim / worldH);

  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.ceil(worldW * fitScale));
  canvas.height = Math.max(1, Math.ceil(worldH * fitScale));
  const ctx = canvas.getContext('2d')!;

  ctx.save();
  ctx.scale(fitScale, fitScale);
  renderBoardScene(ctx, {
    camera: { x: bounds.minX - pad, y: bounds.minY - pad, zoom: 1 },
    width: worldW,
    height: worldH,
    spatialIndex: index,
    selectedIds: new Set(),
    editingId: null,
    hoveredId: null,
    marquee: null,
    connectorDraft: null,
    peers: [],
    isExport: true,
  });
  ctx.restore();

  return { canvas, width: worldW, height: worldH };
}

export async function exportBoardAsPng(objects: BoardObject[], title: string): Promise<void> {
  const { canvas } = renderToOffscreenCanvas(objects, 2);
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
  if (!blob) throw new Error('Failed to encode PNG image');
  triggerDownload(blob, `${sanitizeFilename(title)}.png`);
}

function escapeXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function wrapSvgLines(text: string, maxChars: number): string[] {
  const out: string[] = [];
  for (const para of text.split('\n')) {
    if (!para) {
      out.push('');
      continue;
    }
    const words = para.split(/\s+/);
    let line = '';
    for (const w of words) {
      if (!line) {
        line = w;
      } else if (line.length + 1 + w.length <= maxChars) {
        line += ` ${w}`;
      } else {
        out.push(line);
        line = w;
      }
    }
    if (line) out.push(line);
  }
  return out;
}

export function exportBoardAsSvg(objects: BoardObject[], title: string): void {
  const index = new BoardSpatialIndex();
  index.rebuild(objects);
  const bounds = index.getAllObjectsBounds() ?? { minX: 0, minY: 0, maxX: 800, maxY: 600 };

  const pad = 64;
  const vx = bounds.minX - pad;
  const vy = bounds.minY - pad;
  const vw = Math.max(200, bounds.maxX - bounds.minX + pad * 2);
  const vh = Math.max(200, bounds.maxY - bounds.minY + pad * 2);

  const parts: string[] = [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vx} ${vy} ${vw} ${vh}" width="${Math.round(vw)}" height="${Math.round(vh)}" style="background:#ffffff;font-family:Inter,system-ui,sans-serif">`,
    `<defs><marker id="mirro-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M 0 1 L 10 5 L 0 9 z" fill="#334155"/></marker></defs>`,
  ];

  for (const obj of index.getOrderedObjects()) {
    const fill = escapeXml(obj.color ?? '#FEF08A');
    const stroke = escapeXml(obj.strokeColor ?? '#94A3B8');
    const textColor = escapeXml(obj.textColor ?? '#0F172A');
    const fontSize = obj.fontSize ?? 16;

    if (obj.type === 'frame') {
      parts.push(
        `<g><rect x="${obj.x}" y="${obj.y}" width="${obj.w}" height="${obj.h}" rx="12" fill="${fill}" stroke="${stroke}" stroke-width="2" stroke-dasharray="8 5"/>`,
      );
      if (obj.text) {
        parts.push(
          `<rect x="${obj.x}" y="${obj.y - 30}" width="${Math.max(80, obj.text.length * 8 + 20)}" height="24" rx="6" fill="${stroke}"/>`,
          `<text x="${obj.x + 10}" y="${obj.y - 14}" fill="#ffffff" font-size="13" font-weight="600">${escapeXml(obj.text)}</text>`,
        );
      }
      parts.push(`</g>`);
      continue;
    }

    if (obj.type === 'connector') {
      const { x1, y1, x2, y2 } = getConnectorEndpoints(obj, index.byId);
      parts.push(
        `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${stroke}" stroke-width="2.5" marker-end="url(#mirro-arrow)"/>`,
      );
      if (obj.text) {
        const mx = (x1 + x2) / 2;
        const my = (y1 + y2) / 2;
        parts.push(
          `<text x="${mx}" y="${my - 6}" text-anchor="middle" fill="${textColor}" font-size="${fontSize}" font-weight="500">${escapeXml(obj.text)}</text>`,
        );
      }
      continue;
    }

    if (obj.type === 'ellipse') {
      const cx = obj.x + obj.w / 2;
      const cy = obj.y + obj.h / 2;
      parts.push(
        `<ellipse cx="${cx}" cy="${cy}" rx="${obj.w / 2}" ry="${obj.h / 2}" fill="${fill}" stroke="${stroke}" stroke-width="2"/>`,
      );
      if (obj.text) {
        parts.push(
          `<text x="${cx}" y="${cy + fontSize * 0.35}" text-anchor="middle" fill="${textColor}" font-size="${fontSize}" font-weight="600">${escapeXml(obj.text)}</text>`,
        );
      }
      continue;
    }

    if (obj.type === 'sticky' || obj.type === 'rect') {
      const rx = obj.type === 'sticky' ? 8 : 10;
      parts.push(
        `<rect x="${obj.x}" y="${obj.y}" width="${obj.w}" height="${obj.h}" rx="${rx}" fill="${fill}" stroke="${stroke}" stroke-width="${obj.type === 'sticky' ? 1.5 : 2}"/>`,
      );
      if (obj.text) {
        const maxChars = Math.max(10, Math.floor((obj.w - 24) / (fontSize * 0.56)));
        const lines = wrapSvgLines(obj.text, maxChars);
        const startY =
          obj.type === 'sticky'
            ? obj.y + 30
            : obj.y + obj.h / 2 - ((lines.length - 1) * fontSize * 1.3) / 2 + fontSize * 0.35;
        const anchor = obj.type === 'sticky' ? 'start' : 'middle';
        const tx = obj.type === 'sticky' ? obj.x + 12 : obj.x + obj.w / 2;
        parts.push(
          `<text x="${tx}" y="${startY}" text-anchor="${anchor}" fill="${textColor}" font-size="${fontSize}" font-weight="${obj.type === 'sticky' ? 500 : 600}">`,
        );
        lines.forEach((line, idx) => {
          parts.push(
            `<tspan x="${tx}" dy="${idx === 0 ? 0 : fontSize * 1.35}">${escapeXml(line)}</tspan>`,
          );
        });
        parts.push(`</text>`);
      }
      continue;
    }

    if (obj.type === 'text' && obj.text) {
      const maxChars = Math.max(12, Math.floor((obj.w - 8) / (fontSize * 0.56)));
      const lines = wrapSvgLines(obj.text, maxChars);
      parts.push(
        `<text x="${obj.x + 4}" y="${obj.y + fontSize + 4}" fill="${textColor}" font-size="${fontSize}" font-weight="600">`,
      );
      lines.forEach((line, idx) => {
        parts.push(
          `<tspan x="${obj.x + 4}" dy="${idx === 0 ? 0 : fontSize * 1.35}">${escapeXml(line)}</tspan>`,
        );
      });
      parts.push(`</text>`);
    }
  }

  parts.push(`</svg>`);
  const blob = new Blob([parts.join('\n')], { type: 'image/svg+xml;charset=utf-8' });
  triggerDownload(blob, `${sanitizeFilename(title)}.svg`);
}

export function exportBoardAsPdf(objects: BoardObject[], title: string): void {
  const { canvas, width, height } = renderToOffscreenCanvas(objects, 2);
  const orientation = width >= height ? 'landscape' : 'portrait';
  const pdf = new jsPDF({
    orientation,
    unit: 'pt',
    format: 'a4',
  });

  const pageW = pdf.internal.pageSize.getWidth();
  const pageH = pdf.internal.pageSize.getHeight();
  const margin = 24;
  const availW = pageW - margin * 2;
  const availH = pageH - margin * 2;

  const scale = Math.min(availW / width, availH / height);
  const drawW = width * scale;
  const drawH = height * scale;
  const offsetX = (pageW - drawW) / 2;
  const offsetY = (pageH - drawH) / 2;

  const imgData = canvas.toDataURL('image/png');
  pdf.addImage(imgData, 'PNG', offsetX, offsetY, drawW, drawH);
  pdf.save(`${sanitizeFilename(title)}.pdf`);
}
