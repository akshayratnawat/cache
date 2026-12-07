// Cache — Express dev server (replaces wrangler dev for local development)
// Same route handlers, no Cloudflare sandbox restrictions

import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import crypto from 'crypto';
import { createClient } from '@supabase/supabase-js';
import { createProvider } from './lib/llm.js';
import { fetchAndParse } from './lib/parser.js';
import { canonicalize } from './lib/identity.js';
import { retrieve } from './lib/retrieval.js';
import { buildUsageRecord } from './lib/pricing.js';

// ─── Usage logging ───────────────────────────────────────
async function logUsage(supabase, userId, usageRecords) {
  if (!usageRecords || usageRecords.length === 0) return;
  const rows = usageRecords
    .filter(u => u && u.prompt_tokens > 0)
    .map(u => ({
      user_id: userId,
      operation: u.operation,
      model: u.model,
      prompt_tokens: u.prompt_tokens,
      completion_tokens: u.completion_tokens,
      cost_usd: u.cost_usd,
    }));
  if (rows.length === 0) return;
  const { error } = await supabase.from('token_usage').insert(rows);
  if (error) console.error('[usage] Failed to log usage:', error.message);
}

const app = express();
const PORT = process.env.PORT || 8787;

// ─── Cached provider (created once at startup) ──────────
let _provider = null;
async function getProvider() {
  if (!_provider) _provider = await createProvider(process.env);
  return _provider;
}

// ─── Middleware ──────────────────────────────────────────

const ALLOWED_ORIGINS = [
  /^chrome-extension:\/\//,
  /^http:\/\/localhost(:\d+)?$/,
  /^https?:\/\/cache\.so$/,
  /^https?:\/\/app\.cache\.so$/,
];

app.use(cors({
  origin: (origin, callback) => {
    // Allow requests with no origin (curl, extensions, server-to-server)
    if (!origin) return callback(null, true);
    if (ALLOWED_ORIGINS.some(pattern => pattern.test(origin))) return callback(null, true);
    callback(new Error('CORS: origin not allowed'));
  },
  methods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'X-API-Key'],
}));
app.use(express.json({ limit: '1mb' }));

// ─── Simple rate limiter ─────────────────────────────────
const rateLimitMap = new Map();

// Evict expired entries every 5 minutes to prevent memory leak
setInterval(() => {
  const now = Date.now();
  for (const [key, record] of rateLimitMap) {
    if (now > record.resetAt) rateLimitMap.delete(key);
  }
}, 5 * 60 * 1000);

function rateLimit(windowMs, maxRequests) {
  return (req, res, next) => {
    const key = req.userId || req.ip;
    const now = Date.now();
    const record = rateLimitMap.get(key) || { count: 0, resetAt: now + windowMs };
    if (now > record.resetAt) {
      record.count = 0;
      record.resetAt = now + windowMs;
    }
    record.count++;
    rateLimitMap.set(key, record);
    if (record.count > maxRequests) {
      return res.status(429).json({ error: 'Rate limit exceeded. Try again later.' });
    }
    next();
  };
}

// ─── URL validation ──────────────────────────────────────
function isValidPublicUrl(urlStr) {
  try {
    const url = new URL(urlStr);
    if (!['http:', 'https:'].includes(url.protocol)) return false;
    // Block private/internal IPs
    const host = url.hostname;
    if (host === 'localhost' || host === '127.0.0.1' || host === '0.0.0.0') return false;
    if (host.startsWith('10.') || host.startsWith('192.168.') || host.startsWith('172.')) return false;
    if (host === '[::1]' || host.endsWith('.local') || host.endsWith('.internal')) return false;
    return true;
  } catch {
    return false;
  }
}

// ─── UUID validation ─────────────────────────────────────
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function isValidUUID(str) {
  return UUID_REGEX.test(str);
}

// ─── Auth middleware (JWT or API key) ────────────────────

function hashApiKey(key) {
  return crypto.createHash('sha256').update(key).digest('hex');
}

