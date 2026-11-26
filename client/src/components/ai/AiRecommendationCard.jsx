import { useId, useState } from 'react';
import { ChevronDown, ChevronUp } from 'lucide-react';
import { SeverityBadge } from '../audits/StatusBadge';

const PRIORITY_STYLES = {
  high: 'border-red-200 bg-red-50 text-red-700',
  medium: 'border-amber-200 bg-amber-50 text-amber-800',
  low: 'border-slate-200 bg-slate-100 text-slate-700',
};

const PRIORITY_LABELS = {
  high: 'High Priority',
  medium: 'Medium Priority',
  low: 'Low Priority',
};

const CATEGORY_LABELS = {
  seo: 'SEO',
  accessibility: 'Accessibility',
  performance: 'Performance',
};

export function AiRecommendationCard({ item, onSelectAffectedPage }) {
  const [isGuidanceOpen, setIsGuidanceOpen] = useState(false);
  const guidancePanelId = useId();

  const priority = item.priority || 'medium';
  const priorityStyle = PRIORITY_STYLES[priority] || PRIORITY_STYLES.medium;
  const priorityLabel = PRIORITY_LABELS[priority] || 'Priority';
  const categoryLabel = CATEGORY_LABELS[item.category] || item.category || 'General';
  const guidanceSteps = Array.isArray(item.implementationGuidance)
    ? item.implementationGuidance
    : [];
  const affectedPages = Array.isArray(item.affectedPages) ? item.affectedPages : [];

  return (
    <article className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs">
      <div className="flex flex-col gap-2.5 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <h4 className="text-base font-semibold text-slate-900">{item.issueTitle}</h4>
          {item.checkId && (
            <p className="mt-0.5 text-xs text-slate-500">
              Finding reference: <code>{item.checkId}</code>
            </p>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <span
            className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-medium ${priorityStyle}`}
          >
            {priorityLabel}
          </span>
          <SeverityBadge severity={item.severity} />
          <span className="rounded bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-700">
            {categoryLabel}
          </span>
        </div>
      </div>

      <div className="mt-4 grid gap-3 text-sm sm:grid-cols-2">
        <div className="rounded-lg border border-slate-100 bg-slate-50/80 p-3">
          <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">
            Explanation
          </p>
          <p className="mt-1 text-slate-700">{item.explanation}</p>
        </div>

        <div className="rounded-lg border border-slate-100 bg-slate-50/80 p-3">
          <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">
            Why It Matters
          </p>
          <p className="mt-1 text-slate-700">{item.whyItMatters}</p>
        </div>

        <div className="rounded-lg border border-indigo-100 bg-indigo-50/50 p-3">
          <p className="text-xs font-semibold uppercase tracking-wide text-indigo-800">
            Recommended Solution
          </p>
          <p className="mt-1 text-slate-800">{item.recommendedSolution}</p>
        </div>

        <div className="rounded-lg border border-emerald-100 bg-emerald-50/50 p-3">
          <p className="text-xs font-semibold uppercase tracking-wide text-emerald-800">
            Expected Benefit
          </p>
          <p className="mt-1 text-slate-800">{item.expectedBenefit}</p>
        </div>
      </div>

      {guidanceSteps.length > 0 && (
        <div className="mt-4 border-t border-slate-100 pt-3">
          <button
            type="button"
            aria-expanded={isGuidanceOpen}
            aria-controls={guidancePanelId}
            onClick={() => setIsGuidanceOpen((prev) => !prev)}
            className="inline-flex items-center gap-1.5 rounded-md text-xs font-semibold text-indigo-700 hover:text-indigo-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
          >
            {isGuidanceOpen ? (
              <ChevronUp className="h-4 w-4" />
            ) : (
              <ChevronDown className="h-4 w-4" />
            )}
            <span>
              Implementation Guidance ({guidanceSteps.length} step
              {guidanceSteps.length === 1 ? '' : 's'})
            </span>
          </button>

          {isGuidanceOpen && (
            <ol
              id={guidancePanelId}
              className="mt-2.5 list-decimal space-y-1.5 pl-5 text-sm text-slate-700"
            >
              {guidanceSteps.map((step, index) => (
                <li key={index}>{step}</li>
              ))}
            </ol>
          )}
        </div>
      )}

      {affectedPages.length > 0 && (
        <div className="mt-3 border-t border-slate-100 pt-3">
          <p className="text-xs font-medium text-slate-500">
            Affected Pages ({affectedPages.length})
          </p>
          <div className="mt-1.5 flex flex-wrap gap-1.5">
            {affectedPages.map((pageUrl) =>
              onSelectAffectedPage ? (
                <button
                  key={pageUrl}
                  type="button"
                  onClick={() => onSelectAffectedPage(pageUrl)}
                  title={`Filter page results by ${pageUrl}`}
                  className="max-w-full truncate rounded border border-slate-200 bg-slate-50 px-2 py-0.5 text-xs text-indigo-700 hover:border-indigo-200 hover:bg-indigo-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
                >
                  {pageUrl}
                </button>
              ) : (
                <span
                  key={pageUrl}
                  className="max-w-full truncate rounded border border-slate-200 bg-slate-50 px-2 py-0.5 text-xs text-slate-700"
                >
                  {pageUrl}
                </span>
              )
            )}
          </div>
        </div>
      )}
    </article>
  );
}
