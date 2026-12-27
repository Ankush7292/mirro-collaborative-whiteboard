import {
  generateSequentialZIndices,
  normalizeNewObject,
  type BatchMutationOp,
} from '@mirro/shared';
import { nanoid } from 'nanoid';

export interface BoardTemplate {
  id: 'retro' | 'user-journey' | 'system-design';
  name: string;
  description: string;
}

export const BOARD_TEMPLATES: BoardTemplate[] = [
  {
    id: 'retro',
    name: 'Sprint Retrospective',
    description: '3 themed columns: What Went Well, What Needs Work, and Action Items.',
  },
  {
    id: 'user-journey',
    name: 'User Journey Map',
    description: '4 connected lifecycle stages with goals, friction points, and opportunities.',
  },
  {
    id: 'system-design',
    name: 'System Architecture Starter',
    description: 'Editable client, API gateway, service, PostgreSQL, and Redis diagram.',
  },
];

export function buildTemplateOps(
  templateId: BoardTemplate['id'],
  originX: number,
  originY: number,
  userId?: string,
): BatchMutationOp[] {
  const ops: BatchMutationOp[] = [];
  const push = (
    id: string,
    input: Parameters<typeof normalizeNewObject>[0],
    zIndex: string,
  ) => {
    ops.push({
      op: 'create',
      object: normalizeNewObject(input, id, zIndex, userId),
    });
  };

  if (templateId === 'retro') {
    const startX = Math.round(originX - 540);
    const startY = Math.round(originY - 260);
    const cols = [
      {
        title: 'What Went Well',
        frameColor: '#F0FDF4',
        stroke: '#16A34A',
        stickyColor: '#BBF7D0',
        stickyStroke: '#22C55E',
        notes: ['Zero-downtime deploy worked smoothly', 'Great pairing on CRDT sync'],
      },
      {
        title: 'What Needs Work',
        frameColor: '#FEF2F2',
        stroke: '#DC2626',
        stickyColor: '#FECACA',
        stickyStroke: '#EF4444',
        notes: ['Flaky CI timeouts on PR builds', 'Unclear handoff on design specs'],
      },
      {
        title: 'Action Items',
        frameColor: '#EFF6FF',
        stroke: '#2563EB',
        stickyColor: '#BFDBFE',
        stickyStroke: '#3B82F6',
        notes: ['Add retry budget to E2E suite', 'Schedule 15m design kickoff'],
      },
    ];

    const frameZs = generateSequentialZIndices(cols.length, { isFrame: true });
    const noteZs = generateSequentialZIndices(cols.reduce((n, c) => n + c.notes.length, 0));
    let noteCursor = 0;

    cols.forEach((col, cIdx) => {
      const fId = `tpl-frame-${nanoid(8)}`;
      const fx = startX + cIdx * 370;
      push(
        fId,
        {
          type: 'frame',
          x: fx,
          y: startY,
          w: 340,
          h: 480,
          text: col.title,
          color: col.frameColor,
          strokeColor: col.stroke,
        },
        frameZs[cIdx]!,
      );
      col.notes.forEach((note, nIdx) => {
        push(
          `tpl-sticky-${nanoid(8)}`,
          {
            type: 'sticky',
            x: fx + 30,
            y: startY + 28 + nIdx * 200,
            w: 280,
            h: 170,
            text: note,
            color: col.stickyColor,
            strokeColor: col.stickyStroke,
            parentId: fId,
          },
          noteZs[noteCursor++]!,
        );
      });
    });
    return ops;
  }

  if (templateId === 'user-journey') {
    const startX = Math.round(originX - 680);
    const startY = Math.round(originY - 240);
    const stages = [
      {
        title: '1. Awareness',
        goal: 'Discovers product via team invite link',
        pain: 'Unsure if signup is required to preview',
      },
      {
        title: '2. Onboarding',
        goal: 'Creates first board in < 30 seconds',
        pain: 'Blank canvas intimidation without templates',
      },
      {
        title: '3. Collaboration',
        goal: 'Brainstorms live with 5+ teammates',
        pain: 'Too many unorganized sticky notes',
      },
      {
        title: '4. Synthesis',
        goal: 'Clusters themes & exports summary',
        pain: 'Manual post-meeting write-ups take hours',
      },
    ];

    const frameZs = generateSequentialZIndices(stages.length, { isFrame: true });
    const fgZs = generateSequentialZIndices(stages.length * 2 + (stages.length - 1));
    let fgCursor = 0;

    const stageIds: string[] = [];
    stages.forEach((stage, idx) => {
      const fId = `tpl-stage-${nanoid(8)}`;
      stageIds.push(fId);
      const fx = startX + idx * 350;
      push(
        fId,
        {
          type: 'frame',
          x: fx,
          y: startY,
          w: 300,
          h: 440,
          text: stage.title,
          color: '#F8FAFC',
          strokeColor: '#4F46E5',
        },
        frameZs[idx]!,
      );
      push(
        `tpl-goal-${nanoid(8)}`,
        {
          type: 'sticky',
          x: fx + 24,
          y: startY + 28,
          w: 252,
          h: 168,
          text: `Goal:\n${stage.goal}`,
          color: '#FEF08A',
          strokeColor: '#EAB308',
          parentId: fId,
        },
        fgZs[fgCursor++]!,
      );
      push(
        `tpl-pain-${nanoid(8)}`,
        {
          type: 'sticky',
          x: fx + 24,
          y: startY + 224,
          w: 252,
          h: 168,
          text: `Pain Point:\n${stage.pain}`,
          color: '#FBCFE8',
          strokeColor: '#EC4899',
          parentId: fId,
        },
        fgZs[fgCursor++]!,
      );
    });

    for (let i = 0; i < stageIds.length - 1; i++) {
      push(
        `tpl-conn-${nanoid(8)}`,
        {
          type: 'connector',
          x: 0,
          y: 0,
          w: 50,
          h: 2,
          text: '',
          fromId: stageIds[i]!,
          toId: stageIds[i + 1]!,
          fromAnchor: 'right',
          toAnchor: 'left',
          strokeColor: '#4F46E5',
        },
        fgZs[fgCursor++]!,
      );
    }
    return ops;
  }

  // System architecture starter
  const cx = Math.round(originX - 420);
  const cy = Math.round(originY - 180);
  const clientId = `tpl-node-${nanoid(8)}`;
  const gwId = `tpl-node-${nanoid(8)}`;
  const svcId = `tpl-node-${nanoid(8)}`;
  const dbId = `tpl-node-${nanoid(8)}`;
  const cacheId = `tpl-node-${nanoid(8)}`;
  const zs = generateSequentialZIndices(9);

  push(clientId, { type: 'rect', x: cx, y: cy + 100, w: 180, h: 90, text: 'Web Client', color: '#E0E7FF', strokeColor: '#4F46E5' }, zs[0]!);
  push(gwId, { type: 'rect', x: cx + 250, y: cy + 100, w: 190, h: 90, text: 'API Gateway / Caddy', color: '#DBEAFE', strokeColor: '#2563EB' }, zs[1]!);
  push(svcId, { type: 'rect', x: cx + 520, y: cy + 100, w: 190, h: 90, text: 'Core App Service', color: '#DCFCE7', strokeColor: '#16A34A' }, zs[2]!);
  push(dbId, { type: 'ellipse', x: cx + 790, y: cy, w: 170, h: 100, text: 'PostgreSQL', color: '#FEF3C7', strokeColor: '#D97706' }, zs[3]!);
  push(cacheId, { type: 'ellipse', x: cx + 790, y: cy + 190, w: 170, h: 100, text: 'Redis Cache', color: '#FEE2E2', strokeColor: '#DC2626' }, zs[4]!);

  push(`tpl-e-${nanoid(8)}`, { type: 'connector', x: 0, y: 0, w: 10, h: 2, text: 'HTTPS / WSS', fromId: clientId, toId: gwId }, zs[5]!);
  push(`tpl-e-${nanoid(8)}`, { type: 'connector', x: 0, y: 0, w: 10, h: 2, text: 'Proxy', fromId: gwId, toId: svcId }, zs[6]!);
  push(`tpl-e-${nanoid(8)}`, { type: 'connector', x: 0, y: 0, w: 10, h: 2, text: 'SQL', fromId: svcId, toId: dbId }, zs[7]!);
  push(`tpl-e-${nanoid(8)}`, { type: 'connector', x: 0, y: 0, w: 10, h: 2, text: 'Pub/Sub', fromId: svcId, toId: cacheId }, zs[8]!);

  return ops;
}
