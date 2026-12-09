-- AdPilot by HBG: permission system (all-in-one). Supabase > SQL Editor > New query > paste everything > Run (once).

-- AdPilot permissions schema for Supabase
-- Run once in Supabase > SQL Editor > New query > paste all > Run.
-- Roles: app admin (top owner) > company owner > company member.
-- Every rule is enforced by Row Level Security on the server, not by the web page.

create extension if not exists pgcrypto;

-- ---------- tables ----------
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  name text not null default '',
  avatar text,
  fb_id text,
  status text not null default 'pending' check (status in ('pending','active','blocked')),
  created_at timestamptz not null default now(),
  last_seen timestamptz not null default now()
);

create table if not exists public.app_admins (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now()
);

create table if not exists public.companies (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  active boolean not null default true,
  expires date,
  created_at timestamptz not null default now()
);

create table if not exists public.company_members (
  company_id uuid not null references public.companies(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  role text not null check (role in ('owner','member')),
  added_by uuid references public.profiles(id),
  created_at timestamptz not null default now(),
  primary key (company_id, user_id)
);

create table if not exists public.company_accounts (
  company_id uuid not null references public.companies(id) on delete cascade,
  act_id text not null check (act_id ~ '^act_[0-9]{5,25}$'),
  name text not null default '',
  added_by uuid references public.profiles(id),
  created_at timestamptz not null default now(),
  primary key (company_id, act_id)
);

create table if not exists public.invites (
  token uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  role text not null default 'member' check (role in ('owner','member')),
  created_by uuid not null references public.profiles(id) on delete cascade,
  expires_at timestamptz not null default now() + interval '7 days',
  used_by uuid references public.profiles(id),
  used_at timestamptz,
  created_at timestamptz not null default now()
);

create table if not exists public.audit_log (
  id bigint generated always as identity primary key,
  actor uuid references public.profiles(id) on delete set null,
  company_id uuid references public.companies(id) on delete cascade,
  text text not null,
  created_at timestamptz not null default now()
);

-- ---------- helpers (security definer so policies don't recurse) ----------
create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from app_admins where user_id = auth.uid());
$$;

create or replace function public.is_active() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from profiles where id = auth.uid() and status = 'active');
$$;

create or replace function public.company_role(cid uuid) returns text
language sql stable security definer set search_path = public as $$
  select m.role from company_members m join companies c on c.id = m.company_id
  where m.company_id = cid and m.user_id = auth.uid()
    and c.active and (c.expires is null or c.expires >= current_date)
    and exists (select 1 from profiles p where p.id = auth.uid() and p.status = 'active');
$$;

create or replace function public.shares_company(uid uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from company_members a join company_members b on a.company_id = b.company_id
                 where a.user_id = auth.uid() and b.user_id = uid);
$$;

-- new auth user -> profile (pending)
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into profiles (id, name, avatar, fb_id)
  values (new.id,
          coalesce(new.raw_user_meta_data->>'full_name', new.raw_user_meta_data->>'name', ''),
          new.raw_user_meta_data->>'avatar_url',
          new.raw_user_meta_data->>'provider_id')
  on conflict (id) do nothing;
  return new;
end $$;
drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

-- ---------- RPCs ----------
-- First person to call this becomes the top owner. Works only while there is no admin yet.
create or replace function public.claim_top_owner() returns boolean
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then return false; end if;
  if exists (select 1 from app_admins) then return false; end if;
  insert into app_admins(user_id) values (auth.uid());
  update profiles set status = 'active' where id = auth.uid();
  insert into audit_log(actor, text) values (auth.uid(), 'ตั้งเป็นเจ้าของสูงสุดของระบบ');
  return true;
end $$;

create or replace function public.touch_me(p_name text, p_avatar text) returns void
language sql security definer set search_path = public as $$
  update profiles set last_seen = now(),
    name = coalesce(nullif(p_name,''), name), avatar = coalesce(p_avatar, avatar)
  where id = auth.uid();
$$;

-- accept an invite link: joins the company and activates the user
create or replace function public.accept_invite(p_token uuid) returns text
language plpgsql security definer set search_path = public as $$
declare v invites%rowtype; cname text;
begin
  if auth.uid() is null then raise exception 'not signed in'; end if;
  select * into v from invites where token = p_token for update;
  if not found then raise exception 'ลิงก์เชิญไม่ถูกต้อง'; end if;
  if v.used_at is not null then raise exception 'ลิงก์เชิญนี้ถูกใช้ไปแล้ว'; end if;
  if v.expires_at < now() then raise exception 'ลิงก์เชิญหมดอายุแล้ว'; end if;
  insert into company_members(company_id, user_id, role, added_by)
    values (v.company_id, auth.uid(), v.role, v.created_by)
    on conflict (company_id, user_id) do update set role = excluded.role;
  update profiles set status = 'active' where id = auth.uid() and status = 'pending';
  update invites set used_by = auth.uid(), used_at = now() where token = p_token;
  select name into cname from companies where id = v.company_id;
  insert into audit_log(actor, company_id, text) values (auth.uid(), v.company_id, 'เข้าร่วม ' || cname || ' ผ่านลิงก์เชิญ (' || v.role || ')');
  return cname;