async function auth(req, res, next) {
  const header = req.headers.authorization;
  const apiKey = req.headers['x-api-key'];

  // Path 1: API key authentication
  if (apiKey) {
    // Basic format check
    if (typeof apiKey !== 'string' || apiKey.length < 10 || apiKey.length > 200) {
      return res.status(401).json({ error: 'Invalid API key' });
    }
    const keyHash = hashApiKey(apiKey);
    const adminSupabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);

    const { data: keyRow, error } = await adminSupabase
      .from('api_keys')
      .select('id, user_id')
      .eq('key_hash', keyHash)
      .maybeSingle();

    if (error || !keyRow) {
      return res.status(401).json({ error: 'Invalid API key' });
    }

    // Update last_used_at (fire-and-forget)
    adminSupabase.from('api_keys').update({ last_used_at: new Date().toISOString() }).eq('id', keyRow.id).then(() => {});

    req.userId = keyRow.user_id;
    req.supabase = adminSupabase;
    req.authMethod = 'api_key';
    return next();
  }

  // Path 2: JWT authentication (Supabase)
  if (!header?.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Missing Authorization header or X-API-Key' });
  }

  const jwt = header.slice(7);
  const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_ANON_KEY, {
    global: { headers: { Authorization: `Bearer ${jwt}` } },
  });

  const { data, error } = await supabase.auth.getUser(jwt);
  if (error || !data.user) {
    return res.status(401).json({ error: 'Invalid token' });
  }

  req.user = data.user;
  req.userId = data.user.id;
  req.supabase = supabase;
  req.authMethod = 'jwt';
  next();
}

// ─── Health ──────────────────────────────────────────────

app.get('/health', (req, res) => {
  res.json({ ok: true, service: 'cache-worker' });
});

// ─── POST /items ─────────────────────────────────────────

app.post('/items', auth, rateLimit(60000, 30), async (req, res) => {
  const { source_url, source_type = 'article', raw_content, title: providedTitle } = req.body;
  const wantStream = req.query.stream === 'true';

  if (!source_url && !raw_content) {
    return res.status(400).json({ error: 'Provide source_url or raw_content' });
  }

  // Validate URL to prevent SSRF
  if (source_url && !raw_content && !isValidPublicUrl(source_url)) {
    return res.status(400).json({ error: 'Invalid or non-public URL' });
  }

  // Helper to send SSE progress or no-op
  function sendProgress(stage, message) {
    console.log(`[items] ${stage}: ${message}`);
    if (wantStream) {
      res.write(`data: ${JSON.stringify({ stage, message })}\n\n`);
    }
  }

  // Set up SSE headers if streaming
  if (wantStream) {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      'Connection': 'keep-alive',
    });
  }

  let title = providedTitle || '';
  let content = raw_content || '';

  // Compute canonical ID for dedup
  const canonical_id = canonicalize(source_type, source_url, raw_content);

  if (canonical_id) {
    const { data: existing } = await req.supabase
      .from('items')
      .select('id, title')
      .eq('canonical_id', canonical_id)
      .eq('user_id', req.userId)
      .limit(1)
      .maybeSingle();

    if (existing) {
      if (wantStream) {
        res.write(`data: ${JSON.stringify({ stage: 'duplicate', message: 'Already in vault!', item: existing })}\n\n`);
        return res.end();
      }
      return res.status(409).json({ error: 'duplicate', message: 'Already in vault!', existing_id: existing.id, title: existing.title });
    }
  }

  // Fetch and parse if URL given without content
  if (source_url && !raw_content) {
    sendProgress('fetching', 'Getting info...');
    try {
      const parsed = await fetchAndParse(source_url);
      title = title || parsed.title;
      content = parsed.content;
      sendProgress('fetched', `Fetched "${title}" (${content.length} chars)`);
    } catch (err) {
      if (wantStream) {
        res.write(`data: ${JSON.stringify({ stage: 'error', message: err.message })}\n\n`);
        return res.end();
      }
      return res.status(422).json({ error: `Failed to fetch URL: ${err.message}` });
    }
  }

  if (!content || content.length < 20) {
    if (wantStream) {
      res.write(`data: ${JSON.stringify({ stage: 'error', message: 'Content too short' })}\n\n`);
      return res.end();
    }
    return res.status(422).json({ error: 'Content too short to process' });
  }

  // Summarize + embed
  const { llm, embedder } = await getProvider();
  let summary = '';
  let key_points = [];
  let tags = [];
  let embedding = null;
  const usageRecords = [];

  try {
    sendProgress('summarizing', 'Extracting key points...');
    const extracted = await llm.summarize(content, title);
    summary = extracted.summary;
    key_points = extracted.key_points;
    tags = extracted.tags || [];
    if (extracted.usage) usageRecords.push(extracted.usage);
    sendProgress('embedding', 'Embedding...');
    // Embed the dense summary (not raw content) — much cleaner signal
    const embedInput = `${title}. ${summary}. ${key_points.join('. ')}`;
    const embedResult = await embedder.embed(embedInput);
    embedding = embedResult.embedding || embedResult;
    if (embedResult.usage) usageRecords.push(embedResult.usage);
    console.log(`[items] Summary: "${summary.slice(0, 80)}..."`);
    console.log(`[items] Key points: ${key_points.length}`);
    console.log(`[items] Tags: ${tags.join(', ')}`);
    console.log(`[items] Embedding: ${embedding.length} dims`);
  } catch (err) {
    console.error('[items] LLM error:', err.message);
    const { data } = await req.supabase
      .from('items')
      .insert({ user_id: req.userId, source_url, source_type, title: title || null, raw_content: content, canonical_id, status: 'failed' })
      .select('id')
      .single();
    if (wantStream) {
      res.write(`data: ${JSON.stringify({ stage: 'error', message: `LLM error: ${err.message}`, id: data?.id })}\n\n`);
      return res.end();
    }
    return res.status(201).json({ id: data?.id, status: 'failed', error: err.message });
  }

  // Store
  sendProgress('storing', 'Saving to vault...');
  const embeddingStr = `[${embedding.join(',')}]`;
  const { data, error } = await req.supabase
    .from('items')
    .insert({
      user_id: req.userId,
      source_url,
      source_type,
      title: title || null,
      raw_content: content,
      summary,
      key_points,
      tags,
      canonical_id,
      embedding: embeddingStr,
      status: 'ready',
    })
    .select('id, title, summary, status')
    .single();

  if (error) {
    console.error('[items] Supabase insert error:', error.message);
    if (wantStream) {
      res.write(`data: ${JSON.stringify({ stage: 'error', message: error.message })}\n\n`);
      return res.end();
    }
    return res.status(500).json({ error: error.message });
  }

  console.log(`[items] ✓ Saved item ${data.id}`);

  // Log token usage (fire-and-forget, don't block response)
  logUsage(req.supabase, req.userId, usageRecords).catch(() => {});

  if (wantStream) {
    res.write(`data: ${JSON.stringify({ stage: 'done', message: 'Ready in vault!', item: data })}\n\n`);
    return res.end();
  }
  res.status(201).json(data);
});

