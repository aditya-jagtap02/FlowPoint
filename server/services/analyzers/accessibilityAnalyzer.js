import {
  createFinding,
  getHtmlLang,
  getNormalizedTitle,
  getViewportMeta,
  inspectHeadingOutline,
  inspectImagesAlt,
  loadHtmlDocument,
} from './analyzerUtils.js';

export const ACCESSIBILITY_LIMITATIONS = Object.freeze([
  'Automated HTML inspection checks semantic markup only and does not evaluate rendered color contrast.',
  'JavaScript-only interactions, computed focus traps, and full WCAG compliance require browser testing and manual review.',
]);

const hasAccessibleLabel = ($, el, { includeValueAttr = false, includeImgAlt = false } = {}) => {
  const $el = $(el);
  if (($el.attr('aria-label') || '').trim()) return true;
  if (($el.attr('aria-labelledby') || '').trim()) return true;
  if (($el.attr('title') || '').trim()) return true;
  if ($el.text().replace(/\s+/g, ' ').trim()) return true;
  if (includeValueAttr && ($el.attr('value') || '').trim()) return true;
  if (includeImgAlt) {
    const hasImgAlt = $el
      .find('img[alt]')
      .toArray()
      .some((img) => ($(img).attr('alt') || '').trim().length > 0);
    if (hasImgAlt) return true;
  }
  return false;
};

const parseMaximumScale = (viewportContent) => {
  const match = viewportContent.match(/maximum-scale\s*=\s*([0-9.]+)/i);
  if (!match) return null;
  const num = Number(match[1]);
  return Number.isFinite(num) ? num : null;
};

