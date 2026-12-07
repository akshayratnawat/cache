-- Migration 005: API keys for programmatic access
-- Users generate long-lived API keys from the web app.
-- Backend accepts both Supabase JWT and API keys.

CREATE TABLE IF NOT EXISTS public.api_keys (
  id uuid DEFAULT gen_random_uuid() PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  name text NOT NULL DEFAULT 'default',        -- user-chosen label ("MCP", "CLI", "Telegram")
  key_hash text NOT NULL,                       -- SHA-256 hash of the key (never store plaintext)
  key_prefix text NOT NULL,                     -- first 8 chars for display ("cache_ab12...")
  last_used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Unique constraint: one hash per user (prevents duplicates)
CREATE UNIQUE INDEX IF NOT EXISTS idx_api_keys_hash ON public.api_keys (key_hash);

-- Fast lookup by hash (used on every authed request)
CREATE INDEX IF NOT EXISTS idx_api_keys_lookup ON public.api_keys (key_hash, user_id);

-- Per-user listing
CREATE INDEX IF NOT EXISTS idx_api_keys_user ON public.api_keys (user_id, created_at DESC);

-- RLS
ALTER TABLE public.api_keys ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Users can view own keys"
  ON public.api_keys FOR SELECT
  USING (auth.uid() = user_id);

CREATE POLICY "Users can insert own keys"
  ON public.api_keys FOR INSERT
  WITH CHECK (auth.uid() = user_id);

CREATE POLICY "Users can delete own keys"
  ON public.api_keys FOR DELETE
  USING (auth.uid() = user_id);

-- Max 5 keys per user (enforced at app level, not DB)
