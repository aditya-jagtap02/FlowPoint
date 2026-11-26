const AUDIT_STATUS_STYLES = {
  completed: 'border-emerald-200 bg-emerald-50 text-emerald-700',
  running: 'border-indigo-200 bg-indigo-50 text-indigo-700',
  queued: 'border-sky-200 bg-sky-50 text-sky-700',
  failed: 'border-red-200 bg-red-50 text-red-700',
  cancelled: 'border-slate-200 bg-slate-100 text-slate-600',
};

const AUDIT_STATUS_LABELS = {
  completed: 'Completed',
  running: 'Running',
  queued: 'Queued',
  failed: 'Failed',
  cancelled: 'Cancelled',
};

const SEVERITY_STYLES = {
  critical: 'border-red-200 bg-red-50 text-red-700',
  warning: 'border-amber-200 bg-amber-50 text-amber-800',
  info: 'border-slate-200 bg-slate-100 text-slate-700',
};

const SEVERITY_LABELS = {
  critical: 'Critical',
  warning: 'Warning',
  info: 'Info',
};

export function AuditStatusBadge({ status }) {
  const style = AUDIT_STATUS_STYLES[status] || 'border-slate-200 bg-slate-100 text-slate-700';
  const label = AUDIT_STATUS_LABELS[status] || status || 'Unknown';
  return (
    <span
      className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-medium ${style}`}
    >
      {label}
    </span>
  );
}

export function SeverityBadge({ severity }) {
  const style = SEVERITY_STYLES[severity] || SEVERITY_STYLES.info;
  const label = SEVERITY_LABELS[severity] || severity || 'Info';
  return (
    <span
      className={`inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-medium ${style}`}
    >
      {label}
    </span>
  );
}
