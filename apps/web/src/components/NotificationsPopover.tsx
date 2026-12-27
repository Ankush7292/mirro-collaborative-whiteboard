import { Bell, CheckCheck } from 'lucide-react';
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, type NotificationDto } from '../lib/api';

interface NotificationsPopoverProps {
  notifications: NotificationDto[];
  unreadCount: number;
  onRefresh: () => Promise<void>;
}

export function NotificationsPopover({
  notifications,
  unreadCount,
  onRefresh,
}: NotificationsPopoverProps) {
  const [open, setOpen] = useState(false);
  const navigate = useNavigate();

  const handleMarkRead = async (n: NotificationDto) => {
    if (!n.readAt) {
      await api.markNotificationRead(n.id);
      await onRefresh();
    }
    setOpen(false);
    navigate(`/boards/${n.boardId}`);
  };

  const handleMarkAll = async () => {
    await api.markAllNotificationsRead();
    await onRefresh();
  };

  return (
    <div className="relative">
      <button
        onClick={() => setOpen((v) => !v)}
        data-testid="notifications-bell"
        title="Notifications"
        className="relative inline-flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
      >
        <Bell className="h-4 w-4" />
        {unreadCount > 0 && (
          <span
            data-testid="notifications-unread-badge"
            className="absolute -top-1 -right-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-rose-600 px-1 text-[10px] font-bold text-white"
          >
            {unreadCount > 9 ? '9+' : unreadCount}
          </span>
        )}
      </button>

      {open && (
        <div className="absolute right-0 z-50 mt-2 w-80 rounded-2xl border border-slate-200 bg-white shadow-2xl">
          <div className="flex items-center justify-between border-b border-slate-200 px-4 py-2.5">
            <span className="text-xs font-bold text-slate-900">Notifications</span>
            {unreadCount > 0 && (
              <button
                onClick={() => void handleMarkAll()}
                className="inline-flex items-center gap-1 text-[11px] font-semibold text-indigo-600 hover:underline"
              >
                <CheckCheck className="h-3.5 w-3.5" />
                Mark all read
              </button>
            )}
          </div>

          <div className="max-h-80 overflow-y-auto">
            {notifications.length === 0 ? (
              <p className="p-6 text-center text-xs text-slate-500">No notifications yet.</p>
            ) : (
              <ul className="divide-y divide-slate-100">
                {notifications.map((n) => (
                  <li key={n.id}>
                    <button
                      onClick={() => void handleMarkRead(n)}
                      className={`w-full px-4 py-2.5 text-left transition hover:bg-slate-50 ${
                        !n.readAt ? 'bg-indigo-50/40' : ''
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[10px] font-semibold uppercase tracking-wide text-indigo-600">
                          {n.type === 'mention' ? '@Mention' : 'Reply'} · {n.boardTitle}
                        </span>
                        {!n.readAt && (
                          <span className="h-2 w-2 shrink-0 rounded-full bg-indigo-600" />
                        )}
                      </div>
                      <p className="mt-1 text-xs text-slate-800">{n.message}</p>
                      <p className="mt-1 text-[10px] text-slate-400">
                        {new Date(n.createdAt).toLocaleString()}
                      </p>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
