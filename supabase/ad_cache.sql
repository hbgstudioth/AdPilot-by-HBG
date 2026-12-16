-- AdPilot: shared ad-data cache (filled by AdPilot itself through the adcache Edge Function).
-- One compressed snapshot per account set + date range. Every new pull overwrites it, so it never grows with history.
create table if not exists public.ad_cache (
  ckey      text        primary key,          -- "<account ids sorted>|<since>_<until>"
  accs      text[]      not null,             -- ad account ids (without act_)
  since     date        not null,
  until     date        not null,
  blob      text        not null,             -- gzip + base64 of the processed AdPilot data
  bytes     integer     not null default 0,
  pulled_at timestamptz not null default now(),  -- when the data was pulled from Meta
  read_at   timestamptz not null default now()   -- last time someone opened it
);
create index if not exists ad_cache_read on public.ad_cache (read_at);
-- R721 which date range preset the snapshot is for (7d, 14d, 30d, tm ...), used by the hourly sync. Safe to run again.
alter table public.ad_cache add column if not exists rk text;

-- Only the Edge Function (service role) reads and writes. No public access.
alter table public.ad_cache enable row level security;
grant usage on schema public to service_role;
grant select, insert, update, delete on public.ad_cache to service_role;

-- Optional: delete snapshots nobody opened for 30 days (needs pg_cron: Database > Extensions > pg_cron)
-- select cron.schedule('ad-cache-trim', '40 3 * * *', $$delete from public.ad_cache where read_at < now() - interval '30 days'$$);

-- See how much space it uses:
-- select count(*) snapshots, pg_size_pretty(pg_total_relation_size('public.ad_cache')) size from public.ad_cache;
