import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import api from '../services/api';
import {
  generateAuditRecommendationsRequest,
  getAuditRecommendationsRequest,
} from '../services/aiRecommendationService';
import * as aiRecommendationService from '../services/aiRecommendationService';
import * as auditService from '../services/auditService';
import * as billingService from '../services/billingService';
import { AiInsightsSection } from '../components/ai/AiInsightsSection';
import AuditReportPage from '../pages/AuditReportPage';

const makeSubscription = (plan, aiEnabled) => ({
  subscription: {
    plan,
    effectivePlan: plan,
    status: 'active',
    isCancelledInGracePeriod: false,
  },
  planDetails: {
    name: plan.toUpperCase(),
    aiSuggestionsEnabled: aiEnabled,
  },
});

const sampleRecommendation = {
  id: 'rec-1',
  audit: 'audit-1',
  status: 'ready',
  provider: 'mock',
  model: 'gpt-4o-mini',
  promptVersion: 'v1',
  generationCount: 1,
  generatedAt: '2026-11-26T10:00:00.000Z',
  overallSummary: 'Fix high-impact SEO metadata and render-blocking scripts across key pages.',
  items: [
    {
      findingRef: 'seo.missing_meta_description',
      checkId: 'seo.missing_meta_description',
      category: 'seo',
      severity: 'critical',
      priority: 'high',
      issueTitle: 'Add unique meta descriptions to landing pages',
      explanation: 'Two key landing pages lack a meta description tag.',
      whyItMatters: 'Search engines use meta descriptions to generate relevant search snippets.',
      recommendedSolution: 'Write concise 120-155 character meta descriptions per template.',
      implementationGuidance: [
        'Inspect the head partial for homepage and pricing templates.',
        'Add a dynamic <meta name="description"> tag populated per route.',
      ],
      expectedBenefit: 'Higher organic click-through rate in search results.',
      affectedPages: ['https://example.com/', 'https://example.com/about'],
    },
    {
      findingRef: 'perf.render_blocking_scripts',
      checkId: 'perf.render_blocking_scripts',
      category: 'performance',
      severity: 'warning',
      priority: 'medium',
      issueTitle: 'Defer non-critical blocking scripts',
      explanation: 'Synchronous scripts in <head> delay initial HTML parsing.',
      whyItMatters: 'Reducing parse blocking improves first paint responsiveness.',
      recommendedSolution: 'Add defer or async attributes to non-critical third-party scripts.',
      implementationGuidance: ['Audit scripts in layout.html and mark analytics scripts with defer.'],
      expectedBenefit: 'Faster initial content display.',
      affectedPages: ['https://example.com/about'],
    },
  ],
};

const renderWithRouter = (ui) => render(<MemoryRouter>{ui}</MemoryRouter>);

describe('aiRecommendationService', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('calls GET and POST endpoints with expected paths and payloads', async () => {
    const getSpy = vi.spyOn(api, 'get').mockResolvedValueOnce({ data: { success: true, status: 'not_generated' } });
    const postSpy = vi.spyOn(api, 'post').mockResolvedValueOnce({ data: { success: true, status: 'ready' } });

    const getRes = await getAuditRecommendationsRequest('audit-xyz');
    expect(getSpy).toHaveBeenCalledWith('/audits/audit-xyz/recommendations', { signal: undefined });
    expect(getRes.status).toBe('not_generated');

    const postRes = await generateAuditRecommendationsRequest('audit-xyz', { regenerate: true });
    expect(postSpy).toHaveBeenCalledWith(
      '/audits/audit-xyz/recommendations',
      { regenerate: true },
      { signal: undefined }
    );
    expect(postRes.status).toBe('ready');
  });
});

