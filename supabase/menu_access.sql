-- AdPilot by HBG: menu permissions per person (R660)
-- Supabase > SQL Editor > New query > paste everything > Run. Safe to run again.
-- Only the system owner (app_admins) can set them. Each person can read only their own row.
-- A person with no row can use every menu (same as before).

create table if not exists public.menu_access (
  email text primary key check (email = lower(email)),
  menus jsonb not null default '{}'::jsonb,   -- {"dashboard":"use","report":"view","spy":"off", ...}
  updated_by uuid references public.profiles(id) on delete set null,
  updated_at timestamptz not null default now()
);

alter table public.menu_access enable row level security;

drop policy if exists ma_sel on public.menu_access;
create policy ma_sel on public.menu_access for select to authenticated
  using (is_admin() or email = my_verified_email());
drop policy if exists ma_ins on public.menu_access;
create policy ma_ins on public.menu_access for insert to authenticated with check (is_admin());
drop policy if exists ma_upd on public.menu_access;
create policy ma_upd on public.menu_access for update to authenticated using (is_admin()) with check (is_admin());
drop policy if exists ma_del on public.menu_access;
create policy ma_del on public.menu_access for delete to authenticated using (is_admin());

-- New Supabase projects do not auto-grant table rights, so grant them explicitly.
grant select, insert, update, delete on public.menu_access to authenticated;
grant select, insert, update, delete on public.menu_access to service_role;
