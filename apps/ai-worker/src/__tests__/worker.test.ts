import { normalizeNewObject } from '@mirro/shared';
import { describe, expect, it } from 'vitest';
import type { WorkerConfig } from '../config.js';
import {
  buildClusterMutationPlan,
  buildDiagramMutationPlan,
  buildSummaryMutationPlan,
} from '../layout.js';
import {
  generateBoardSummary,
  generateDiagramFromText,
  generateStickyClusters,
} from '../llm.js';

const MOCK_CONFIG: WorkerConfig = {
  databaseUrl: 'postgresql://mirro:mirro@localhost:5432/mirro',
  redisUrl: 'redis://localhost:6379',
  syncInternalUrl: 'http://localhost:4001',
  internalApiSecret: 'test-secret',
  aiProvider: 'mock',
  aiApiKey: '',
  aiBaseUrl: '',
  aiModel: 'mock',
};

describe('Mirro AI Worker — Clustering, Text-to-Diagram (Dagre), Summary', () => {
  it('clusters sticky notes into labelled theme frames and builds an exact inverse patch', async () => {
    const stickies = [
      normalizeNewObject({ type: 'sticky', x: 10, y: 10, text: 'Reduce API latency with Redis cache' }, 's1', 'a0'),
      normalizeNewObject({ type: 'sticky', x: 240, y: 10, text: 'Fix slow query timeouts on load' }, 's2', 'a1'),
      normalizeNewObject({ type: 'sticky', x: 10, y: 220, text: 'Improve mobile onboarding UI button flow' }, 's3', 'a2'),
      normalizeNewObject({ type: 'sticky', x: 240, y: 220, text: 'Add dark mode design tokens' }, 's4', 'a3'),
    ];

    const clustered = await generateStickyClusters(MOCK_CONFIG, stickies);
    expect(clustered.clusters.length).toBeGreaterThanOrEqual(2);

    const allAssigned = clustered.clusters.flatMap((c) => c.noteIds).sort();
    expect(allAssigned).toEqual(['s1', 's2', 's3', 's4']);

    const plan = buildClusterMutationPlan(stickies, clustered, 'user-1');
    const createdFrames = plan.ops.filter((op) => op.op === 'create' && op.object.type === 'frame');
    const patchedStickies = plan.ops.filter((op) => op.op === 'patch');

    expect(createdFrames).toHaveLength(clustered.clusters.length);
    expect(patchedStickies).toHaveLength(4);
    expect(plan.inversePatch.createdIds).toHaveLength(clustered.clusters.length);
    expect(plan.inversePatch.previousObjects).toHaveLength(4);
  });

  it('generates a Dagre-laid-out editable URL shortener diagram with non-overlapping shapes and bound connectors', async () => {
    const diagram = await generateDiagramFromText(
      MOCK_CONFIG,
      'Draw the architecture of a URL shortener',
    );
    expect(diagram.nodes.length).toBeGreaterThanOrEqual(6);
    expect(diagram.edges.length).toBeGreaterThanOrEqual(6);

    const plan = buildDiagramMutationPlan([], diagram, { x: 100, y: 100 }, 'user-1');
    const shapes = plan.ops
      .filter((op) => op.op === 'create' && (op.object.type === 'rect' || op.object.type === 'ellipse'))
      .map((op) => (op.op === 'create' ? op.object : null)!);
    const connectors = plan.ops
      .filter((op) => op.op === 'create' && op.object.type === 'connector')
      .map((op) => (op.op === 'create' ? op.object : null)!);

    expect(shapes.length).toBe(diagram.nodes.length);
    expect(connectors.length).toBe(diagram.edges.length);

    // Every connector MUST be bound to valid created shape IDs
    const shapeIds = new Set(shapes.map((s) => s.id));
    for (const c of connectors) {
      expect(shapeIds.has(c.fromId!)).toBe(true);
      expect(shapeIds.has(c.toId!)).toBe(true);
    }

    // Verify Dagre produced zero overlapping shape pairs
    for (let i = 0; i < shapes.length; i++) {
      for (let j = i + 1; j < shapes.length; j++) {
        const a = shapes[i]!;
        const b = shapes[j]!;
        const overlaps =
          a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
        expect(overlaps).toBe(false);
      }
    }
  });

  it('summarizes board content with action items and places editable summary cards on the canvas', async () => {
    const boardObjects = [
      normalizeNewObject({ type: 'frame', x: 0, y: 0, w: 400, h: 300, text: 'Q3 Scaling Goals' }, 'f1', 'Z0'),
      normalizeNewObject({ type: 'sticky', x: 20, y: 20, text: 'Action: Add Redis pub/sub before launch' }, 's1', 'a0'),
      normalizeNewObject({ type: 'sticky', x: 200, y: 20, text: 'Fix slow board load above 2k objects' }, 's2', 'a1'),
    ];

    const summary = await generateBoardSummary(MOCK_CONFIG, boardObjects);
    expect(summary.keyThemes.length).toBeGreaterThanOrEqual(1);
    expect(summary.actionItems.length).toBeGreaterThanOrEqual(1);

    const plan = buildSummaryMutationPlan(boardObjects, summary, true, 'user-1');
    expect(plan.ops.length).toBe(4); // 1 summary frame + 3 cards
    expect(plan.inversePatch.createdIds).toHaveLength(4);
  });
});
