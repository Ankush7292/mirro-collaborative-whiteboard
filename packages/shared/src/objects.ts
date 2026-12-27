import { z } from 'zod';

export const OBJECT_TYPES = [
  'sticky',
  'rect',
  'ellipse',
  'text',
  'connector',
  'frame',
] as const;

export type BoardObjectType = (typeof OBJECT_TYPES)[number];
export const BoardObjectTypeSchema = z.enum(OBJECT_TYPES);

export const ANCHOR_SIDES = ['top', 'right', 'bottom', 'left', 'center'] as const;
export type AnchorSide = (typeof ANCHOR_SIDES)[number];
export const AnchorSideSchema = z.enum(ANCHOR_SIDES);

export const PointSchema = z.object({
  x: z.number().finite(),
  y: z.number().finite(),
});
export type Point = z.infer<typeof PointSchema>;

export const DEFAULT_OBJECT_STYLE: Record<
  BoardObjectType,
  { w: number; h: number; color: string; strokeColor: string; textColor: string; fontSize: number }
> = {
  sticky: {
    w: 200,
    h: 200,
    color: '#FEF08A',
    strokeColor: '#EAB308',
    textColor: '#1E293B',
    fontSize: 16,
  },
  rect: {
    w: 220,
    h: 120,
    color: '#DBEAFE',
    strokeColor: '#3B82F6',
    textColor: '#0F172A',
    fontSize: 15,
  },
  ellipse: {
    w: 180,
    h: 120,
    color: '#DCFCE7',
    strokeColor: '#22C55E',
    textColor: '#0F172A',
    fontSize: 15,
  },
  text: {
    w: 240,
    h: 48,
    color: 'transparent',
    strokeColor: 'transparent',
    textColor: '#0F172A',
    fontSize: 18,
  },
  connector: {
    w: 160,
    h: 2,
    color: 'transparent',
    strokeColor: '#334155',
    textColor: '#334155',
    fontSize: 13,
  },
  frame: {
    w: 560,
    h: 400,
    color: '#F8FAFC',
    strokeColor: '#94A3B8',
    textColor: '#334155',
    fontSize: 16,
  },
};

export const BoardObjectSchema = z.object({
  id: z.string().min(1),
  type: BoardObjectTypeSchema,
  x: z.number().finite(),
  y: z.number().finite(),
  w: z.number().finite().min(0),
  h: z.number().finite().min(0),
  text: z.string(),
  color: z.string().optional(),
  strokeColor: z.string().optional(),
  textColor: z.string().optional(),
  fontSize: z.number().finite().positive().optional(),
  rotation: z.number().finite().optional(),
  zIndex: z.string().optional(),
  parentId: z.string().nullable().optional(),
  fromId: z.string().nullable().optional(),
  toId: z.string().nullable().optional(),
  fromAnchor: AnchorSideSchema.nullable().optional(),
  toAnchor: AnchorSideSchema.nullable().optional(),
  endX: z.number().finite().nullable().optional(),
  endY: z.number().finite().nullable().optional(),
  createdBy: z.string().optional(),
  updatedAt: z.number().int().optional(),
});

export type BoardObject = z.infer<typeof BoardObjectSchema>;

export const CreateObjectInputSchema = z.object({
  id: z.string().min(1).optional(),
  type: BoardObjectTypeSchema,
  x: z.number().finite().default(0),
  y: z.number().finite().default(0),
  w: z.number().finite().min(0).optional(),
  h: z.number().finite().min(0).optional(),
  text: z.string().default(''),
  color: z.string().optional(),
  strokeColor: z.string().optional(),
  textColor: z.string().optional(),
  fontSize: z.number().finite().positive().optional(),
  rotation: z.number().finite().optional(),
  zIndex: z.string().optional(),
  parentId: z.string().nullable().optional(),
  fromId: z.string().nullable().optional(),
  toId: z.string().nullable().optional(),
  fromAnchor: AnchorSideSchema.nullable().optional(),
  toAnchor: AnchorSideSchema.nullable().optional(),
  endX: z.number().finite().nullable().optional(),
  endY: z.number().finite().nullable().optional(),
});

export type CreateObjectInput = z.infer<typeof CreateObjectInputSchema>;

export const PatchObjectInputSchema = z.object({
  type: BoardObjectTypeSchema.optional(),
  x: z.number().finite().optional(),
  y: z.number().finite().optional(),
  w: z.number().finite().min(0).optional(),
  h: z.number().finite().min(0).optional(),
  text: z.string().optional(),
  color: z.string().optional(),
  strokeColor: z.string().optional(),
  textColor: z.string().optional(),
  fontSize: z.number().finite().positive().optional(),
  rotation: z.number().finite().optional(),
  zIndex: z.string().optional(),
  parentId: z.string().nullable().optional(),
  fromId: z.string().nullable().optional(),
  toId: z.string().nullable().optional(),
  fromAnchor: AnchorSideSchema.nullable().optional(),
  toAnchor: AnchorSideSchema.nullable().optional(),
  endX: z.number().finite().nullable().optional(),
  endY: z.number().finite().nullable().optional(),
});

export type PatchObjectInput = z.infer<typeof PatchObjectInputSchema>;

export function normalizeNewObject(
  input: CreateObjectInput,
  id: string,
  zIndex: string,
  createdBy?: string,
): BoardObject {
  const defaults = DEFAULT_OBJECT_STYLE[input.type];
  return {
    id,
    type: input.type,
    x: input.x,
    y: input.y,
    w: input.w ?? defaults.w,
    h: input.h ?? defaults.h,
    text: input.text ?? '',
    color: input.color ?? defaults.color,
    strokeColor: input.strokeColor ?? defaults.strokeColor,
    textColor: input.textColor ?? defaults.textColor,
    fontSize: input.fontSize ?? defaults.fontSize,
    rotation: input.rotation ?? 0,
    zIndex: input.zIndex ?? zIndex,
    parentId: input.parentId ?? null,
    fromId: input.fromId ?? null,
    toId: input.toId ?? null,
    fromAnchor: input.fromAnchor ?? null,
    toAnchor: input.toAnchor ?? null,
    endX: input.endX ?? null,
    endY: input.endY ?? null,
    createdBy,
    updatedAt: Date.now(),
  };
}
