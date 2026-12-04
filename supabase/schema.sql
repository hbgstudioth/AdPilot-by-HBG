-- AdPilot: which ad each Messenger customer came from (filled by the adref Edge Function from Meta webhooks)
create table if not exists public.chat_ad_ref (
  page_id    text        not null,
  psid       text        not null,
  ad_id      text,
  source     text,
  type       text,
  ref        text,
  ad_title   text,
  photo_url  text,
  video_url  text,
  post_id    text,
  ts         timestamptz not null,
  primary key (page_id, psid, ts)
);
create index if not exists chat_ad_ref_page_ts on public.chat_ad_ref (page_id, ts desc);
-- Only the Edge Function (service role) reads and writes. No public access.
alter table public.chat_ad_ref enable row level security;
-- The Edge Function talks to the table through the Data API as service_role
grant usage on schema public to service_role;
grant select, insert, update on public.chat_ad_ref to service_role;

-- Team data shared by everyone using AdPilot on a Page: chat owner (admin), admin list.
create table if not exists public.chat_meta (
  page_id text not null,
  psid text not null,
  k text not null,
  v jsonb,
  by_name text,
  updated_at timestamptz not null default now(),
  primary key (page_id, psid, k)
);
alter table public.chat_meta enable row level security;
grant select, insert, update, delete on public.chat_meta to service_role;
