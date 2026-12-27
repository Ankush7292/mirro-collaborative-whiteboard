import { z } from 'zod';

export const BOARD_ROLES = ['owner', 'editor', 'commenter', 'viewer'] as const;
export type BoardRole = (typeof BOARD_ROLES)[number];

export const BoardRoleSchema = z.enum(BOARD_ROLES);

export const SHARE_LINK_ROLES = ['editor', 'commenter', 'viewer'] as const;
export type ShareLinkRole = (typeof SHARE_LINK_ROLES)[number];
export const ShareLinkRoleSchema = z.enum(SHARE_LINK_ROLES);

const ROLE_RANK: Record<BoardRole, number> = {
  viewer: 1,
  commenter: 2,
  editor: 3,
  owner: 4,
};

export function hasMinimumRole(role: BoardRole | null | undefined, minRole: BoardRole): boolean {
  if (!role) return false;
  return ROLE_RANK[role] >= ROLE_RANK[minRole];
}

export function canViewBoard(role: BoardRole | null | undefined): boolean {
  return hasMinimumRole(role, 'viewer');
}

export function canCommentBoard(role: BoardRole | null | undefined): boolean {
  return hasMinimumRole(role, 'commenter');
}

export function canEditBoard(role: BoardRole | null | undefined): boolean {
  return hasMinimumRole(role, 'editor');
}

export function canRunAi(role: BoardRole | null | undefined): boolean {
  return hasMinimumRole(role, 'editor');
}

export function canRestoreVersion(role: BoardRole | null | undefined): boolean {
  return hasMinimumRole(role, 'editor');
}

export function canManageBoard(role: BoardRole | null | undefined): boolean {
  return hasMinimumRole(role, 'owner');
}
