-- Migration 002: Add canonical_id for dedup + key_points for dense extraction
-- Run in Supabase SQL editor

ALTER TABLE public.items ADD COLUMN IF NOT EXISTS canonical_id text;
ALTER TABLE public.items ADD COLUMN IF NOT EXISTS key_points jsonb;

-- Unique dedup index: same user + same canonical_id = duplicate
CREATE UNIQUE INDEX IF NOT EXISTS idx_items_canonical
  ON public.items(user_id, canonical_id) WHERE canonical_id IS NOT NULL;
