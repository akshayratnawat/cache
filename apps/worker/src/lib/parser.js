// Readability-based article extraction
// Runs server-side: fetch URL → parse HTML → extract clean text + title

// ─── SSRF Protection ────────────────────────────────────
function isAllowedUrl(url) {
  try {
    const u = new URL(url);
    // Only allow http/https
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
    // Block private/internal IPs
    const host = u.hostname;
    if (host === 'localhost' || host === '127.0.0.1' || host === '::1') return false;
    if (host.startsWith('10.') || host.startsWith('192.168.') || host.startsWith('172.')) return false;
    if (host === '169.254.169.254') return false; // AWS metadata
    if (host.startsWith('0.') || host === '0.0.0.0') return false;
    return true;
  } catch { return false; }
}

const MAX_RESPONSE_BYTES = 5 * 1024 * 1024; // 5MB max

export async function fetchAndParse(url) {
  // Validate URL before fetching
  if (!isAllowedUrl(url)) {
    throw new Error(`URL not allowed: ${url}`);
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 30000); // 30s timeout

  let res;
  try {
    res = await fetch(url, {
      headers: {
        "User-Agent": "Mozilla/5.0 (compatible; CacheBot/1.0; +https://cache.so)",
        Accept: "text/html,application/xhtml+xml",
      },
      redirect: "follow",
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timeout);
  }

  if (!res.ok) {
    throw new Error(`Failed to fetch ${url}: ${res.status}`);
  }

  // Check Content-Type — only process HTML/text
  const contentType = res.headers.get('content-type') || '';
  if (!contentType.includes('text/') && !contentType.includes('html') && !contentType.includes('xml')) {
    throw new Error(`Unsupported content type: ${contentType}`);
  }

  // Check Content-Length if available
  const contentLength = parseInt(res.headers.get('content-length') || '0');
  if (contentLength > MAX_RESPONSE_BYTES) {
    throw new Error(`Response too large: ${contentLength} bytes`);
  }

  const html = await res.text();

  // Simple extraction without @mozilla/readability (which needs DOM)
  // For Iter 0: regex-based extraction of main text content
  // TODO: Replace with Readability in a proper DOM environment (e.g., linkedom)
  const title = extractTitle(html);
  const content = extractTextContent(html);
  const byline = extractMeta(html, "author") || "";
  const siteName = extractMeta(html, "og:site_name") || new URL(url).hostname;
  const excerpt = content.slice(0, 300);

  return { title, content, excerpt, siteName, byline };
}

function extractTitle(html) {
  // Try og:title first, then <title>
  const ogMatch = html.match(/<meta[^>]*property=["']og:title["'][^>]*content=["']([^"']+)["']/i);
  if (ogMatch) return decodeEntities(ogMatch[1]);

  const titleMatch = html.match(/<title[^>]*>([^<]+)<\/title>/i);
  if (titleMatch) return decodeEntities(titleMatch[1].trim());

  return "(untitled)";
}

function extractMeta(html, name) {
  const pattern = new RegExp(
    `<meta[^>]*(?:name|property)=["']${name}["'][^>]*content=["']([^"']+)["']`,
    "i"
  );
  const match = html.match(pattern);
  return match ? decodeEntities(match[1]) : null;
}

function extractTextContent(html) {
  // Strip script, style, nav, header, footer tags and their content
  let text = html;
  text = text.replace(/<script[\s\S]*?<\/script>/gi, "");
  text = text.replace(/<style[\s\S]*?<\/style>/gi, "");
  text = text.replace(/<nav[\s\S]*?<\/nav>/gi, "");
  text = text.replace(/<header[\s\S]*?<\/header>/gi, "");
  text = text.replace(/<footer[\s\S]*?<\/footer>/gi, "");
  text = text.replace(/<aside[\s\S]*?<\/aside>/gi, "");

  // Strip all remaining tags
  text = text.replace(/<[^>]+>/g, " ");

  // Decode entities, collapse whitespace
  text = decodeEntities(text);
  text = text.replace(/\s+/g, " ").trim();

  // Cap at 50k chars
  return text.slice(0, 50000);
}

function decodeEntities(str) {
  return str
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, " ");
}
