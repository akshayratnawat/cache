// Model pricing config + cost calculator + auto-selector
// Source: https://developers.openai.com/api/docs/pricing (May 2026)
// Update these when models change — single source of truth.

// ─── Pricing per 1M tokens ──────────────────────────────

const MODEL_PRICING = {
  // Chat / completion models
  'gpt-5.4-nano':  { input: 0.20,  output: 1.25  },
  'gpt-5.4-mini':  { input: 0.75,  output: 4.50  },
  'gpt-5.4':       { input: 2.50,  output: 15.00 },
  'gpt-4o-mini':   { input: 0.15,  output: 0.60  },

  // Embedding models
  'text-embedding-3-small': { input: 0.02, output: 0 },
  'text-embedding-3-large': { input: 0.13, output: 0 },
};

// ─── Model preferences per operation ────────────────────
// Ordered cheapest → most expensive. First one is used.
// Switch by changing the order or removing entries.

const MODEL_PREFERENCES = {
  summarize:      'gpt-4o-mini',     // Proven quality; switch to gpt-5.4-nano after validation
  rerank:         'gpt-4o-mini',     // Light task — nano candidate after testing
  embed:          'text-embedding-3-small',
};

// ─── Cost calculator ─────────────────────────────────────

export function calculateCost(model, promptTokens, completionTokens = 0) {
  const pricing = MODEL_PRICING[model];
  if (!pricing) return 0;

  const inputCost  = (promptTokens / 1_000_000) * pricing.input;
  const outputCost = (completionTokens / 1_000_000) * pricing.output;
  return inputCost + outputCost;
}

// ─── Model selector ──────────────────────────────────────

export function getModel(operation) {
  return MODEL_PREFERENCES[operation] || 'gpt-4o-mini';
}

// ─── Build usage record ─────────────────────────────────

export function buildUsageRecord(operation, model, usage) {
  const promptTokens = usage?.prompt_tokens || 0;
  const completionTokens = usage?.completion_tokens || 0;
  return {
    operation,
    model,
    prompt_tokens: promptTokens,
    completion_tokens: completionTokens,
    cost_usd: calculateCost(model, promptTokens, completionTokens),
  };
}
