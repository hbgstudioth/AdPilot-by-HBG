-- AdPilot: free up Supabase space (free plan = 500 MB database).
-- Run in Supabase > SQL Editor, ONE STEP AT A TIME, top to bottom. Nothing here touches logins, companies or permissions.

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

-- STEP 3: chat_cache. Drop chats not updated for 120 days, and empty the message text of chats older than 45 days
-- (the chat report reads recent chats; old ones are re-read from Facebook if someone picks a long range).
delete from public.chat_cache where u < now() - interval '120 days';
update public.chat_cache set msgs = '[]'::jsonb, is_full = false
 where u < now() - interval '45 days' and jsonb_array_length(msgs) > 0;
-- tell the app the cache now starts 120 days back, so older chats are fetched from Facebook if someone asks
update public.chat_cache_cov set cov_from = now() - interval '120 days' where cov_from < now() - interval '120 days';

-- STEP 4: old logs (keep 60 days)
delete from public.line_log  where at < now() - interval '60 days';
delete from public.audit_log where created_at < now() - interval '180 days';

-- STEP 5: give the space back. Big blobs that are overwritten every hour leave "dead" copies behind,
-- which is the main reason the size keeps climbing. VACUUM FULL rewrites the table without them (a few seconds).
vacuum full public.ad_cache;
vacuum full public.chat_cache;
vacuum full public.chat_ad_ref;

-- STEP 6: keep it small automatically (needs Database > Extensions > pg_cron turned on). Safe to run again.
select cron.unschedule(jobname) from cron.job where jobname in ('ad-cache-trim','chat-cache-trim','ap-vacuum');
select cron.schedule('ad-cache-trim',   '40 3 * * *', $$delete from public.ad_cache where read_at < now() - interval '14 days' or (rk is null and read_at < now() - interval '3 days')$$);
select cron.schedule('chat-cache-trim', '30 3 * * *', $$delete from public.chat_cache where u < now() - interval '120 days'; update public.chat_cache set msgs='[]'::jsonb, is_full=false where u < now() - interval '45 days' and jsonb_array_length(msgs) > 0; update public.chat_cache_cov set cov_from = now() - interval '120 days' where cov_from < now() - interval '120 days'$$);
select cron.schedule('ap-vacuum',       '50 3 * * 0', $$vacuum public.ad_cache; vacuum public.chat_cache$$);

-- STEP 7: run STEP 1 again and compare.
