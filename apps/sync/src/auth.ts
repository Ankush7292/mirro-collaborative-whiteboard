import type http from 'node:http';
import { and, boardMembers, boards, eq, workspaces, type MirroDb } from '@mirro/db';
import { JwtPayloadSchema, type BoardRole, type JwtPayload } from '@mirro/shared';
import jwt from 'jsonwebtoken';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface AuthenticatedWsContext {
  boardId: string;
  user: JwtPayload;
  role: BoardRole;
}

export function extractWsBoardIdAndToken(
  req: http.IncomingMessage,
): { boardId: string | null; token: string | null } {
  const url = new URL(req.url ?? '/', 'http://localhost');
  const match = url.pathname.match(/^\/ws(?:\/boards)?\/([^/]+)\/?$/);
  const boardId = match ? decodeURIComponent(match[1]!) : null;

  let token = url.searchParams.get('token');
  if (!token) {
    const authHeader = req.headers.authorization;
    const bearer = authHeader?.match(/^Bearer\s+(.+)$/i);
    if (bearer) token = bearer[1]!.trim();
  }

  return { boardId, token };
}

export function verifyWsToken(token: string, jwtSecret: string): JwtPayload | null {
  try {
    const raw = jwt.verify(token, jwtSecret);
    const parsed = JwtPayloadSchema.safeParse(raw);
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export async function authenticateWsUpgrade(
  req: http.IncomingMessage,
  db: MirroDb,
  jwtSecret: string,
): Promise<
  | { ok: true; ctx: AuthenticatedWsContext }
  | { ok: false; statusCode: number; reason: string }
> {
  const { boardId, token } = extractWsBoardIdAndToken(req);

  if (!boardId || !UUID_RE.test(boardId)) {
    return { ok: false, statusCode: 400, reason: 'Invalid or missing boardId in WebSocket path' };
  }

  if (!token) {
    return { ok: false, statusCode: 401, reason: 'Missing authentication token' };
  }

  const user = verifyWsToken(token, jwtSecret);
  if (!user) {
    return { ok: false, statusCode: 401, reason: 'Invalid or expired authentication token' };
  }

  const [board] = await db
    .select({ id: boards.id, workspaceId: boards.workspaceId })
    .from(boards)
    .where(eq(boards.id, boardId))
    .limit(1);

  if (!board) {
    return { ok: false, statusCode: 404, reason: 'Board not found' };
  }

  const [membership] = await db
    .select({ role: boardMembers.role })
    .from(boardMembers)
    .where(and(eq(boardMembers.boardId, boardId), eq(boardMembers.userId, user.sub)))
    .limit(1);

  if (membership) {
    return { ok: true, ctx: { boardId, user, role: membership.role } };
  }

  const [ws] = await db
    .select({ ownerId: workspaces.ownerId })
    .from(workspaces)
    .where(eq(workspaces.id, board.workspaceId))
    .limit(1);

  if (ws && ws.ownerId === user.sub) {
    return { ok: true, ctx: { boardId, user, role: 'owner' } };
  }

  return { ok: false, statusCode: 403, reason: 'Forbidden: no access to this board' };
}
