-- Migration 003: Multi-signal retrieval — tags + full-text search
-- Run in Supabase SQL editor

-- 1. Tags column (extracted during summarization)
ALTER TABLE public.items ADD COLUMN IF NOT EXISTS tags text[];
CREATE INDEX IF NOT EXISTS idx_items_tags ON public.items USING gin(tags);

-- 2. Full-text search column (auto-generated from title + summary)
ALTER TABLE public.items ADD COLUMN IF NOT EXISTS search_text tsvector
  GENERATED ALWAYS AS (
    to_tsvector('english', coalesce(title,'') || ' ' || coalesce(summary,''))
  ) STORED;
CREATE INDEX IF NOT EXISTS idx_items_fts ON public.items USING gin(search_text);

-- 3. FTS search function (keyword signal)
CREATE OR REPLACE FUNCTION search_items_fts(
  query_text text,
  p_user_id uuid,
  match_count int default 20
)
RETURNS TABLE (
  id uuid,
  source_url text,
  title text,
  summary text,
  tags text[],
  created_at timestamptz,
  rank real
)
LANGUAGE sql STABLE
AS $$
  SELECT
    items.id,
    items.source_url,
    items.title,
    items.summary,
    items.tags,
    items.created_at,
    ts_rank(items.search_text, websearch_to_tsquery('english', query_text)) as rank
  FROM items
  WHERE items.user_id = p_user_id
    AND items.status = 'ready'
    AND items.search_text @@ websearch_to_tsquery('english', query_text)
  ORDER BY rank DESC
  LIMIT match_count;
$$;

-- 4. Update match_items to also return tags
CREATE OR REPLACE FUNCTION match_items(
  query_embedding vector(768),
  match_threshold float default 0.3,
  match_count int default 5,
  p_user_id uuid default null
)
RETURNS TABLE (
  id uuid,
  source_url text,
  title text,
  summary text,
  tags text[],
  created_at timestamptz,
  similarity float
)
LANGUAGE sql STABLE
AS $$
  SELECT
    items.id,
    items.source_url,
    items.title,
    items.summary,
    items.tags,
    items.created_at,
    1 - (items.embedding <=> query_embedding) as similarity
  FROM items
  WHERE items.user_id = p_user_id
    AND items.status = 'ready'
    AND items.embedding IS NOT NULL
    AND 1 - (items.embedding <=> query_embedding) > match_threshold
  ORDER BY items.embedding <=> query_embedding
  LIMIT match_count;
$$;
