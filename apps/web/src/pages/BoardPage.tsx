import { canCommentBoard, canEditBoard, type BoardObject, type BoardRole } from '@mirro/shared';
import {
  ArrowLeft,
  ArrowUpRight,
  Circle,
  Copy,
  Download,
  Frame,
  Hand,
  History,
  LayoutTemplate,
  Maximize2,
  MessageSquare,
  Minus,
  MousePointer2,
  Plus,
  Redo2,
  Share2,
  Sparkles,
  Square,
  StickyNote,
  Trash2,
  Type,
  Undo2,
  Wifi,
  WifiOff,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
  BoardCanvas,
  type BoardCanvasHandle,
  type CanvasTool,
} from '../canvas/BoardCanvas';
import { AiFacilitatorDrawer } from '../components/AiFacilitatorDrawer';
import { CommentsDrawer } from '../components/CommentsDrawer';
import { NotificationsPopover } from '../components/NotificationsPopover';
import { ShareModal } from '../components/ShareModal';
import { VersionHistoryDrawer } from '../components/VersionHistoryDrawer';
import {
  api,
  type AiJobDto,
  type BoardMemberDto,
  type BoardSummaryDto,
  type CommentDto,
  type NotificationDto,
} from '../lib/api';
import { exportBoardAsPdf, exportBoardAsPng, exportBoardAsSvg } from '../lib/exporters';
import { BOARD_TEMPLATES, buildTemplateOps, type BoardTemplate } from '../lib/templates';
import {
  BoardSyncClient,
  type ConnectionStatus,
  type PeerPresence,
} from '../lib/yjsClient';
import { useAuthStore } from '../store/authStore';

const COLOR_SWATCHES = [
  { fill: '#FEF08A', stroke: '#EAB308', label: 'Yellow' },
  { fill: '#DBEAFE', stroke: '#3B82F6', label: 'Blue' },
  { fill: '#DCFCE7', stroke: '#22C55E', label: 'Green' },
  { fill: '#FCE7F3', stroke: '#EC4899', label: 'Pink' },
  { fill: '#EDE9FE', stroke: '#8B5CF6', label: 'Violet' },
  { fill: '#FFEDD5', stroke: '#F97316', label: 'Orange' },
  { fill: '#F8FAFC', stroke: '#64748B', label: 'Slate' },
];

type ActiveDrawer = 'none' | 'history' | 'comments' | 'ai';

