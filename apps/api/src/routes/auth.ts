import type { FastifyInstance } from 'fastify';
import { eq, users, workspaceMembers, workspaces, type MirroDb } from '@mirro/db';
import { z } from 'zod';
import type { ApiConfig } from '../config.js';
import {
  hashPassword,
  pickAvatarColor,
  requireAuthUser,
  signToken,
  verifyPassword,
} from '../lib/auth.js';
import { HttpError } from '../lib/errors.js';

const RegisterSchema = z.object({
  email: z.string().trim().email().max(255),
  name: z.string().trim().min(1).max(120),
  password: z.string().min(6).max(128),
});

const LoginSchema = z.object({
  email: z.string().trim().email(),
  password: z.string().min(1),
});

export function registerAuthRoutes(app: FastifyInstance, db: MirroDb, config: ApiConfig): void {
  app.post('/api/auth/register', async (request, reply) => {
    const input = RegisterSchema.parse(request.body);
    const email = input.email.toLowerCase();

    const [existing] = await db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.email, email))
      .limit(1);

    if (existing) {
      throw new HttpError(409, 'EMAIL_EXISTS', 'An account with this email already exists');
    }

    const passwordHash = await hashPassword(input.password);
    const avatarColor = pickAvatarColor(email);

    const { user, workspace } = await db.transaction(async (tx) => {
      const [createdUser] = await tx
        .insert(users)
        .values({
          email,
          name: input.name,
          passwordHash,
          avatarColor,
        })
        .returning({
          id: users.id,
          email: users.email,
          name: users.name,
          avatarColor: users.avatarColor,
          createdAt: users.createdAt,
        });

      const [createdWorkspace] = await tx
        .insert(workspaces)
        .values({
          name: `${input.name}'s Workspace`,
          ownerId: createdUser!.id,
        })
        .returning();

      await tx.insert(workspaceMembers).values({
        workspaceId: createdWorkspace!.id,
        userId: createdUser!.id,
        role: 'owner',
      });

      return { user: createdUser!, workspace: createdWorkspace! };
    });

    const token = signToken(
      {
        sub: user.id,
        email: user.email,
        name: user.name,
        avatarColor: user.avatarColor,
      },
      config.jwtSecret,
    );

    reply.status(201).send({
      token,
      user,
      defaultWorkspaceId: workspace.id,
    });
  });

  app.post('/api/auth/login', async (request, reply) => {
    const input = LoginSchema.parse(request.body);
    const email = input.email.toLowerCase();

    const [user] = await db.select().from(users).where(eq(users.email, email)).limit(1);
    if (!user) {
      throw new HttpError(401, 'INVALID_CREDENTIALS', 'Invalid email or password');
    }

    const valid = await verifyPassword(input.password, user.passwordHash);
    if (!valid) {
      throw new HttpError(401, 'INVALID_CREDENTIALS', 'Invalid email or password');
    }

    const token = signToken(
      {
        sub: user.id,
        email: user.email,
        name: user.name,
        avatarColor: user.avatarColor,
      },
      config.jwtSecret,
    );

    reply.send({
      token,
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        avatarColor: user.avatarColor,
        createdAt: user.createdAt,
      },
    });
  });

  app.get('/api/auth/me', async (request, reply) => {
    const auth = requireAuthUser(request, config.jwtSecret);

    const [user] = await db
      .select({
        id: users.id,
        email: users.email,
        name: users.name,
        avatarColor: users.avatarColor,
        createdAt: users.createdAt,
      })
      .from(users)
      .where(eq(users.id, auth.sub))
      .limit(1);

    if (!user) {
      throw new HttpError(401, 'UNAUTHORIZED', 'User account no longer exists');
    }

    reply.send({ user });
  });
}
