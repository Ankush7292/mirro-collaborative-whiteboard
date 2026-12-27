import { z } from 'zod';
import { BoardObjectSchema } from './objects.js';
import { BoardRoleSchema } from './roles.js';

export const EvalSessionResponseSchema = z.object({
  board_id: z.string().uuid(),
  owner_token: z.string(),
  editor_token: z.string(),
  commenter_token: z.string(),
  viewer_token: z.string(),
});
export type EvalSessionResponse = z.infer<typeof EvalSessionResponseSchema>;

export const AI_JOB_TYPES = ['cluster', 'diagram', 'summary'] as const;
export type AiJobType = (typeof AI_JOB_TYPES)[number];
export const AiJobTypeSchema = z.enum(AI_JOB_TYPES);

export const AI_JOB_STATUSES = ['queued', 'processing', 'completed', 'failed'] as const;
export type AiJobStatus = (typeof AI_JOB_STATUSES)[number];
export const AiJobStatusSchema = z.enum(AI_JOB_STATUSES);

export const AiInversePatchSchema = z.object({
  createdIds: z.array(z.string()),
  previousObjects: z.array(BoardObjectSchema),
});
export type AiInversePatch = z.infer<typeof AiInversePatchSchema>;

export const AiClusterRequestSchema = z.object({
  objectIds: z.array(z.string().min(1)).min(1),
});
export type AiClusterRequest = z.infer<typeof AiClusterRequestSchema>;

export const AiDiagramRequestSchema = z.object({
  prompt: z.string().min(3).max(2000),
  anchorX: z.number().finite().optional(),
  anchorY: z.number().finite().optional(),
});
export type AiDiagramRequest = z.infer<typeof AiDiagramRequestSchema>;

export const AiSummaryRequestSchema = z.object({
  objectIds: z.array(z.string().min(1)).optional(),
  placeOnCanvas: z.boolean().default(true),
});
export type AiSummaryRequest = z.infer<typeof AiSummaryRequestSchema>;

export const CreateCommentSchema = z.object({
  objectId: z.string().min(1).nullable().optional(),
  parentId: z.string().uuid().nullable().optional(),
  x: z.number().finite().nullable().optional(),
  y: z.number().finite().nullable().optional(),
  body: z.string().min(1).max(4000),
  mentionedUserIds: z.array(z.string().uuid()).optional(),
});
export type CreateCommentInput = z.infer<typeof CreateCommentSchema>;

export const JwtPayloadSchema = z.object({
  sub: z.string().uuid(),
  email: z.string().email(),
  name: z.string(),
  avatarColor: z.string().optional(),
});
export type JwtPayload = z.infer<typeof JwtPayloadSchema>;

export interface BoardMemberSummary {
  userId: string;
  email: string;
  name: string;
  avatarColor: string;
  role: z.infer<typeof BoardRoleSchema>;
}
