-- 0005: semantic memory (pgvector), AI opt-in, rate limits and the daily AI token budget. Idempotent.

create extension if not exists vector;

alter table users add column if not exists ai_enabled boolean not null default false;

-- One row per chunk of a message body; gte-small embeddings are 384-d and normalised, so inner product = cosine.
create table if not exists message_chunks (
  id           bigserial primary key,
  user_id      uuid    not null references users (id) on delete cascade,
  gmail_id     text    not null,
  chunk_index  integer not null,
  content      text    not null,
  embedding    vector(384) not null,
  created_at   timestamptz not null default now(),
  constraint message_chunks_message_fkey foreign key (user_id, gmail_id)
    references messages (user_id, gmail_id) on delete cascade,
  constraint message_chunks_key unique (user_id, gmail_id, chunk_index)
);
create index if not exists message_chunks_embedding_idx on message_chunks using hnsw (embedding vector_ip_ops);

-- Best chunk per message for a query embedding, for one user only.
create or replace function match_messages(p_user uuid, p_query vector(384), p_count int)
returns table (gmail_id text, chunk_index int, content text, score float8)
language sql stable as $fn$
  select distinct on (gmail_id) gmail_id, chunk_index, content, score from (
    select c.gmail_id, c.chunk_index, c.content, (c.embedding <#> p_query) * -1 as score
    from message_chunks c
    where c.user_id = p_user
    order by c.embedding <#> p_query
    limit greatest(p_count, 1) * 4
  ) ranked
  order by gmail_id, score desc
$fn$;

-- Messages most like a given stored message (its first chunk), excluding itself.
create or replace function related_messages(p_user uuid, p_gmail_id text, p_count int)
returns table (gmail_id text, chunk_index int, content text, score float8)
language sql stable as $fn$
  with q as (
    select embedding from message_chunks where user_id = p_user and message_chunks.gmail_id = p_gmail_id and chunk_index = 0
  ), best as (
    select m.gmail_id, m.chunk_index, m.content, (m.embedding <#> q.embedding) * -1 as score
    from message_chunks m, q
    where m.user_id = p_user and m.gmail_id <> p_gmail_id
    order by m.embedding <#> q.embedding
    limit greatest(p_count, 1) * 4
  )
  select distinct on (gmail_id) gmail_id, chunk_index, content, score from best order by gmail_id, score desc
$fn$;

-- Fixed-window rate limit: counts one hit and says whether it is within the limit.
create table if not exists rate_limits (
  user_id       uuid        not null references users (id) on delete cascade,
  bucket        text        not null,
  window_start  timestamptz not null,
  hits          integer     not null default 0,
  primary key (user_id, bucket, window_start)
);

create or replace function hit_rate_limit(p_user uuid, p_bucket text, p_window_seconds int, p_limit int)
returns table (allowed boolean, remaining int, retry_after int)
language plpgsql as $fn$
declare
  w timestamptz := to_timestamp(floor(extract(epoch from now()) / p_window_seconds) * p_window_seconds);
  n int;
begin
  insert into rate_limits as r (user_id, bucket, window_start, hits) values (p_user, p_bucket, w, 1)
  on conflict (user_id, bucket, window_start) do update set hits = r.hits + 1
  returning r.hits into n;
  delete from rate_limits where window_start < now() - interval '1 day' and user_id = p_user;
  return query select n <= p_limit, greatest(p_limit - n, 0),
    greatest(ceil(extract(epoch from (w + make_interval(secs => p_window_seconds) - now())))::int, 1);
end
$fn$;

-- Daily AI token budget per user.
create table if not exists ai_usage (
  user_id uuid    not null references users (id) on delete cascade,
  day     date    not null default current_date,
  tokens  integer not null default 0,
  primary key (user_id, day)
);

create or replace function add_ai_tokens(p_user uuid, p_tokens int)
returns int language sql as $fn$
  insert into ai_usage as u (user_id, day, tokens) values (p_user, current_date, greatest(p_tokens, 0))
  on conflict (user_id, day) do update set tokens = u.tokens + greatest(p_tokens, 0)
  returning u.tokens
$fn$;

alter table message_chunks enable row level security;
alter table rate_limits    enable row level security;
alter table ai_usage       enable row level security;
revoke all on message_chunks, rate_limits, ai_usage from anon, authenticated;
revoke execute on function match_messages, related_messages, hit_rate_limit, add_ai_tokens from anon, authenticated, public;
