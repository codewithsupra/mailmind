-- LOCAL TEST STACK ONLY. A throwaway copy of CONTRACT.md §5 so the integration suite can run against a local
-- Postgres + PostgREST. The schema session's migrations/ are the source of truth for the real database;
-- the suite's preflight fails loudly if the target database does not match these columns.

do $$
begin
  if not exists (select from pg_roles where rolname = 'anon') then create role anon nologin; end if;
  if not exists (select from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
  if not exists (select from pg_roles where rolname = 'service_role') then create role service_role nologin bypassrls; end if;
  if not exists (select from pg_roles where rolname = 'authenticator') then create role authenticator noinherit login password 'postgres'; end if;
end
$$;
grant anon, service_role to authenticator;

create extension if not exists pgcrypto;

create table if not exists users (
  id                      uuid        primary key default gen_random_uuid(),
  google_id               text        not null unique,
  email                   text,
  access_token_encrypted  text,
  refresh_token_encrypted text,
  token_expiry            timestamptz,
  history_id              text,
  watch_expiry            timestamptz,
  reauth_required         boolean     not null default false,
  last_synced_at          timestamptz,
  created_at              timestamptz not null default now(),
  updated_at              timestamptz not null default now()
);

create table if not exists messages (
  id                 bigserial   primary key,
  user_id            uuid        not null references users (id) on delete cascade,
  gmail_id           text        not null,
  thread_id          text        not null,
  history_id         text        not null,
  from_name          text,
  from_address       text,
  to_address         jsonb       not null default '[]'::jsonb,
  cc                 jsonb       not null default '[]'::jsonb,
  bcc                jsonb       not null default '[]'::jsonb,
  subject            text,
  date_header        timestamptz,
  message_id_header  text,
  in_reply_to        text,
  body_plain         text,
  body_html          text,
  snippet            text        not null default '',
  label_ids          text[]      not null default '{}',
  is_read            boolean     not null,
  is_starred         boolean     not null default false,
  internal_date      timestamptz not null,
  size_estimate      integer     not null,
  draft_id           text,
  attachments        jsonb       not null default '[]'::jsonb,
  synced_at          timestamptz not null default now(),
  constraint messages_user_gmail_id_key unique (user_id, gmail_id),
  constraint messages_is_read_matches_labels check (is_read = not ('UNREAD' = any (label_ids))),
  constraint messages_is_starred_matches_labels check (is_starred = ('STARRED' = any (label_ids))),
  constraint messages_address_arrays check (jsonb_typeof(to_address) = 'array' and jsonb_typeof(cc) = 'array' and jsonb_typeof(bcc) = 'array')
);

create index if not exists messages_list_idx on messages (user_id, internal_date desc, gmail_id desc);
create index if not exists messages_unread_idx on messages (user_id, internal_date desc) where not is_read;
create index if not exists messages_label_ids_idx on messages using gin (label_ids);

grant usage on schema public to anon, service_role;
grant all on all tables in schema public to service_role;
grant all on all sequences in schema public to service_role;

create unique index if not exists messages_user_draft_id_key on messages (user_id, draft_id) where draft_id is not null;

-- 0005 (copied from migrations/0005_memory_and_limits.sql)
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

-- 0006: demo mode. Idempotent.
-- Demo accounts are ordinary users rows whose google_id starts with 'demo:'. One template account ('demo:template')
-- holds the seeded mailbox and its embeddings; each visitor gets a copy made by clone_demo_mailbox, with all dates
-- shifted so the newest message is ten minutes old. Deleting a user cascades to its messages, chunks and limits.

create or replace function clone_demo_mailbox(p_src uuid, p_dst uuid)
returns int language plpgsql as $fn$
declare
  shift interval;
  n int;
begin
  select (now() - interval '10 minutes') - max(internal_date) into shift from messages where user_id = p_src;
  if shift is null then return 0; end if;

  insert into messages (user_id, gmail_id, thread_id, history_id, from_name, from_address, to_address, cc, bcc, subject,
                        date_header, message_id_header, in_reply_to, body_plain, body_html, snippet, label_ids, is_read,
                        is_starred, internal_date, size_estimate, draft_id, attachments, synced_at)
  select p_dst, gmail_id, thread_id, history_id, from_name, from_address, to_address, cc, bcc, subject,
         date_header + shift, message_id_header, in_reply_to, body_plain, body_html, snippet, label_ids, is_read,
         is_starred, internal_date + shift, size_estimate, draft_id, attachments, now()
  from messages where user_id = p_src;
  get diagnostics n = row_count;

  insert into message_chunks (user_id, gmail_id, chunk_index, content, embedding)
  select p_dst, gmail_id, chunk_index, content, embedding from message_chunks where user_id = p_src;
  return n;
end
$fn$;

-- Deletes demo accounts created before p_before (never the template) and returns how many.
create or replace function purge_demo_users(p_before timestamptz)
returns int language plpgsql as $fn$
declare n int;
begin
  delete from users where google_id like 'demo:%' and google_id <> 'demo:template' and created_at < p_before;
  get diagnostics n = row_count;
  return n;
end
$fn$;

revoke execute on function clone_demo_mailbox, purge_demo_users from anon, authenticated, public;

grant all on all tables in schema public to service_role;
grant all on all sequences in schema public to service_role;
grant execute on all functions in schema public to service_role;
