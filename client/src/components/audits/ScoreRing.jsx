import { getScoreTextClass } from '../../utils/formatters';

const getStrokeClass = (score) => {
  if (score === null || score === undefined) return 'stroke-slate-300';
  if (score >= 80) return 'stroke-emerald-600';
  if (score >= 50) return 'stroke-amber-500';
  return 'stroke-red-600';
};

const getBarClass = (score) => {
  if (score === null || score === undefined) return 'bg-slate-300';
  if (score >= 80) return 'bg-emerald-600';
  if (score >= 50) return 'bg-amber-500';
  return 'bg-red-600';
};

export function ScoreRing({ score, label, subtitle, size = 'md' }) {
  const numeric = typeof score === 'number' ? Math.max(0, Math.min(100, Math.round(score))) : null;
  const radius = size === 'lg' ? 44 : 32;
  const viewBox = size === 'lg' ? 104 : 80;
  const center = viewBox / 2;
  const circumference = 2 * Math.PI * radius;
  const offset = numeric === null ? circumference : circumference * (1 - numeric / 100);

  return (
    <div className="flex flex-col items-center text-center">
      <div className="relative inline-flex items-center justify-center">
        <svg
          width={viewBox}
          height={viewBox}
          viewBox={`0 0 ${viewBox} ${viewBox}`}
          aria-label={`${label} score: ${numeric === null ? 'unavailable' : `${numeric} out of 100`}`}
        >
          <circle
            cx={center}
            cy={center}
            r={radius}
            fill="none"
            strokeWidth={size === 'lg' ? 8 : 6}
            className="stroke-slate-200"
          />
          <circle
            cx={center}
            cy={center}
            r={radius}
            fill="none"
            strokeWidth={size === 'lg' ? 8 : 6}
            strokeLinecap="round"
            strokeDasharray={circumference}
            strokeDashoffset={offset}
            transform={`rotate(-90 ${center} ${center})`}
            className={`transition-all duration-300 ${getStrokeClass(numeric)}`}
          />
        </svg>
        <span
          className={`absolute font-semibold ${size === 'lg' ? 'text-2xl' : 'text-lg'} ${getScoreTextClass(
            numeric
          )}`}
        >
          {numeric === null ? '—' : numeric}
        </span>
      </div>
      <p className="mt-2 text-sm font-medium text-slate-900">{label}</p>
      {subtitle && <p className="text-xs text-slate-500">{subtitle}</p>}
    </div>
  );
}

export function CategoryScoreBar({ label, score, weightText }) {
  const numeric = typeof score === 'number' ? Math.max(0, Math.min(100, Math.round(score))) : null;

  return (
    <div>
      <div className="mb-1.5 flex items-center justify-between text-sm">
        <span className="font-medium text-slate-700">
          {label}{' '}
          {weightText && <span className="text-xs font-normal text-slate-500">({weightText})</span>}
        </span>
        <span className={`font-semibold ${getScoreTextClass(numeric)}`}>
          {numeric === null ? '—' : `${numeric}/100`}
        </span>
      </div>
      <div className="h-2.5 w-full overflow-hidden rounded-full bg-slate-100">
        <div
          className={`h-full rounded-full transition-all duration-300 ${getBarClass(numeric)}`}
          style={{ width: `${numeric ?? 0}%` }}
        />
      </div>
    </div>
  );
}
