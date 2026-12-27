import {
  and,
  boardMembers,
  boards,
  eq,
  workspaceMembers,
  workspaces,
  type MirroDb,
} from '@mirro/db';
import { hasMinimumRole, type BoardRole } from '@mirro/shared';
import { HttpError, assertUuid } from './errors.js';

export interface BoardAccessResult {
  board: typeof boards.$inferSelect;
  role: BoardRole;
}

/**
 * Resolves a user's effective role on a board strictly server-side.
 * Precedence:
 *   1. Explicit row in `board_members` (ensures explicit viewer/commenter/editor/owner
 *      assignments are never accidentally escalated by workspace membership).
 *   2. Workspace owner of the board's workspace -> 'owner'.
 *   3. Otherwise: no access (null).
 */
export async function resolveBoardRole(
  db: MirroDb,
  boardId: string,
  userId: string,
): Promise<{ exists: boolean; board?: typeof boards.$inferSelect; role: BoardRole | null }> {
  assertUuid(boardId, 'boardId');

  const [board] = await db.select().from(boards).where(eq(boards.id, boardId)).limit(1);
  if (!board) {
    return { exists: false, role: null };
  }

  const [membership] = await db
    .select({ role: boardMembers.role })
    .from(boardMembers)
    .where(and(eq(boardMembers.boardId, boardId), eq(boardMembers.userId, userId)))
    .limit(1);

  if (membership) {
    return { exists: true, board, role: membership.role };
  }

  const [ws] = await db
    .select({ ownerId: workspaces.ownerId })
    .from(workspaces)
    .where(eq(workspaces.id, board.workspaceId))
    .limit(1);

  if (ws && ws.ownerId === userId) {
    return { exists: true, board, role: 'owner' };
  }

  return { exists: true, board, role: null };
}

export async function requireBoardAccess(
  db: MirroDb,
  boardId: string,
  userId: string,
  minRole: BoardRole,
): Promise<BoardAccessResult> {
  const result = await resolveBoardRole(db, boardId, userId);

  if (!result.exists || !result.board) {
    throw new HttpError(404, 'BOARD_NOT_FOUND', 'Board not found');
  }

  if (!result.role || !hasMinimumRole(result.role, minRole)) {
    throw new HttpError(
      403,
      'FORBIDDEN',
      `Insufficient permissions: requires at least "${minRole}" role on this board`,
    );
  }

  return { board: result.board, role: result.role };
}

export async function resolveWorkspaceRole(
  db: MirroDb,
  workspaceId: string,
  userId: string,
): Promise<{ exists: boolean; workspace?: typeof workspaces.$inferSelect; role: BoardRole | null }> {
  assertUuid(workspaceId, 'workspaceId');

  const [workspace] = await db
    .select()
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId))
    .limit(1);

  if (!workspace) {
    return { exists: false, role: null };
  }

  if (workspace.ownerId === userId) {
    return { exists: true, workspace, role: 'owner' };
  }

  const [membership] = await db
    .select({ role: workspaceMembers.role })
    .from(workspaceMembers)
    .where(and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.userId, userId)))
    .limit(1);

  return { exists: true, workspace, role: membership?.role ?? null };
}

export async function requireWorkspaceAccess(
  db: MirroDb,
  workspaceId: string,
  userId: string,
  minRole: BoardRole,
): Promise<{ workspace: typeof workspaces.$inferSelect; role: BoardRole }> {
  const result = await resolveWorkspaceRole(db, workspaceId, userId);
  if (!result.exists || !result.workspace) {
    throw new HttpError(404, 'WORKSPACE_NOT_FOUND', 'Workspace not found');
  }
  if (!result.role || !hasMinimumRole(result.role, minRole)) {
    throw new HttpError(
      403,
      'FORBIDDEN',
      `Insufficient permissions: requires at least "${minRole}" role in this workspace`,
    );
  }
  return { workspace: result.workspace, role: result.role };
}
