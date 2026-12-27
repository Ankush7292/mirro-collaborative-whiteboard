import type { FastifyInstance } from 'fastify';
import {
  and,
  boardMembers,
  boards,
  desc,
  eq,
  inArray,
  workspaceMembers,
  workspaces,
  type MirroDb,
} from '@mirro/db';
import type { BoardRole } from '@mirro/shared';
import { z } from 'zod';
import type { ApiConfig } from '../config.js';
import { requireAuthUser } from '../lib/auth.js';
import { requireWorkspaceAccess } from '../lib/permissions.js';

const CreateWorkspaceSchema = z.object({
  name: z.string().trim().min(1).max(120),
});

const CreateBoardSchema = z.object({
  title: z.string().trim().min(1).max(160),
});

export function registerWorkspaceRoutes(
  app: FastifyInstance,
  db: MirroDb,
  config: ApiConfig,
): void {
  app.get('/api/workspaces', async (request, reply) => {
    const auth = requireAuthUser(request, config.jwtSecret);

    const memberships = await db
      .select({
        id: workspaces.id,
        name: workspaces.name,
        ownerId: workspaces.ownerId,
        createdAt: workspaces.createdAt,
        role: workspaceMembers.role,
      })
      .from(workspaceMembers)
      .innerJoin(workspaces, eq(workspaceMembers.workspaceId, workspaces.id))
      .where(eq(workspaceMembers.userId, auth.sub))
      .orderBy(desc(workspaces.createdAt));

    reply.send({ workspaces: memberships });
  });

  app.post('/api/workspaces', async (request, reply) => {
    const auth = requireAuthUser(request, config.jwtSecret);
    const input = CreateWorkspaceSchema.parse(request.body);

    const workspace = await db.transaction(async (tx) => {
      const [created] = await tx
        .insert(workspaces)
        .values({
          name: input.name,
          ownerId: auth.sub,
        })
        .returning();

      await tx.insert(workspaceMembers).values({
        workspaceId: created!.id,
        userId: auth.sub,
        role: 'owner',
      });

      return created!;
    });

    reply.status(201).send({
      workspace: {
        ...workspace,
        role: 'owner' as BoardRole,
      },
    });
  });

  app.get('/api/workspaces/:workspaceId/boards', async (request, reply) => {
    const auth = requireAuthUser(request, config.jwtSecret);
    const { workspaceId } = request.params as { workspaceId: string };

    const { role: wsRole } = await requireWorkspaceAccess(db, workspaceId, auth.sub, 'viewer');

    const wsBoards = await db
      .select()
      .from(boards)
      .where(eq(boards.workspaceId, workspaceId))
      .orderBy(desc(boards.updatedAt));

    if (wsBoards.length === 0) {
      reply.send({ boards: [] });
      return;
    }

    const boardIds = wsBoards.map((b) => b.id);
    const myBoardRoles = await db
      .select({ boardId: boardMembers.boardId, role: boardMembers.role })
      .from(boardMembers)
      .where(and(eq(boardMembers.userId, auth.sub), inArray(boardMembers.boardId, boardIds)));

    const userRoleByBoard = new Map<string, BoardRole>();
    for (const row of myBoardRoles) {
      userRoleByBoard.set(row.boardId, row.role);
    }

    const visible = wsBoards
      .map((board) => {
        const effectiveRole =
          userRoleByBoard.get(board.id) ?? (wsRole === 'owner' ? 'owner' : null);
        return effectiveRole ? { ...board, role: effectiveRole } : null;
      })
      .filter((item): item is NonNullable<typeof item> => item !== null);

    reply.send({ boards: visible });
  });

  app.post('/api/workspaces/:workspaceId/boards', async (request, reply) => {
    const auth = requireAuthUser(request, config.jwtSecret);
    const { workspaceId } = request.params as { workspaceId: string };
    const input = CreateBoardSchema.parse(request.body);

    await requireWorkspaceAccess(db, workspaceId, auth.sub, 'editor');

    const board = await db.transaction(async (tx) => {
      const [created] = await tx
        .insert(boards)
        .values({
          workspaceId,
          title: input.title,
          createdBy: auth.sub,
        })
        .returning();

      await tx.insert(boardMembers).values({
        boardId: created!.id,
        userId: auth.sub,
        role: 'owner',
      });

      return created!;
    });

    reply.status(201).send({
      board: {
        ...board,
        role: 'owner' as BoardRole,
      },
    });
  });

  app.get('/api/boards', async (request, reply) => {
    const auth = requireAuthUser(request, config.jwtSecret);

    // Boards where user has explicit membership
    const memberBoards = await db
      .select({
        id: boards.id,
        workspaceId: boards.workspaceId,
        workspaceName: workspaces.name,
        title: boards.title,
        createdBy: boards.createdBy,
        createdAt: boards.createdAt,
        updatedAt: boards.updatedAt,
        role: boardMembers.role,
      })
      .from(boardMembers)
      .innerJoin(boards, eq(boardMembers.boardId, boards.id))
      .innerJoin(workspaces, eq(boards.workspaceId, workspaces.id))
      .where(eq(boardMembers.userId, auth.sub))
      .orderBy(desc(boards.updatedAt));

    // Also include any boards in workspaces owned by this user
    const ownedWorkspaceBoards = await db
      .select({
        id: boards.id,
        workspaceId: boards.workspaceId,
        workspaceName: workspaces.name,
        title: boards.title,
        createdBy: boards.createdBy,
        createdAt: boards.createdAt,
        updatedAt: boards.updatedAt,
      })
      .from(boards)
      .innerJoin(workspaces, eq(boards.workspaceId, workspaces.id))
      .where(eq(workspaces.ownerId, auth.sub))
      .orderBy(desc(boards.updatedAt));

    const byId = new Map<string, (typeof memberBoards)[number]>();
    for (const row of memberBoards) {
      byId.set(row.id, row);
    }
    for (const row of ownedWorkspaceBoards) {
      if (!byId.has(row.id)) {
        byId.set(row.id, { ...row, role: 'owner' });
      }
    }

    const combined = Array.from(byId.values()).sort(
      (a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime(),
    );

    reply.send({ boards: combined });
  });
}