// ─── GET /items ──────────────────────────────────────────

app.get('/items', auth, async (req, res) => {
  const limit = Math.min(parseInt(req.query.limit || '20'), 100);

  const { data, error } = await req.supabase
    .from('items')
    .select('id, source_url, source_type, title, summary, status, created_at')
    .eq('user_id', req.userId)
    .eq('status', 'ready')
    .order('created_at', { ascending: false })
    .limit(limit);

  if (error) return res.status(500).json({ error: error.message });
  res.json({ items: data });
});

// ─── DELETE /items ───────────────────────────────────────

app.delete('/items', auth, async (req, res) => {
  const { ids } = req.body;

  if (!ids || !Array.isArray(ids) || ids.length === 0 || ids.length > 100) {
    return res.status(400).json({ error: 'Provide an array of 1-100 item ids' });
  }

  const { error } = await req.supabase
    .from('items')
    .delete()
    .in('id', ids)
    .eq('user_id', req.userId);

  if (error) {
    console.error('[items] Delete error:', error.message);
    return res.status(500).json({ error: error.message });
  }

  console.log(`[items] ✓ Deleted ${ids.length} item(s)`);
  res.json({ deleted: ids.length });
});

// ─── GET /usage ──────────────────────────────────────────

app.get('/usage', auth, async (req, res) => {
  const year = parseInt(req.query.year) || new Date().getFullYear();
  const month = parseInt(req.query.month) || (new Date().getMonth() + 1);

  const { data, error } = await req.supabase.rpc('get_monthly_usage', {
    p_user_id: req.userId,
    p_year: year,
    p_month: month,
  });

  if (error) {
    console.error('[usage] Error:', error.message);
    return res.status(500).json({ error: error.message });
  }

  // Compute totals
  const breakdown = data || [];
  const totals = breakdown.reduce((acc, row) => ({
    prompt_tokens: acc.prompt_tokens + (row.total_prompt_tokens || 0),
    completion_tokens: acc.completion_tokens + (row.total_completion_tokens || 0),
    cost_usd: acc.cost_usd + parseFloat(row.total_cost_usd || 0),
    calls: acc.calls + (row.call_count || 0),
  }), { prompt_tokens: 0, completion_tokens: 0, cost_usd: 0, calls: 0 });

  res.json({
    year,
    month,
    totals,
    breakdown,
  });
});

