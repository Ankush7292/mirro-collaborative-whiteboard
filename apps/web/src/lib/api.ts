import type { BoardObject, BoardRole, ShareLinkRole } from '@mirro/shared';

export interface AuthUser {
  id: string;
  email: string;
  name: string;
  avatarColor: string;
  createdAt?: string;
}

export interface WorkspaceDto {
  id: string;
  name: string;
  ownerId: string;
  role: BoardRole;
  createdAt: string;
}

export interface BoardSummaryDto {
  id: string;
  workspaceId: string;
  workspaceName?: string;
  title: string;
  createdBy: string;
  role: BoardRole;
  createdAt: string;
  updatedAt: string;
}

export interface BoardMemberDto {
  userId: string;
  email: string;
  name: string;
  avatarColor: string;
  role: BoardRole;
  createdAt?: string;
}

export interface ShareLinkDto {
  id: string;
  boardId: string;
  token: string;
  role: BoardRole;
  url: string;
  expiresAt: string | null;
  revokedAt: string | null;
  createdAt: string;
}

export interface BoardVersionDto {
  id: string;
  boardId: string;
  label: string;
  isAuto: boolean;
  objectCount: number;
  createdBy: string | null;
  createdByName: string | null;
  createdAt: string;
}

export interface CommentDto {
  id: string;
  boardId: string;
  objectId: string | null;
  parentId: string | null;
  x: number | null;
  y: number | null;
  authorId: string;
  authorName: string;
  authorEmail: string;
  authorAvatarColor: string;
  body: string;
  resolved: boolean;
  createdAt: string;
  updatedAt: string;
  mentions: Array<{ userId: string; name: string }>;
}

export interface NotificationDto {
  id: string;
  boardId: string;
  boardTitle: string;
  commentId: string | null;
  type: string;
  message: string;
  readAt: string | null;
  createdAt: string;
}

export interface AiJobDto {
  id: string;
  boardId: string;
  userId: string;
  type: 'cluster' | 'diagram' | 'summary';
  status: 'queued' | 'processing' | 'completed' | 'failed';
  progress: number;
  progressMessage: string;
  inputJson: Record<string, unknown>;
  resultJson: Record<string, unknown> | null;
  revertedAt: string | null;
  error: string | null;
  createdAt: string;
  updatedAt: string;
}

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

const TOKEN_STORAGE_KEY = 'mirro_auth_token';

export function getStoredToken(): string | null {
  // Prefer sessionStorage (allows multi-tab different-user testing) before localStorage
  return sessionStorage.getItem(TOKEN_STORAGE_KEY) ?? localStorage.getItem(TOKEN_STORAGE_KEY);
}

export function setStoredToken(token: string | null, sessionOnly = false): void {
  if (!token) {
    sessionStorage.removeItem(TOKEN_STORAGE_KEY);
    localStorage.removeItem(TOKEN_STORAGE_KEY);
    return;
  }
  if (sessionOnly) {
    sessionStorage.setItem(TOKEN_STORAGE_KEY, token);
  } else {
    sessionStorage.removeItem(TOKEN_STORAGE_KEY);
    localStorage.setItem(TOKEN_STORAGE_KEY, token);
  }
}

async function apiFetch<T>(
  path: string,
  options: { method?: string; body?: unknown; token?: string | null } = {},
): Promise<T> {
  const token = options.token !== undefined ? options.token : getStoredToken();
  const headers: Record<string, string> = {};
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }

  const res = await fetch(path, {
    method: options.method ?? 'GET',
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });

  if (res.status === 204) {
    return undefined as T;
  }

  const text = await res.text();
  let json: Record<string, unknown> = {};
  if (text.length > 0) {
    try {
      json = JSON.parse(text) as Record<string, unknown>;
    } catch {
      json = {};
    }
  }

  if (!res.ok) {
    const errObj = json.error as { code?: string; message?: string } | undefined;
    throw new ApiError(
      res.status,
      errObj?.code ?? `HTTP_${res.status}`,
      errObj?.message ?? `Request failed (${res.status})`,
    );
  }

  return json as T;
}

