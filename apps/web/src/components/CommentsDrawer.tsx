import type { BoardObject, BoardRole } from '@mirro/shared';
import { CheckCircle2, MessageSquare, Reply, Send, Trash2, X } from 'lucide-react';
import { useMemo, useState } from 'react';
import { api, type BoardMemberDto, type CommentDto } from '../lib/api';

interface CommentsDrawerProps {
  boardId: string;
  currentUserId: string;
  role: BoardRole;
  canComment: boolean;
  members: BoardMemberDto[];
  objects: BoardObject[];
  selectedIds: string[];
  comments: CommentDto[];
  onRefresh: () => Promise<void>;
  onSelectObject: (objectId: string) => void;
  onClose: () => void;
}

export function CommentsDrawer({
  boardId,
  currentUserId,
  role,
  canComment,
  members,
  objects,
  selectedIds,
  comments,
  onRefresh,
  onSelectObject,
  onClose,
}: CommentsDrawerProps) {
  const [filterMode, setFilterMode] = useState<'all' | 'selected'>('all');
  const [showResolved, setShowResolved] = useState(false);
  const [draft, setDraft] = useState('');
  const [mentionedIds, setMentionedIds] = useState<string[]>([]);
  const [replyingToId, setReplyingToId] = useState<string | null>(null);
  const [replyDraft, setReplyDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const activeObjectId = selectedIds.length === 1 ? selectedIds[0]! : null;
  const objectById = useMemo(() => new Map(objects.map((o) => [o.id, o])), [objects]);

  // Detect active `@query` at end of composer for mention autocomplete
  const mentionQuery = useMemo(() => {
    const m = draft.match(/@([a-zA-Z0-9._-]*)$/);
    return m ? m[1]!.toLowerCase() : null;
  }, [draft]);

  const mentionSuggestions = useMemo(() => {
    if (mentionQuery === null) return [];
    return members.filter(
      (m) =>
        m.name.toLowerCase().includes(mentionQuery) ||
        m.email.toLowerCase().includes(mentionQuery),
    );
  }, [members, mentionQuery]);

  const insertMention = (member: BoardMemberDto) => {
    setDraft((prev) => prev.replace(/@([a-zA-Z0-9._-]*)$/, `@${member.name} `));
    setMentionedIds((prev) => (prev.includes(member.userId) ? prev : [...prev, member.userId]));
  };

  const { roots, repliesByParent } = useMemo(() => {
    const replyMap = new Map<string, CommentDto[]>();
    const rootList: CommentDto[] = [];

    for (const c of comments) {
      if (c.parentId) {
        const arr = replyMap.get(c.parentId) ?? [];
        arr.push(c);
        replyMap.set(c.parentId, arr);
      } else {
        rootList.push(c);
      }
    }

    const filtered = rootList.filter((c) => {
      if (!showResolved && c.resolved) return false;
      if (filterMode === 'selected' && activeObjectId && c.objectId !== activeObjectId) return false;
      return true;
    });

    return { roots: filtered, repliesByParent: replyMap };
  }, [comments, filterMode, activeObjectId, showResolved]);

  const handlePost = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canComment || !draft.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      await api.createComment(boardId, {
        objectId: activeObjectId,
        body: draft.trim(),
        mentionedUserIds: mentionedIds,
      });
      setDraft('');
      setMentionedIds([]);
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to post comment');
    } finally {
      setBusy(false);
    }
  };

  const handleReply = async (parentId: string) => {
    if (!canComment || !replyDraft.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      await api.createComment(boardId, {
        parentId,
        body: replyDraft.trim(),
      });
      setReplyDraft('');
      setReplyingToId(null);
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to post reply');
    } finally {
      setBusy(false);
    }
  };

  const handleToggleResolve = async (comment: CommentDto) => {
    if (!canComment) return;
    try {
      await api.patchComment(boardId, comment.id, { resolved: !comment.resolved });
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update thread');
    }
  };

  const handleDelete = async (commentId: string) => {
    try {
      await api.deleteComment(boardId, commentId);
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete comment');
    }
  };

  return (
    <aside className="fixed top-14 right-0 bottom-0 z-30 flex w-96 flex-col border-l border-slate-200 bg-white shadow-xl">
      <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
        <div className="flex items-center gap-2 font-semibold text-slate-900">
          <MessageSquare className="h-4 w-4 text-indigo-600" />
          <span>Comments ({comments.filter((c) => !c.parentId && !c.resolved).length})</span>
        </div>
        <button
          onClick={onClose}
          className="rounded-lg p-1 text-slate-500 hover:bg-slate-100 hover:text-slate-800"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {/* Filter bar */}
      <div className="flex items-center justify-between border-b border-slate-100 px-3 py-2 text-xs">
        <div className="flex gap-1 rounded-lg bg-slate-100 p-0.5">
          <button
            onClick={() => setFilterMode('all')}
            className={`rounded-md px-2.5 py-1 font-medium ${
              filterMode === 'all' ? 'bg-white text-slate-900 shadow-2xs' : 'text-slate-600'
            }`}
          >
            All
          </button>
          <button
            disabled={!activeObjectId}
            onClick={() => setFilterMode('selected')}
            className={`rounded-md px-2.5 py-1 font-medium disabled:opacity-40 ${
              filterMode === 'selected' ? 'bg-white text-slate-900 shadow-2xs' : 'text-slate-600'
            }`}
          >
            Selected Object
          </button>
        </div>
        <label className="flex cursor-pointer items-center gap-1.5 text-slate-600">
          <input
            type="checkbox"
            checked={showResolved}
            onChange={(e) => setShowResolved(e.target.checked)}
            className="rounded border-slate-300"
          />
          Resolved
        </label>
      </div>

      {/* Composer */}
      {canComment ? (
        <form onSubmit={handlePost} className="relative border-b border-slate-200 p-3">
          <div className="mb-1.5 flex items-center justify-between text-[11px] text-slate-500">
            <span>
              {activeObjectId
                ? `Anchored to: ${objectById.get(activeObjectId)?.text?.slice(0, 28) || objectById.get(activeObjectId)?.type || 'Selected object'}`
                : 'General board comment (select an object to pin)'}
            </span>
            <span>Type @ to mention</span>
          </div>
          <textarea
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            rows={2}
            placeholder="Add a comment... Use @name to notify teammates"
            className="w-full resize-none rounded-lg border border-slate-300 p-2 text-xs outline-none focus:border-indigo-500"
          />
          {mentionSuggestions.length > 0 && (
            <div className="absolute right-3 left-3 z-40 mt-1 max-h-36 overflow-y-auto rounded-lg border border-slate-200 bg-white p-1 shadow-lg">
              {mentionSuggestions.map((m) => (
                <button
                  key={m.userId}
                  type="button"
                  onClick={() => insertMention(m)}
                  className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs hover:bg-indigo-50"
                >
                  <span
                    style={{ backgroundColor: m.avatarColor }}
                    className="flex h-5 w-5 items-center justify-center rounded-full text-[10px] font-bold text-white"
                  >
                    {m.name.slice(0, 1).toUpperCase()}
                  </span>
                  <span className="font-semibold text-slate-800">{m.name}</span>
                  <span className="truncate text-slate-400">{m.email}</span>
                </button>
              ))}
            </div>
          )}
          <div className="mt-2 flex justify-end">
            <button
              type="submit"
              disabled={busy || !draft.trim()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-40"
            >
              <Send className="h-3 w-3" />
              Post
            </button>
          </div>
        </form>
      ) : (
        <div className="border-b border-slate-200 bg-slate-50 px-4 py-2.5 text-xs text-slate-500">
          View-only role — commenting requires Commenter, Editor, or Owner access.
        </div>
      )}

      {error && (
        <div className="mx-3 mt-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
          {error}
        </div>
      )}

      {/* Threads */}
      <div className="flex-1 space-y-3 overflow-y-auto p-3">
        {roots.length === 0 ? (
          <div className="rounded-xl border border-dashed border-slate-200 p-6 text-center text-xs text-slate-500">
            No open comment threads yet.
          </div>
        ) : (
          roots.map((thread) => {
            const replies = repliesByParent.get(thread.id) ?? [];
            const targetObj = thread.objectId ? objectById.get(thread.objectId) : null;
            const canDelete = thread.authorId === currentUserId || role === 'owner';

            return (
              <div
                key={thread.id}
                className={`rounded-xl border p-3 ${
                  thread.resolved
                    ? 'border-emerald-200 bg-emerald-50/40'
                    : 'border-slate-200 bg-white'
                }`}
              >
                {targetObj && (
                  <button
                    onClick={() => onSelectObject(targetObj.id)}
                    className="mb-2 inline-flex max-w-full items-center gap-1 truncate rounded-md bg-indigo-50 px-2 py-0.5 text-[11px] font-medium text-indigo-700 hover:bg-indigo-100"
                  >
                    Pinned to {targetObj.type}: {targetObj.text.slice(0, 32) || targetObj.id}
                  </button>
                )}

                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span
                      style={{ backgroundColor: thread.authorAvatarColor }}
                      className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[10px] font-bold text-white"
                    >
                      {thread.authorName.slice(0, 1).toUpperCase()}
                    </span>
                    <div>
                      <p className="text-xs font-semibold text-slate-900">{thread.authorName}</p>
                      <p className="text-[10px] text-slate-400">
                        {new Date(thread.createdAt).toLocaleTimeString()}
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-1">
                    {canComment && (
                      <button
                        onClick={() => handleToggleResolve(thread)}
                        title={thread.resolved ? 'Reopen thread' : 'Resolve thread'}
                        className={`rounded-md p-1 ${
                          thread.resolved
                            ? 'text-emerald-600 hover:bg-emerald-100'
                            : 'text-slate-400 hover:bg-slate-100 hover:text-emerald-600'
                        }`}
                      >
                        <CheckCircle2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                    {canDelete && (
                      <button
                        onClick={() => handleDelete(thread.id)}
                        title="Delete thread"
                        className="rounded-md p-1 text-slate-400 hover:bg-red-50 hover:text-red-600"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                </div>

                <p className="mt-2 whitespace-pre-wrap text-xs text-slate-800">{thread.body}</p>

                {/* Replies */}
                {replies.length > 0 && (
                  <div className="mt-2.5 space-y-2 border-l-2 border-slate-200 pl-2.5">
                    {replies.map((r) => (
                      <div key={r.id} className="text-xs">
                        <div className="flex items-center justify-between">
                          <span className="font-semibold text-slate-800">{r.authorName}</span>
                          <span className="text-[10px] text-slate-400">
                            {new Date(r.createdAt).toLocaleTimeString()}
                          </span>
                        </div>
                        <p className="mt-0.5 whitespace-pre-wrap text-slate-700">{r.body}</p>
                      </div>
                    ))}
                  </div>
                )}

                {canComment && (
                  <div className="mt-2.5">
                    {replyingToId === thread.id ? (
                      <div className="flex gap-1.5">
                        <input
                          autoFocus
                          value={replyDraft}
                          onChange={(e) => setReplyDraft(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') void handleReply(thread.id);
                            if (e.key === 'Escape') setReplyingToId(null);
                          }}
                          placeholder="Write a reply..."
                          className="flex-1 rounded-lg border border-slate-300 px-2 py-1 text-xs outline-none focus:border-indigo-500"
                        />
                        <button
                          onClick={() => void handleReply(thread.id)}
                          disabled={busy || !replyDraft.trim()}
                          className="rounded-lg bg-indigo-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-40"
                        >
                          Reply
                        </button>
                      </div>
                    ) : (
                      <button
                        onClick={() => {
                          setReplyingToId(thread.id);
                          setReplyDraft('');
                        }}
                        className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-500 hover:text-indigo-600"
                      >
                        <Reply className="h-3 w-3" />
                        Reply
                      </button>
                    )}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </aside>
  );
}
