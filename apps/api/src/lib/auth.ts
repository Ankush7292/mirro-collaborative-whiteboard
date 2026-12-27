import bcrypt from 'bcryptjs';
import type { FastifyRequest } from 'fastify';
import jwt from 'jsonwebtoken';
import { JwtPayloadSchema, type JwtPayload } from '@mirro/shared';
import { HttpError } from './errors.js';

const AVATAR_PALETTE = [
  '#4F46E5', // indigo
  '#0EA5E9', // sky
  '#10B981', // emerald
  '#F59E0B', // amber
  '#EF4444', // rose
  '#8B5CF6', // violet
  '#EC4899', // pink
  '#14B8A6', // teal
] as const;

export function pickAvatarColor(seed: string): string {
  let hash = 0;
  for (let i = 0; i < seed.length; i++) {
    hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  }
  return AVATAR_PALETTE[hash % AVATAR_PALETTE.length]!;
}

export async function hashPassword(plain: string): Promise<string> {
  return bcrypt.hash(plain, 10);
}

export async function verifyPassword(plain: string, hash: string): Promise<boolean> {
  return bcrypt.compare(plain, hash);
}

export function signToken(payload: JwtPayload, secret: string): string {
  return jwt.sign(payload, secret, { expiresIn: '7d' });
}

export function verifyToken(token: string, secret: string): JwtPayload {
  try {
    const raw = jwt.verify(token, secret);
    const parsed = JwtPayloadSchema.safeParse(raw);
    if (!parsed.success) {
      throw new HttpError(401, 'INVALID_TOKEN', 'Authentication token payload is invalid');
    }
    return parsed.data;
  } catch (err) {
    if (err instanceof HttpError) throw err;
    throw new HttpError(401, 'INVALID_TOKEN', 'Authentication token is invalid or expired');
  }
}

export function extractBearerToken(request: FastifyRequest): string | null {
  const header = request.headers.authorization;
  if (!header) return null;
  const match = header.match(/^Bearer\s+(.+)$/i);
  return match ? match[1]!.trim() : null;
}

export function requireAuthUser(request: FastifyRequest, jwtSecret: string): JwtPayload {
  const token = extractBearerToken(request);
  if (!token) {
    throw new HttpError(401, 'UNAUTHORIZED', 'Missing Authorization: Bearer <token> header');
  }
  return verifyToken(token, jwtSecret);
}
