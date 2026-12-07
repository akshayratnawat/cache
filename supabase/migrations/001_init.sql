-- Cache — initial schema
-- Run this in Supabase SQL editor (or via supabase db push)

-- Enable pgvector
create extension if not exists vector with schema extensions;

-- ─── Items (core vault unit) ───────────────────────────────
create table public.items (
  id uuid default gen_random_uuid() primary key,
  user_id uuid references auth.users(id) on delete cascade not null,
  source_url text,
  source_type text not null default 'article',
  title text,
  raw_content text,
  summary text,
  embedding vector(768),        -- 768 dims for nomic-embed-text / text-embedding-3-small(768)
  status text default 'queued' check (status in ('queued','processing','ready','failed')),
  created_at timestamptz default now(),
  updated_at timestamptz default now()
);

create index idx_items_user on public.items(user_id, created_at desc);
create index idx_items_embedding on public.items
  using ivfflat (embedding vector_cosine_ops) with (lists = 50);

-- ─── Vector search RPC ─────────────────────────────────────
create or replace function match_items(
  query_embedding vector(768),
  match_threshold float default 0.3,
  match_count int default 5,
  p_user_id uuid default null
)
returns table (
  id uuid,
  source_url text,
  title text,
  summary text,
  created_at timestamptz,
  similarity float
)
language sql stable
as $$
  select
    items.id,
    items.source_url,
    items.title,
    items.summary,
    items.created_at,
    1 - (items.embedding <=> query_embedding) as similarity
  from items
  where items.user_id = p_user_id
    and items.status = 'ready'
    and items.embedding is not null
    and 1 - (items.embedding <=> query_embedding) > match_threshold
  order by items.embedding <=> query_embedding
  limit match_count;
$$;

-- ─── RLS ───────────────────────────────────────────────────
alter table public.items enable row level security;

create policy "Users see own items"
  on public.items for select using (auth.uid() = user_id);

create policy "Users insert own items"
  on public.items for insert with check (auth.uid() = user_id);

create policy "Users update own items"
  on public.items for update using (auth.uid() = user_id);

create policy "Users delete own items"
  on public.items for delete using (auth.uid() = user_id);