describe('AiInsightsSection UI & State Transitions', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('shows Pro & Business upgrade prompt with /billing link for Free users without calling AI API', async () => {
    const getSpy = vi.spyOn(aiRecommendationService, 'getAuditRecommendationsRequest');
    const postSpy = vi.spyOn(aiRecommendationService, 'generateAuditRecommendationsRequest');

    renderWithRouter(
      <AiInsightsSection
        auditId="audit-1"
        auditStatus="completed"
        subscriptionData={makeSubscription('free', false)}
        isSubscriptionLoading={false}
      />
    );

    expect(screen.getByText('Pro & Business Feature')).toBeTruthy();
    const upgradeLink = screen.getByRole('link', { name: 'Upgrade Plan' });
    expect(upgradeLink.getAttribute('href')).toBe('/billing');
    expect(getSpy).not.toHaveBeenCalled();
    expect(postSpy).not.toHaveBeenCalled();
  });

  it('falls back to upgrade prompt when server returns HTTP 403', async () => {
    vi.spyOn(aiRecommendationService, 'getAuditRecommendationsRequest').mockRejectedValueOnce(
      Object.assign(new Error('Upgrade required for AI recommendations'), { status: 403 })
    );

    renderWithRouter(
      <AiInsightsSection
        auditId="audit-1"
        auditStatus="completed"
        subscriptionData={makeSubscription('pro', true)}
        isSubscriptionLoading={false}
      />
    );

    await waitFor(() => {
      expect(screen.getByText('Pro & Business Feature')).toBeTruthy();
    });
    expect(screen.getByRole('link', { name: 'Upgrade Plan' }).getAttribute('href')).toBe('/billing');
  });

  it('renders not_generated state and Generate Recommendations button for Pro and Business plans', async () => {
    vi.spyOn(aiRecommendationService, 'getAuditRecommendationsRequest').mockResolvedValue({
      success: true,
      status: 'not_generated',
      recommendation: null,
    });

    const { unmount } = renderWithRouter(
      <AiInsightsSection
        auditId="audit-1"
        auditStatus="completed"
        subscriptionData={makeSubscription('pro', true)}
        isSubscriptionLoading={false}
      />
    );

    await waitFor(() => {
      expect(screen.getByText(/have not been generated for this audit yet/i)).toBeTruthy();
    });
    expect(screen.getAllByRole('button', { name: 'Generate Recommendations' }).length).toBeGreaterThan(0);
    unmount();

    renderWithRouter(
      <AiInsightsSection
        auditId="audit-2"
        auditStatus="completed"
        subscriptionData={makeSubscription('business', true)}
        isSubscriptionLoading={false}
      />
    );

    await waitFor(() => {
      expect(screen.getAllByRole('button', { name: 'Generate Recommendations' }).length).toBeGreaterThan(0);
    });
  });

  it('prevents duplicate POST calls during generation, renders ready items, toggles guidance accordion, and triggers affected-page filter', async () => {
    vi.spyOn(aiRecommendationService, 'getAuditRecommendationsRequest').mockResolvedValueOnce({
      success: true,
      status: 'not_generated',
      recommendation: null,
    });

    let resolvePost;
    const postSpy = vi
      .spyOn(aiRecommendationService, 'generateAuditRecommendationsRequest')
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolvePost = resolve;
          })
      );

    const onSelectAffectedPage = vi.fn();

    renderWithRouter(
      <AiInsightsSection
        auditId="audit-1"
        auditStatus="completed"
        subscriptionData={makeSubscription('pro', true)}
        isSubscriptionLoading={false}
        onSelectAffectedPage={onSelectAffectedPage}
      />
    );

    const generateBtn = await waitFor(
      () => screen.getAllByRole('button', { name: 'Generate Recommendations' })[0]
    );

    fireEvent.click(generateBtn);
    fireEvent.click(generateBtn);

    expect(postSpy).toHaveBeenCalledTimes(1);
    expect(postSpy).toHaveBeenCalledWith('audit-1', {
      regenerate: false,
      signal: expect.any(AbortSignal),
    });
    expect(screen.getByText(/FlowPilot is analyzing the completed audit findings/i)).toBeTruthy();

    await act(async () => {
      resolvePost({
        success: true,
        status: 'ready',
        cached: false,
        recommendation: sampleRecommendation,
      });
    });

    await waitFor(() => {
      expect(screen.getByText(sampleRecommendation.overallSummary)).toBeTruthy();
    });

    expect(screen.getByText('Add unique meta descriptions to landing pages')).toBeTruthy();

    const guidanceToggle = screen.getByRole('button', {
      name: /Implementation Guidance \(2 steps\)/i,
    });
    expect(guidanceToggle.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(guidanceToggle);
    expect(guidanceToggle.getAttribute('aria-expanded')).toBe('true');
    expect(
      screen.getByText('Inspect the head partial for homepage and pricing templates.')
    ).toBeTruthy();

    const pageBtns = screen.getAllByRole('button', { name: 'https://example.com/about' });
    fireEvent.click(pageBtns[0]);
    expect(onSelectAffectedPage).toHaveBeenCalledWith('https://example.com/about');
  });

  it('displays cached ready recommendations immediately on GET without calling POST', async () => {
    vi.spyOn(aiRecommendationService, 'getAuditRecommendationsRequest').mockResolvedValueOnce({
      success: true,
      status: 'ready',
      recommendation: sampleRecommendation,
    });
    const postSpy = vi.spyOn(aiRecommendationService, 'generateAuditRecommendationsRequest');

    renderWithRouter(
      <AiInsightsSection
        auditId="audit-1"
        auditStatus="completed"
        subscriptionData={makeSubscription('pro', true)}
        isSubscriptionLoading={false}
      />
    );

    await waitFor(() => {
      expect(screen.getByText(sampleRecommendation.overallSummary)).toBeTruthy();
    });
    expect(postSpy).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Regenerate' })).toBeTruthy();
  });

  it('handles failed generation error cleanly and allows Retry Generation', async () => {
    vi.spyOn(aiRecommendationService, 'getAuditRecommendationsRequest').mockResolvedValueOnce({
      success: true,
      status: 'not_generated',
      recommendation: null,
    });
    const postSpy = vi
      .spyOn(aiRecommendationService, 'generateAuditRecommendationsRequest')
      .mockRejectedValueOnce(Object.assign(new Error('Upstream AI timeout'), { status: 503 }))
      .mockResolvedValueOnce({
        success: true,
        status: 'ready',
        recommendation: sampleRecommendation,
      });

    renderWithRouter(
      <AiInsightsSection
        auditId="audit-1"
        auditStatus="completed"
        subscriptionData={makeSubscription('pro', true)}
        isSubscriptionLoading={false}
      />
    );

    const generateBtn = await waitFor(
      () => screen.getAllByRole('button', { name: 'Generate Recommendations' })[0]
    );
    fireEvent.click(generateBtn);

    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toContain('Upstream AI timeout');
    });

    const retryBtn = screen.getByRole('button', { name: 'Retry Generation' });
    fireEvent.click(retryBtn);

    await waitFor(() => {
      expect(screen.getByText(sampleRecommendation.overallSummary)).toBeTruthy();
    });
    expect(postSpy).toHaveBeenCalledTimes(2);
  });

  it('recovers from HTTP 409 conflict with bounded polling until status transitions to ready', async () => {
    vi.useFakeTimers();

    const getSpy = vi
      .spyOn(aiRecommendationService, 'getAuditRecommendationsRequest')
      .mockResolvedValueOnce({
        success: true,
        status: 'not_generated',
        recommendation: null,
      })
      .mockResolvedValueOnce({
        success: true,
        status: 'generating',
        recommendation: { status: 'generating' },
      })
      .mockResolvedValueOnce({
        success: true,
        status: 'ready',
        recommendation: sampleRecommendation,
      });

    vi.spyOn(aiRecommendationService, 'generateAuditRecommendationsRequest').mockRejectedValueOnce(
      Object.assign(new Error('AI generation already in progress'), { status: 409 })
    );

    renderWithRouter(
      <AiInsightsSection
        auditId="audit-1"
        auditStatus="completed"
        subscriptionData={makeSubscription('pro', true)}
        isSubscriptionLoading={false}
      />
    );

    await act(async () => {
      await Promise.resolve();
    });

    const generateBtn = screen.getAllByRole('button', { name: 'Generate Recommendations' })[0];

    await act(async () => {
      fireEvent.click(generateBtn);
      await Promise.resolve();
    });

    expect(screen.getByText(/FlowPilot is analyzing the completed audit findings/i)).toBeTruthy();
    expect(getSpy).toHaveBeenCalledTimes(2);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
    });

    expect(getSpy).toHaveBeenCalledTimes(3);
    expect(screen.getByText(sampleRecommendation.overallSummary)).toBeTruthy();
  });

  it('requires confirmation before regenerating and preserves ready items on 429 failure', async () => {
    vi.spyOn(aiRecommendationService, 'getAuditRecommendationsRequest').mockResolvedValueOnce({
      success: true,
      status: 'ready',
      recommendation: sampleRecommendation,
    });
    const postSpy = vi
      .spyOn(aiRecommendationService, 'generateAuditRecommendationsRequest')
      .mockRejectedValueOnce(
        Object.assign(new Error('Regeneration limit reached for this audit execution'), {
          status: 429,
        })
      );

    renderWithRouter(
      <AiInsightsSection
        auditId="audit-1"
        auditStatus="completed"
        subscriptionData={makeSubscription('pro', true)}
        isSubscriptionLoading={false}
      />
    );

    const regenBtn = await waitFor(() => screen.getByRole('button', { name: 'Regenerate' }));
    fireEvent.click(regenBtn);
    expect(postSpy).not.toHaveBeenCalled();

    const confirmBtn = screen.getByRole('button', { name: 'Confirm Regenerate' });
    fireEvent.click(confirmBtn);

    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toContain('Regeneration limit reached');
    });

    expect(postSpy).toHaveBeenCalledWith('audit-1', {
      regenerate: true,
      signal: expect.any(AbortSignal),
    });
    // Existing recommendations remain cleanly rendered after failed regeneration
    expect(screen.getByText(sampleRecommendation.overallSummary)).toBeTruthy();
    expect(screen.getByText('Add unique meta descriptions to landing pages')).toBeTruthy();
  });

  it('renders clean empty state when ready recommendation items array is empty', async () => {
    vi.spyOn(aiRecommendationService, 'getAuditRecommendationsRequest').mockResolvedValueOnce({
      success: true,
      status: 'ready',
      recommendation: {
        ...sampleRecommendation,
        overallSummary: 'All automated checks passed cleanly.',
        items: [],
      },
    });

    renderWithRouter(
      <AiInsightsSection
        auditId="audit-1"
        auditStatus="completed"
        subscriptionData={makeSubscription('business', true)}
        isSubscriptionLoading={false}
      />
    );

    await waitFor(() => {
      expect(
        screen.getByText(/No actionable issues were identified that require AI remediation steps/i)
      ).toBeTruthy();
    });
  });

  it('renders potentially unsafe script strings safely as plain text', async () => {
    const xssPayload = '<script>window.__xssExecuted=true;</script><img src=x onerror=alert(1) />';
    vi.spyOn(aiRecommendationService, 'getAuditRecommendationsRequest').mockResolvedValueOnce({
      success: true,
      status: 'ready',
      recommendation: {
        ...sampleRecommendation,
        overallSummary: `Summary ${xssPayload}`,
        items: [
          {
            ...sampleRecommendation.items[0],
            issueTitle: `Title ${xssPayload}`,
          },
        ],
      },
    });

    const { container } = renderWithRouter(
      <AiInsightsSection
        auditId="audit-1"
        auditStatus="completed"
        subscriptionData={makeSubscription('pro', true)}
        isSubscriptionLoading={false}
      />
    );

    await waitFor(() => {
      expect(screen.getByText(`Summary ${xssPayload}`)).toBeTruthy();
      expect(screen.getByText(`Title ${xssPayload}`)).toBeTruthy();
    });
    expect(container.querySelectorAll('script').length).toBe(0);
    expect(container.querySelectorAll('img').length).toBe(0);
  });

  it('integrates cleanly inside AuditReportPage and filters page results on affected page click', async () => {
    vi.spyOn(auditService, 'getAuditDetailRequest').mockResolvedValue({
      audit: {
        id: 'audit-99',
        status: 'completed',
        website: { name: 'Example', url: 'https://example.com' },
        triggerType: 'manual',
        overallScore: 84,
        categoryScores: { seo: 80, accessibility: 90, performance: 85 },
        findings: [],
        crawlStats: { pagesAnalyzed: 2, robotsTxtStatus: 'found', brokenLinksFound: 0, brokenLinksChecked: 5 },
      },
    });

    const getPagesSpy = vi.spyOn(auditService, 'getAuditPagesRequest').mockResolvedValue({
      pages: [],
      pagination: { page: 1, limit: 6, total: 0, pages: 0 },
    });

    vi.spyOn(billingService, 'getSubscriptionRequest').mockResolvedValue(
      makeSubscription('pro', true)
    );

    vi.spyOn(aiRecommendationService, 'getAuditRecommendationsRequest').mockResolvedValue({
      success: true,
      status: 'ready',
      recommendation: sampleRecommendation,
    });

    // jsdom does not implement HTMLElement.prototype.scrollIntoView natively
    Element.prototype.scrollIntoView = vi.fn();

    render(
      <MemoryRouter initialEntries={['/audits/audit-99']}>
        <Routes>
          <Route path="/audits/:id" element={<AuditReportPage />} />
        </Routes>
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'AI Insights' })).toBeTruthy();
      expect(screen.getByText(sampleRecommendation.overallSummary)).toBeTruthy();
    });

    const aboutBtns = screen.getAllByRole('button', { name: 'https://example.com/about' });
    fireEvent.click(aboutBtns[0]);

    await waitFor(() => {
      expect(getPagesSpy).toHaveBeenCalledWith(
        'audit-99',
        expect.objectContaining({ url: 'https://example.com/about', page: 1 })
      );
    });
  });

  it('distinguishes pollable active-generation 409 codes from non-pollable 409 codes and polls during regeneration conflicts', async () => {
    vi.useFakeTimers();

    // Non-pollable 409: AUDIT_NOT_COMPLETED must NOT poll GET
    const getSpy1 = vi.spyOn(aiRecommendationService, 'getAuditRecommendationsRequest').mockResolvedValueOnce({
      success: true,
      status: 'not_generated',
      recommendation: null,
    });
    vi.spyOn(aiRecommendationService, 'generateAuditRecommendationsRequest').mockRejectedValueOnce(
      Object.assign(new Error('Audit is not completed yet'), {
        status: 409,
        code: 'AUDIT_NOT_COMPLETED',
      })
    );

    const firstRender = renderWithRouter(
      <AiInsightsSection
        auditId="audit-nonpoll-1"
        auditStatus="completed"
        subscriptionData={makeSubscription('pro', true)}
        isSubscriptionLoading={false}
      />
    );
    await act(async () => {
      await Promise.resolve();
    });
    fireEvent.click(screen.getAllByRole('button', { name: 'Generate Recommendations' })[0]);
    await act(async () => {
      await Promise.resolve();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(6000);
    });
    expect(getSpy1).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('alert').textContent).toContain('Audit is not completed yet');
    firstRender.unmount();

    vi.restoreAllMocks();

    // Non-pollable 409: AUDIT_EXECUTION_UNAVAILABLE must NOT poll GET
    const getSpy2 = vi.spyOn(aiRecommendationService, 'getAuditRecommendationsRequest').mockResolvedValueOnce({
      success: true,
      status: 'not_generated',
      recommendation: null,
    });
    vi.spyOn(aiRecommendationService, 'generateAuditRecommendationsRequest').mockRejectedValueOnce(
      Object.assign(new Error('Completed audit snapshot missing'), {
        status: 409,
        code: 'AUDIT_EXECUTION_UNAVAILABLE',
      })
    );
    const secondRender = renderWithRouter(
      <AiInsightsSection
        auditId="audit-nonpoll-2"
        auditStatus="completed"
        subscriptionData={makeSubscription('pro', true)}
        isSubscriptionLoading={false}
      />
    );
    await act(async () => {
      await Promise.resolve();
    });
    fireEvent.click(screen.getAllByRole('button', { name: 'Generate Recommendations' })[0]);
    await act(async () => {
      await Promise.resolve();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(6000);
    });
    expect(getSpy2).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('alert').textContent).toContain('Completed audit snapshot missing');
    secondRender.unmount();

    vi.restoreAllMocks();

    // Active conflict 409 during regeneration: AI_GENERATION_IN_PROGRESS preserves existing ready items & polls for newer version
    const updatedRec = {
      ...sampleRecommendation,
      generationCount: 2,
      generatedAt: '2026-11-26T12:00:00.000Z',
      overallSummary: 'Updated AI insights after concurrent regeneration finished.',
    };
    const getSpy3 = vi
      .spyOn(aiRecommendationService, 'getAuditRecommendationsRequest')
      .mockResolvedValueOnce({ success: true, status: 'ready', recommendation: sampleRecommendation })
      .mockResolvedValueOnce({ success: true, status: 'ready', recommendation: sampleRecommendation })
      .mockResolvedValueOnce({ success: true, status: 'ready', recommendation: updatedRec });

    vi.spyOn(aiRecommendationService, 'generateAuditRecommendationsRequest').mockRejectedValueOnce(
      Object.assign(new Error('AI recommendation generation is already in progress'), {
        status: 409,
        code: 'AI_GENERATION_IN_PROGRESS',
      })
    );

    renderWithRouter(
      <AiInsightsSection
        auditId="audit-regen-conflict"
        auditStatus="completed"
        subscriptionData={makeSubscription('pro', true)}
        isSubscriptionLoading={false}
      />
    );
    await act(async () => {
      await Promise.resolve();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Regenerate' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm Regenerate' }));
    await act(async () => {
      await Promise.resolve();
    });

    // Previous ready items stay visible while conflict polling begins
    expect(screen.getByText(sampleRecommendation.overallSummary)).toBeTruthy();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
      await Promise.resolve();
    });
    expect(getSpy3).toHaveBeenCalledTimes(2);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
      await Promise.resolve();
    });
    expect(getSpy3).toHaveBeenCalledTimes(3);
    expect(screen.getByText(updatedRec.overallSummary)).toBeTruthy();
  });

  it('never interprets subscription-loading failures or missing data as a Free plan and supports retry', async () => {
    vi.spyOn(auditService, 'getAuditDetailRequest').mockResolvedValue({
      audit: {
        id: 'audit-sub-err',
        status: 'completed',
        website: { id: 'site-1', name: 'Example', url: 'https://example.com' },
        targetUrl: 'https://example.com',
        triggerType: 'manual',
        overallScore: 80,
        categoryScores: { seo: 80, accessibility: 80, performance: 80 },
        findings: [],
        crawlStats: { pagesAnalyzed: 1, robotsTxtStatus: 'found', brokenLinksFound: 0, brokenLinksChecked: 1 },
      },
    });
    vi.spyOn(auditService, 'getAuditPagesRequest').mockResolvedValue({
      pages: [],
      pagination: { page: 1, limit: 6, total: 0, pages: 0 },
    });

    const subSpy = vi
      .spyOn(billingService, 'getSubscriptionRequest')
      .mockRejectedValueOnce(new Error('Billing service temporarily unavailable'))
      .mockResolvedValueOnce(makeSubscription('pro', true));

    const aiGetSpy = vi.spyOn(aiRecommendationService, 'getAuditRecommendationsRequest').mockResolvedValueOnce({
      success: true,
      status: 'ready',
      recommendation: sampleRecommendation,
    });

    render(
      <MemoryRouter initialEntries={['/audits/audit-sub-err']}>
        <Routes>
          <Route path="/audits/:id" element={<AuditReportPage />} />
        </Routes>
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText('Unable to Verify Subscription Status')).toBeTruthy();
    });

    expect(screen.queryByText('Pro & Business Feature')).toBeNull();
    expect(aiGetSpy).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Retry Subscription Check' }));

    await waitFor(() => {
      expect(screen.getByText(sampleRecommendation.overallSummary)).toBeTruthy();
    });
    expect(subSpy).toHaveBeenCalledTimes(2);
    expect(aiGetSpy).toHaveBeenCalledTimes(1);
  });
});
