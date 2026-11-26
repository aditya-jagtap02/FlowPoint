import { AlertTriangle, Loader2, PauseCircle, PlayCircle, Trash2, X } from 'lucide-react';

const ACTION_CONFIG = {
  pause: {
    title: 'Pause Website Monitoring',
    confirmLabel: 'Pause Website',
    icon: PauseCircle,
    iconWrapClass: 'bg-amber-50 text-amber-700',
    buttonClass: 'bg-amber-600 hover:bg-amber-700 text-white',
    buildDescription: (website) =>
      `Pausing "${website.name}" stops scheduled automated audits and blocks manual audit runs until resumed. Paused websites still count toward your total plan website capacity.`,
  },
  resume: {
    title: 'Resume Website Monitoring',
    confirmLabel: 'Resume Website',
    icon: PlayCircle,
    iconWrapClass: 'bg-emerald-50 text-emerald-700',
    buttonClass: 'bg-indigo-600 hover:bg-indigo-700 text-white',
    buildDescription: (website) =>
      `Resuming "${website.name}" restores scheduled automated audits on your active plan interval and allows manual audit triggers if your plan's active website limit permits.`,
  },
  delete: {
    title: 'Delete Website Permanently',
    confirmLabel: 'Delete Website',
    icon: Trash2,
    iconWrapClass: 'bg-red-50 text-red-700',
    buttonClass: 'bg-red-600 hover:bg-red-700 text-white',
    buildDescription: (website) =>
      `Deleting "${website.name}" (${website.url}) permanently removes this website, cancels any queued or running audits, and deletes all of its associated audit history and page findings. This cannot be undone.`,
  },
};

export function WebsiteActionConfirmModal({
  actionType,
  website,
  isBusy = false,
  error = '',
  onCancel,
  onConfirm,
}) {
  if (!actionType || !website) {
    return null;
  }

  const config = ACTION_CONFIG[actionType];
  if (!config) {
    return null;
  }

  const Icon = config.icon;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="website-action-confirm-title"
    >
      <div className="w-full max-w-md rounded-xl border border-slate-200 bg-white shadow-lg">
        <div className="flex items-start justify-between border-b border-slate-200 px-6 py-4">
          <div className="flex items-center gap-3">
            <span
              className={`inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg ${config.iconWrapClass}`}
            >
              <Icon className="h-5 w-5" />
            </span>
            <div>
              <h2
                id="website-action-confirm-title"
                className="text-base font-semibold text-slate-900"
              >
                {config.title}
              </h2>
              <p className="text-xs text-slate-500">{website.name}</p>
            </div>
          </div>

          <button
            type="button"
            onClick={onCancel}
            disabled={isBusy}
            aria-label="Close confirmation dialog"
            className="rounded-md p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-600 disabled:opacity-50"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-4 px-6 py-5">
          <p className="text-sm leading-relaxed text-slate-600">
            {config.buildDescription(website)}
          </p>

          {actionType === 'delete' && (
            <div className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-900">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" />
              <span>
                All historical reports and page findings linked to this website will also be permanently deleted.
              </span>
            </div>
          )}

          {error && (
            <div className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-red-700">
              {error}
            </div>
          )}

          <div className="flex items-center justify-end gap-2.5 border-t border-slate-100 pt-4">
            <button
              type="button"
              onClick={onCancel}
              disabled={isBusy}
              className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={onConfirm}
              disabled={isBusy}
              className={`inline-flex items-center gap-2 rounded-lg px-4 py-2 text-sm font-medium disabled:cursor-not-allowed disabled:opacity-60 ${config.buttonClass}`}
            >
              {isBusy && <Loader2 className="h-4 w-4 animate-spin" />}
              <span>{isBusy ? 'Processing...' : config.confirmLabel}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
