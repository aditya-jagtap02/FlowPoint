import { parseAndNormalizeUrl } from '../security/ssrfGuard.js';
import { CRAWL_DEFAULTS } from './crawlerConstants.js';

export const createCrawlQueue = ({
  maxPages = CRAWL_DEFAULTS.MAX_PAGES,
  maxDepth = CRAWL_DEFAULTS.MAX_DEPTH,
  maxQueueCapacity = 120,
} = {}) => {
  const queue = [];
  let headIndex = 0;
  const seen = new Set();

  const normalizeKey = (rawUrl) => {
    const parsed = parseAndNormalizeUrl(rawUrl);
    return parsed.normalizedUrl;
  };

  const enqueue = (rawUrl, depth, { source = 'crawl' } = {}) => {
    if (typeof depth !== 'number' || Number.isNaN(depth) || depth < 0 || depth > maxDepth) {
      return { enqueued: false, reason: 'max_depth' };
    }

    let normalizedUrl;
    try {
      normalizedUrl = normalizeKey(rawUrl);
    } catch {
      return { enqueued: false, reason: 'invalid_url' };
    }

    if (seen.has(normalizedUrl)) {
      return { enqueued: false, reason: 'duplicate', normalizedUrl };
    }

    if (queue.length - headIndex >= maxQueueCapacity) {
      return { enqueued: false, reason: 'queue_capacity', normalizedUrl };
    }

    seen.add(normalizedUrl);
    queue.push({ url: normalizedUrl, depth, source });
    return { enqueued: true, normalizedUrl };
  };

  const dequeue = () => {
    if (headIndex >= queue.length) {
      return null;
    }
    const item = queue[headIndex];
    queue[headIndex] = undefined;
    headIndex += 1;
    if (headIndex > 50 && headIndex * 2 >= queue.length) {
      queue.splice(0, headIndex);
      headIndex = 0;
    }
    return item;
  };

  const size = () => queue.length - headIndex;
  const seenCount = () => seen.size;
  const hasSeen = (rawUrl) => {
    try {
      return seen.has(normalizeKey(rawUrl));
    } catch {
      return false;
    }
  };

  return {
    enqueue,
    dequeue,
    size,
    seenCount,
    hasSeen,
    maxPages,
    maxDepth,
  };
};
