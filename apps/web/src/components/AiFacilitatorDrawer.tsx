import type { BoardObject } from '@mirro/shared';
import {
  FileText,
  GitBranch,
  Layers,
  Loader2,
  RotateCcw,
  Sparkles,
  X,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { api, type AiJobDto } from '../lib/api';

interface AiFacilitatorDrawerProps {
  boardId: string;
  canEdit: boolean;
  objects: BoardObject[];
  selectedIds: string[];
  jobs: AiJobDto[];
  onRefreshJobs: () => Promise<void>;
  onJobQueued: (job: AiJobDto) => void;
  onFitToContent: () => void;
  onClose: () => void;
}

const DIAGRAM_EXAMPLES = [
  'Draw the architecture of a URL shortener',
  'Realtime collaborative chat system with Redis Pub/Sub',
  'E-commerce checkout and payment processing flow',
];

export function AiFacilitatorDrawer({
  boardId,
  canEdit,
  objects,
  selectedIds,
  jobs,
  onRefreshJobs,
  onJobQueued,
  onFitToContent,
  onClose,
}: AiFacilitatorDrawerProps) {
  const [diagramPrompt, setDiagramPrompt] = useState('');
  const [placeSummaryOnCanvas, setPlaceSummaryOnCanvas] = useState(true);
  const [submitting, setSubmitting] = useState<string | null>(null);
  const [revertingId, setRevertingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const selectedStickies = objects.filter(
    (o) => o.type === 'sticky' && selectedIds.includes(o.id),
  );
  const allStickies = objects.filter((o) => o.type === 'sticky');
  const activeJobs = jobs.filter((j) => j.status === 'queued' || j.status === 'processing');

  // Lightweight polling fallback while any async AI job is running
  useEffect(() => {
    if (activeJobs.length === 0) return;
    const timer = window.setInterval(() => {
      void onRefreshJobs();
    }, 900);
    return () => window.clearInterval(timer);
  }, [activeJobs.length, onRefreshJobs]);

  const handleCluster = async () => {
    if (!canEdit || submitting) return;
    setSubmitting('cluster');
    setError(null);
    try {
      const targetIds = selectedStickies.map((s) => s.id);
      const { job } = await api.runAiCluster(boardId, targetIds);
      onJobQueued(job);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to start clustering');
    } finally {
      setSubmitting(null);
    }
  };

  const handleDiagram = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canEdit || !diagramPrompt.trim() || submitting) return;
    setSubmitting('diagram');
    setError(null);
    try {
      const { job } = await api.runAiDiagram(boardId, diagramPrompt.trim());
      onJobQueued(job);
      setDiagramPrompt('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to generate diagram');
    } finally {
      setSubmitting(null);
    }
  };

  const handleSummary = async () => {
    if (!canEdit || submitting) return;
    setSubmitting('summary');
    setError(null);
    try {
      const { job } = await api.runAiSummary(boardId, selectedIds, placeSummaryOnCanvas);
      onJobQueued(job);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to summarize board');
    } finally {
      setSubmitting(null);
    }
  };

  const handleRevert = async (jobId: string) => {
    if (!canEdit || revertingId) return;
    setRevertingId(jobId);
    setError(null);
    try {
      await api.revertAiJob(boardId, jobId);
      await onRefreshJobs();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to undo AI edit');
    } finally {
      setRevertingId(null);
    }
  };

  return (
    <aside className="fixed top-14 right-0 bottom-0 z-30 flex w-96 flex-col border-l border-slate-200 bg-white shadow-xl">
      <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
        <div className="flex items-center gap-2 font-semibold text-slate-900">
          <Sparkles className="h-4 w-4 text-violet-600" />
          <span>AI Facilitator</span>
        </div>
        <button
          onClick={onClose}
          className="rounded-lg p-1 text-slate-500 hover:bg-slate-100 hover:text-slate-800"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <div className="flex-1 space-y-4 overflow-y-auto p-4">
        {!canEdit && (
          <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800">
            Editor or Owner role is required to run AI Facilitator actions.
          </div>
        )}

        {error && (
          <div className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
            {error}
          </div>
        )}

        {/* (a) Cluster Stickies */}
        <section className="rounded-2xl border border-slate-200 bg-slate-50/70 p-3.5">
          <div className="flex items-center gap-2 text-xs font-bold text-slate-900">
            <Layers className="h-4 w-4 text-indigo-600" />
            1. Cluster Sticky Notes
          </div>
          <p className="mt-1 text-xs text-slate-600">
            {selectedStickies.length > 0
              ? `Will cluster ${selectedStickies.length} selected sticky note(s) into labelled theme frames.`
              : `No stickies selected — will cluster all ${allStickies.length} sticky note(s) on this board.`}
          </p>
          <button
            data-testid="ai-btn-cluster"
            disabled={!canEdit || allStickies.length === 0 || submitting !== null}
            onClick={() => void handleCluster()}
            className="mt-2.5 flex w-full items-center justify-center gap-1.5 rounded-xl bg-indigo-600 py-2 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-40"
          >
            {submitting === 'cluster' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
            Cluster Stickies into Themes
          </button>
        </section>

        {/* (b) Text to Diagram */}
        <section className="rounded-2xl border border-slate-200 bg-slate-50/70 p-3.5">
          <div className="flex items-center gap-2 text-xs font-bold text-slate-900">
            <GitBranch className="h-4 w-4 text-violet-600" />
            2. Text to Diagram
          </div>
          <form onSubmit={handleDiagram} className="mt-2 space-y-2">
            <textarea
              data-testid="ai-diagram-prompt"
              value={diagramPrompt}
              onChange={(e) => setDiagramPrompt(e.target.value)}
              rows={2}
              placeholder='e.g. "Draw the architecture of a URL shortener"'
              disabled={!canEdit}
              className="w-full resize-none rounded-xl border border-slate-300 bg-white p-2.5 text-xs outline-none focus:border-violet-500"
            />
            <div className="flex flex-wrap gap-1">
              {DIAGRAM_EXAMPLES.map((ex) => (
                <button
                  key={ex}
                  type="button"
                  disabled={!canEdit}
                  onClick={() => setDiagramPrompt(ex)}
                  className="rounded-md bg-white px-2 py-0.5 text-[10px] font-medium text-slate-600 ring-1 ring-slate-200 hover:bg-violet-50 hover:text-violet-700"
                >
                  {ex.slice(0, 34)}...
                </button>
              ))}
            </div>
            <button
              type="submit"
              data-testid="ai-btn-diagram"
              disabled={!canEdit || diagramPrompt.trim().length < 3 || submitting !== null}
              className="flex w-full items-center justify-center gap-1.5 rounded-xl bg-violet-600 py-2 text-xs font-semibold text-white hover:bg-violet-700 disabled:opacity-40"
            >
              {submitting === 'diagram' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
              Generate Editable Diagram
            </button>
          </form>
        </section>

        {/* (c) Board Summary */}
        <section className="rounded-2xl border border-slate-200 bg-slate-50/70 p-3.5">
          <div className="flex items-center gap-2 text-xs font-bold text-slate-900">
            <FileText className="h-4 w-4 text-emerald-600" />
            3. Board Summary & Action Items
          </div>
          <label className="mt-2 flex cursor-pointer items-center gap-2 text-xs text-slate-600">
            <input
              type="checkbox"
              checked={placeSummaryOnCanvas}
              onChange={(e) => setPlaceSummaryOnCanvas(e.target.checked)}
              className="rounded border-slate-300"
            />
            Place editable summary cards on canvas
          </label>
          <button
            data-testid="ai-btn-summary"
            disabled={!canEdit || submitting !== null}
            onClick={() => void handleSummary()}
            className="mt-2.5 flex w-full items-center justify-center gap-1.5 rounded-xl bg-emerald-600 py-2 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-40"
          >
            {submitting === 'summary' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
            Summarize Board
          </button>
        </section>

        {/* Live Jobs & Results */}
        <section className="space-y-2.5">
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-bold uppercase tracking-wide text-slate-500">
              AI Activity ({jobs.length})
            </h3>
            <button
              onClick={onFitToContent}
              className="text-[11px] font-semibold text-indigo-600 hover:underline"
            >
              Fit canvas
            </button>
          </div>

          {jobs.length === 0 ? (
            <p className="rounded-xl border border-dashed border-slate-200 p-4 text-center text-xs text-slate-500">
              AI edits run async with live progress, sync via CRDT to everyone, and are undoable
              with Ctrl+Z or the Undo button below.
            </p>
          ) : (
            jobs.map((job) => {
              const summaryData =
                job.type === 'summary' && job.status === 'completed' && job.resultJson
                  ? (job.resultJson as {
                      overview?: string;
                      keyThemes?: string[];
                      actionItems?: Array<{ task: string; owner?: string; priority?: string }>;
                    })
                  : null;

              return (
                <div
                  key={job.id}
                  data-testid={`ai-job-${job.status}`}
                  className="rounded-xl border border-slate-200 bg-white p-3 shadow-2xs"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-bold capitalize text-slate-900">
                      {job.type === 'cluster'
                        ? 'Sticky Clustering'
                        : job.type === 'diagram'
                          ? 'Text to Diagram'
                          : 'Board Summary'}
                    </span>
                    <span
                      className={`rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase ${
                        job.status === 'completed'
                          ? job.revertedAt
                            ? 'bg-slate-200 text-slate-600'
                            : 'bg-emerald-100 text-emerald-700'
                          : job.status === 'failed'
                            ? 'bg-red-100 text-red-700'
                            : 'bg-violet-100 text-violet-700'
                      }`}
                    >
                      {job.revertedAt ? 'Reverted' : job.status}
                    </span>
                  </div>

                  <p className="mt-1 text-[11px] text-slate-600">{job.progressMessage}</p>

                  {(job.status === 'queued' || job.status === 'processing') && (
                    <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-slate-100">
                      <div
                        style={{ width: `${Math.max(8, job.progress)}%` }}
                        className="h-full rounded-full bg-violet-600 transition-all duration-300"
                      />
                    </div>
                  )}

                  {summaryData && (
                    <div className="mt-2.5 space-y-2 rounded-lg bg-slate-50 p-2.5 text-[11px] text-slate-700">
                      {summaryData.overview && <p>{summaryData.overview}</p>}
                      {summaryData.actionItems && summaryData.actionItems.length > 0 && (
                        <div>
                          <p className="font-semibold text-slate-900">Action Items:</p>
                          <ul className="mt-1 space-y-0.5">
                            {summaryData.actionItems.map((a, idx) => (
                              <li key={idx}>• {a.task}</li>
                            ))}
                          </ul>
                        </div>
                      )}
                    </div>
                  )}

                  {canEdit && job.status === 'completed' && !job.revertedAt && (
                    <div className="mt-2.5 flex justify-end">
                      <button
                        data-testid="ai-btn-revert"
                        disabled={revertingId === job.id}
                        onClick={() => void handleRevert(job.id)}
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-700 hover:bg-rose-50 hover:text-rose-700 disabled:opacity-40"
                      >
                        <RotateCcw className="h-3 w-3" />
                        {revertingId === job.id ? 'Undoing...' : 'Undo AI Edit'}
                      </button>
                    </div>
                  )}
                </div>
              );
            })
          )}
        </section>
      </div>
    </aside>
  );
}
