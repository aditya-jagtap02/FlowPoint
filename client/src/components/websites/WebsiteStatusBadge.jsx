import { getPausedReasonLabel } from '../../utils/formatters';

function DotBadge({ toneClass, dotClass, label, pulse = false, title }) {
  return (
    <span
      title={title}
      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium ${toneClass}`}
    >
      <span
        className={`h-1.5 w-1.5 rounded-full ${dotClass} ${pulse ? 'animate-pulse' : ''}`}
      />
      <span>{label}</span>
    </span>
  );
}

export function WebsiteStatusBadges({ status, pausedReason, latestAuditStatus }) {
  const isAuditing = latestAuditStatus === 'queued' || latestAuditStatus === 'running';
  const isAuditFailed = latestAuditStatus === 'failed';
  const pausedLabel = getPausedReasonLabel(pausedReason);

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {status === 'active' ? (
        <DotBadge
          toneClass="border-emerald-200 bg-emerald-50 text-emerald-700"
          dotClass="bg-emerald-600"
          label="Active"
        />
      ) : (
        <DotBadge
          toneClass="border-amber-200 bg-amber-50 text-amber-800"
          dotClass="bg-amber-600"
          label="Paused"
          title={pausedLabel || 'Monitoring paused'}
        />
      )}

      {isAuditing && (
        <DotBadge
          toneClass="border-indigo-200 bg-indigo-50 text-indigo-700"
          dotClass="bg-indigo-600"
          pulse={latestAuditStatus === 'running'}
          label={latestAuditStatus === 'running' ? 'Auditing' : 'Auditing (Queued)'}
          title={`Latest audit is ${latestAuditStatus}`}
        />
      )}

      {isAuditFailed && (
        <DotBadge
          toneClass="border-red-200 bg-red-50 text-red-700"
          dotClass="bg-red-600"
          label="Failed"
          title="Most recent audit failed"
        />
      )}
    </div>
  );
}
