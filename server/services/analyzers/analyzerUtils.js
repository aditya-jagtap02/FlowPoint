import * as cheerio from 'cheerio';

export const loadHtmlDocument = (html) => {
  if (typeof html === 'function') {
    return html;
  }
  return cheerio.load(String(html || ''));
};

export const createFinding = ({
  checkId,
  category,
  severity,
  title,
  description,
  affectedUrl = null,
  recommendation,
  evidence = null,
}) => ({
  checkId,
  category,
  severity,
  title,
  description,
  affectedUrl,
  recommendation,
  evidence,
});

export const getNormalizedTitle = ($) => $('head > title, title').first().text().replace(/\s+/g, ' ').trim();

export const getMetaContentByName = ($, targetName) => {
  const loweredTarget = targetName.toLowerCase();
  let matched = null;
  $('meta[name]').each((_, el) => {
    const attrName = ($(el).attr('name') || '').trim().toLowerCase();
    if (attrName === loweredTarget) {
      matched = ($(el).attr('content') || '').trim();
      return false;
    }
    return undefined;
  });
  return matched;
};

export const getMetaContentByProperty = ($, targetProperty) => {
  const loweredTarget = targetProperty.toLowerCase();
  let matched = null;
  $('meta[property]').each((_, el) => {
    const attrProp = ($(el).attr('property') || '').trim().toLowerCase();
    if (attrProp === loweredTarget) {
      matched = ($(el).attr('content') || '').trim();
      return false;
    }
    return undefined;
  });
  return matched;
};

export const getHtmlLang = ($) => ($('html').first().attr('lang') || '').trim();

export const getViewportMeta = ($) => (getMetaContentByName($, 'viewport') || '').toLowerCase();

export const inspectImagesAlt = ($) => {
  let missingAltCount = 0;
  let decorativeAltCount = 0;
  let totalImages = 0;
  $('img').each((_, img) => {
    totalImages += 1;
    const alt = $(img).attr('alt');
    if (alt === undefined) {
      missingAltCount += 1;
    } else if (alt.trim() === '') {
      decorativeAltCount += 1;
    }
  });
  return { missingAltCount, decorativeAltCount, totalImages };
};

export const inspectHeadingOutline = ($) => {
  const levels = [];
  let emptyCount = 0;
  $('h1, h2, h3, h4, h5, h6').each((_, heading) => {
    const level = Number(heading.tagName.slice(1));
    levels.push(level);
    const $h = $(heading);
    const hasText =
      $h.text().replace(/\s+/g, ' ').trim().length > 0 ||
      Boolean(($h.attr('aria-label') || '').trim());
    if (!hasText) {
      emptyCount += 1;
    }
  });

  const skippedTransitions = [];
  for (let i = 1; i < levels.length; i += 1) {
    const prev = levels[i - 1];
    const curr = levels[i];
    if (curr - prev > 1) {
      skippedTransitions.push(`h${prev}->h${curr}`);
    }
  }

  return { levels, emptyCount, skippedTransitions };
};
