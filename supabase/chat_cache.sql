-- AdPilot: shared cache for the chat report (filled by AdPilot itself through the chatcache Edge Function).
-- Every device reads the chats saved here first, then asks Facebook only for chats that changed since.
create table if not exists public.chat_cache (
  page_id  text        not null,
  conv_id  text        not null,
  u        timestamptz not null,          -- the chat's updated_time on Facebook
  raw      jsonb       not null,          -- id, updated_time, message_count, link, participants
  is_full  boolean     not null default false,
  msgs     jsonb       not null default '[]'::jsonb,  -- [{t,c,text,img?}] text cut at 500 chars
  saved_at timestamptz not null default now(),
  primary key (page_id, conv_id)
);
create index if not exists chat_cache_page_u on public.chat_cache (page_id, u desc);

-- Which updated_time range of each Page is complete in the cache
create table if not exists public.chat_cache_cov (
  page_id    text primary key,
  cov_from   timestamptz not null,
  cov_to     timestamptz not null,
  updated_at timestamptz not null default now()
);

-- Only the Edge Function (service role) reads and writes. No public access.
alter table public.chat_cache enable row level security;
alter table public.chat_cache_cov enable row level security;
grant usage on schema public to service_role;
grant select, insert, update, delete on public.chat_cache, public.chat_cache_cov to service_role;

-- Optional: delete chats not updated for 180 days (needs the pg_cron extension: Database > Extensions > pg_cron)
-- select cron.schedule('chat-cache-trim', '30 3 * * *', $$delete from public.chat_cache where u < now() - interval '180 days'$$);
