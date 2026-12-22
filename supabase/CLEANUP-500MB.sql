-- AdPilot: free up Supabase space (free plan = 500 MB database).
-- Run in Supabase > SQL Editor. STEPS 1-6 can run together; STEP 7 must be run one line at a time. Nothing here touches logins, companies or permissions.

-- STEP 1: see what uses the space (biggest first)
select relname as table_name,
       pg_size_pretty(pg_total_relation_size(relid)) as total,
       n_live_tup as rows, n_dead_tup as dead_rows
from pg_stat_user_tables order by pg_total_relation_size(relid) desc limit 15;
select pg_size_pretty(pg_database_size(current_database())) as whole_database;

-- STEP 2: ad_cache. Delete snapshots nobody opened for 14 days, and custom date ranges older than 3 days
-- (the hourly sync only refreshes preset ranges, so old custom ranges are dead weight). The app pulls again if needed.
delete from public.ad_cache where read_at < now() - interval '14 days';
delete from public.ad_cache where rk is null and read_at < now() - interval '3 days';

-- STEP 3: chat_cache. Audi 22 Dec: keep chats where the CUSTOMER wrote this month or last month (a broadcast alone does not count). Others are deleted;
-- the app re-reads them from Facebook if someone picks an older range.
delete from public.chat_cache where u < (date_trunc('month', now() at time zone 'Asia/Bangkok') - interval '1 month') at time zone 'Asia/Bangkok' or (jsonb_array_length(msgs) > 0 and coalesce((select max((m->>'t')::bigint) from jsonb_array_elements(msgs) m where (m->>'c')::boolean), 0) < extract(epoch from (date_trunc('month', now() at time zone 'Asia/Bangkok') - interval '1 month') at time zone 'Asia/Bangkok') * 1000);

-- tell the app the cache now starts at the 1st of last month, so older chats are fetched from Facebook if someone asks
update public.chat_cache_cov set cov_from = (date_trunc('month', now() at time zone 'Asia/Bangkok') - interval '1 month') at time zone 'Asia/Bangkok' where cov_from < (date_trunc('month', now() at time zone 'Asia/Bangkok') - interval '1 month') at time zone 'Asia/Bangkok';

-- STEP 4: old logs (keep 60 days)
delete from public.line_log  where at < now() - interval '60 days';
delete from public.audit_log where created_at < now() - interval '180 days';

-- STEP 6: (pg_cron runs in UTC: 20:30 UTC = 03:30 Bangkok) keep it small automatically (needs Database > Extensions > pg_cron turned on). Safe to run again.
create extension if not exists pg_cron;
select cron.unschedule(jobname) from cron.job where jobname in ('ad-cache-trim','chat-cache-trim','ap-vacuum','ap-vacuum-ad','ap-vacuum-chat');
select cron.schedule('ad-cache-trim',   '40 20 * * *', $$delete from public.ad_cache where read_at < now() - interval '14 days' or (rk is null and read_at < now() - interval '3 days')$$);
select cron.schedule('chat-cache-trim', '30 20 * * *', $$delete from public.chat_cache where u < (date_trunc('month', now() at time zone 'Asia/Bangkok') - interval '1 month') at time zone 'Asia/Bangkok' or (jsonb_array_length(msgs) > 0 and coalesce((select max((m->>'t')::bigint) from jsonb_array_elements(msgs) m where (m->>'c')::boolean), 0) < extract(epoch from (date_trunc('month', now() at time zone 'Asia/Bangkok') - interval '1 month') at time zone 'Asia/Bangkok') * 1000); update public.chat_cache_cov set cov_from = (date_trunc('month', now() at time zone 'Asia/Bangkok') - interval '1 month') at time zone 'Asia/Bangkok' where cov_from < (date_trunc('month', now() at time zone 'Asia/Bangkok') - interval '1 month') at time zone 'Asia/Bangkok'$$);
select cron.schedule('ap-vacuum-ad',    '50 20 * * 6', $$vacuum public.ad_cache$$);
select cron.schedule('ap-vacuum-chat',  '55 20 * * 6', $$vacuum public.chat_cache$$);

-- STEP 7: give the space back. VACUUM cannot run together with other lines:
-- select ONLY ONE line below with the mouse, press Run, then do the next one.
-- Big blobs rewritten every hour leave dead copies behind; VACUUM FULL rewrites the table without them.
vacuum full public.ad_cache;
vacuum full public.chat_cache;
vacuum full public.chat_ad_ref;

-- STEP 8: run STEP 1 again and compare.
