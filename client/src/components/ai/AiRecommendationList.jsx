import { AiRecommendationCard } from './AiRecommendationCard';

export function AiRecommendationList({ items = [], onSelectAffectedPage }) {
  if (!Array.isArray(items) || items.length === 0) {
    return (
      <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-6 text-center text-sm text-slate-600">
        No actionable issues were identified that require AI remediation steps for this completed audit.
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {items.map((item, idx) => (
        <AiRecommendationCard
          key={`${item.checkId || item.findingRef || 'rec'}-${idx}`}
          item={item}
          onSelectAffectedPage={onSelectAffectedPage}
        />
      ))}
    </div>
  );
}
