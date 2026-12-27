import dagre from '@dagrejs/dagre';
import {
  generateSequentialZIndices,
  normalizeNewObject,
  type AiInversePatch,
  type BatchMutationOp,
  type BoardObject,
} from '@mirro/shared';
import { nanoid } from 'nanoid';
import type { ClusterOutput, DiagramOutput, SummaryOutput } from './llm.js';

const CLUSTER_THEMES = [
  { frameBg: '#EFF6FF', frameStroke: '#3B82F6', stickyBg: '#DBEAFE', stickyStroke: '#2563EB' },
  { frameBg: '#F0FDF4', frameStroke: '#16A34A', stickyBg: '#DCFCE7', stickyStroke: '#15803D' },
  { frameBg: '#FEFCE8', frameStroke: '#CA8A04', stickyBg: '#FEF08A', stickyStroke: '#A16207' },
  { frameBg: '#FDF2F8', frameStroke: '#DB2777', stickyBg: '#FCE7F3', stickyStroke: '#BE185D' },
  { frameBg: '#F5F3FF', frameStroke: '#7C3AED', stickyBg: '#EDE9FE', stickyStroke: '#6D28D9' },
  { frameBg: '#FFF7ED', frameStroke: '#EA580C', stickyBg: '#FFEDD5', stickyStroke: '#C2410C' },
];

function computeBoardRightEdge(objects: BoardObject[]): { x: number; y: number } {
  if (objects.length === 0) return { x: 80, y: 80 };
  let maxX = -Infinity;
  let minY = Infinity;
  for (const obj of objects) {
    if (obj.type === 'connector') continue;
    const right = obj.x + obj.w;
    if (right > maxX) maxX = right;
    if (obj.y < minY) minY = obj.y;
  }
  if (!Number.isFinite(maxX)) return { x: 80, y: 80 };
  return { x: Math.round(maxX + 120), y: Math.round(minY) };
}

/**
 * Deterministic collision-free layout for sticky note clustering:
 * Creates one labelled theme frame per cluster and arranges the member stickies in a clean
 * 2-column grid inside each frame, preserving an exact inverse patch for persistent revert.
 */
export function buildClusterMutationPlan(
  selectedStickies: BoardObject[],
  result: ClusterOutput,
  userId: string,
): { ops: BatchMutationOp[]; inversePatch: AiInversePatch } {
  const byId = new Map(selectedStickies.map((s) => [s.id, s]));

  // Anchor cluster frames cleanly near the top-left of the selected stickies
  let baseX = Infinity;
  let baseY = Infinity;
  for (const s of selectedStickies) {
    if (s.x < baseX) baseX = s.x;
    if (s.y < baseY) baseY = s.y;
  }
  if (!Number.isFinite(baseX)) baseX = 100;
  if (!Number.isFinite(baseY)) baseY = 100;

  const ops: BatchMutationOp[] = [];
  const createdIds: string[] = [];
  const previousObjects: BoardObject[] = [];

  const pad = 28;
  const gap = 20;
  const stickyW = 200;
  const stickyH = 170;
  const cols = 2;

  let cursorX = Math.round(baseX);
  const frameZIndices = generateSequentialZIndices(result.clusters.length, { isFrame: true });

  result.clusters.forEach((cluster, cIdx) => {
    const theme = CLUSTER_THEMES[cIdx % CLUSTER_THEMES.length]!;
    const members = cluster.noteIds
      .map((id) => byId.get(id))
      .filter((s): s is BoardObject => Boolean(s));

    if (members.length === 0) return;

    const usedCols = Math.min(cols, members.length);
    const rows = Math.ceil(members.length / cols);
    const frameW = pad * 2 + usedCols * stickyW + (usedCols - 1) * gap;
    const frameH = pad * 2 + rows * stickyH + (rows - 1) * gap;

    const frameId = `ai-cluster-${nanoid(8)}`;
    createdIds.push(frameId);

    ops.push({
      op: 'create',
      object: normalizeNewObject(
        {
          type: 'frame',
          x: cursorX,
          y: Math.round(baseY),
          w: frameW,
          h: frameH,
          text: cluster.label,
          color: theme.frameBg,
          strokeColor: theme.frameStroke,
        },
        frameId,
        frameZIndices[cIdx]!,
        userId,
      ),
    });

    members.forEach((sticky, mIdx) => {
      previousObjects.push({ ...sticky });
      const col = mIdx % cols;
      const row = Math.floor(mIdx / cols);
      ops.push({
        op: 'patch',
        id: sticky.id,
        patch: {
          x: cursorX + pad + col * (stickyW + gap),
          y: Math.round(baseY) + pad + row * (stickyH + gap),
          w: stickyW,
          h: stickyH,
          color: theme.stickyBg,
          strokeColor: theme.stickyStroke,
          parentId: frameId,
        },
      });
    });

    cursorX += frameW + 56;
  });

  return {
    ops,
    inversePatch: { createdIds, previousObjects },
  };
}

