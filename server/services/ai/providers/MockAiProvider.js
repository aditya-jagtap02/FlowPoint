import { AiProvider } from '../AiProvider.js';

const PRIORITY_BY_SEVERITY = Object.freeze({
  critical: 'high',
  warning: 'medium',
  info: 'low',
});

const CATEGORY_BENEFITS = Object.freeze({
  seo: 'Improves search engine crawlability, indexing clarity, and organic click-through consistency.',
  accessibility: 'Improves assistive-technology usability and keyboard/screen-reader navigation.',
  performance: 'Reduces page transfer overhead and improves initial rendering responsiveness.',
});

const extractFindingsFromPrompt = (userPrompt) => {
  if (!userPrompt || typeof userPrompt !== 'string') {
    return [];
  }

  const taggedMatch = userPrompt.match(/<UNTRUSTED_AUDIT_DATA>([\s\S]*?)<\/UNTRUSTED_AUDIT_DATA>/i);
  const candidateJson = taggedMatch ? taggedMatch[1].trim() : userPrompt.trim();

  try {
    const parsed = JSON.parse(candidateJson);
    if (Array.isArray(parsed)) {
      return parsed;
    }
    if (parsed && Array.isArray(parsed.findings)) {
      return parsed.findings;
    }
  } catch {
    // Fall back to empty list if userPrompt is plain prose without JSON findings.
  }

  return [];
};

const normalizeTokenUsage = (systemPrompt, userPrompt, output) => {
  const promptChars = String(systemPrompt || '').length + String(userPrompt || '').length;
  const outputChars = JSON.stringify(output).length;
  const promptTokens = Math.max(1, Math.ceil(promptChars / 4));
  const completionTokens = Math.max(1, Math.ceil(outputChars / 4));
  return {
    promptTokens,
    completionTokens,
    totalTokens: promptTokens + completionTokens,
  };
};

export class MockAiProvider extends AiProvider {
  constructor({ model = 'gpt-4o-mini-mock' } = {}) {
    super('mock');
    this.model = model;
  }

  async generateRecommendations({
    systemPrompt = '',
    userPrompt = '',
    jsonSchema = null,
    findings = null,
    signal = null,
  } = {}) {
    if (signal?.aborted) {
      const abortErr = new Error('Mock AI generation aborted');
      abortErr.code = 'AI_TIMEOUT';
      abortErr.statusCode = 504;
      throw abortErr;
    }

    if (jsonSchema !== null && typeof jsonSchema !== 'object') {
      throw new Error('jsonSchema must be an object when provided');
    }

    const sourceFindings = Array.isArray(findings)
      ? findings
      : extractFindingsFromPrompt(userPrompt);

    const uniqueByCheck = new Map();
    for (const rawFinding of sourceFindings) {
      if (!rawFinding || typeof rawFinding !== 'object' || !rawFinding.checkId) {
        continue;
      }
      const key = `${rawFinding.category || 'seo'}:${rawFinding.checkId}`;
      const affectedUrl =
        typeof rawFinding.affectedUrl === 'string' && rawFinding.affectedUrl.trim()
          ? rawFinding.affectedUrl.trim()
          : null;
      const existing = uniqueByCheck.get(key);
      if (!existing) {
        uniqueByCheck.set(key, {
          ...rawFinding,
          affectedPages: affectedUrl
            ? [affectedUrl]
            : Array.isArray(rawFinding.affectedPages)
              ? rawFinding.affectedPages.filter(Boolean)
              : [],
        });
      } else if (affectedUrl && !existing.affectedPages.includes(affectedUrl)) {
        existing.affectedPages.push(affectedUrl);
      }
    }

    const items = Array.from(uniqueByCheck.values())
      .slice(0, 8)
      .map((finding) => {
        const category = ['seo', 'accessibility', 'performance'].includes(finding.category)
          ? finding.category
          : 'seo';
        const severity = ['critical', 'warning', 'info'].includes(finding.severity)
          ? finding.severity
          : 'info';
        const priority = PRIORITY_BY_SEVERITY[severity] || 'medium';
        const issueTitle = String(finding.title || finding.checkId).slice(0, 240);
        const baseRec = String(
          finding.recommendation || `Address the "${issueTitle}" finding detected by the audit.`
        );

        return {
          findingRef: String(finding.checkId),
          checkId: String(finding.checkId),
          issueTitle,
          category,
          severity,
          priority,
          explanation: `Automated inspection flagged "${issueTitle}" (${severity} ${category} issue). ${String(finding.description || '')}`.trim(),
          whyItMatters: CATEGORY_BENEFITS[category],
          recommendedSolution: baseRec,
          implementationGuidance: [
            `Locate affected templates or routes for "${issueTitle}".`,
            baseRec,
            'Re-run an audit after deploying changes to verify remediation.',
          ],
          expectedBenefit: CATEGORY_BENEFITS[category],
          affectedPages: finding.affectedPages.slice(0, 20),
        };
      });

    const overallSummary =
      items.length > 0
        ? `Prioritize ${items.filter((i) => i.priority === 'high').length} high-priority and ${items.filter((i) => i.priority !== 'high').length} additional remediation items derived directly from the completed audit findings.`
        : 'No actionable audit issues were supplied; continue routine scheduled monitoring.';

    const output = {
      overallSummary,
      items,
    };

    return {
      provider: this.providerName,
      model: this.model,
      output,
      tokenUsage: normalizeTokenUsage(systemPrompt, userPrompt, output),
    };
  }
}
