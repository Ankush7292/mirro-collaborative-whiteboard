import type { BoardRole } from '@mirro/shared';
import { ArrowRight, Layers, ShieldCheck } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api } from '../lib/api';
import { useAuthStore } from '../store/authStore';

export function SharePage() {
  const { token } = useParams<{ token: string }>();
  const navigate = useNavigate();
  const { user, initialized } = useAuthStore();

  const [info, setInfo] = useState<{
    boardId: string;
    boardTitle: string;
    role: BoardRole;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [joining, setJoining] = useState(false);

  useEffect(() => {
    if (!token) return;
    api
      .inspectShare(token)
      .then((res) => setInfo(res))
      .catch((err) => setError(err instanceof Error ? err.message : 'Invalid share link'));
  }, [token]);

  const handleAccept = async () => {
    if (!token) return;
    setJoining(true);
    setError(null);
    try {
      const res = await api.acceptShare(token);
      navigate(`/boards/${res.boardId}`, { replace: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to join board');
      setJoining(false);
    }
  };

  return (
    <div className="flex min-h-screen items-center justify-center bg-slate-50 p-4">
      <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-8 shadow-xl">
        <div className="mb-4 flex items-center gap-2 text-indigo-600">
          <Layers className="h-6 w-6" />
          <span className="text-lg font-bold text-slate-900">Mirro Invite</span>
        </div>

        {error ? (
          <div className="space-y-4">
            <div className="rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-700">
              {error}
            </div>
            <Link
              to="/"
              className="inline-flex items-center gap-1.5 text-sm font-semibold text-indigo-600 hover:underline"
            >
              Back to Dashboard
            </Link>
          </div>
        ) : !info ? (
          <p className="py-6 text-sm text-slate-500">Checking share link...</p>
        ) : (
          <div className="space-y-5">
            <div>
              <p className="text-xs font-semibold uppercase tracking-wide text-slate-400">
                You've been invited to collaborate on
              </p>
              <h1 className="mt-1 text-2xl font-bold text-slate-900">{info.boardTitle}</h1>
              <div className="mt-2 inline-flex items-center gap-1.5 rounded-full bg-indigo-50 px-3 py-1 text-xs font-semibold capitalize text-indigo-700">
                <ShieldCheck className="h-3.5 w-3.5" />
                Role: {info.role}
              </div>
            </div>

            {!initialized ? (
              <p className="text-xs text-slate-500">Checking session...</p>
            ) : user ? (
              <button
                onClick={handleAccept}
                disabled={joining}
                className="flex w-full items-center justify-center gap-2 rounded-xl bg-indigo-600 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
              >
                {joining ? 'Joining...' : `Join as ${user.name}`}
                <ArrowRight className="h-4 w-4" />
              </button>
            ) : (
              <Link
                to={`/login?redirect=${encodeURIComponent(`/share/${token}`)}`}
                className="flex w-full items-center justify-center gap-2 rounded-xl bg-indigo-600 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700"
              >
                Sign In to Join Board
                <ArrowRight className="h-4 w-4" />
              </Link>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
