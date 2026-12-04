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
