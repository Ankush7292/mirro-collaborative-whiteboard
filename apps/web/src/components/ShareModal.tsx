import type { BoardRole, ShareLinkRole } from '@mirro/shared';
import { Check, Copy, Link2, Trash2, UserPlus, Users, X } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { api, type BoardMemberDto, type ShareLinkDto } from '../lib/api';

interface ShareModalProps {
  boardId: string;
  boardTitle: string;
  currentRole: BoardRole;
  members: BoardMemberDto[];
  onMembersChange: (members: BoardMemberDto[]) => void;
  onClose: () => void;
}

export function ShareModal({
  boardId,
  boardTitle,
  currentRole,
  members,
  onMembersChange,
  onClose,
}: ShareModalProps) {
  const isOwner = currentRole === 'owner';

  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteRole, setInviteRole] = useState<BoardRole>('editor');
  const [shareRole, setShareRole] = useState<ShareLinkRole>('editor');
  const [shareLinks, setShareLinks] = useState<ShareLinkDto[]>([]);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadShareLinks = useCallback(async () => {
    if (!isOwner) return;
    try {
      const res = await api.listShareLinks(boardId);
      setShareLinks(res.shareLinks);
    } catch {
      // ignore
    }
  }, [boardId, isOwner]);

  useEffect(() => {
    void loadShareLinks();
  }, [loadShareLinks]);

  const handleInvite = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isOwner || !inviteEmail.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.upsertMember(boardId, {
        email: inviteEmail.trim(),
        role: inviteRole,
      });
      onMembersChange(res.members);
      setInviteEmail('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to invite member');
    } finally {
      setBusy(false);
    }
  };

  const handleChangeRole = async (userId: string, role: BoardRole) => {
    if (!isOwner) return;
    setError(null);
    try {
      const res = await api.upsertMember(boardId, { userId, role });
      onMembersChange(res.members);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update role');
    }
  };

  const handleRemoveMember = async (userId: string) => {
    if (!isOwner) return;
    setError(null);
    try {
      await api.removeMember(boardId, userId);
      onMembersChange(members.filter((m) => m.userId !== userId));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to remove member');
    }
  };

  const handleCreateShareLink = async () => {
    if (!isOwner) return;
    setBusy(true);
    setError(null);
    try {
      await api.createShareLink(boardId, shareRole, 24 * 7);
      await loadShareLinks();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create share link');
    } finally {
      setBusy(false);
    }
  };

  const handleRevokeShareLink = async (linkId: string) => {
    if (!isOwner) return;
    try {
      await api.revokeShareLink(boardId, linkId);
      setShareLinks((prev) => prev.filter((l) => l.id !== linkId));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to revoke link');
    }
  };

  const copyLink = async (link: ShareLinkDto) => {
    const url = `${window.location.origin}/share/${link.token}`;
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(url);
    } else {
      const ta = document.createElement('textarea');
      ta.value = url;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
    }
    setCopiedId(link.id);
    window.setTimeout(() => setCopiedId(null), 1800);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4 backdrop-blur-xs">
      <div className="w-full max-w-lg rounded-2xl border border-slate-200 bg-white shadow-2xl">
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
          <div>
            <h2 className="text-base font-bold text-slate-900">Share "{boardTitle}"</h2>
            <p className="text-xs text-slate-500">
              Permissions are strictly enforced on the server (REST & WebSocket).
            </p>
          </div>
          <button
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-800"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="max-h-[75vh] space-y-5 overflow-y-auto p-5">
          {error && (
            <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
              {error}
            </div>
          )}

          {isOwner && (
            <form onSubmit={handleInvite} className="space-y-2">
              <label className="flex items-center gap-1.5 text-xs font-semibold text-slate-700">
                <UserPlus className="h-3.5 w-3.5 text-indigo-600" />
                Add collaborator by email
              </label>
              <div className="flex gap-2">
                <input
                  type="email"
                  required
                  value={inviteEmail}
                  onChange={(e) => setInviteEmail(e.target.value)}
                  placeholder="teammate@company.com"
                  className="flex-1 rounded-lg border border-slate-300 px-3 py-1.5 text-sm outline-none focus:border-indigo-500"
                />
                <select
                  value={inviteRole}
                  onChange={(e) => setInviteRole(e.target.value as BoardRole)}
                  className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm outline-none"
                >
                  <option value="editor">Editor</option>
                  <option value="commenter">Commenter</option>
                  <option value="viewer">Viewer</option>
                  <option value="owner">Owner</option>
                </select>
                <button
                  type="submit"
                  disabled={busy}
                  className="rounded-lg bg-indigo-600 px-3.5 py-1.5 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
                >
                  Invite
                </button>
              </div>
            </form>
          )}

          <div>
            <h3 className="mb-2 flex items-center gap-1.5 text-xs font-semibold text-slate-700">
              <Users className="h-3.5 w-3.5 text-slate-500" />
              Board Members ({members.length})
            </h3>
            <ul className="divide-y divide-slate-100 rounded-xl border border-slate-200">
              {members.map((m) => (
                <li key={m.userId} className="flex items-center justify-between gap-2 px-3 py-2.5">
                  <div className="flex min-w-0 items-center gap-2.5">
                    <span
                      style={{ backgroundColor: m.avatarColor }}
                      className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-xs font-bold text-white"
                    >
                      {m.name.slice(0, 1).toUpperCase()}
                    </span>
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium text-slate-900">{m.name}</p>
                      <p className="truncate text-xs text-slate-500">{m.email}</p>
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5">
                    {isOwner ? (
                      <>
                        <select
                          value={m.role}
                          onChange={(e) => handleChangeRole(m.userId, e.target.value as BoardRole)}
                          className="rounded-md border border-slate-200 bg-slate-50 px-2 py-1 text-xs font-medium text-slate-700"
                        >
                          <option value="owner">Owner</option>
                          <option value="editor">Editor</option>
                          <option value="commenter">Commenter</option>
                          <option value="viewer">Viewer</option>
                        </select>
                        <button
                          onClick={() => handleRemoveMember(m.userId)}
                          className="rounded-md p-1 text-slate-400 hover:bg-red-50 hover:text-red-600"
                          title="Remove member"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </>
                    ) : (
                      <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-medium capitalize text-slate-700">
                        {m.role}
                      </span>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          </div>

          {isOwner && (
            <div className="space-y-3 border-t border-slate-200 pt-4">
              <div className="flex items-center justify-between">
                <h3 className="flex items-center gap-1.5 text-xs font-semibold text-slate-700">
                  <Link2 className="h-3.5 w-3.5 text-indigo-600" />
                  Share Links
                </h3>
                <div className="flex items-center gap-2">
                  <select
                    value={shareRole}
                    onChange={(e) => setShareRole(e.target.value as ShareLinkRole)}
                    className="rounded-lg border border-slate-300 bg-white px-2 py-1 text-xs"
                  >
                    <option value="editor">Can edit</option>
                    <option value="commenter">Can comment</option>
                    <option value="viewer">Can view</option>
                  </select>
                  <button
                    onClick={handleCreateShareLink}
                    disabled={busy}
                    className="rounded-lg bg-slate-900 px-3 py-1 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
                  >
                    Create Link
                  </button>
                </div>
              </div>

              {shareLinks.length === 0 ? (
                <p className="text-xs text-slate-500">No active share links yet.</p>
              ) : (
                <ul className="space-y-2">
                  {shareLinks.map((link) => (
                    <li
                      key={link.id}
                      className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs"
                    >
                      <div className="min-w-0">
                        <span className="inline-block rounded bg-indigo-100 px-1.5 py-0.5 text-[10px] font-semibold uppercase text-indigo-700">
                          {link.role}
                        </span>
                        <span className="ml-2 truncate font-mono text-slate-600">
                          /share/{link.token.slice(0, 10)}...
                        </span>
                      </div>
                      <div className="flex shrink-0 items-center gap-1">
                        <button
                          onClick={() => copyLink(link)}
                          className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white px-2 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100"
                        >
                          {copiedId === link.id ? (
                            <>
                              <Check className="h-3 w-3 text-emerald-600" /> Copied
                            </>
                          ) : (
                            <>
                              <Copy className="h-3 w-3" /> Copy
                            </>
                          )}
                        </button>
                        <button
                          onClick={() => handleRevokeShareLink(link.id)}
                          className="rounded-md p-1 text-slate-400 hover:bg-red-50 hover:text-red-600"
                          title="Revoke link"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
