import type { FastifyError, FastifyReply, FastifyRequest } from 'fastify';
import { ZodError } from 'zod';

export class HttpError extends Error {
  public readonly statusCode: number;
  public readonly code: string;
  public readonly details?: unknown;

  constructor(statusCode: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = 'HttpError';
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

export function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
}

export function assertUuid(value: string, fieldName: string): void {
  if (!isUuid(value)) {
    throw new HttpError(400, 'INVALID_ID', `Invalid UUID for ${fieldName}`);
  }
}

export function apiErrorHandler(
  err: FastifyError | Error,
  _request: FastifyRequest,
  reply: FastifyReply,
): void {
  if (err instanceof HttpError) {
    reply.status(err.statusCode).send({
      error: {
        code: err.code,
        message: err.message,
        ...(err.details !== undefined ? { details: err.details } : {}),
      },
    });
    return;
  }

  if (err instanceof ZodError) {
    reply.status(400).send({
      error: {
        code: 'VALIDATION_ERROR',
        message: 'Invalid request payload',
        details: err.flatten(),
      },
    });
    return;
  }

  // Handle PostgreSQL unique violation (23505) and invalid text representation (22P02)
  const pgCode = (err as { code?: string }).code;
  if (pgCode === '23505') {
    reply.status(409).send({
      error: {
        code: 'CONFLICT',
        message: 'Resource already exists',
      },
    });
    return;
  }
  if (pgCode === '22P02') {
    reply.status(400).send({
      error: {
        code: 'INVALID_INPUT',
        message: 'Malformed identifier or input value',
      },
    });
    return;
  }

  reply.log.error(err);
  reply.status(500).send({
    error: {
      code: 'INTERNAL_SERVER_ERROR',
      message: 'An unexpected error occurred',
    },
  });
}
