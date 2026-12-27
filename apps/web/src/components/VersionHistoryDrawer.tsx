import { Clock, History, RotateCcw, Save, X } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { api, type BoardVersionDto } from '../lib/api';

interface VersionHistoryDrawerProps {
  boardId: string;
  canEdit: boolean;
  onClose: () => void;
  onRestored?: () => void;
}

export function VersionHistoryDrawer({
  boardId,
  canEdit,
  onClose,
  onRestored,
}: VersionHistoryDrawerProps) {
  const [versions, setVersions] = useState<BoardVersionDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [label, setLabel] = useState('');
  const [saving, setSaving] = useState(false);
  const [restoringId, setRestoringId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.listVersions(boardId);
      setVersions(res.versions);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load version history');
    } finally {
      setLoading(false);
    }
  }, [boardId]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleSaveSnapshot = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canEdit || saving) return;
    setSaving(true);
    setError(null);
    try {
      const name = label.trim() || `Checkpoint ${new Date().toLocaleTimeString()}`;
      await api.createVersion(boardId, name);
      setLabel('');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save version');
    } finally {
      setSaving(false);
    }
  };

  const handleRestore = async (versionId: string) => {
    if (!canEdit || restoringId) return;
    setRestoringId(versionId);
    setError(null);
    try {
      await api.restoreVersion(boardId, versionId);
      await load();
      onRestored?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to restore version');
    } finally {
      setRestoringId(null);
    }
  };

  return (
    <aside className="fixed top-14 right-0 bottom-0 z-30 flex w-80 flex-col border-l border-slate-200 bg-white shadow-xl">
      <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
        <div className="flex items-center gap-2 font-semibold text-slate-900">
          <History className="h-4 w-4 text-indigo-600" />
          <span>Version History</span>
        </div>
        <button
          onClick={onClose}
          className="rounded-lg p-1 text-slate-500 hover:bg-slate-100 hover:text-slate-800"
          aria-label="Close history"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {canEdit && (
        <form onSubmit={handleSaveSnapshot} className="border-b border-slate-200 p-3">
          <label className="mb-1.5 block text-xs font-medium text-slate-600">
            Save named checkpoint
          </label>
          <div className="flex gap-2">
            <input
              type="text"
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              placeholder="e.g. Before brainstorm clustering"
              className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-sm outline-none focus:border-indigo-500"
            />
            <button
              type="submit"
              disabled={saving}
              className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
            >
              <Save className="h-3.5 w-3.5" />
              Save
            </button>
          </div>
        </form>
      )}

      {error && (
        <div className="mx-3 mt-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
          {error}
        </div>
      )}

      <div className="flex-1 overflow-y-auto p-3">
        {loading ? (
          <p className="py-8 text-center text-xs text-slate-500">Loading checkpoints...</p>
        ) : versions.length === 0 ? (
          <div className="rounded-xl border border-dashed border-slate-200 p-6 text-center">
            <Clock className="mx-auto mb-2 h-6 w-6 text-slate-400" />
            <p className="text-xs font-medium text-slate-700">No saved versions yet</p>
            <p className="mt-1 text-xs text-slate-500">
              Save a checkpoint anytime. Restoring syncs cleanly to everyone via forward CRDT ops.
            </p>
          </div>
        ) : (
          <ul className="space-y-2.5">
            {versions.map((v) => (
              <li
                key={v.id}
                className="rounded-xl border border-slate-200 bg-slate-50/70 p-3 transition hover:border-slate-300"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-semibold text-slate-900">{v.label}</p>
                    <p className="mt-0.5 text-xs text-slate-500">
                      {new Date(v.createdAt).toLocaleString()}
                    </p>
                  </div>
                  <span
                    className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase ${
                      v.isAuto
                        ? 'bg-slate-200 text-slate-700'
                        : 'bg-indigo-100 text-indigo-700'
                    }`}
                  >
                    {v.isAuto ? 'Auto' : 'Saved'}
                  </span>
                </div>
                <div className="mt-2 flex items-center justify-between text-xs text-slate-600">
                  <span>
                    {v.objectCount} objects{v.createdByName ? ` · ${v.createdByName}` : ''}
                  </span>
                  {canEdit && (
                    <button
                      onClick={() => handleRestore(v.id)}
                      disabled={restoringId === v.id}
                      className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white px-2 py-1 text-xs font-medium text-slate-700 hover:bg-indigo-50 hover:text-indigo-700 disabled:opacity-50"
                    >
                      <RotateCcw className="h-3 w-3" />
                      {restoringId === v.id ? 'Restoring...' : 'Restore'}
                    </button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </aside>
  );
}
