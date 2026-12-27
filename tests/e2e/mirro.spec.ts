import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';

const API_BASE = 'http://127.0.0.1:4200';
const WEB_BASE = 'http://127.0.0.1:5273';

interface EvalSession {
  board_id: string;
  owner_token: string;
  editor_token: string;
  commenter_token: string;
  viewer_token: string;
}

async function createEvalSession(): Promise<EvalSession> {
  const res = await fetch(`${API_BASE}/api/eval/session`, { method: 'POST' });
  expect(res.status).toBe(200);
  return (await res.json()) as EvalSession;
}

async function cleanupBoard(boardId: string, ownerToken: string): Promise<void> {
  await fetch(`${API_BASE}/api/boards/${boardId}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${ownerToken}` },
  }).catch(() => undefined);
}

async function openBoardContext(
  browser: Browser,
  boardId: string,
  token: string,
): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  await page.goto(`${WEB_BASE}/boards/${boardId}?token=${encodeURIComponent(token)}`);
  await expect(page.getByTestId('mirro-canvas')).toBeVisible();
  await expect(page.getByTestId('connection-status')).toContainText('Online');
  return { context, page };
}

test.describe('Mirro Full-Stack Multi-Browser E2E Suite', () => {
  test('6 concurrent browsers editing simultaneously + live REST hook produce zero lost edits', async ({
    browser,
  }) => {
    const session = await createEvalSession();
    const contexts: BrowserContext[] = [];

    try {
      // Register 4 additional distinct editor accounts and invite them to the board
      const extraTokens: string[] = [];
      for (let i = 1; i <= 4; i++) {
        const email = `e2e-ed-${i}-${Date.now()}@mirro.test`;
        const regRes = await fetch(`${API_BASE}/api/auth/register`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email, name: `Editor ${i}`, password: 'password123' }),
        });
        expect(regRes.status).toBe(201);
        const reg = (await regRes.json()) as { token: string };
        extraTokens.push(reg.token);

        const inviteRes = await fetch(`${API_BASE}/api/boards/${session.board_id}/members`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${session.owner_token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ email, role: 'editor' }),
        });
        expect(inviteRes.status).toBe(200);
      }

      const sixTokens = [session.owner_token, session.editor_token, ...extraTokens];

      // Open 6 completely isolated browser contexts simultaneously
      const sessions = await Promise.all(
        sixTokens.map((tok) => openBoardContext(browser, session.board_id, tok)),
      );
      sessions.forEach((s) => contexts.push(s.context));

      // All 6 browsers create & type a sticky note concurrently + 4 concurrent REST API POSTs
      const browserEdits = sessions.map(async ({ page }, idx) => {
        await page.getByTestId('tool-sticky').click();
        const canvas = page.getByTestId('mirro-canvas');
        const box = (await canvas.boundingBox())!;
        const targetX = box.x + 180 + (idx % 3) * 260;
        const targetY = box.y + 180 + Math.floor(idx / 3) * 240;
        await page.mouse.click(targetX, targetY);

        const editor = page.getByTestId('inline-text-editor');
        await expect(editor).toBeVisible();
        await editor.fill(`Browser ${idx + 1} Note`);
        await editor.press('Escape');
      });

      const restEdits = Array.from({ length: 4 }, (_, i) =>
        fetch(`${API_BASE}/api/boards/${session.board_id}/objects`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${session.editor_token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            type: 'rect',
            x: 100 + i * 240,
            y: 620,
            w: 180,
            h: 90,
            text: `REST Box ${i + 1}`,
          }),
        }),
      );

      await Promise.all([...browserEdits, ...restEdits]);

      // Every single one of the 6 browsers MUST converge to exactly 10 objects (6 browser + 4 REST)
      for (const { page } of sessions) {
        await expect(page.getByTestId('object-count')).toHaveText('10 objects');
      }

      // REST GET /objects MUST match all 10 objects with every browser's text intact
      const getRes = await fetch(`${API_BASE}/api/boards/${session.board_id}/objects`, {
        headers: { Authorization: `Bearer ${session.viewer_token}` },
      });
      const { objects } = (await getRes.json()) as { objects: Array<{ text: string }> };
      expect(objects).toHaveLength(10);
      const texts = new Set(objects.map((o) => o.text));
      for (let i = 1; i <= 6; i++) {
        expect(texts.has(`Browser ${i} Note`)).toBe(true);
      }
      for (let i = 1; i <= 4; i++) {
        expect(texts.has(`REST Box ${i}`)).toBe(true);
      }
    } finally {
      await Promise.all(contexts.map((c) => c.close()));
      await cleanupBoard(session.board_id, session.owner_token);
    }
  });

  test('enforces read-only viewer UI while syncing live edits from owner', async ({ browser }) => {
    const session = await createEvalSession();
    const contexts: BrowserContext[] = [];

    try {
      const owner = await openBoardContext(browser, session.board_id, session.owner_token);
      const viewer = await openBoardContext(browser, session.board_id, session.viewer_token);
      contexts.push(owner.context, viewer.context);

      await expect(viewer.page.getByTestId('board-role-badge')).toHaveText('viewer');
      await expect(viewer.page.getByTestId('tool-sticky')).toBeDisabled();
      await expect(viewer.page.getByTestId('tool-rect')).toBeDisabled();

      // Owner creates a sticky via REST -> Viewer sees it live immediately
      const res = await fetch(`${API_BASE}/api/boards/${session.board_id}/objects`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${session.owner_token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ type: 'sticky', x: 50, y: 50, text: 'Visible to Viewer' }),
      });
      expect(res.status).toBe(201);

      await expect(viewer.page.getByTestId('object-count')).toHaveText('1 objects');
    } finally {
      await Promise.all(contexts.map((c) => c.close()));
      await cleanupBoard(session.board_id, session.owner_token);
    }
  });

  test('merges offline edits on reconnect and restores saved version history live', async ({
    browser,
  }) => {
    const session = await createEvalSession();
    const contexts: BrowserContext[] = [];

    try {
      const owner = await openBoardContext(browser, session.board_id, session.owner_token);
      const editor = await openBoardContext(browser, session.board_id, session.editor_token);
      contexts.push(owner.context, editor.context);

      // Owner switches offline
      await owner.page.getByTestId('connection-status').click();
      await expect(owner.page.getByTestId('connection-status')).toContainText('Offline');

      // Owner creates sticky offline (stored in IndexedDB)
      await owner.page.getByTestId('tool-sticky').click();
      const ownerBox = (await owner.page.getByTestId('mirro-canvas').boundingBox())!;
      await owner.page.mouse.click(ownerBox.x + 300, ownerBox.y + 260);
      await owner.page.getByTestId('inline-text-editor').fill('Created Offline by Owner');
      await owner.page.getByTestId('inline-text-editor').press('Escape');
      await expect(owner.page.getByTestId('object-count')).toHaveText('1 objects');

      // Meanwhile Editor creates a sticky online
      await editor.page.getByTestId('tool-sticky').click();
      const editorBox = (await editor.page.getByTestId('mirro-canvas').boundingBox())!;
      await editor.page.mouse.click(editorBox.x + 620, editorBox.y + 260);
      await editor.page.getByTestId('inline-text-editor').fill('Created Online by Editor');
      await editor.page.getByTestId('inline-text-editor').press('Escape');
      await expect(editor.page.getByTestId('object-count')).toHaveText('1 objects');

      // Owner reconnects -> both browsers merge to 2 objects cleanly!
      await owner.page.getByTestId('connection-status').click();
      await expect(owner.page.getByTestId('connection-status')).toContainText('Online');
      await expect(owner.page.getByTestId('object-count')).toHaveText('2 objects');
      await expect(editor.page.getByTestId('object-count')).toHaveText('2 objects');

      // Save version checkpoint via API, add a 3rd object, then restore -> both snap back to 2!
      const verRes = await fetch(`${API_BASE}/api/boards/${session.board_id}/versions`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${session.owner_token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ label: 'E2E Checkpoint' }),
      });
      const { version } = (await verRes.json()) as { version: { id: string } };

      await fetch(`${API_BASE}/api/boards/${session.board_id}/objects`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${session.editor_token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ type: 'ellipse', x: 100, y: 100, text: 'Temporary' }),
      });
      await expect(owner.page.getByTestId('object-count')).toHaveText('3 objects');

      await fetch(`${API_BASE}/api/boards/${session.board_id}/versions/${version.id}/restore`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${session.owner_token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({}),
      });

      await expect(owner.page.getByTestId('object-count')).toHaveText('2 objects');
      await expect(editor.page.getByTestId('object-count')).toHaveText('2 objects');
    } finally {
      await Promise.all(contexts.map((c) => c.close()));
      await cleanupBoard(session.board_id, session.owner_token);
    }
  });

  test('runs async AI Facilitator (diagram, cluster, summary) synced live and globally undoable by another browser', async ({
    browser,
  }) => {
    const session = await createEvalSession();
    const contexts: BrowserContext[] = [];

    try {
      // Seed 4 sticky notes
      const notes = [
        'Improve API latency with Redis cache',
        'Fix slow query timeouts',
        'Polish mobile onboarding UI flow',
        'Update button design tokens',
      ];
      for (let i = 0; i < notes.length; i++) {
        await fetch(`${API_BASE}/api/boards/${session.board_id}/objects`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${session.owner_token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            type: 'sticky',
            x: 100 + (i % 2) * 240,
            y: 100 + Math.floor(i / 2) * 220,
            text: notes[i],
          }),
        });
      }

      const owner = await openBoardContext(browser, session.board_id, session.owner_token);
      const editor = await openBoardContext(browser, session.board_id, session.editor_token);
      contexts.push(owner.context, editor.context);

      await expect(owner.page.getByTestId('object-count')).toHaveText('4 objects');
      await expect(editor.page.getByTestId('object-count')).toHaveText('4 objects');

      // Owner opens AI drawer and generates URL shortener diagram
      await owner.page.getByTestId('btn-ai-drawer').click();
      await owner.page
        .getByTestId('ai-diagram-prompt')
        .fill('Draw the architecture of a URL shortener');
      await owner.page.getByTestId('ai-btn-diagram').click();

      // Wait for async job completion and live sync to BOTH browsers
      await expect(owner.page.getByTestId('ai-job-completed').first()).toBeVisible();
      await expect(editor.page.getByTestId('object-count')).toHaveText('24 objects');

      // Editor (the OTHER browser, who did NOT trigger the AI job) clicks Undo -> reverts for EVERYONE!
      await editor.page.getByTestId('btn-undo').click();
      await expect(editor.page.getByTestId('object-count')).toHaveText('4 objects');
      await expect(owner.page.getByTestId('object-count')).toHaveText('4 objects');

      // Owner runs Sticky Clustering -> adds theme frames live to both browsers
      await owner.page.getByTestId('ai-btn-cluster').click();
      await expect(owner.page.getByTestId('ai-job-completed')).toHaveCount(2);
      await expect(editor.page.getByTestId('object-count')).toHaveText('6 objects');

      // Owner runs Board Summary -> adds summary frame + 3 cards (total 10 objects)
      await owner.page.getByTestId('ai-btn-summary').click();
      await expect(owner.page.getByTestId('ai-job-completed')).toHaveCount(3);
      await expect(editor.page.getByTestId('object-count')).toHaveText('10 objects');
    } finally {
      await Promise.all(contexts.map((c) => c.close()));
      await cleanupBoard(session.board_id, session.owner_token);
    }
  });

  test('loads a 2,000-object board in under 2 seconds in Chrome and pans smoothly', async ({
    browser,
  }) => {
    const session = await createEvalSession();
    const contexts: BrowserContext[] = [];

    try {
      // Seed 2,000 objects via batch + compact snapshot
      const ops = Array.from({ length: 2000 }, (_, i) => ({
        op: 'create',
        object: {
          id: `perf-${i}`,
          type: i % 3 === 0 ? 'sticky' : i % 3 === 1 ? 'rect' : 'ellipse',
          x: (i % 50) * 260,
          y: Math.floor(i / 50) * 200,
          w: 200,
          h: 130,
          text: `Node #${i + 1}`,
          color: i % 3 === 0 ? '#FEF08A' : i % 3 === 1 ? '#DBEAFE' : '#DCFCE7',
          strokeColor: '#64748B',
          textColor: '#0F172A',
          fontSize: 14,
          zIndex: `a${String(i).padStart(5, '0')}`,
        },
      }));

      const batchRes = await fetch(`${API_BASE}/api/boards/${session.board_id}/objects/batch`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${session.owner_token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ ops }),
      });
      expect(batchRes.status).toBe(200);

      await fetch(`${API_BASE}/api/boards/${session.board_id}/compact`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${session.owner_token}` },
      });

      const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
      contexts.push(context);
      const page = await context.newPage();

      // Measure real cold browser load from navigation until 2,000 objects hydrated & online
      const startMs = Date.now();
      await page.goto(
        `${WEB_BASE}/boards/${session.board_id}?token=${encodeURIComponent(session.viewer_token)}`,
      );
      await expect(page.getByTestId('object-count')).toHaveText('2000 objects');
      const loadMs = Date.now() - startMs;

      console.log(`[E2E perf] 2,000-object real Chrome load completed in ${loadMs}ms`);
      expect(loadMs).toBeLessThan(2000);

      // Exercise smooth panning at 2,000 objects and measure average frame time
      const canvas = page.getByTestId('mirro-canvas');
      const box = (await canvas.boundingBox())!;
      await page.getByTestId('tool-pan').click();

      const panStart = Date.now();
      await page.mouse.move(box.x + 500, box.y + 400);
      await page.mouse.down();
      for (let step = 1; step <= 15; step++) {
        await page.mouse.move(box.x + 500 - step * 25, box.y + 400 - step * 15);
      }
      await page.mouse.up();
      const panElapsed = Date.now() - panStart;
      console.log(`[E2E perf] 15-step pan across 2,000 objects completed in ${panElapsed}ms`);
      expect(panElapsed).toBeLessThan(1500);
    } finally {
      await Promise.all(contexts.map((c) => c.close()));
      await cleanupBoard(session.board_id, session.owner_token);
    }
  });
});
