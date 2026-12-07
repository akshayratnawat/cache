// Identity layer — canonical dedup keys per content type
// Today: URL normalization. Tomorrow: tweet IDs, image hashes, etc.

import { createHash } from 'crypto';

// Tracking params to strip from URLs
const TRACKING_PARAMS = new Set([
  'utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content',
  'fbclid', 'gclid', 'gclsrc', 'dclid', 'msclkid',
  'ref', 'source', 'mc_cid', 'mc_eid',
  'yclid', 'twclid', '_hsenc', '_hsmi',
  'mkt_tok', 'igshid', 'si', 'feature',
]);

export function normalizeUrl(url) {
  try {
    const u = new URL(url);

    // Force https
    u.protocol = 'https:';

    // Lowercase hostname
    u.hostname = u.hostname.toLowerCase();

    // Strip fragment
    u.hash = '';

    // Strip tracking params, sort remaining
    const params = new URLSearchParams(u.search);
    const cleaned = new URLSearchParams();
    const keys = [...params.keys()].sort();
    for (const key of keys) {
      if (!TRACKING_PARAMS.has(key.toLowerCase())) {
        cleaned.set(key, params.get(key));
      }
    }
    u.search = cleaned.toString() ? `?${cleaned.toString()}` : '';

    // Strip trailing slash (unless it's just the root)
    let result = u.toString();
    if (result.endsWith('/') && u.pathname !== '/') {
      result = result.slice(0, -1);
    }

    return result;
  } catch {
    return url; // If URL parsing fails, return as-is
  }
}

export function contentHash(text) {
  return createHash('sha256').update(text).digest('hex').slice(0, 16);
}

// Compute a canonical dedup key per content type
export function canonicalize(sourceType, sourceUrl, content) {
  switch (sourceType) {
    case 'article':
    case 'pdf':
      if (sourceUrl) return normalizeUrl(sourceUrl);
      if (content) return `${sourceType}:${contentHash(content)}`;
      return null;

    case 'youtube':
      if (sourceUrl) {
        const videoId = extractYouTubeId(sourceUrl);
        if (videoId) return `yt:${videoId}`;
      }
      return sourceUrl ? normalizeUrl(sourceUrl) : null;

    case 'tweet':
      if (sourceUrl) {
        const tweetId = extractTweetId(sourceUrl);
        if (tweetId) return `tw:${tweetId}`;
      }
      return sourceUrl ? normalizeUrl(sourceUrl) : null;

    case 'selection':
    case 'highlight':
      if (sourceUrl && content) {
        return `sel:${contentHash(normalizeUrl(sourceUrl) + content)}`;
      }
      if (content) return `sel:${contentHash(content)}`;
      return null;

    case 'note':
      if (content) return `note:${contentHash(content)}`;
      return null;

    default:
      if (sourceUrl) return normalizeUrl(sourceUrl);
      if (content) return `${sourceType}:${contentHash(content)}`;
      return null;
  }
}

function extractYouTubeId(url) {
  const match = url.match(/(?:youtu\.be\/|youtube\.com\/watch\?v=|youtube\.com\/embed\/)([a-zA-Z0-9_-]{11})/);
  return match ? match[1] : null;
}

function extractTweetId(url) {
  const match = url.match(/(?:twitter\.com|x\.com)\/\w+\/status\/(\d+)/);
  return match ? match[1] : null;
}