export const api = {
  register(input: { email: string; name: string; password: string }) {
    return apiFetch<{ token: string; user: AuthUser; defaultWorkspaceId: string }>(
      '/api/auth/register',
      { method: 'POST', body: input, token: null },
    );
  },

  login(input: { email: string; password: string }) {
    return apiFetch<{ token: string; user: AuthUser }>('/api/auth/login', {
      method: 'POST',
      body: input,
      token: null,
    });
  },

  me(token?: string) {
    return apiFetch<{ user: AuthUser }>('/api/auth/me', { token });
  },

  listWorkspaces() {
    return apiFetch<{ workspaces: WorkspaceDto[] }>('/api/workspaces');
  },

  createWorkspace(name: string) {
    return apiFetch<{ workspace: WorkspaceDto }>('/api/workspaces', {
      method: 'POST',
      body: { name },
    });
  },

  listBoards() {
    return apiFetch<{ boards: BoardSummaryDto[] }>('/api/boards');
  },

  createBoard(workspaceId: string, title: string) {
    return apiFetch<{ board: BoardSummaryDto }>(`/api/workspaces/${workspaceId}/boards`, {
      method: 'POST',
      body: { title },
    });
  },

  getBoard(boardId: string) {
    return apiFetch<{ board: BoardSummaryDto; role: BoardRole; members: BoardMemberDto[] }>(
      `/api/boards/${boardId}`,
    );
  },

  renameBoard(boardId: string, title: string) {
    return apiFetch<{ board: BoardSummaryDto; role: BoardRole }>(`/api/boards/${boardId}`, {
      method: 'PATCH',
      body: { title },
    });
  },

  deleteBoard(boardId: string) {
    return apiFetch<void>(`/api/boards/${boardId}`, { method: 'DELETE' });
  },

  upsertMember(boardId: string, input: { email?: string; userId?: string; role: BoardRole }) {
    return apiFetch<{ member: BoardMemberDto; members: BoardMemberDto[] }>(
      `/api/boards/${boardId}/members`,
      { method: 'POST', body: input },
    );
  },

  removeMember(boardId: string, memberUserId: string) {
    return apiFetch<void>(`/api/boards/${boardId}/members/${memberUserId}`, {
      method: 'DELETE',
    });
  },

  listShareLinks(boardId: string) {
    return apiFetch<{ shareLinks: ShareLinkDto[] }>(`/api/boards/${boardId}/share-links`);
  },

  createShareLink(boardId: string, role: ShareLinkRole, expiresInHours?: number) {
    return apiFetch<{ shareLink: ShareLinkDto; url: string }>(
      `/api/boards/${boardId}/share-links`,
      { method: 'POST', body: { role, expiresInHours } },
    );
  },

  revokeShareLink(boardId: string, linkId: string) {
    return apiFetch<void>(`/api/boards/${boardId}/share-links/${linkId}`, {
      method: 'DELETE',
    });
  },

  inspectShare(token: string) {
    return apiFetch<{
      boardId: string;
      boardTitle: string;
      role: BoardRole;
      expiresAt: string | null;
    }>(`/api/share/${encodeURIComponent(token)}`, { token: null });
  },

  acceptShare(token: string) {
    return apiFetch<{ boardId: string; role: BoardRole }>(
      `/api/share/${encodeURIComponent(token)}/accept`,
      { method: 'POST' },
    );
  },

  listObjects(boardId: string) {
    return apiFetch<{ objects: BoardObject[] }>(`/api/boards/${boardId}/objects`);
  },

  listVersions(boardId: string) {
    return apiFetch<{ versions: BoardVersionDto[] }>(`/api/boards/${boardId}/versions`);
  },

  createVersion(boardId: string, label: string) {
    return apiFetch<{ version: BoardVersionDto }>(`/api/boards/${boardId}/versions`, {
      method: 'POST',
      body: { label },
    });
  },

  restoreVersion(boardId: string, versionId: string) {
    return apiFetch<{ restoredVersionId: string; created: number; updated: number; deleted: number }>(
      `/api/boards/${boardId}/versions/${versionId}/restore`,
      { method: 'POST', body: {} },
    );
  },

  listComments(boardId: string, objectId?: string) {
    const qs = objectId ? `?objectId=${encodeURIComponent(objectId)}` : '';
    return apiFetch<{ comments: CommentDto[] }>(`/api/boards/${boardId}/comments${qs}`);
  },

  createComment(
    boardId: string,
    input: {
      objectId?: string | null;
      parentId?: string | null;
      x?: number | null;
      y?: number | null;
      body: string;
      mentionedUserIds?: string[];
    },
  ) {
    return apiFetch<{ comment: CommentDto }>(`/api/boards/${boardId}/comments`, {
      method: 'POST',
      body: input,
    });
  },

  patchComment(boardId: string, commentId: string, patch: { body?: string; resolved?: boolean }) {
    return apiFetch<{ comment: CommentDto }>(`/api/boards/${boardId}/comments/${commentId}`, {
      method: 'PATCH',
      body: patch,
    });
  },

  deleteComment(boardId: string, commentId: string) {
    return apiFetch<void>(`/api/boards/${boardId}/comments/${commentId}`, {
      method: 'DELETE',
    });
  },

  listNotifications() {
    return apiFetch<{ notifications: NotificationDto[]; unreadCount: number }>(
      '/api/notifications',
    );
  },

  markNotificationRead(notificationId: string) {
    return apiFetch<{ notification: NotificationDto }>(
      `/api/notifications/${notificationId}/read`,
      { method: 'POST', body: {} },
    );
  },

  markAllNotificationsRead() {
    return apiFetch<{ ok: boolean }>('/api/notifications/read-all', {
      method: 'POST',
      body: {},
    });
  },

  listAiJobs(boardId: string) {
    return apiFetch<{ jobs: AiJobDto[] }>(`/api/boards/${boardId}/ai/jobs`);
  },

  getAiJob(boardId: string, jobId: string) {
    return apiFetch<{ job: AiJobDto }>(`/api/boards/${boardId}/ai/jobs/${jobId}`);
  },

  runAiCluster(boardId: string, objectIds: string[]) {
    return apiFetch<{ job: AiJobDto }>(`/api/boards/${boardId}/ai/cluster`, {
      method: 'POST',
      body: { objectIds },
    });
  },

  runAiDiagram(boardId: string, prompt: string, anchor?: { x: number; y: number }) {
    return apiFetch<{ job: AiJobDto }>(`/api/boards/${boardId}/ai/diagram`, {
      method: 'POST',
      body: { prompt, anchorX: anchor?.x, anchorY: anchor?.y },
    });
  },

  runAiSummary(boardId: string, objectIds: string[] = [], placeOnCanvas = true) {
    return apiFetch<{ job: AiJobDto }>(`/api/boards/${boardId}/ai/summary`, {
      method: 'POST',
      body: { objectIds, placeOnCanvas },
    });
  },

  revertAiJob(boardId: string, jobId: string) {
    return apiFetch<{ reverted: boolean; job: AiJobDto }>(
      `/api/boards/${boardId}/ai/jobs/${jobId}/revert`,
      { method: 'POST', body: {} },
    );
  },
};