/**
 * Deterministic Dagre graph layout for text-to-diagram:
 * Computes non-overlapping coordinates for every service/database node, wraps optional groups
 * in labelled frames, and binds connectors via `fromId` / `toId` so everything remains editable.
 */
export function buildDiagramMutationPlan(
  existingObjects: BoardObject[],
  diagram: DiagramOutput,
  anchor: { x?: number; y?: number },
  userId: string,
): { ops: BatchMutationOp[]; inversePatch: AiInversePatch } {
  const g = new dagre.graphlib.Graph();
  g.setGraph({
    rankdir: 'LR',
    nodesep: 64,
    ranksep: 130,
    marginx: 40,
    marginy: 40,
  });
  g.setDefaultEdgeLabel(() => ({}));

  const nodeDims = new Map<string, { w: number; h: number }>();
  for (const node of diagram.nodes) {
    const w = node.type === 'ellipse' ? 185 : 210;
    const h = node.type === 'ellipse' ? 96 : 86;
    nodeDims.set(node.key, { w, h });
    g.setNode(node.key, { width: w, height: h });
  }

  for (const edge of diagram.edges) {
    g.setEdge(edge.from, edge.to);
  }

  dagre.layout(g);

  // Determine board placement without overlapping existing content
  const defaultOrigin = computeBoardRightEdge(existingObjects);
  const offsetX = Math.round(anchor.x ?? defaultOrigin.x);
  const offsetY = Math.round(anchor.y ?? defaultOrigin.y);

  const ops: BatchMutationOp[] = [];
  const createdIds: string[] = [];
  const nodeIdByKey = new Map<string, string>();
  const nodeRectByKey = new Map<string, { x: number; y: number; w: number; h: number }>();

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  for (const node of diagram.nodes) {
    const pos = g.node(node.key);
    const dims = nodeDims.get(node.key)!;
    const x = Math.round(offsetX + (pos?.x ?? 0) - dims.w / 2);
    const y = Math.round(offsetY + (pos?.y ?? 0) - dims.h / 2);
    nodeRectByKey.set(node.key, { x, y, w: dims.w, h: dims.h });
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x + dims.w > maxX) maxX = x + dims.w;
    if (y + dims.h > maxY) maxY = y + dims.h;
  }

  // Outer diagram container frame
  const outerFrameId = `ai-diag-frame-${nanoid(8)}`;
  createdIds.push(outerFrameId);
  const outerPad = 48;
  const [frameZ] = generateSequentialZIndices(1, { isFrame: true });
  const nodeAndEdgeZs = generateSequentialZIndices(diagram.nodes.length + diagram.edges.length);

  ops.push({
    op: 'create',
    object: normalizeNewObject(
      {
        type: 'frame',
        x: Math.round(minX - outerPad),
        y: Math.round(minY - outerPad),
        w: Math.round(maxX - minX + outerPad * 2),
        h: Math.round(maxY - minY + outerPad * 2),
        text: diagram.title,
        color: '#F8FAFC',
        strokeColor: '#4F46E5',
      },
      outerFrameId,
      frameZ!,
      userId,
    ),
  });

  // Create nodes
  const NODE_STYLES = {
    rect: { color: '#DBEAFE', strokeColor: '#2563EB' },
    ellipse: { color: '#FEF3C7', strokeColor: '#D97706' },
    sticky: { color: '#FEF08A', strokeColor: '#CA8A04' },
  } as const;

  diagram.nodes.forEach((node, idx) => {
    const id = `ai-node-${nanoid(8)}`;
    nodeIdByKey.set(node.key, id);
    createdIds.push(id);
    const rect = nodeRectByKey.get(node.key)!;
    const style = NODE_STYLES[node.type];
    ops.push({
      op: 'create',
      object: normalizeNewObject(
        {
          type: node.type,
          x: rect.x,
          y: rect.y,
          w: rect.w,
          h: rect.h,
          text: node.label,
          color: style.color,
          strokeColor: style.strokeColor,
          parentId: outerFrameId,
        },
        id,
        nodeAndEdgeZs[idx]!,
        userId,
      ),
    });
  });

  // Create bound connectors
  diagram.edges.forEach((edge, idx) => {
    const fromId = nodeIdByKey.get(edge.from);
    const toId = nodeIdByKey.get(edge.to);
    if (!fromId || !toId) return;
    const id = `ai-edge-${nanoid(8)}`;
    createdIds.push(id);
    ops.push({
      op: 'create',
      object: normalizeNewObject(
        {
          type: 'connector',
          x: 0,
          y: 0,
          w: 20,
          h: 2,
          text: edge.label ?? '',
          fromId,
          toId,
          strokeColor: '#334155',
        },
        id,
        nodeAndEdgeZs[diagram.nodes.length + idx]!,
        userId,
      ),
    });
  });

  return {
    ops,
    inversePatch: { createdIds, previousObjects: [] },
  };
}