export const analyzePageAccessibility = (page, doc = null) => {
  const $ = doc || loadHtmlDocument(page.bodyText);
  const pageUrl = page.finalUrl || page.url;
  const findings = [];

  const htmlLang = getHtmlLang($);
  if (!htmlLang) {
    findings.push(
      createFinding({
        checkId: 'a11y_missing_html_lang',
        category: 'accessibility',
        severity: 'critical',
        title: 'Missing language attribute on <html>',
        description: 'The root <html> element does not declare a non-empty lang attribute.',
        affectedUrl: pageUrl,
        recommendation: 'Add a valid language code to the root element (e.g., <html lang="en">).',
      })
    );
  }

  const pageTitle = getNormalizedTitle($);
  if (!pageTitle) {
    findings.push(
      createFinding({
        checkId: 'a11y_missing_page_title',
        category: 'accessibility',
        severity: 'critical',
        title: 'Missing accessible page <title>',
        description: 'Screen readers announce the page <title> first; this page has no title.',
        affectedUrl: pageUrl,
        recommendation: 'Provide a descriptive, non-empty <title> element in <head>.',
      })
    );
  }

  const { missingAltCount, decorativeAltCount } = inspectImagesAlt($);
  if (missingAltCount > 0) {
    findings.push(
      createFinding({
        checkId: 'a11y_img_missing_alt',
        category: 'accessibility',
        severity: 'critical',
        title: 'Images missing alt attributes',
        description: `Found ${missingAltCount} <img> element(s) lacking an alt attribute.`,
        affectedUrl: pageUrl,
        recommendation: 'Add descriptive alt text to informative images or alt="" for decorative images.',
        evidence: { missingAltCount, decorativeAltCount },
      })
    );
  }

  let unlabeledButtons = 0;
  $('button, [role="button"], input[type="button"], input[type="submit"], input[type="reset"]').each(
    (_, btn) => {
      const isInput = btn.tagName?.toLowerCase() === 'input';
      if (!hasAccessibleLabel($, btn, { includeValueAttr: isInput, includeImgAlt: true })) {
        unlabeledButtons += 1;
      }
    }
  );
  if (unlabeledButtons > 0) {
    findings.push(
      createFinding({
        checkId: 'a11y_button_missing_name',
        category: 'accessibility',
        severity: 'critical',
        title: 'Buttons without accessible names',
        description: `Found ${unlabeledButtons} button control(s) without visible text, aria-label, or accessible name.`,
        affectedUrl: pageUrl,
        recommendation: 'Provide concise button text, an aria-label, or an aria-labelledby reference.',
        evidence: { count: unlabeledButtons },
      })
    );
  }

  let unlabeledLinks = 0;
  $('a[href]').each((_, anchor) => {
    if (!hasAccessibleLabel($, anchor, { includeImgAlt: true })) {
      unlabeledLinks += 1;
    }
  });
  if (unlabeledLinks > 0) {
    findings.push(
      createFinding({
        checkId: 'a11y_link_missing_name',
        category: 'accessibility',
        severity: 'warning',
        title: 'Links without accessible text',
        description: `Found ${unlabeledLinks} link(s) with no discernible text or accessible label.`,
        affectedUrl: pageUrl,
        recommendation: 'Include meaningful anchor text, image alt text, or an aria-label on each link.',
        evidence: { count: unlabeledLinks },
      })
    );
  }

  let unlabeledFormControls = 0;
  $('input, select, textarea').each((_, control) => {
    const tagName = control.tagName?.toLowerCase();
    const inputType = (($(control).attr('type') || 'text') + '').toLowerCase();
    if (
      tagName === 'input' &&
      ['hidden', 'submit', 'button', 'reset', 'image'].includes(inputType)
    ) {
      return;
    }

    const $control = $(control);
    if (
      ($control.attr('aria-label') || '').trim() ||
      ($control.attr('aria-labelledby') || '').trim() ||
      ($control.attr('title') || '').trim()
    ) {
      return;
    }

    if ($control.closest('label').length > 0) {
      return;
    }

    const id = ($control.attr('id') || '').trim();
    if (id) {
      const matchingLabel = $('label[for]')
        .toArray()
        .some((label) => ($(label).attr('for') || '').trim() === id);
      if (matchingLabel) {
        return;
      }
    }

    unlabeledFormControls += 1;
  });
  if (unlabeledFormControls > 0) {
    findings.push(
      createFinding({
        checkId: 'a11y_form_control_missing_label',
        category: 'accessibility',
        severity: 'critical',
        title: 'Form controls missing accessible labels',
        description: `Found ${unlabeledFormControls} form input, select, or textarea control(s) without an associated label.`,
        affectedUrl: pageUrl,
        recommendation: 'Associate each form control with a <label for="...">, wrapping <label>, or aria-label.',
        evidence: { count: unlabeledFormControls },
      })
    );
  }

  const { emptyCount: emptyHeadings, skippedTransitions } = inspectHeadingOutline($);

  if (emptyHeadings > 0) {
    findings.push(
      createFinding({
        checkId: 'a11y_empty_heading',
        category: 'accessibility',
        severity: 'warning',
        title: 'Empty heading element detected',
        description: `Found ${emptyHeadings} heading tag(s) with no text content.`,
        affectedUrl: pageUrl,
        recommendation: 'Remove empty heading tags or provide clear heading text.',
        evidence: { count: emptyHeadings },
      })
    );
  }

  if (skippedTransitions.length > 0) {
    findings.push(
      createFinding({
        checkId: 'a11y_heading_hierarchy_skip',
        category: 'accessibility',
        severity: 'warning',
        title: 'Skipped heading hierarchy levels',
        description: `Heading outline skips intermediate levels (${skippedTransitions.slice(0, 5).join(', ')}).`,
        affectedUrl: pageUrl,
        recommendation: 'Maintain a sequential heading hierarchy without skipping levels.',
        evidence: { skippedTransitions },
      })
    );
  }

  const viewportMeta = getViewportMeta($);
  const maxScale = viewportMeta ? parseMaximumScale(viewportMeta) : null;
  if (!viewportMeta) {
    findings.push(
      createFinding({
        checkId: 'a11y_missing_viewport',
        category: 'accessibility',
        severity: 'warning',
        title: 'Missing viewport metadata',
        description: 'No <meta name="viewport"> declaration was found on this page.',
        affectedUrl: pageUrl,
        recommendation: 'Add <meta name="viewport" content="width=device-width, initial-scale=1"> to support accessible mobile scaling.',
      })
    );
  } else if (
    /user-scalable\s*=\s*(no|0)/i.test(viewportMeta) ||
    (maxScale !== null && maxScale < 2)
  ) {
    findings.push(
      createFinding({
        checkId: 'a11y_viewport_zoom_disabled',
        category: 'accessibility',
        severity: 'warning',
        title: 'Viewport meta restricts user zoom',
        description: `The viewport meta tag ("${viewportMeta}") disables or excessively limits pinch-to-zoom.`,
        affectedUrl: pageUrl,
        recommendation: 'Avoid user-scalable=no and allow zooming up to at least 2x.',
        evidence: { viewportMeta },
      })
    );
  }

  let tablesWithoutHeaders = 0;
  $('table').each((_, table) => {
    const role = (($(table).attr('role') || '') + '').trim().toLowerCase();
    if (role === 'presentation' || role === 'none') {
      return;
    }
    if ($(table).find('th').length === 0) {
      tablesWithoutHeaders += 1;
    }
  });
  if (tablesWithoutHeaders > 0) {
    findings.push(
      createFinding({
        checkId: 'a11y_table_missing_headers',
        category: 'accessibility',
        severity: 'warning',
        title: 'Data tables missing header cells',
        description: `Found ${tablesWithoutHeaders} non-presentational <table> element(s) with no <th> cells.`,
        affectedUrl: pageUrl,
        recommendation: 'Use <th> header elements (with scope where appropriate) for data tables.',
        evidence: { count: tablesWithoutHeaders },
      })
    );
  }

  let iframesWithoutTitle = 0;
  $('iframe').each((_, frame) => {
    const $frame = $(frame);
    if (!($frame.attr('title') || '').trim() && !($frame.attr('aria-label') || '').trim()) {
      iframesWithoutTitle += 1;
    }
  });
  if (iframesWithoutTitle > 0) {
    findings.push(
      createFinding({
        checkId: 'a11y_iframe_missing_title',
        category: 'accessibility',
        severity: 'warning',
        title: 'Embedded iframes missing title attributes',
        description: `Found ${iframesWithoutTitle} <iframe> element(s) without a title or aria-label.`,
        affectedUrl: pageUrl,
        recommendation: 'Add a descriptive title attribute to every non-hidden <iframe>.',
        evidence: { count: iframesWithoutTitle },
      })
    );
  }

  return {
    findings,
    decorativeImagesCount: decorativeAltCount,
  };
};

export const analyzeSiteAccessibility = (crawlResult) => {
  const analyzablePages = (crawlResult.pages || []).filter((p) => p.ok);
  const pageResults = new Map();

  for (const page of analyzablePages) {
    const doc = loadHtmlDocument(page.bodyText);
    pageResults.set(page.url, analyzePageAccessibility(page, doc));
  }

  return {
    pageResults,
    manualReviewNotes: [...ACCESSIBILITY_LIMITATIONS],
  };
};
