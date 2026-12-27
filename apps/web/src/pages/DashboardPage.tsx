import { FolderKanban, Layers, LogOut, Plus, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api, type BoardSummaryDto, type WorkspaceDto } from '../lib/api';
import { useAuthStore } from '../store/authStore';

export function DashboardPage() {
  const { user, logout } = useAuthStore();
  const navigate = useNavigate();

  const [workspaces, setWorkspaces] = useState<WorkspaceDto[]>([]);
  const [boards, setBoards] = useState<BoardSummaryDto[]>([]);
  const [activeWorkspaceId, setActiveWorkspaceId] = useState<string | 'all'>('all');
  const [newWorkspaceName, setNewWorkspaceName] = useState('');
  const [newBoardTitle, setNewBoardTitle] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [wsRes, bRes] = await Promise.all([api.listWorkspaces(), api.listBoards()]);
      setWorkspaces(wsRes.workspaces);
      setBoards(bRes.boards);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load workspaces');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const handleCreateWorkspace = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newWorkspaceName.trim()) return;
    setError(null);
    try {
      const { workspace } = await api.createWorkspace(newWorkspaceName.trim());
      setWorkspaces((prev) => [workspace, ...prev]);
      setActiveWorkspaceId(workspace.id);
      setNewWorkspaceName('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create workspace');
    }
  };

  const handleCreateBoard = async (e: React.FormEvent) => {
    e.preventDefault();
    const targetWsId =
      activeWorkspaceId !== 'all' ? activeWorkspaceId : workspaces[0]?.id;
    if (!targetWsId) {
      setError('Create a workspace first');
      return;
    }
    const title = newBoardTitle.trim() || 'Untitled Board';
    setError(null);
    try {
      const { board } = await api.createBoard(targetWsId, title);
      setNewBoardTitle('');
      navigate(`/boards/${board.id}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create board');
    }
  };

  const handleDeleteBoard = async (boardId: string) => {
    if (!window.confirm('Delete this board permanently?')) return;
    try {
      await api.deleteBoard(boardId);
      setBoards((prev) => prev.filter((b) => b.id !== boardId));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete board');
    }
  };

  const visibleBoards =
    activeWorkspaceId === 'all'
      ? boards
      : boards.filter((b) => b.workspaceId === activeWorkspaceId);

  return (
    <div className="flex min-h-screen bg-slate-50">
      {/* Sidebar */}
      <aside className="flex w-64 shrink-0 flex-col border-r border-slate-200 bg-white">
        <div className="flex items-center gap-2.5 border-b border-slate-200 px-5 py-4">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-indigo-600 text-white">
            <Layers className="h-4 w-4" />
          </div>
          <span className="text-lg font-bold tracking-tight text-slate-900">Mirro</span>
        </div>

        <div className="flex-1 overflow-y-auto p-3">
          <p className="mb-2 px-2 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
            Workspaces
          </p>
          <button
            onClick={() => setActiveWorkspaceId('all')}
            className={`mb-1 flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-sm font-medium transition ${
              activeWorkspaceId === 'all'
                ? 'bg-indigo-50 text-indigo-700'
                : 'text-slate-700 hover:bg-slate-100'
            }`}
          >
            <FolderKanban className="h-4 w-4" />
            All Boards ({boards.length})
          </button>

          <ul className="space-y-0.5">
            {workspaces.map((ws) => (
              <li key={ws.id}>
                <button
                  onClick={() => setActiveWorkspaceId(ws.id)}
                  className={`flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-left text-sm transition ${
                    activeWorkspaceId === ws.id
                      ? 'bg-indigo-50 font-semibold text-indigo-700'
                      : 'text-slate-700 hover:bg-slate-100'
                  }`}
                >
                  <span className="truncate">{ws.name}</span>
                  <span className="text-[10px] uppercase text-slate-400">{ws.role}</span>
                </button>
              </li>
            ))}
          </ul>

          <form onSubmit={handleCreateWorkspace} className="mt-4 flex gap-1.5 px-1">
            <input
              type="text"
              value={newWorkspaceName}
              onChange={(e) => setNewWorkspaceName(e.target.value)}
              placeholder="New workspace..."
              className="w-full rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs outline-none focus:border-indigo-500"
            />
            <button
              type="submit"
              className="rounded-lg bg-slate-900 p-1.5 text-white hover:bg-slate-800"
              title="Create workspace"
            >
              <Plus className="h-3.5 w-3.5" />
            </button>
          </form>
        </div>

        <div className="border-t border-slate-200 p-3">
          <div className="flex items-center justify-between gap-2 rounded-xl bg-slate-50 px-3 py-2">
            <div className="flex min-w-0 items-center gap-2">
              <span
                style={{ backgroundColor: user?.avatarColor ?? '#4F46E5' }}
                className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-xs font-bold text-white"
              >
                {user?.name?.slice(0, 1).toUpperCase() ?? 'U'}
              </span>
              <div className="min-w-0">
                <p className="truncate text-xs font-semibold text-slate-900">{user?.name}</p>
                <p className="truncate text-[11px] text-slate-500">{user?.email}</p>
              </div>
            </div>
            <button
              onClick={() => {
                logout();
                navigate('/login');
              }}
              className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-200 hover:text-slate-700"
              title="Sign out"
            >
              <LogOut className="h-4 w-4" />
            </button>
          </div>
        </div>
      </aside>

      {/* Main Content */}
      <main className="flex-1 p-8">
        <div className="mx-auto max-w-5xl">
          <div className="mb-6 flex flex-wrap items-center justify-between gap-4">
            <div>
              <h1 className="text-2xl font-bold tracking-tight text-slate-900">
                {activeWorkspaceId === 'all'
                  ? 'All Boards'
                  : workspaces.find((w) => w.id === activeWorkspaceId)?.name ?? 'Boards'}
              </h1>
              <p className="mt-0.5 text-sm text-slate-500">
                Collaborate live with zero-conflict CRDT sync, offline merging, and version history.
              </p>
            </div>

            <form onSubmit={handleCreateBoard} className="flex items-center gap-2">
              <input
                type="text"
                value={newBoardTitle}
                onChange={(e) => setNewBoardTitle(e.target.value)}
                placeholder="New board title..."
                className="w-56 rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-sm outline-none focus:border-indigo-500"
              />
              <button
                type="submit"
                className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-4 py-2 text-sm font-semibold text-white shadow-xs transition hover:bg-indigo-700"
              >
                <Plus className="h-4 w-4" />
                New Board
              </button>
            </form>
          </div>

          {error && (
            <div className="mb-4 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
              {error}
            </div>
          )}

          {loading ? (
            <div className="py-20 text-center text-sm text-slate-500">Loading boards...</div>
          ) : visibleBoards.length === 0 ? (
            <div className="rounded-2xl border-2 border-dashed border-slate-200 bg-white p-14 text-center">
              <Layers className="mx-auto mb-3 h-10 w-10 text-slate-300" />
              <h2 className="text-base font-semibold text-slate-800">No boards yet</h2>
              <p className="mt-1 text-sm text-slate-500">
                Create your first board above to launch the infinite whiteboard.
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {visibleBoards.map((board) => (
                <div
                  key={board.id}
                  className="group relative flex flex-col justify-between rounded-2xl border border-slate-200 bg-white p-5 shadow-xs transition hover:border-indigo-300 hover:shadow-md"
                >
                  <Link to={`/boards/${board.id}`} className="block flex-1">
                    <div className="mb-3 flex h-24 items-center justify-center rounded-xl bg-slate-50 bg-[radial-gradient(#cbd5e1_1px,transparent_1px)] [background-size:14px_14px] border border-slate-100">
                      <span className="rounded-lg bg-amber-100 px-3 py-1.5 text-xs font-medium text-amber-900 shadow-xs">
                        {board.title}
                      </span>
                    </div>
                    <h3 className="truncate text-base font-semibold text-slate-900 group-hover:text-indigo-700">
                      {board.title}
                    </h3>
                    <p className="mt-1 text-xs text-slate-500">
                      {board.workspaceName ? `${board.workspaceName} · ` : ''}
                      Updated {new Date(board.updatedAt).toLocaleDateString()}
                    </p>
                  </Link>

                  <div className="mt-4 flex items-center justify-between border-t border-slate-100 pt-3">
                    <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-[11px] font-semibold capitalize text-slate-700">
                      {board.role}
                    </span>
                    {board.role === 'owner' && (
                      <button
                        onClick={() => handleDeleteBoard(board.id)}
                        className="rounded-lg p-1 text-slate-400 opacity-0 transition hover:bg-red-50 hover:text-red-600 group-hover:opacity-100"
                        title="Delete board"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </main>
    </div>
  );
}
