import type { FastifyInstance } from 'fastify';
import {
  and,
  asc,
  boardMembers,
  boards,
  commentMentions,
  comments,
  desc,
  eq,
  inArray,
  notifications,
  or,
  users,
  type MirroDb,
} from '@mirro/db';
import { CreateCommentSchema } from '@mirro/shared';
import { z } from 'zod';
import type { ApiConfig } from '../config.js';
import { requireAuthUser } from '../lib/auth.js';
import { HttpError, assertUuid } from '../lib/errors.js';
import { requireBoardAccess } from '../lib/permissions.js';
import type { SyncClient } from '../lib/syncClient.js';

const PatchCommentSchema = z.object({
  body: z.string().trim().min(1).max(4000).optional(),
  resolved: z.boolean().optional(),
});

/**
 * Extracts mentioned user IDs from explicit `mentionedUserIds` plus `@name` / `@email`
 * tokens inside the comment body matched against actual members of this board.
 */
async function resolveBoardMentions(
  db: MirroDb,
  boardId: string,
  body: string,
  explicitIds: string[] = [],
): Promise<Array<{ id: string; name: string; email: string }>> {
  const members = await db
    .select({
      id: users.id,
      name: users.name,
      email: users.email,
    })
    .from(boardMembers)
    .innerJoin(users, eq(boardMembers.userId, users.id))
    .where(eq(boardMembers.boardId, boardId));

  const matched = new Map<string, { id: string; name: string; email: string }>();
  const memberById = new Map(members.map((m) => [m.id, m]));

  for (const id of explicitIds) {
    const m = memberById.get(id);
    if (m) matched.set(m.id, m);
  }

  // Count first-word occurrences so shared prefixes like "Eval" in "Eval Owner" / "Eval Viewer"
  // never over-match unrelated members.
  const firstWordCounts = new Map<string, number>();
  for (const m of members) {
    const fw = (m.name.toLowerCase().split(/\s+/)[0] ?? '').trim();
    if (fw.length >= 2) {
      firstWordCounts.set(fw, (firstWordCounts.get(fw) ?? 0) + 1);
    }
  }

  // Pass 1: exact @email, @emailPrefix, or @fullName matches
  let residualBody = body;
  const lowerBody = body.toLowerCase();
  for (const m of members) {
    const emailLower = m.email.toLowerCase();
    const emailPrefix = emailLower.split('@')[0] ?? '';
    const nameLower = m.name.toLowerCase();

    if (
      lowerBody.includes(`@${emailLower}`) ||
      (emailPrefix.length >= 2 && new RegExp(`@${escapeRegex(emailPrefix)}\\b`, 'i').test(body)) ||
      (nameLower.length >= 2 && lowerBody.includes(`@${nameLower}`))
    ) {
      matched.set(m.id, m);
      if (nameLower.length >= 2) {
        residualBody = residualBody.replace(new RegExp(`@${escapeRegex(m.name)}`, 'gi'), '');
      }
    }
  }

  // Pass 2: @firstName fallback ONLY when the first word is unique on this board
  for (const m of members) {
    if (matched.has(m.id)) continue;
    const firstWord = (m.name.toLowerCase().split(/\s+/)[0] ?? '').trim();
    if (
      firstWord.length >= 2 &&
      firstWordCounts.get(firstWord) === 1 &&
      new RegExp(`@${escapeRegex(firstWord)}\\b`, 'i').test(residualBody)
    ) {
      matched.set(m.id, m);
    }
  }

  return Array.from(matched.values());
}

