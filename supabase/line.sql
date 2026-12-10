-- AdPilot: LINE report (R633). Run once in Supabase > SQL Editor (after permissions.sql).
create table if not exists public.line_groups (
  id text primary key,            -- LINE groupId / roomId
  kind text not null default 'group',
  name text,
  picture text,
  active boolean not null default true,
  joined_at timestamptz not null default now(),
  left_at timestamptz
);
alter table public.line_groups enable row level security;
drop policy if exists line_groups_read on public.line_groups;
create policy line_groups_read on public.line_groups for select to authenticated using (public.is_active() or public.is_admin());

create table if not exists public.line_log (
  id bigserial primary key,
  user_id uuid,
  group_id text,
  title text,
  ok boolean,
  err text,
  at timestamptz not null default now()
);
alter table public.line_log enable row level security;
drop policy if exists line_log_read on public.line_log;
create policy line_log_read on public.line_log for select to authenticated using (public.is_admin());
-- Only the Edge Functions (service key) write to these tables.
-- New Supabase projects do not auto-grant table rights, so grant them explicitly.
grant select, insert, update, delete on public.line_groups, public.line_log to service_role;
grant usage, select on sequence public.line_log_id_seq to service_role;
grant select on public.line_groups, public.line_log to authenticated;
