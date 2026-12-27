import type { FastifyInstance } from 'fastify';
import {
  and,
  boardMembers,
  boards,
  desc,
  eq,
  isNull,
  shareLinks,
  type MirroDb,
} from '@mirro/db';
import { ShareLinkRoleSchema, hasMinimumRole, type BoardRole } from '@mirro/shared';
import { nanoid } from 'nanoid';
import { z } from 'zod';
import type { ApiConfig } from '../config.js';
import { requireAuthUser } from '../lib/auth.js';
import { HttpError, assertUuid } from '../lib/errors.js';
import { requireBoardAccess } from '../lib/permissions.js';

const CreateShareLinkSchema = z.object({
  role: ShareLinkRoleSchema,
  expiresInHours: z.number().positive().max(24 * 365).optional(),
});

function formatShareLink(link: typeof shareLinks.$inferSelect, publicAppUrl: string) {
  return {
    id: link.id,
    boardId: link.boardId,
    token: link.token,
    role: link.role,
    url: `${publicAppUrl}/share/${link.token}`,
    expiresAt: link.expiresAt,
    revokedAt: link.revokedAt,
    createdAt: link.createdAt,
  };
}

export function registerShareRoutes(app: FastifyInstance, db: MirroDb, config: ApiConfig): void {
  app.get('/api/boards/:boardId/share-links', async (request, reply) => {
    const auth = requireAuthUser(request, config.jwtSecret);
    const { boardId } = request.params as { boardId: string };

    await requireBoardAccess(db, boardId, auth.sub, 'owner');

    const links = await db
      .select()
      .from(shareLinks)
      .where(and(eq(shareLinks.boardId, boardId), isNull(shareLinks.revokedAt)))
      .orderBy(desc(shareLinks.createdAt));

    reply.send({
      shareLinks: links.map((l) => formatShareLink(l, config.publicAppUrl)),
    });
  });

  app.post('/api/boards/:boardId/share-links', async (request, reply) => {
    const auth = requireAuthUser(request, config.jwtSecret);
    const { boardId } = request.params as { boardId: string };
    const input = CreateShareLinkSchema.parse(request.body);

    await requireBoardAccess(db, boardId, auth.sub, 'owner');

    const token = nanoid(24);
    const expiresAt = input.expiresInHours
      ? new Date(Date.now() + input.expiresInHours * 3600 * 1000)
      : null;

    const [created] = await db
      .insert(shareLinks)
      .values({
        boardId,
        token,
        role: input.role,
        createdBy: auth.sub,
        expiresAt,
      })
      .returning();

    const formatted = formatShareLink(created!, config.publicAppUrl);
    reply.status(201).send({
      shareLink: formatted,
      url: formatted.url,
    });
  });

  app.delete('/api/boards/:boardId/share-links/:linkId', async (request, reply) => {
    const auth = requireAuthUser(request, config.jwtSecret);
    const { boardId, linkId } = request.params as { boardId: string; linkId: string };

    assertUuid(linkId, 'linkId');
    await requireBoardAccess(db, boardId, auth.sub, 'owner');

    const [revoked] = await db
      .update(shareLinks)
      .set({ revokedAt: new Date() })
      .where(and(eq(shareLinks.id, linkId), eq(shareLinks.boardId, boardId)))
      .returning({ id: shareLinks.id });

    if (!revoked) {
      throw new HttpError(404, 'SHARE_LINK_NOT_FOUND', 'Share link not found');
    }

    reply.status(204).send();
  });

  app.get('/api/share/:token', async (request, reply) => {
    const { token } = request.params as { token: string };

    const [row] = await db
      .select({
        id: shareLinks.id,
        boardId: shareLinks.boardId,
        boardTitle: boards.title,
        role: shareLinks.role,
        expiresAt: shareLinks.expiresAt,
        revokedAt: shareLinks.revokedAt,
      })
      .from(shareLinks)
      .innerJoin(boards, eq(shareLinks.boardId, boards.id))
      .where(eq(shareLinks.token, token))
      .limit(1);

    if (!row || row.revokedAt !== null) {
      throw new HttpError(404, 'SHARE_LINK_INVALID', 'Share link is invalid or has been revoked');
    }
    if (row.expiresAt && row.expiresAt.getTime() < Date.now()) {
      throw new HttpError(410, 'SHARE_LINK_EXPIRED', 'Share link has expired');
    }

    reply.send({
      boardId: row.boardId,
      boardTitle: row.boardTitle,
      role: row.role,
      expiresAt: row.expiresAt,
    });
  });

  app.post('/api/share/:token/accept', async (request, reply) => {
    const auth = requireAuthUser(request, config.jwtSecret);
    const { token } = request.params as { token: string };

    const [link] = await db
      .select()
      .from(shareLinks)
      .where(eq(shareLinks.token, token))
      .limit(1);

    if (!link || link.revokedAt !== null) {
      throw new HttpError(404, 'SHARE_LINK_INVALID', 'Share link is invalid or has been revoked');
    }
    if (link.expiresAt && link.expiresAt.getTime() < Date.now()) {
      throw new HttpError(410, 'SHARE_LINK_EXPIRED', 'Share link has expired');
    }

    const [existing] = await db
      .select({ role: boardMembers.role })
      .from(boardMembers)
      .where(and(eq(boardMembers.boardId, link.boardId), eq(boardMembers.userId, auth.sub)))
      .limit(1);

    let effectiveRole: BoardRole = link.role;

    if (existing) {
      // Never downgrade an existing higher role (e.g. an owner opening a viewer share link)
      if (hasMinimumRole(existing.role, link.role)) {
        effectiveRole = existing.role;
      } else {
        await db
          .update(boardMembers)
          .set({ role: link.role })
          .where(and(eq(boardMembers.boardId, link.boardId), eq(boardMembers.userId, auth.sub)));
        effectiveRole = link.role;
      }
    } else {
      await db.insert(boardMembers).values({
        boardId: link.boardId,
        userId: auth.sub,
        role: link.role,
      });
    }

    reply.send({
      boardId: link.boardId,
      role: effectiveRole,
    });
  });
}