end $$;

-- ---------- RLS ----------
alter table public.profiles enable row level security;
alter table public.app_admins enable row level security;
alter table public.companies enable row level security;
alter table public.company_members enable row level security;
alter table public.company_accounts enable row level security;
alter table public.invites enable row level security;
alter table public.audit_log enable row level security;

drop policy if exists p_sel on public.profiles;
create policy p_sel on public.profiles for select to authenticated
  using (id = auth.uid() or is_admin() or shares_company(id));
drop policy if exists p_upd on public.profiles;
create policy p_upd on public.profiles for update to authenticated
  using (is_admin()) with check (is_admin());

drop policy if exists a_sel on public.app_admins;
create policy a_sel on public.app_admins for select to authenticated using (true);
drop policy if exists a_ins on public.app_admins;
create policy a_ins on public.app_admins for insert to authenticated with check (is_admin());
drop policy if exists a_del on public.app_admins;
create policy a_del on public.app_admins for delete to authenticated using (is_admin() and user_id <> auth.uid());

drop policy if exists c_sel on public.companies;
create policy c_sel on public.companies for select to authenticated
  using (is_admin() or exists (select 1 from company_members m where m.company_id = companies.id and m.user_id = auth.uid()));
drop policy if exists c_all on public.companies;
create policy c_all on public.companies for all to authenticated using (is_admin()) with check (is_admin());

drop policy if exists m_sel on public.company_members;
create policy m_sel on public.company_members for select to authenticated
  using (is_admin() or user_id = auth.uid() or company_role(company_id) is not null);
drop policy if exists m_ins on public.company_members;
create policy m_ins on public.company_members for insert to authenticated
  with check (is_admin() or (company_role(company_id) = 'owner' and role = 'member'));
drop policy if exists m_upd on public.company_members;
create policy m_upd on public.company_members for update to authenticated
  using (is_admin()) with check (is_admin());
drop policy if exists m_del on public.company_members;
create policy m_del on public.company_members for delete to authenticated
  using (is_admin() or (company_role(company_id) = 'owner' and role = 'member'));

drop policy if exists ca_sel on public.company_accounts;
create policy ca_sel on public.company_accounts for select to authenticated
  using (is_admin() or company_role(company_id) is not null);
drop policy if exists ca_ins on public.company_accounts;
create policy ca_ins on public.company_accounts for insert to authenticated
  with check (is_admin());
drop policy if exists ca_del on public.company_accounts;
create policy ca_del on public.company_accounts for delete to authenticated
  using (is_admin());

drop policy if exists i_sel on public.invites;
create policy i_sel on public.invites for select to authenticated
  using (is_admin() or company_role(company_id) = 'owner');
drop policy if exists i_ins on public.invites;
create policy i_ins on public.invites for insert to authenticated
  with check (created_by = auth.uid() and (is_admin() or (company_role(company_id) = 'owner' and role = 'member')));
drop policy if exists i_del on public.invites;
create policy i_del on public.invites for delete to authenticated
  using (is_admin() or company_role(company_id) = 'owner');

drop policy if exists l_sel on public.audit_log;
create policy l_sel on public.audit_log for select to authenticated
  using (is_admin() or (company_id is not null and company_role(company_id) = 'owner'));
drop policy if exists l_ins on public.audit_log;
create policy l_ins on public.audit_log for insert to authenticated
  with check (actor = auth.uid() and (is_admin() or (company_id is not null and company_role(company_id) = 'owner')));

grant execute on function public.claim_top_owner(), public.touch_me(text,text), public.accept_invite(uuid) to authenticated;

-- API access for signed-in users only (RLS above decides which rows)
grant usage on schema public to authenticated;
grant select, insert, update, delete on public.profiles, public.app_admins, public.companies, public.company_members, public.company_accounts, public.invites, public.audit_log to authenticated;
grant usage, select on all sequences in schema public to authenticated;
revoke all on public.profiles, public.app_admins, public.companies, public.company_members, public.company_accounts, public.invites, public.audit_log from anon;

-- AdPilot: email-based permissions (run once AFTER supabase_schema.sql)
-- Supabase > SQL Editor > New query > paste all > Run. Safe to run again.
-- Who can do what is decided by verified email, not by the Facebook account.
-- Facebook is only used afterwards to read ad data.

alter table public.profiles add column if not exists email text;

