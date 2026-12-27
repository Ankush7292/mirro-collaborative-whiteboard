import type { FastifyInstance } from 'fastify';
import { and, boardMembers, boards, eq, users, type MirroDb } from '@mirro/db';
import { BoardRoleSchema } from '@mirro/shared';
import { z } from 'zod';
import type { ApiConfig } from '../config.js';
import { requireAuthUser } from '../lib/auth.js';
import { HttpError, assertUuid } from '../lib/errors.js';
import { requireBoardAccess } from '../lib/permissions.js';
import type { SyncClient } from '../lib/syncClient.js';

const UpdateBoardSchema = z.object({
  title: z.string().trim().min(1).max(160),
});

const UpsertMemberSchema = z
  .object({
    email: z.string().trim().email().optional(),
    userId: z.string().uuid().optional(),
    role: BoardRoleSchema,
  })
  .refine((data) => Boolean(data.email || data.userId), {
    message: 'Either email or userId must be provided',
  });

async function listBoardMembers(db: MirroDb, boardId: string) {
  return db
    .select({
      userId: users.id,
      email: users.email,
      name: users.name,
      avatarColor: users.avatarColor,
      role: boardMembers.role,
      createdAt: boardMembers.createdAt,
    })
    .from(boardMembers)
    .innerJoin(users, eq(boardMembers.userId, users.id))
    .where(eq(boardMembers.boardId, boardId));
}

export function registerBoardRoutes(
  app: FastifyInstance,
  db: MirroDb,
  config: ApiConfig,
  syncClient?: SyncClient,
): void {
  app.get('/api/boards/:boardId', async (request, reply) => {
    const auth = requireAuthUser(request, config.jwtSecret);
    const { boardId } = request.params as { boardId: string };

    const { board, role } = await requireBoardAccess(db, boardId, auth.sub, 'viewer');
    const members = await listBoardMembers(db, boardId);

    reply.send({
      board,
      role,
      members,
    });
  });

  app.patch('/api/boards/:boardId', async (request, reply) => {
    const auth = requireAuthUser(request, config.jwtSecret);
    const { boardId } = request.params as { boardId: string };
    const input = UpdateBoardSchema.parse(request.body);

    const { role } = await requireBoardAccess(db, boardId, auth.sub, 'editor');

    const [updated] = await db
      .update(boards)
      .set({
        title: input.title,
        updatedAt: new Date(),
      })
      .where(eq(boards.id, boardId))
      .returning();

    reply.send({ board: updated, role });
  });

  app.delete('/api/boards/:boardId', async (request, reply) => {
    const auth = requireAuthUser(request, config.jwtSecret);
    const { boardId } = request.params as { boardId: string };

    await requireBoardAccess(db, boardId, auth.sub, 'owner');

    await syncClient?.evictBoard(boardId);
    await db.delete(boards).where(eq(boards.id, boardId));
    reply.status(204).send();
  });

  app.get('/api/boards/:boardId/members', async (request, reply) => {
    const auth = requireAuthUser(request, config.jwtSecret);
    const { boardId } = request.params as { boardId: string };

    await requireBoardAccess(db, boardId, auth.sub, 'viewer');
    const members = await listBoardMembers(db, boardId);

    reply.send({ members });
  });

  app.post('/api/boards/:boardId/members', async (request, reply) => {
    const auth = requireAuthUser(request, config.jwtSecret);
    const { boardId } = request.params as { boardId: string };
    const input = UpsertMemberSchema.parse(request.body);

    await requireBoardAccess(db, boardId, auth.sub, 'owner');

    const [targetUser] = input.userId
      ? await db.select().from(users).where(eq(users.id, input.userId)).limit(1)
      : await db
          .select()
          .from(users)
          .where(eq(users.email, input.email!.toLowerCase()))
          .limit(1);

    if (!targetUser) {
      throw new HttpError(404, 'USER_NOT_FOUND', 'Target user does not exist');
    }

    // Prevent demoting the sole remaining owner
    if (input.role !== 'owner') {
      const owners = await db
        .select({ userId: boardMembers.userId })
        .from(boardMembers)
        .where(and(eq(boardMembers.boardId, boardId), eq(boardMembers.role, 'owner')));

      if (owners.length === 1 && owners[0]?.userId === targetUser.id) {
        throw new HttpError(
          400,
          'CANNOT_DEMOTE_LAST_OWNER',
          'Cannot demote the last owner of the board',
        );
      }
    }

    await db
      .insert(boardMembers)
      .values({
        boardId,
        userId: targetUser.id,
        role: input.role,
      })
      .onConflictDoUpdate({
        target: [boardMembers.boardId, boardMembers.userId],
        set: { role: input.role },
      });

    const members = await listBoardMembers(db, boardId);
    reply.status(200).send({
      member: {
        userId: targetUser.id,
        email: targetUser.email,
        name: targetUser.name,
        avatarColor: targetUser.avatarColor,
        role: input.role,
      },
      members,
    });
  });

  app.delete('/api/boards/:boardId/members/:memberUserId', async (request, reply) => {
    const auth = requireAuthUser(request, config.jwtSecret);
    const { boardId, memberUserId } = request.params as {
      boardId: string;
      memberUserId: string;
    };

    assertUuid(memberUserId, 'memberUserId');
    await requireBoardAccess(db, boardId, auth.sub, 'owner');

    const owners = await db
      .select({ userId: boardMembers.userId })
      .from(boardMembers)
      .where(and(eq(boardMembers.boardId, boardId), eq(boardMembers.role, 'owner')));

    if (owners.length === 1 && owners[0]?.userId === memberUserId) {
      throw new HttpError(
        400,
        'CANNOT_REMOVE_LAST_OWNER',
        'Cannot remove the last owner of the board',
      );
    }

    await db
      .delete(boardMembers)
      .where(and(eq(boardMembers.boardId, boardId), eq(boardMembers.userId, memberUserId)));

    reply.status(204).send();
  });
}
