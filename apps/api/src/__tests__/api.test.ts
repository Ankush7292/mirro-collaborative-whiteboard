import { PGlite } from '@electric-sql/pglite';
import type { MirroDb } from '@mirro/db';
import { setupPgliteDb } from '@mirro/db/testing';
import { EvalSessionResponseSchema } from '@mirro/shared';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApiApp } from '../app.js';
import type { ApiConfig } from '../config.js';

function makeTestConfig(overrides: Partial<ApiConfig> = {}): ApiConfig {
  return {
    port: 4000,
    databaseUrl: 'postgresql://mirro:mirro@localhost:5432/mirro',
    redisUrl: 'redis://localhost:6379',
    syncInternalUrl: 'http://localhost:4001',
    jwtSecret: 'test-jwt-secret-super-secure',
    internalApiSecret: 'test-internal-secret',
    enableEvalHooks: true,
    publicAppUrl: 'http://localhost:5173',
    ...overrides,
  };
}

async function createTestDatabase(): Promise<{ pg: PGlite; db: MirroDb }> {
  const pg = new PGlite();
  const db = await setupPgliteDb(pg);
  return { pg, db };
}

describe('Mirro API — Phase 2 (Auth, Workspaces, Boards, RBAC, Share Links, Eval Hooks)', () => {
  let pg: PGlite;
  let db: MirroDb;
  let app: FastifyInstance;

  beforeAll(async () => {
    const created = await createTestDatabase();
    pg = created.pg;
    db = created.db;
    const noopQueue = {
      enqueue: async () => undefined,
      close: async () => undefined,
    };
    app = await buildApiApp({ db, config: makeTestConfig(), aiQueue: noopQueue, logger: false });
  }, 30_000);

  afterAll(async () => {
    await app.close();
    await pg.close();
  });

  it('registers, logs in, and authenticates via /api/auth/me', async () => {
    const health = await app.inject({ method: 'GET', url: '/api/health' });
    expect(health.statusCode).toBe(200);
    expect(health.json()).toMatchObject({ status: 'ok', evalHooksEnabled: true });

    const reg = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: {
        email: 'Alice@Example.com',
        name: 'Alice',
        password: 'password123',
      },
    });
    expect(reg.statusCode).toBe(201);
    const regBody = reg.json();
    expect(regBody.token).toBeTruthy();
    expect(regBody.user.email).toBe('alice@example.com');
    expect(regBody.defaultWorkspaceId).toBeTruthy();

    // Duplicate email rejected
    const dup = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: {
        email: 'alice@example.com',
        name: 'Alice Clone',
        password: 'password123',
      },
    });
    expect(dup.statusCode).toBe(409);

    // Wrong password rejected
    const badLogin = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { email: 'alice@example.com', password: 'wrong' },
    });
    expect(badLogin.statusCode).toBe(401);

    // Valid login succeeds
    const login = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { email: 'alice@example.com', password: 'password123' },
    });
    expect(login.statusCode).toBe(200);
    const token = login.json().token as string;

    // Missing token fails
    const unauth = await app.inject({ method: 'GET', url: '/api/auth/me' });
    expect(unauth.statusCode).toBe(401);

    // Valid token succeeds
    const me = await app.inject({
      method: 'GET',
      url: '/api/auth/me',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(me.statusCode).toBe(200);
    expect(me.json().user.email).toBe('alice@example.com');
  });

  it('creates workspaces and boards and lists them cleanly', async () => {
    const reg = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { email: 'bob@example.com', name: 'Bob', password: 'password123' },
    });
    const token = reg.json().token as string;
    const headers = { authorization: `Bearer ${token}` };

    const wsRes = await app.inject({
      method: 'POST',
      url: '/api/workspaces',
      headers,
      payload: { name: 'Engineering Team' },
    });
    expect(wsRes.statusCode).toBe(201);
    const workspaceId = wsRes.json().workspace.id as string;

    const listWs = await app.inject({ method: 'GET', url: '/api/workspaces', headers });
    expect(listWs.statusCode).toBe(200);
    expect(listWs.json().workspaces.length).toBeGreaterThanOrEqual(2);

    const boardRes = await app.inject({
      method: 'POST',
      url: `/api/workspaces/${workspaceId}/boards`,
      headers,
      payload: { title: 'Architecture Brainstorm' },
    });
    expect(boardRes.statusCode).toBe(201);
    const boardId = boardRes.json().board.id as string;

    const wsBoards = await app.inject({
      method: 'GET',
      url: `/api/workspaces/${workspaceId}/boards`,
      headers,
    });
    expect(wsBoards.statusCode).toBe(200);
    expect(wsBoards.json().boards).toHaveLength(1);
    expect(wsBoards.json().boards[0].id).toBe(boardId);

    const allBoards = await app.inject({ method: 'GET', url: '/api/boards', headers });
    expect(allBoards.statusCode).toBe(200);
    expect(allBoards.json().boards.some((b: { id: string }) => b.id === boardId)).toBe(true);
  });

  it('disables POST /api/eval/session when ENABLE_EVAL_HOOKS is false', async () => {
    const disabledApp = await buildApiApp({
      db,
      config: makeTestConfig({ enableEvalHooks: false }),
      logger: false,
    });
    try {
      const res = await disabledApp.inject({ method: 'POST', url: '/api/eval/session' });
      expect(res.statusCode).toBe(404);
    } finally {
      await disabledApp.close();
    }
  });

  it('creates an eval session and strictly enforces server-side RBAC across all 4 roles', async () => {
    const evalRes = await app.inject({ method: 'POST', url: '/api/eval/session' });
    expect(evalRes.statusCode).toBe(200);
    const session = EvalSessionResponseSchema.parse(evalRes.json());

    const authHeader = (t: string) => ({ authorization: `Bearer ${t}` });

    // Create an unrelated outsider user
    const outsiderReg = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { email: 'outsider@example.com', name: 'Outsider', password: 'password123' },
    });
    const outsiderToken = outsiderReg.json().token as string;
    const outsiderId = outsiderReg.json().user.id as string;

    // 1. Outsider is forbidden from viewing the board
    const outsiderGet = await app.inject({
      method: 'GET',
      url: `/api/boards/${session.board_id}`,
      headers: authHeader(outsiderToken),
    });
    expect(outsiderGet.statusCode).toBe(403);

    // 2. All 4 roles can view board and get their exact role back
    for (const [role, token] of [
      ['owner', session.owner_token],
      ['editor', session.editor_token],
      ['commenter', session.commenter_token],
      ['viewer', session.viewer_token],
    ] as const) {
      const res = await app.inject({
        method: 'GET',
        url: `/api/boards/${session.board_id}`,
        headers: authHeader(token),
      });
      expect(res.statusCode).toBe(200);
      expect(res.json().role).toBe(role);
      expect(res.json().members).toHaveLength(4);
    }

    // 3. PATCH board title: owner & editor succeed; commenter & viewer get 403
    expect(
      (
        await app.inject({
          method: 'PATCH',
          url: `/api/boards/${session.board_id}`,
          headers: authHeader(session.viewer_token),
          payload: { title: 'Viewer Hack' },
        })
      ).statusCode,
    ).toBe(403);

    expect(
      (
        await app.inject({
          method: 'PATCH',
          url: `/api/boards/${session.board_id}`,
          headers: authHeader(session.commenter_token),
          payload: { title: 'Commenter Hack' },
        })
      ).statusCode,
    ).toBe(403);

    const editorPatch = await app.inject({
      method: 'PATCH',
      url: `/api/boards/${session.board_id}`,
      headers: authHeader(session.editor_token),
      payload: { title: 'Renamed by Editor' },
    });
    expect(editorPatch.statusCode).toBe(200);
    expect(editorPatch.json().board.title).toBe('Renamed by Editor');

    // 4. Member management: ONLY owner allowed (editor/commenter/viewer get 403)
    for (const token of [session.editor_token, session.commenter_token, session.viewer_token]) {
      const addRes = await app.inject({
        method: 'POST',
        url: `/api/boards/${session.board_id}/members`,
        headers: authHeader(token),
        payload: { email: 'outsider@example.com', role: 'viewer' },
      });
      expect(addRes.statusCode).toBe(403);
    }

    // Owner can add & remove outsider, but cannot demote/remove self as last owner
    const ownerMe = (
      await app.inject({
        method: 'GET',
        url: '/api/auth/me',
        headers: authHeader(session.owner_token),
      })
    ).json().user;

    const selfDemote = await app.inject({
      method: 'POST',
      url: `/api/boards/${session.board_id}/members`,
      headers: authHeader(session.owner_token),
      payload: { userId: ownerMe.id, role: 'editor' },
    });
    expect(selfDemote.statusCode).toBe(400);

    const addOutsider = await app.inject({
      method: 'POST',
      url: `/api/boards/${session.board_id}/members`,
      headers: authHeader(session.owner_token),
      payload: { email: 'outsider@example.com', role: 'commenter' },
    });
    expect(addOutsider.statusCode).toBe(200);
    expect(addOutsider.json().member.role).toBe('commenter');

    const removeOutsider = await app.inject({
      method: 'DELETE',
      url: `/api/boards/${session.board_id}/members/${outsiderId}`,
      headers: authHeader(session.owner_token),
    });
    expect(removeOutsider.statusCode).toBe(204);

    // 5. Share links: ONLY owner can create; accepting grants role & never downgrades owner
    expect(
      (
        await app.inject({
          method: 'POST',
          url: `/api/boards/${session.board_id}/share-links`,
          headers: authHeader(session.editor_token),
          payload: { role: 'editor' },
        })
      ).statusCode,
    ).toBe(403);

    const createShare = await app.inject({
      method: 'POST',
      url: `/api/boards/${session.board_id}/share-links`,
      headers: authHeader(session.owner_token),
      payload: { role: 'editor', expiresInHours: 24 },
    });
    expect(createShare.statusCode).toBe(201);
    const shareToken = createShare.json().shareLink.token as string;
    const shareLinkId = createShare.json().shareLink.id as string;

    const inspectShare = await app.inject({ method: 'GET', url: `/api/share/${shareToken}` });
    expect(inspectShare.statusCode).toBe(200);
    expect(inspectShare.json()).toMatchObject({
      boardId: session.board_id,
      role: 'editor',
    });

    // Outsider accepts editor share link -> gains editor access
    const acceptShare = await app.inject({
      method: 'POST',
      url: `/api/share/${shareToken}/accept`,
      headers: authHeader(outsiderToken),
    });
    expect(acceptShare.statusCode).toBe(200);
    expect(acceptShare.json()).toEqual({ boardId: session.board_id, role: 'editor' });

    // Owner accepts editor share link -> remains owner (never downgraded)
    const ownerAccept = await app.inject({
      method: 'POST',
      url: `/api/share/${shareToken}/accept`,
      headers: authHeader(session.owner_token),
    });
    expect(ownerAccept.statusCode).toBe(200);
    expect(ownerAccept.json().role).toBe('owner');

    // Revoke share link -> subsequent inspect returns 404
    const revokeRes = await app.inject({
      method: 'DELETE',
      url: `/api/boards/${session.board_id}/share-links/${shareLinkId}`,
      headers: authHeader(session.owner_token),
    });
    expect(revokeRes.statusCode).toBe(204);

    const afterRevoke = await app.inject({ method: 'GET', url: `/api/share/${shareToken}` });
    expect(afterRevoke.statusCode).toBe(404);

    // 6. Delete board: editor/commenter/viewer get 403; owner deletes cleanly
    expect(
      (
        await app.inject({
          method: 'DELETE',
          url: `/api/boards/${session.board_id}`,
          headers: authHeader(session.editor_token),
        })
      ).statusCode,
    ).toBe(403);

    const delRes = await app.inject({
      method: 'DELETE',
      url: `/api/boards/${session.board_id}`,
      headers: authHeader(session.owner_token),
    });
    expect(delRes.statusCode).toBe(204);

    const afterDelete = await app.inject({
      method: 'GET',
      url: `/api/boards/${session.board_id}`,
      headers: authHeader(session.owner_token),
    });
    expect(afterDelete.statusCode).toBe(404);
  });

  it('supports object-anchored comments, threads, @mentions, notifications, and AI job RBAC', async () => {
    // Also verify POST /api/eval/session works cleanly when Content-Type: application/json has empty body
    const evalRes = await app.inject({
      method: 'POST',
      url: '/api/eval/session',
      headers: { 'content-type': 'application/json' },
      payload: '',
    });
    expect(evalRes.statusCode).toBe(200);
    const session = EvalSessionResponseSchema.parse(evalRes.json());
    const authHeader = (t: string) => ({ authorization: `Bearer ${t}` });

    // 1. Viewer CANNOT post comments (403)
    const viewerComment = await app.inject({
      method: 'POST',
      url: `/api/boards/${session.board_id}/comments`,
      headers: authHeader(session.viewer_token),
      payload: { objectId: 'sticky-1', body: 'Viewer cannot comment' },
    });
    expect(viewerComment.statusCode).toBe(403);

    // 2. Commenter posts comment mentioning @Eval Owner -> notifies ONLY Eval Owner (not Eval Editor/Viewer!)
    const createComment = await app.inject({
      method: 'POST',
      url: `/api/boards/${session.board_id}/comments`,
      headers: authHeader(session.commenter_token),
      payload: {
        objectId: 'sticky-1',
        body: 'Hey @Eval Owner please check this latency bottleneck',
      },
    });
    expect(createComment.statusCode).toBe(201);
    const rootComment = createComment.json().comment;
    expect(rootComment.mentions).toHaveLength(1);
    expect(rootComment.mentions[0].name).toBe('Eval Owner');

    // Editor MUST NOT have received an accidental mention from shared "Eval" prefix
    const editorNotifs = await app.inject({
      method: 'GET',
      url: '/api/notifications',
      headers: authHeader(session.editor_token),
    });
    expect(editorNotifs.json().unreadCount).toBe(0);

    // Owner sees unread mention notification
    const ownerNotifs = await app.inject({
      method: 'GET',
      url: '/api/notifications',
      headers: authHeader(session.owner_token),
    });
    expect(ownerNotifs.statusCode).toBe(200);
    expect(ownerNotifs.json().unreadCount).toBe(1);
    expect(ownerNotifs.json().notifications[0].type).toBe('mention');

    // 3. Owner replies -> commenter gets reply notification
    const replyRes = await app.inject({
      method: 'POST',
      url: `/api/boards/${session.board_id}/comments`,
      headers: authHeader(session.owner_token),
      payload: {
        parentId: rootComment.id,
        body: 'Good catch, adding Redis cache now!',
      },
    });
    expect(replyRes.statusCode).toBe(201);

    const commenterNotifs = await app.inject({
      method: 'GET',
      url: '/api/notifications',
      headers: authHeader(session.commenter_token),
    });
    expect(commenterNotifs.json().unreadCount).toBe(1);
    expect(commenterNotifs.json().notifications[0].type).toBe('comment_reply');

    // Mark owner notifications read
    await app.inject({
      method: 'POST',
      url: '/api/notifications/read-all',
      headers: authHeader(session.owner_token),
    });
    const afterRead = await app.inject({
      method: 'GET',
      url: '/api/notifications',
      headers: authHeader(session.owner_token),
    });
    expect(afterRead.json().unreadCount).toBe(0);

    // Resolve thread & list comments (viewer can read)
    const resolveRes = await app.inject({
      method: 'PATCH',
      url: `/api/boards/${session.board_id}/comments/${rootComment.id}`,
      headers: authHeader(session.commenter_token),
      payload: { resolved: true },
    });
    expect(resolveRes.statusCode).toBe(200);
    expect(resolveRes.json().comment.resolved).toBe(true);

    const viewerRead = await app.inject({
      method: 'GET',
      url: `/api/boards/${session.board_id}/comments?objectId=sticky-1`,
      headers: authHeader(session.viewer_token),
    });
    expect(viewerRead.statusCode).toBe(200);
    expect(viewerRead.json().comments).toHaveLength(2);

    // Deleting root comment cascades and deletes its reply cleanly (0 orphans)
    const delRoot = await app.inject({
      method: 'DELETE',
      url: `/api/boards/${session.board_id}/comments/${rootComment.id}`,
      headers: authHeader(session.owner_token),
    });
    expect(delRoot.statusCode).toBe(204);
    const afterDel = await app.inject({
      method: 'GET',
      url: `/api/boards/${session.board_id}/comments?objectId=sticky-1`,
      headers: authHeader(session.viewer_token),
    });
    expect(afterDel.json().comments).toHaveLength(0);

    // 4. AI Facilitator RBAC: viewer & commenter get 403; editor gets 202
    for (const token of [session.viewer_token, session.commenter_token]) {
      const denied = await app.inject({
        method: 'POST',
        url: `/api/boards/${session.board_id}/ai/diagram`,
        headers: authHeader(token),
        payload: { prompt: 'Draw the architecture of a URL shortener' },
      });
      expect(denied.statusCode).toBe(403);
    }

    const queued = await app.inject({
      method: 'POST',
      url: `/api/boards/${session.board_id}/ai/diagram`,
      headers: authHeader(session.editor_token),
      payload: { prompt: 'Draw the architecture of a URL shortener' },
    });
    expect(queued.statusCode).toBe(202);
    expect(queued.json().job.status).toBe('queued');
  });
});