/**
 * Creates a clean "Board Summary" frame with structured Overview, Themes/Decisions, and Action
 * Items cards placed safely beside existing board content.
 */
export function buildSummaryMutationPlan(
  existingObjects: BoardObject[],
  summary: SummaryOutput,
  placeOnCanvas: boolean,
  userId: string,
): { ops: BatchMutationOp[]; inversePatch: AiInversePatch } {
  if (!placeOnCanvas) {
    return { ops: [], inversePatch: { createdIds: [], previousObjects: [] } };
  }

  const origin = computeBoardRightEdge(existingObjects);
  const ops: BatchMutationOp[] = [];
  const createdIds: string[] = [];

  const frameId = `ai-summary-frame-${nanoid(8)}`;
  createdIds.push(frameId);

  const cardW = 300;
  const cardH = 260;
  const pad = 28;
  const gap = 22;
  const frameW = pad * 2 + cardW * 3 + gap * 2;
  const frameH = pad * 2 + cardH;

  const [summaryFrameZ] = generateSequentialZIndices(1, { isFrame: true });
  const summaryCardZs = generateSequentialZIndices(3);

  ops.push({
    op: 'create',
    object: normalizeNewObject(
      {
        type: 'frame',
        x: origin.x,
        y: origin.y,
        w: frameW,
        h: frameH,
        text: summary.title,
        color: '#F5F3FF',
        strokeColor: '#7C3AED',
      },
      frameId,
      summaryFrameZ!,
      userId,
    ),
  });

  const themesText = [
    'OVERVIEW',
    summary.overview,
    '',
    'KEY THEMES',
    ...summary.keyThemes.map((t) => `• ${t}`),
  ].join('\n');

  const decisionsText = [
    'KEY DECISIONS',
    ...(summary.decisions.length > 0
      ? summary.decisions.map((d) => `• ${d}`)
      : ['• Align on prioritized themes']),
  ].join('\n');

  const actionsText = [
    'ACTION ITEMS',
    ...summary.actionItems.map((a) => {
      const meta = [a.priority?.toUpperCase(), a.owner].filter(Boolean).join(' · ');
      return `☐ ${a.task}${meta ? ` (${meta})` : ''}`;
    }),
  ].join('\n');

  const cards = [
    { text: themesText, color: '#EDE9FE', stroke: '#7C3AED' },
    { text: decisionsText, color: '#DBEAFE', stroke: '#2563EB' },
    { text: actionsText, color: '#DCFCE7', stroke: '#16A34A' },
  ];

  cards.forEach((card, idx) => {
    const id = `ai-summary-card-${nanoid(8)}`;
    createdIds.push(id);
    ops.push({
      op: 'create',
      object: normalizeNewObject(
        {
          type: 'sticky',
          x: origin.x + pad + idx * (cardW + gap),
          y: origin.y + pad,
          w: cardW,
          h: cardH,
          text: card.text,
          color: card.color,
          strokeColor: card.stroke,
          fontSize: 13,
          parentId: frameId,
        },
        id,
        summaryCardZs[idx]!,
        userId,
      ),
    });
  });

  return {
    ops,
    inversePatch: { createdIds, previousObjects: [] },
  };
}
