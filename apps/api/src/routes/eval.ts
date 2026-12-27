import type { FastifyInstance } from 'fastify';
import {
  boardMembers,
  boards,
  users,
  workspaceMembers,
  workspaces,
  type MirroDb,
} from '@mirro/db';
import type { BoardRole, EvalSessionResponse } from '@mirro/shared';
import { nanoid } from 'nanoid';
import type { ApiConfig } from '../config.js';
import { hashPassword, signToken } from '../lib/auth.js';
import { HttpError } from '../lib/errors.js';

let cachedEvalPasswordHash: Promise<string> | null = null;
function getEvalPasswordHash(): Promise<string> {
  if (!cachedEvalPasswordHash) {
    cachedEvalPasswordHash = hashPassword('mirro-eval-password');
  }
  return cachedEvalPasswordHash;
}

const EVAL_ROLES: ReadonlyArray<{
  role: BoardRole;
  label: string;
  color: string;
}> = [
  { role: 'owner', label: 'Eval Owner', color: '#4F46E5' },
  { role: 'editor', label: 'Eval Editor', color: '#10B981' },
  { role: 'commenter', label: 'Eval Commenter', color: '#F59E0B' },
  { role: 'viewer', label: 'Eval Viewer', color: '#64748B' },
];

export function registerEvalRoutes(app: FastifyInstance, db: MirroDb, config: ApiConfig): void {
  /**
   * Automated test harness hook (enabled via ENABLE_EVAL_HOOKS=true):
   * POST /api/eval/session
   * Creates a fresh board with 4 users (owner, editor, commenter, viewer) and returns:
   *   { board_id, owner_token, editor_token, commenter_token, viewer_token }
   */
  app.post('/api/eval/session', async (_request, reply) => {
    if (!config.enableEvalHooks) {
      throw new HttpError(404, 'NOT_FOUND', 'Eval hooks are disabled on this deployment');
    }

    const runId = nanoid(10).toLowerCase();
    const passwordHash = await getEvalPasswordHash();

    const created = await db.transaction(async (tx) => {
      const insertedUsers: Record<
        BoardRole,
        { id: string; email: string; name: string; avatarColor: string }
      > = {} as Record<BoardRole, { id: string; email: string; name: string; avatarColor: string }>;

      for (const spec of EVAL_ROLES) {
        const [u] = await tx
          .insert(users)
          .values({
            email: `eval-${spec.role}-${runId}@mirro.test`,
            name: spec.label,
            passwordHash,
            avatarColor: spec.color,
          })
          .returning({
            id: users.id,
            email: users.email,
            name: users.name,
            avatarColor: users.avatarColor,
          });
        insertedUsers[spec.role] = u!;
      }

      const [workspace] = await tx
        .insert(workspaces)
        .values({
          name: `Eval Workspace ${runId}`,
          ownerId: insertedUsers.owner.id,
        })
        .returning();

      await tx.insert(workspaceMembers).values({
        workspaceId: workspace!.id,
        userId: insertedUsers.owner.id,
        role: 'owner',
      });

      const [board] = await tx
        .insert(boards)
        .values({
          workspaceId: workspace!.id,
          title: `Eval Board ${runId}`,
          createdBy: insertedUsers.owner.id,
        })
        .returning();

      await tx.insert(boardMembers).values(
        EVAL_ROLES.map((spec) => ({
          boardId: board!.id,
          userId: insertedUsers[spec.role].id,
          role: spec.role,
        })),
      );

      return { board: board!, users: insertedUsers };
    });

    const tokenFor = (role: BoardRole) => {
      const u = created.users[role];
      return signToken(
        {
          sub: u.id,
          email: u.email,
          name: u.name,
          avatarColor: u.avatarColor,
        },
        config.jwtSecret,
      );
    };

    const payload: EvalSessionResponse = {
      board_id: created.board.id,
      owner_token: tokenFor('owner'),
      editor_token: tokenFor('editor'),
      commenter_token: tokenFor('commenter'),
      viewer_token: tokenFor('viewer'),
    };

    reply.status(200).send(payload);
  });
}