function escapeRegex(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function registerCommentRoutes(
  app: FastifyInstance,
  db: MirroDb,
  config: ApiConfig,
  syncClient: SyncClient,
): void {
  // List all comments (and mentions) on a board — viewer+ allowed
  app.get('/api/boards/:boardId/comments', async (request, reply) => {
    const auth = requireAuthUser(request, config.jwtSecret);
    const { boardId } = request.params as { boardId: string };
    const { objectId } = request.query as { objectId?: string };

    await requireBoardAccess(db, boardId, auth.sub, 'viewer');

    const condition = objectId
      ? and(eq(comments.boardId, boardId), eq(comments.objectId, objectId))
      : eq(comments.boardId, boardId);

    const rows = await db
      .select({
        id: comments.id,
        boardId: comments.boardId,
        objectId: comments.objectId,
        parentId: comments.parentId,
        x: comments.x,
        y: comments.y,
        authorId: comments.authorId,
        authorName: users.name,
        authorEmail: users.email,
        authorAvatarColor: users.avatarColor,
        body: comments.body,
        resolved: comments.resolved,
        createdAt: comments.createdAt,
        updatedAt: comments.updatedAt,
      })
      .from(comments)
      .innerJoin(users, eq(comments.authorId, users.id))
      .where(condition)
      .orderBy(asc(comments.createdAt));

    const commentIds = rows.map((r) => r.id);
    const mentionsByComment = new Map<string, Array<{ userId: string; name: string }>>();

    if (commentIds.length > 0) {
      const mentionRows = await db
        .select({
          commentId: commentMentions.commentId,
          userId: commentMentions.mentionedUserId,
          name: users.name,
        })
        .from(commentMentions)
        .innerJoin(users, eq(commentMentions.mentionedUserId, users.id))
        .where(inArray(commentMentions.commentId, commentIds));

      for (const m of mentionRows) {
        const list = mentionsByComment.get(m.commentId) ?? [];
        list.push({ userId: m.userId, name: m.name });
        mentionsByComment.set(m.commentId, list);
      }
    }

    reply.send({
      comments: rows.map((r) => ({
        ...r,
        mentions: mentionsByComment.get(r.id) ?? [],
      })),
    });
  });

  // Create comment or reply — requires commenter+ role (viewer gets 403!)
  app.post('/api/boards/:boardId/comments', async (request, reply) => {
    const auth = requireAuthUser(request, config.jwtSecret);
    const { boardId } = request.params as { boardId: string };

    const { board } = await requireBoardAccess(db, boardId, auth.sub, 'commenter');
    const input = CreateCommentSchema.parse(request.body);

    let parentComment: { id: string; authorId: string; objectId: string | null } | null = null;
    if (input.parentId) {
      const [parent] = await db
        .select({
          id: comments.id,
          authorId: comments.authorId,
          objectId: comments.objectId,
        })
        .from(comments)
        .where(and(eq(comments.id, input.parentId), eq(comments.boardId, boardId)))
        .limit(1);

      if (!parent) {
        throw new HttpError(404, 'PARENT_NOT_FOUND', 'Parent comment not found on this board');
      }
      parentComment = parent;
    }

    const mentionedUsers = await resolveBoardMentions(
      db,
      boardId,
      input.body,
      input.mentionedUserIds,
    );

    const created = await db.transaction(async (tx) => {
      const [inserted] = await tx
        .insert(comments)
        .values({
          boardId,
          objectId: input.objectId ?? parentComment?.objectId ?? null,
          parentId: input.parentId ?? null,
          x: input.x ?? null,
          y: input.y ?? null,
          authorId: auth.sub,
          body: input.body,
        })
        .returning();

      const notifiedUserIds = new Set<string>();

      if (mentionedUsers.length > 0) {
        await tx.insert(commentMentions).values(
          mentionedUsers.map((m) => ({
            commentId: inserted!.id,
            mentionedUserId: m.id,
          })),
        );

        for (const m of mentionedUsers) {
          if (m.id === auth.sub) continue;
          notifiedUserIds.add(m.id);
          await tx.insert(notifications).values({
            userId: m.id,
            boardId,
            commentId: inserted!.id,
            type: 'mention',
            message: `${auth.name} mentioned you on "${board.title}": ${input.body.slice(0, 120)}`,
          });
        }
      }

      // Notify parent thread author on replies (if not already notified by mention or self)
      if (
        parentComment &&
        parentComment.authorId !== auth.sub &&
        !notifiedUserIds.has(parentComment.authorId)
      ) {
        await tx.insert(notifications).values({
          userId: parentComment.authorId,
          boardId,
          commentId: inserted!.id,
          type: 'comment_reply',
          message: `${auth.name} replied to your comment on "${board.title}": ${input.body.slice(0, 120)}`,
        });
      }

      return inserted!;
    });

    const commentDto = {
      ...created,
      authorName: auth.name,
      authorEmail: auth.email,
      authorAvatarColor: auth.avatarColor ?? '#4F46E5',
      mentions: mentionedUsers.map((m) => ({ userId: m.id, name: m.name })),
    };

    // Best-effort realtime broadcast to connected board peers
    void syncClient
      .broadcastEvent(boardId, {
        type: 'comment:created',
        comment: commentDto,
        notifiedUserIds: mentionedUsers.map((m) => m.id),
      })
      .catch(() => undefined);

    reply.status(201).send({ comment: commentDto });
  });

  // Update / resolve comment — commenter+ (body edit requires author; resolve allowed for commenter+)
  app.patch('/api/boards/:boardId/comments/:commentId', async (request, reply) => {
    const auth = requireAuthUser(request, config.jwtSecret);
    const { boardId, commentId } = request.params as { boardId: string; commentId: string };

    assertUuid(commentId, 'commentId');
    await requireBoardAccess(db, boardId, auth.sub, 'commenter');
    const input = PatchCommentSchema.parse(request.body);

    const [existing] = await db
      .select()
      .from(comments)
      .where(and(eq(comments.id, commentId), eq(comments.boardId, boardId)))
      .limit(1);

    if (!existing) {
      throw new HttpError(404, 'COMMENT_NOT_FOUND', 'Comment not found');
    }

    if (input.body !== undefined && existing.authorId !== auth.sub) {
      throw new HttpError(403, 'FORBIDDEN', 'Only the comment author can edit comment text');
    }

    const [updated] = await db
      .update(comments)
      .set({
        ...(input.body !== undefined ? { body: input.body } : {}),
        ...(input.resolved !== undefined ? { resolved: input.resolved } : {}),
        updatedAt: new Date(),
      })
      .where(eq(comments.id, commentId))
      .returning();

    void syncClient
      .broadcastEvent(boardId, {
        type: 'comment:updated',
        commentId,
        resolved: updated?.resolved,
      })
      .catch(() => undefined);

    reply.send({ comment: updated });
  });

  // Delete comment — author or board owner
  app.delete('/api/boards/:boardId/comments/:commentId', async (request, reply) => {
    const auth = requireAuthUser(request, config.jwtSecret);
    const { boardId, commentId } = request.params as { boardId: string; commentId: string };

    assertUuid(commentId, 'commentId');
    const { role } = await requireBoardAccess(db, boardId, auth.sub, 'commenter');

    const [existing] = await db
      .select()
      .from(comments)
      .where(and(eq(comments.id, commentId), eq(comments.boardId, boardId)))
      .limit(1);

    if (!existing) {
      throw new HttpError(404, 'COMMENT_NOT_FOUND', 'Comment not found');
    }

    if (existing.authorId !== auth.sub && role !== 'owner') {
      throw new HttpError(
        403,
        'FORBIDDEN',
        'Only the comment author or board owner can delete this comment',
      );
    }

    await db
      .delete(comments)
      .where(
        and(
          eq(comments.boardId, boardId),
          or(eq(comments.id, commentId), eq(comments.parentId, commentId)),
        ),
      );

    void syncClient
      .broadcastEvent(boardId, { type: 'comment:deleted', commentId })
      .catch(() => undefined);

    reply.status(204).send();
  });

  // ---- Notifications ----

  app.get('/api/notifications', async (request, reply) => {
    const auth = requireAuthUser(request, config.jwtSecret);

    const rows = await db
      .select({
        id: notifications.id,
        boardId: notifications.boardId,
        boardTitle: boards.title,
        commentId: notifications.commentId,
        type: notifications.type,
        message: notifications.message,
        readAt: notifications.readAt,
        createdAt: notifications.createdAt,
      })
      .from(notifications)
      .innerJoin(boards, eq(notifications.boardId, boards.id))
      .where(eq(notifications.userId, auth.sub))
      .orderBy(desc(notifications.createdAt))
      .limit(50);

    const unreadCount = rows.filter((r) => r.readAt === null).length;

    reply.send({ notifications: rows, unreadCount });
  });

  app.post('/api/notifications/:notificationId/read', async (request, reply) => {
    const auth = requireAuthUser(request, config.jwtSecret);
    const { notificationId } = request.params as { notificationId: string };

    assertUuid(notificationId, 'notificationId');

    const [updated] = await db
      .update(notifications)
      .set({ readAt: new Date() })
      .where(and(eq(notifications.id, notificationId), eq(notifications.userId, auth.sub)))
      .returning();

    if (!updated) {
      throw new HttpError(404, 'NOTIFICATION_NOT_FOUND', 'Notification not found');
    }

    reply.send({ notification: updated });
  });

  app.post('/api/notifications/read-all', async (request, reply) => {
    const auth = requireAuthUser(request, config.jwtSecret);

    await db
      .update(notifications)
      .set({ readAt: new Date() })
      .where(eq(notifications.userId, auth.sub));

    reply.send({ ok: true });
  });
}