// ─── API Keys ────────────────────────────────────────────

// Generate a new API key
app.post('/api-keys', auth, rateLimit(60000, 10), async (req, res) => {
  const { name = 'default' } = req.body;
  // Sanitize name — alphanumeric, spaces, hyphens only
  const safeName = String(name).replace(/[^a-zA-Z0-9\s\-_]/g, '').slice(0, 50) || 'default';

  // Limit to 5 keys per user
  const adminSupabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
  const { count } = await adminSupabase
    .from('api_keys')
    .select('id', { count: 'exact', head: true })
    .eq('user_id', req.userId);

  if (count >= 5) {
    return res.status(400).json({ error: 'Maximum 5 API keys allowed. Delete one first.' });
  }

  // Generate key: cache_<32 random hex chars>
  const rawKey = `cache_${crypto.randomBytes(24).toString('hex')}`;
  const keyHash = hashApiKey(rawKey);
  const keyPrefix = rawKey.slice(0, 14);

  const { data, error } = await adminSupabase
    .from('api_keys')
    .insert({
      user_id: req.userId,
      name: safeName,
      key_hash: keyHash,
      key_prefix: keyPrefix,
    })
    .select('id, name, key_prefix, created_at')
    .single();

  if (error) {
    console.error('[api-keys] Create error:', error.message);
    return res.status(500).json({ error: error.message });
  }

  // Return the raw key ONCE — it's never stored or retrievable again
  console.log(`[api-keys] ✓ Created key "${name}" for user ${req.userId}`);
  res.status(201).json({ ...data, key: rawKey });
});

// List API keys (never returns the actual key, only prefix)
app.get('/api-keys', auth, async (req, res) => {
  const adminSupabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
  const { data, error } = await adminSupabase
    .from('api_keys')
    .select('id, name, key_prefix, last_used_at, created_at')
    .eq('user_id', req.userId)
    .order('created_at', { ascending: false });

  if (error) return res.status(500).json({ error: error.message });
  res.json({ keys: data });
});

// Delete an API key
app.delete('/api-keys/:id', auth, async (req, res) => {
  if (!isValidUUID(req.params.id)) {
    return res.status(400).json({ error: 'Invalid key ID' });
  }
  const adminSupabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
  const { error } = await adminSupabase
    .from('api_keys')
    .delete()
    .eq('id', req.params.id)
    .eq('user_id', req.userId);

  if (error) {
    console.error('[api-keys] Delete error:', error.message);
    return res.status(500).json({ error: error.message });
  }

  console.log(`[api-keys] ✓ Deleted key ${req.params.id}`);
  res.json({ deleted: true });
});

// ─── POST /retrieve ──────────────────────────────────────

app.post('/retrieve', auth, async (req, res) => {
  const { query, k = 3 } = req.body;

  try {
    const { embedder } = await getProvider();
    const result = await retrieve(query, req.userId, req.supabase, embedder, k);

    // Log retrieval token usage (fire-and-forget)
    if (result.usage && result.usage.length > 0) {
      logUsage(req.supabase, req.userId, result.usage).catch(() => {});
    }

    res.json(result);
  } catch (err) {
    console.error('[retrieve] Error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// ─── Start ───────────────────────────────────────────────

app.listen(PORT, async () => {
  const { provider } = await getProvider();
  console.log(`\n⚡ Cache worker running on http://localhost:${PORT}`);
  console.log(`   LLM: ${provider}`);
  console.log(`   Embed: ${process.env.EMBED_PROVIDER || 'ollama'}`);
  console.log(`   Supabase: ${process.env.SUPABASE_URL}\n`);
});