export function BoardPage() {
  const { boardId } = useParams<{ boardId: string }>();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();

  const { user, token, hydrate } = useAuthStore();

  const canvasRef = useRef<BoardCanvasHandle | null>(null);
  const syncRef = useRef<BoardSyncClient | null>(null);
  const [syncClient, setSyncClient] = useState<BoardSyncClient | null>(null);

  const [board, setBoard] = useState<BoardSummaryDto | null>(null);
  const [role, setRole] = useState<BoardRole>('viewer');
  const [members, setMembers] = useState<BoardMemberDto[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loadingBoard, setLoadingBoard] = useState(true);

  const [objects, setObjects] = useState<BoardObject[]>([]);
  const [peers, setPeers] = useState<PeerPresence[]>([]);
  const [status, setStatus] = useState<ConnectionStatus>('connecting');
  const [manualOffline, setManualOffline] = useState(false);
  const [canUndo, setCanUndo] = useState(false);
  const [canRedo, setCanRedo] = useState(false);

  const [comments, setComments] = useState<CommentDto[]>([]);
  const [notifications, setNotifications] = useState<NotificationDto[]>([]);
  const [unreadNotifications, setUnreadNotifications] = useState(0);
  const [aiJobs, setAiJobs] = useState<AiJobDto[]>([]);

  const [tool, setTool] = useState<CanvasTool>('select');
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [zoom, setZoom] = useState(1);

  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState('');

  const [activeDrawer, setActiveDrawer] = useState<ActiveDrawer>('none');
  const [showShare, setShowShare] = useState(false);
  const [showExportMenu, setShowExportMenu] = useState(false);
  const [showTemplateMenu, setShowTemplateMenu] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  const canEdit = canEditBoard(role);
  const canComment = canCommentBoard(role);

  const flashToast = useCallback((msg: string) => {
    setToast(msg);
    window.setTimeout(() => {
      setToast((curr) => (curr === msg ? null : curr));
    }, 3200);
  }, []);

  const refreshComments = useCallback(async () => {
    if (!boardId) return;
    try {
      const res = await api.listComments(boardId);
      setComments(res.comments);
    } catch {
      // ignore transient error
    }
  }, [boardId]);

  const refreshNotifications = useCallback(async () => {
    try {
      const res = await api.listNotifications();
      setNotifications(res.notifications);
      setUnreadNotifications(res.unreadCount);
    } catch {
      // ignore
    }
  }, []);

  const refreshAiJobs = useCallback(async () => {
    if (!boardId) return;
    try {
      const res = await api.listAiJobs(boardId);
      setAiJobs(res.jobs);
    } catch {
      // ignore
    }
  }, [boardId]);

  const commentCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const c of comments) {
      if (c.objectId && !c.parentId && !c.resolved) {
        counts.set(c.objectId, (counts.get(c.objectId) ?? 0) + 1);
      }
    }
    return counts;
  }, [comments]);

  const openThreadCount = useMemo(
    () => comments.filter((c) => !c.parentId && !c.resolved).length,
    [comments],
  );

  const upsertAiJob = useCallback((incoming: AiJobDto) => {
    setAiJobs((prev) => {
      const idx = prev.findIndex((j) => j.id === incoming.id);
      if (idx === -1) return [incoming, ...prev];
      const existing = prev[idx]!;
      // Ignore stale queued response arriving after newer processing/completed WS progress
      if (
        (existing.status === 'completed' || existing.status === 'failed') &&
        incoming.status === 'queued'
      ) {
        return prev;
      }
      const next = [...prev];
      next[idx] = incoming;
      return next;
    });
  }, []);

  const activeAiJob = useMemo(
    () => aiJobs.find((j) => j.status === 'queued' || j.status === 'processing') ?? null,
    [aiJobs],
  );

  // Support direct ?token=<jwt> auth (handy for automated multi-browser tests!)
  const queryToken = searchParams.get('token');
  useEffect(() => {
    if (queryToken) {
      void hydrate(queryToken);
    } else {
      void hydrate();
    }
  }, [queryToken, hydrate]);

  const userId = user?.id;
  const userName = user?.name;
  const userAvatarColor = user?.avatarColor;

  // Fetch board metadata + comments + notifications + AI jobs, then connect Yjs CRDT sync client
  useEffect(() => {
    if (!boardId || !token || !userId || !userName) return;
    let cancelled = false;
    setLoadingBoard(true);
    setLoadError(null);

    api
      .getBoard(boardId)
      .then((res) => {
        if (cancelled) return;
        setBoard(res.board);
        setTitleDraft(res.board.title);
        setRole(res.role);
        setMembers(res.members);

        void refreshComments();
        void refreshNotifications();
        void refreshAiJobs();

        const client = new BoardSyncClient({
          boardId,
          token,
          role: res.role,
          user: {
            id: userId,
            name: userName,
            avatarColor: userAvatarColor ?? '#4F46E5',
          },
          callbacks: {
            onObjectsChange: (nextObjs) => {
              setObjects(nextObjs);
              const existingIds = new Set(nextObjs.map((o) => o.id));
              setSelectedIds((prev) => {
                if (prev.length === 0) return prev;
                const filtered = prev.filter((id) => existingIds.has(id));
                return filtered.length === prev.length ? prev : filtered;
              });
            },
            onPeersChange: (nextPeers) => setPeers(nextPeers),
            onStatusChange: (nextStatus) => setStatus(nextStatus),
            onUndoStateChange: (u, r) => {
              setCanUndo(u);
              setCanRedo(r);
            },
            onError: (_code, msg) => flashToast(msg),
            onEvent: (rawEvent) => {
              const ev = rawEvent as { type?: string; job?: AiJobDto } | null;
              if (!ev?.type) return;
              if (ev.type.startsWith('comment:')) {
                void refreshComments();
                void refreshNotifications();
              } else if (ev.type === 'ai:progress' && ev.job) {
                const incoming = ev.job;
                upsertAiJob(incoming);
                if (incoming.status === 'completed' && !incoming.revertedAt) {
                  flashToast(`AI ${incoming.type} complete — press Ctrl+Z to undo`);
                } else if (incoming.status === 'failed') {
                  flashToast(`AI ${incoming.type} failed: ${incoming.error ?? 'error'}`);
                }
              }
            },
          },
        });
        syncRef.current = client;
        setSyncClient(client);
        setLoadingBoard(false);
      })
      .catch((err) => {
        if (cancelled) return;
        setLoadError(err instanceof Error ? err.message : 'Unable to load board');
        setLoadingBoard(false);
      });

    return () => {
      cancelled = true;
      syncRef.current?.destroy();
      syncRef.current = null;
      setSyncClient(null);
    };
  }, [
    boardId,
    token,
    userId,
    userName,
    userAvatarColor,
    flashToast,
    refreshComments,
    refreshNotifications,
    refreshAiJobs,
    upsertAiJob,
  ]);

  const handleRenameSubmit = async () => {
    setEditingTitle(false);
    if (!board || !canEdit) return;
    const trimmed = titleDraft.trim();
    if (!trimmed || trimmed === board.title) {
      setTitleDraft(board.title);
      return;
    }
    try {
      const res = await api.renameBoard(board.id, trimmed);
      setBoard(res.board);
      setTitleDraft(res.board.title);
    } catch {
      setTitleDraft(board.title);
    }
  };

  const toggleOfflineMode = () => {
    const next = !manualOffline;
    setManualOffline(next);
    syncRef.current?.setManualOffline(next);
    flashToast(
      next
        ? 'Offline mode active — local edits queue in IndexedDB and merge on reconnect'
        : 'Reconnecting & merging edits...',
    );
  };

  const applySwatch = (fill: string, stroke: string) => {
    if (!canEdit || !syncRef.current || selectedIds.length === 0) return;
    syncRef.current.applyBatch(
      selectedIds.map((id) => ({
        op: 'patch',
        id,
        patch: { color: fill, strokeColor: stroke },
      })),
    );
    syncRef.current.stopUndoCapture();
  };

  const adjustFontSize = (delta: number) => {
    if (!canEdit || !syncRef.current || selectedIds.length === 0) return;
    const byId = new Map(objects.map((o) => [o.id, o]));
    const ops = selectedIds
      .map((id) => byId.get(id))
      .filter((o): o is BoardObject => Boolean(o))
      .map((o) => ({
        op: 'patch' as const,
        id: o.id,
        patch: { fontSize: Math.max(10, Math.min(48, (o.fontSize ?? 16) + delta)) },
      }));
    syncRef.current.applyBatch(ops);
    syncRef.current.stopUndoCapture();
  };

  const insertTemplate = (templateId: BoardTemplate['id']) => {
    setShowTemplateMenu(false);
    if (!canEdit || !syncRef.current) return;
    const center = canvasRef.current?.getViewportCenter() ?? { x: 0, y: 0 };
    const ops = buildTemplateOps(templateId, center.x, center.y, user?.id);
    syncRef.current.applyBatch(ops);
    syncRef.current.stopUndoCapture();
    window.setTimeout(() => canvasRef.current?.fitToContent(), 50);
    flashToast('Template inserted (Ctrl+Z to undo)');
  };

  const handleExport = async (format: 'png' | 'svg' | 'pdf') => {
    setShowExportMenu(false);
    const name = board?.title ?? 'mirro-board';
    try {
      if (format === 'png') await exportBoardAsPng(objects, name);
      else if (format === 'svg') exportBoardAsSvg(objects, name);
      else exportBoardAsPdf(objects, name);
      flashToast(`Exported as ${format.toUpperCase()}`);
    } catch (err) {
      flashToast(err instanceof Error ? err.message : 'Export failed');
    }
  };

  const toggleDrawer = (target: ActiveDrawer) => {
    setActiveDrawer((curr) => (curr === target ? 'none' : target));
  };

  if (!token && !searchParams.get('token')) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50 p-6">
        <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center shadow-sm">
          <p className="text-sm font-medium text-slate-700">Please sign in to access this board.</p>
          <button
            onClick={() => navigate(`/login?redirect=${encodeURIComponent(`/boards/${boardId}`)}`)}
            className="mt-4 rounded-xl bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700"
          >
            Sign In
          </button>
        </div>
      </div>
    );
  }

  if (loadError) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50 p-6">
        <div className="max-w-md rounded-2xl border border-red-200 bg-white p-8 text-center shadow-sm">
          <h2 className="text-lg font-bold text-slate-900">Unable to open board</h2>
          <p className="mt-2 text-sm text-red-600">{loadError}</p>
          <Link
            to="/"
            className="mt-5 inline-flex items-center gap-1.5 rounded-xl bg-slate-900 px-4 py-2 text-sm font-semibold text-white hover:bg-slate-800"
          >
            <ArrowLeft className="h-4 w-4" />
            Back to Dashboard
          </Link>
        </div>
      </div>
    );
  }

  const tools: Array<{
    id: CanvasTool;
    label: string;
    shortcut: string;
    icon: React.ComponentType<{ className?: string }>;
    editRequired?: boolean;
  }> = [
    { id: 'select', label: 'Select', shortcut: 'V', icon: MousePointer2 },
    { id: 'pan', label: 'Pan', shortcut: 'H', icon: Hand },
    { id: 'sticky', label: 'Sticky Note', shortcut: 'S', icon: StickyNote, editRequired: true },
    { id: 'rect', label: 'Rectangle', shortcut: 'R', icon: Square, editRequired: true },
    { id: 'ellipse', label: 'Ellipse', shortcut: 'O', icon: Circle, editRequired: true },
    { id: 'text', label: 'Text', shortcut: 'T', icon: Type, editRequired: true },
    { id: 'connector', label: 'Connector', shortcut: 'C', icon: ArrowUpRight, editRequired: true },
    { id: 'frame', label: 'Frame', shortcut: 'F', icon: Frame, editRequired: true },
  ];

  const statusBadge =
    status === 'online'
      ? { color: 'bg-emerald-50 text-emerald-700 border-emerald-200', text: 'Online', Icon: Wifi }
      : status === 'syncing' || status === 'connecting'
        ? { color: 'bg-amber-50 text-amber-700 border-amber-200', text: 'Syncing...', Icon: Wifi }
        : { color: 'bg-rose-50 text-rose-700 border-rose-200', text: 'Offline', Icon: WifiOff };

  return (
    <div className="relative flex h-screen w-screen flex-col overflow-hidden bg-slate-50">
      {/* Top Bar */}
      <header className="z-20 flex h-14 shrink-0 items-center justify-between border-b border-slate-200 bg-white/95 px-3 backdrop-blur-xs">
        <div className="flex min-w-0 items-center gap-2.5">
          <Link
            to="/"
            className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-900"
            title="Back to Dashboard"
          >
            <ArrowLeft className="h-4 w-4" />
          </Link>

          {editingTitle && canEdit ? (
            <input
              autoFocus
              value={titleDraft}
              onChange={(e) => setTitleDraft(e.target.value)}
              onBlur={handleRenameSubmit}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void handleRenameSubmit();
                if (e.key === 'Escape') {
                  setTitleDraft(board?.title ?? '');
                  setEditingTitle(false);
                }
              }}
              className="rounded-lg border border-indigo-500 px-2 py-1 text-sm font-bold text-slate-900 outline-none"
            />
          ) : (
            <button
              onClick={() => canEdit && setEditingTitle(true)}
              className="truncate rounded-lg px-2 py-1 text-sm font-bold text-slate-900 hover:bg-slate-100"
              title={canEdit ? 'Click to rename' : undefined}
            >
              {loadingBoard ? 'Loading...' : board?.title ?? 'Mirro Board'}
            </button>
          )}

          <span
            data-testid="board-role-badge"
            className="rounded-full bg-slate-100 px-2.5 py-0.5 text-[11px] font-semibold capitalize text-slate-700"
          >
            {role}
          </span>

          <button
            onClick={toggleOfflineMode}
            data-testid="connection-status"
            title="Click to toggle offline mode and test offline CRDT merge"
            className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium transition ${statusBadge.color}`}
          >
            <statusBadge.Icon className="h-3 w-3" />
            {statusBadge.text}
          </button>

          {activeAiJob && (
            <button
              onClick={() => setActiveDrawer('ai')}
              className="hidden items-center gap-1.5 rounded-full border border-violet-200 bg-violet-50 px-2.5 py-0.5 text-xs font-medium text-violet-700 md:inline-flex"
            >
              <Sparkles className="h-3 w-3 animate-pulse" />
              AI {activeAiJob.type}: {activeAiJob.progress}%
            </button>
          )}
        </div>

        {/* Right Controls */}
        <div className="flex items-center gap-1.5">
          {/* Active Collaborators */}
          <div className="mr-1 hidden items-center -space-x-1.5 lg:flex" title="Live collaborators">
            {peers.slice(0, 6).map((peer) => (
              <span
                key={peer.clientId}
                style={{ backgroundColor: peer.color }}
                title={peer.name}
                className="flex h-7 w-7 items-center justify-center rounded-full border-2 border-white text-[11px] font-bold text-white shadow-xs"
              >
                {peer.name.slice(0, 1).toUpperCase()}
              </span>
            ))}
            {peers.length > 6 && (
              <span className="flex h-7 w-7 items-center justify-center rounded-full border-2 border-white bg-slate-200 text-[10px] font-bold text-slate-700">
                +{peers.length - 6}
              </span>
            )}
          </div>

          {/* AI Facilitator Toggle */}
          <button
            data-testid="btn-ai-drawer"
            onClick={() => toggleDrawer('ai')}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-semibold transition ${
              activeDrawer === 'ai'
                ? 'border-violet-300 bg-violet-50 text-violet-700'
                : 'border-violet-200 bg-gradient-to-r from-violet-50 to-indigo-50 text-violet-700 hover:from-violet-100 hover:to-indigo-100'
            }`}
          >
            <Sparkles className="h-3.5 w-3.5" />
            AI
          </button>

          {/* Comments Drawer Toggle */}
          <button
            data-testid="btn-comments-drawer"
            onClick={() => toggleDrawer('comments')}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-semibold transition ${
              activeDrawer === 'comments'
                ? 'border-indigo-300 bg-indigo-50 text-indigo-700'
                : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
            }`}
          >
            <MessageSquare className="h-3.5 w-3.5" />
            {openThreadCount > 0 ? openThreadCount : 'Comments'}
          </button>

          {/* Notifications Bell */}
          <NotificationsPopover
            notifications={notifications}
            unreadCount={unreadNotifications}
            onRefresh={refreshNotifications}
          />

          {/* Templates Dropdown */}
          {canEdit && (
            <div className="relative">
              <button
                onClick={() => {
                  setShowTemplateMenu((v) => !v);
                  setShowExportMenu(false);
                }}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                <LayoutTemplate className="h-3.5 w-3.5 text-indigo-600" />
                <span className="hidden sm:inline">Templates</span>
              </button>
              {showTemplateMenu && (
                <div className="absolute right-0 mt-1.5 w-64 rounded-xl border border-slate-200 bg-white p-1.5 shadow-xl">
                  {BOARD_TEMPLATES.map((tpl) => (
                    <button
                      key={tpl.id}
                      onClick={() => insertTemplate(tpl.id)}
                      className="w-full rounded-lg px-3 py-2 text-left hover:bg-indigo-50"
                    >
                      <p className="text-xs font-semibold text-slate-900">{tpl.name}</p>
                      <p className="mt-0.5 text-[11px] text-slate-500">{tpl.description}</p>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Export Dropdown */}
          <div className="relative">
            <button
              onClick={() => {
                setShowExportMenu((v) => !v);
                setShowTemplateMenu(false);
              }}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
            >
              <Download className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Export</span>
            </button>
            {showExportMenu && (
              <div className="absolute right-0 mt-1.5 w-40 rounded-xl border border-slate-200 bg-white p-1 shadow-xl">
                <button
                  onClick={() => void handleExport('png')}
                  className="w-full rounded-lg px-3 py-1.5 text-left text-xs font-medium text-slate-700 hover:bg-slate-100"
                >
                  Export PNG
                </button>
                <button
                  onClick={() => void handleExport('svg')}
                  className="w-full rounded-lg px-3 py-1.5 text-left text-xs font-medium text-slate-700 hover:bg-slate-100"
                >
                  Export SVG
                </button>
                <button
                  onClick={() => void handleExport('pdf')}
                  className="w-full rounded-lg px-3 py-1.5 text-left text-xs font-medium text-slate-700 hover:bg-slate-100"
                >
                  Export PDF
                </button>
              </div>
            )}
          </div>

          <button
            onClick={() => toggleDrawer('history')}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-semibold transition ${
              activeDrawer === 'history'
                ? 'border-indigo-300 bg-indigo-50 text-indigo-700'
                : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
            }`}
          >
            <History className="h-3.5 w-3.5" />
            <span className="hidden md:inline">History</span>
          </button>

          <button
            onClick={() => setShowShare(true)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white shadow-xs hover:bg-indigo-700"
          >
            <Share2 className="h-3.5 w-3.5" />
            Share
          </button>
        </div>
      </header>

      {/* Main Canvas Area */}
      <div className="relative flex-1 overflow-hidden">
        <BoardCanvas
          ref={canvasRef}
          syncClient={syncClient}
          objects={objects}
          peers={peers}
          canEdit={canEdit}
          tool={tool}
          onToolChange={setTool}
          selectedIds={selectedIds}
          onSelectionChange={setSelectedIds}
          onZoomChange={setZoom}
          commentCounts={commentCounts}
        />

        {/* Left Floating Tool Rail */}
        <div className="pointer-events-auto absolute top-4 left-4 z-20 flex flex-col gap-1 rounded-2xl border border-slate-200 bg-white/95 p-1.5 shadow-lg backdrop-blur-xs">
          {tools.map((t) => {
            const disabled = Boolean(t.editRequired && !canEdit);
            const active = tool === t.id;
            return (
              <button
                key={t.id}
                data-testid={`tool-${t.id}`}
                disabled={disabled}
                onClick={() => setTool(t.id)}
                title={`${t.label} (${t.shortcut})${disabled ? ' — View only' : ''}`}
                className={`flex h-9 w-9 items-center justify-center rounded-xl transition ${
                  active
                    ? 'bg-indigo-600 text-white shadow-xs'
                    : disabled
                      ? 'cursor-not-allowed text-slate-300'
                      : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                }`}
              >
                <t.icon className="h-4 w-4" />
              </button>
            );
          })}

          <div className="my-1 border-t border-slate-200" />

          <button
            data-testid="btn-undo"
            disabled={!canEdit || !canUndo}
            onClick={() => syncRef.current?.undo()}
            title="Undo (Ctrl+Z)"
            className="flex h-9 w-9 items-center justify-center rounded-xl text-slate-600 hover:bg-slate-100 disabled:cursor-not-allowed disabled:text-slate-300"
          >
            <Undo2 className="h-4 w-4" />
          </button>
          <button
            data-testid="btn-redo"
            disabled={!canEdit || !canRedo}
            onClick={() => syncRef.current?.redo()}
            title="Redo (Ctrl+Shift+Z)"
            className="flex h-9 w-9 items-center justify-center rounded-xl text-slate-600 hover:bg-slate-100 disabled:cursor-not-allowed disabled:text-slate-300"
          >
            <Redo2 className="h-4 w-4" />
          </button>
        </div>

        {/* Top-Center Floating Selection Properties Bar */}
        {canEdit && selectedIds.length > 0 && (
          <div className="pointer-events-auto absolute top-4 left-1/2 z-20 flex -translate-x-1/2 items-center gap-2 rounded-2xl border border-slate-200 bg-white/95 px-3 py-1.5 shadow-lg backdrop-blur-xs">
            <span className="text-xs font-semibold text-slate-500">
              {selectedIds.length} selected
            </span>
            <div className="h-4 w-px bg-slate-200" />
            <div className="flex items-center gap-1">
              {COLOR_SWATCHES.map((sw) => (
                <button
                  key={sw.label}
                  onClick={() => applySwatch(sw.fill, sw.stroke)}
                  title={sw.label}
                  style={{ backgroundColor: sw.fill, borderColor: sw.stroke }}
                  className="h-5 w-5 rounded-full border-2 transition hover:scale-110"
                />
              ))}
            </div>
            <div className="h-4 w-px bg-slate-200" />
            <button
              onClick={() => adjustFontSize(-2)}
              className="rounded-md px-1.5 py-0.5 text-xs font-bold text-slate-600 hover:bg-slate-100"
              title="Smaller text"
            >
              A-
            </button>
            <button
              onClick={() => adjustFontSize(2)}
              className="rounded-md px-1.5 py-0.5 text-xs font-bold text-slate-600 hover:bg-slate-100"
              title="Larger text"
            >
              A+
            </button>
            <div className="h-4 w-px bg-slate-200" />
            <button
              onClick={() => setActiveDrawer('comments')}
              className="rounded-lg p-1 text-slate-600 hover:bg-indigo-50 hover:text-indigo-600"
              title="Comment on selection"
            >
              <MessageSquare className="h-3.5 w-3.5" />
            </button>
            <button
              onClick={() => {
                window.dispatchEvent(
                  new KeyboardEvent('keydown', { key: 'd', ctrlKey: true, bubbles: true }),
                );
              }}
              className="rounded-lg p-1 text-slate-600 hover:bg-slate-100"
              title="Duplicate (Ctrl+D)"
            >
              <Copy className="h-3.5 w-3.5" />
            </button>
            <button
              onClick={() => {
                syncRef.current?.deleteObjects(selectedIds);
                syncRef.current?.stopUndoCapture();
                setSelectedIds([]);
              }}
              className="rounded-lg p-1 text-slate-600 hover:bg-red-50 hover:text-red-600"
              title="Delete (Del)"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {/* Bottom-Right Zoom & Object Count HUD */}
        <div className="pointer-events-auto absolute right-4 bottom-4 z-20 flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white/95 px-2.5 py-1.5 text-xs font-medium text-slate-700 shadow-lg backdrop-blur-xs">
          <span data-testid="object-count" className="pr-2 text-slate-500">
            {objects.length} objects
          </span>
          <div className="h-4 w-px bg-slate-200" />
          <button
            onClick={() => canvasRef.current?.zoomOut()}
            className="rounded-md p-1 hover:bg-slate-100"
            title="Zoom out"
          >
            <Minus className="h-3.5 w-3.5" />
          </button>
          <button
            onClick={() => canvasRef.current?.resetZoom()}
            className="w-11 rounded-md py-0.5 text-center font-semibold hover:bg-slate-100"
            title="Reset to 100%"
          >
            {Math.round(zoom * 100)}%
          </button>
          <button
            onClick={() => canvasRef.current?.zoomIn()}
            className="rounded-md p-1 hover:bg-slate-100"
            title="Zoom in"
          >
            <Plus className="h-3.5 w-3.5" />
          </button>
          <button
            onClick={() => canvasRef.current?.fitToContent()}
            className="rounded-md p-1 hover:bg-slate-100"
            title="Fit to content (Shift+1)"
          >
            <Maximize2 className="h-3.5 w-3.5" />
          </button>
        </div>

        {/* Toast Notification */}
        {toast && (
          <div className="pointer-events-none absolute bottom-16 left-1/2 z-40 -translate-x-1/2 rounded-xl bg-slate-900 px-4 py-2 text-xs font-medium text-white shadow-xl">
            {toast}
          </div>
        )}
      </div>

      {/* Slide-over Drawers & Modals */}
      {activeDrawer === 'history' && boardId && (
        <VersionHistoryDrawer
          boardId={boardId}
          canEdit={canEdit}
          onClose={() => setActiveDrawer('none')}
          onRestored={() => flashToast('Version restored and synced to all collaborators')}
        />
      )}

      {activeDrawer === 'comments' && boardId && user && (
        <CommentsDrawer
          boardId={boardId}
          currentUserId={user.id}
          role={role}
          canComment={canComment}
          members={members}
          objects={objects}
          selectedIds={selectedIds}
          comments={comments}
          onRefresh={async () => {
            await refreshComments();
            await refreshNotifications();
          }}
          onSelectObject={(id) => setSelectedIds([id])}
          onClose={() => setActiveDrawer('none')}
        />
      )}

      {activeDrawer === 'ai' && boardId && (
        <AiFacilitatorDrawer
          boardId={boardId}
          canEdit={canEdit}
          objects={objects}
          selectedIds={selectedIds}
          jobs={aiJobs}
          onRefreshJobs={refreshAiJobs}
          onJobQueued={upsertAiJob}
          onFitToContent={() => canvasRef.current?.fitToContent()}
          onClose={() => setActiveDrawer('none')}
        />
      )}

      {showShare && board && (
        <ShareModal
          boardId={board.id}
          boardTitle={board.title}
          currentRole={role}
          members={members}
          onMembersChange={setMembers}
          onClose={() => setShowShare(false)}
        />
      )}
    </div>
  );
}
