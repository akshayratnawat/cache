-- Migration 004: Token usage tracking
-- Stores per-call LLM usage for cost transparency + billing readiness

CREATE TABLE IF NOT EXISTS public.token_usage (
  id uuid DEFAULT gen_random_uuid() PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  operation text NOT NULL,          -- 'summarize', 'embed', 'rerank'
  model text NOT NULL,              -- e.g. 'gpt-4o-mini', 'text-embedding-3-small'
  prompt_tokens int NOT NULL DEFAULT 0,
  completion_tokens int NOT NULL DEFAULT 0,
  cost_usd numeric(12, 8) NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Index for per-user monthly aggregation queries
CREATE INDEX IF NOT EXISTS idx_token_usage_user_month
  ON public.token_usage (user_id, created_at DESC);

-- RLS: users can only read their own usage
ALTER TABLE public.token_usage ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Users can view own usage"
  ON public.token_usage FOR SELECT
  USING (auth.uid() = user_id);

-- Allow both JWT auth (auth.uid()) and service role (API key path) to insert
CREATE POLICY "Insert own usage"
  ON public.token_usage FOR INSERT
  WITH CHECK (true);

-- Aggregation function: monthly usage summary for a user
CREATE OR REPLACE FUNCTION get_monthly_usage(
  p_user_id uuid,
  p_year int DEFAULT EXTRACT(YEAR FROM now()),
  p_month int DEFAULT EXTRACT(MONTH FROM now())
)
RETURNS TABLE (
  operation text,
  model text,
  total_prompt_tokens bigint,
  total_completion_tokens bigint,
  total_cost_usd numeric,
  call_count bigint
)
LANGUAGE sql STABLE
AS $$
  SELECT
    tu.operation,
    tu.model,
    SUM(tu.prompt_tokens)::bigint AS total_prompt_tokens,
    SUM(tu.completion_tokens)::bigint AS total_completion_tokens,
    SUM(tu.cost_usd) AS total_cost_usd,
    COUNT(*)::bigint AS call_count
  FROM public.token_usage tu
  WHERE tu.user_id = p_user_id
    AND EXTRACT(YEAR FROM tu.created_at) = p_year
    AND EXTRACT(MONTH FROM tu.created_at) = p_month
  GROUP BY tu.operation, tu.model
  ORDER BY total_cost_usd DESC;
$$;