create table if not exists public.email_grants (
  id bigint generated always as identity primary key,
  email text not null check (email = lower(email) and email ~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'),
  company_id uuid references public.companies(id) on delete cascade,
  role text not null check (role in ('admin','owner','member')),
  added_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  check ((role = 'admin') = (company_id is null))
);
create unique index if not exists email_grants_uq
  on public.email_grants (email, coalesce(company_id, '00000000-0000-0000-0000-000000000000'::uuid));

-- verified email of the signed-in user (null if not verified)
create or replace function public.my_verified_email() returns text
language sql stable security definer set search_path = public, auth as $$
  select lower(u.email) from auth.users u
  where u.id = auth.uid() and u.email is not null and u.email_confirmed_at is not null;
$$;

-- called by the app after every login: turns email grants into real roles
create or replace function public.apply_my_grants() returns integer
language plpgsql security definer set search_path = public as $$
declare e text := my_verified_email(); n integer := 0; g record;
begin
  if auth.uid() is null or e is null then return 0; end if;
  update profiles set email = e where id = auth.uid() and email is distinct from e;
  if exists (select 1 from profiles where id = auth.uid() and status = 'blocked') then return 0; end if;
  for g in select * from email_grants where email = e loop
    if g.role = 'admin' then
      insert into app_admins(user_id) values (auth.uid()) on conflict do nothing;
      insert into audit_log(actor, text) values (auth.uid(), 'เข้าเป็นเจ้าของสูงสุดด้วยเมล ' || e);
    else
      insert into company_members(company_id, user_id, role, added_by)
        values (g.company_id, auth.uid(), g.role, g.added_by)
        on conflict (company_id, user_id) do update set role = excluded.role;
      insert into audit_log(actor, company_id, text)
        values (auth.uid(), g.company_id, 'เข้าร่วมด้วยเมล ' || e || ' (' || g.role || ')');
    end if;
    delete from email_grants where id = g.id;
    n := n + 1;
  end loop;
  if n > 0 or exists (select 1 from app_admins where user_id = auth.uid()) then
    update profiles set status = 'active' where id = auth.uid() and status = 'pending';
  end if;
  return n;
end $$;

-- the "first person becomes top owner" button only works when no owner email is set
create or replace function public.claim_top_owner() returns boolean
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then return false; end if;
  if exists (select 1 from app_admins) then return false; end if;
  if exists (select 1 from email_grants where role = 'admin') then return false; end if;
  insert into app_admins(user_id) values (auth.uid());
  update profiles set status = 'active' where id = auth.uid();
  insert into audit_log(actor, text) values (auth.uid(), 'ตั้งเป็นเจ้าของสูงสุดของระบบ');
  return true;
end $$;

-- keep profile email in sync for new sign-ups
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into profiles (id, name, avatar, fb_id, email)
  values (new.id,
          coalesce(new.raw_user_meta_data->>'full_name', new.raw_user_meta_data->>'name', ''),
          coalesce(new.raw_user_meta_data->>'avatar_url', new.raw_user_meta_data->>'picture'),
          new.raw_user_meta_data->>'provider_id',
          case when new.email_confirmed_at is not null then lower(new.email) end)
  on conflict (id) do nothing;
  return new;
end $$;

alter table public.email_grants enable row level security;
drop policy if exists g_sel on public.email_grants;
create policy g_sel on public.email_grants for select to authenticated
  using (is_admin() or (company_id is not null and company_role(company_id) = 'owner'));
drop policy if exists g_ins on public.email_grants;
create policy g_ins on public.email_grants for insert to authenticated
  with check (added_by = auth.uid() and (is_admin() or (company_id is not null and company_role(company_id) = 'owner' and role = 'member')));
drop policy if exists g_del on public.email_grants;
create policy g_del on public.email_grants for delete to authenticated
  using (is_admin() or (company_id is not null and company_role(company_id) = 'owner' and role = 'member'));

grant select, insert, delete on public.email_grants to authenticated;
revoke all on public.email_grants from anon;
grant execute on function public.apply_my_grants(), public.my_verified_email() to authenticated;


-- AdPilot: only the system owner (app_admins) can add or remove a company's ad accounts.
-- Run once in Supabase > SQL Editor > New query > Run.
drop policy if exists ca_ins on public.company_accounts;
create policy ca_ins on public.company_accounts for insert to authenticated
  with check (is_admin());
drop policy if exists ca_del on public.company_accounts;
create policy ca_del on public.company_accounts for delete to authenticated
  using (is_admin());

-- AdPilot: storage usage for the top owner (เจ้าของสูงสุด) only
-- Run once: Supabase dashboard > SQL Editor > New query > paste this file > Run.
-- Returns database size, the biggest tables and file storage size. Anyone who is not in app_admins gets null.
create or replace function public.storage_usage() returns json
language plpgsql stable security definer set search_path = public, storage as $$
declare r json;
begin
  if not public.is_admin() then return null; end if;
  select json_build_object(
    'db_bytes', pg_database_size(current_database()),
    'tables', coalesce((select json_agg(t) from (
        select c.relname as name, pg_total_relation_size(c.oid) as bytes, c.reltuples::bigint as rows
        from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'public' and c.relkind = 'r'
        order by pg_total_relation_size(c.oid) desc limit 8) t), '[]'::json),
    'file_bytes', coalesce((select sum(coalesce((metadata->>'size')::bigint,0)) from storage.objects), 0),
    'file_count', (select count(*) from storage.objects),
    'at', now()
  ) into r;
  return r;
end $$;
revoke all on function public.storage_usage() from public, anon;
grant execute on function public.storage_usage() to authenticated;

-- top owner: replace with your Gmail, then run
-- insert into public.email_grants (email, role) values ('YOUR_GMAIL@gmail.com', 'admin');
