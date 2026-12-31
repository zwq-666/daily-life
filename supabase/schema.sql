-- ============================================================
-- 日常生活 · Supabase 数据库结构
-- 使用方法：Supabase 控制台 → SQL Editor → 粘贴本文件全部内容 → Run
-- 只需运行一次。运行后按 README 把自己设为管理员。
--
-- 设计原则：
-- 1) WebSocket（Supabase Realtime）只负责实时传话，
--    数据真正存在下面的 Postgres 表里。
-- 2) 所有表开启行级权限（RLS）：用户只能读写自己的数据，
--    改前端代码也绕不过去。
-- 3) 管理员（制作人）能看运营统计与账号状态，但策略上
--    不给管理员读取 daily_records（私人日常记录）的权限。
-- ============================================================

create extension if not exists pgcrypto;

-- ---------- 表 ----------
create table if not exists public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  email text,
  display_name text,
  role text not null default 'user' check (role in ('user', 'admin')),
  status text not null default 'active' check (status in ('active', 'disabled')),
  created_at timestamptz not null default now()
);

create table if not exists public.habits (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 40),
  icon text not null default '⭐',
  color text,
  target_per_week int not null default 7 check (target_per_week between 1 and 7),
  archived boolean not null default false,
  created_at timestamptz not null default now()
);

create table if not exists public.checkins (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  habit_id uuid not null references public.habits (id) on delete cascade,
  checkin_date date not null default current_date,
  is_makeup boolean not null default false,
  created_at timestamptz not null default now(),
  unique (habit_id, checkin_date)
);

create table if not exists public.daily_records (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  record_date date not null default current_date,
  mood text,
  content text check (char_length(content) <= 500),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, record_date)
);

create table if not exists public.announcements (
  id uuid primary key default gen_random_uuid(),
  title text not null check (char_length(title) between 1 and 120),
  body text not null check (char_length(body) between 1 and 1000),
  is_active boolean not null default true,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.admin_logs (
  id uuid primary key default gen_random_uuid(),
  admin_id uuid not null references auth.users (id) on delete cascade,
  action text not null,
  target_type text,
  target_id text,
  detail jsonb,
  created_at timestamptz not null default now()
);

create table if not exists public.app_settings (
  key text primary key,
  value jsonb not null,
  updated_at timestamptz not null default now()
);

insert into public.app_settings (key, value)
values ('invite_only', 'true'::jsonb)
on conflict (key) do nothing;

create index if not exists idx_habits_user on public.habits (user_id);
create index if not exists idx_checkins_user_date on public.checkins (user_id, checkin_date desc);
create index if not exists idx_checkins_date on public.checkins (checkin_date desc);
create index if not exists idx_records_user_date on public.daily_records (user_id, record_date desc);

-- ---------- 管理员判断函数 ----------
-- security definer 让它能绕过 profiles 的 RLS 读取角色，避免策略递归。
create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.profiles
    where id = auth.uid() and role = 'admin' and status = 'active'
  );
$$;

-- ---------- 新用户自动建 profile ----------
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.profiles (id, email)
  values (new.id, new.email)
  on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- ---------- 防止普通用户改自己的 role / status ----------
create or replace function public.protect_profile_fields()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if (new.role is distinct from old.role or new.status is distinct from old.status)
     and not public.is_admin()
     and current_user not in ('postgres', 'supabase_admin', 'service_role')
     and coalesce(current_setting('request.jwt.claim.role', true), '') <> 'service_role' then
    raise exception '只有管理员可以修改 role / status';
  end if;
  return new;
end;
$$;

drop trigger if exists protect_profile_fields on public.profiles;
create trigger protect_profile_fields
  before update on public.profiles
  for each row execute function public.protect_profile_fields();

-- ---------- 开启 RLS ----------
alter table public.profiles enable row level security;
alter table public.habits enable row level security;
alter table public.checkins enable row level security;
alter table public.daily_records enable row level security;
alter table public.announcements enable row level security;
alter table public.admin_logs enable row level security;
alter table public.app_settings enable row level security;

-- ---------- 策略：profiles ----------
-- 本人或管理员可读；本人可改昵称等（role/status 被触发器保护）；
-- 管理员可改任意 profile（停用/启用用户）。
drop policy if exists profiles_select on public.profiles;
create policy profiles_select on public.profiles
  for select using (id = auth.uid() or public.is_admin());

drop policy if exists profiles_update_own on public.profiles;
create policy profiles_update_own on public.profiles
  for update using (id = auth.uid()) with check (id = auth.uid());

drop policy if exists profiles_update_admin on public.profiles;
create policy profiles_update_admin on public.profiles
  for update using (public.is_admin()) with check (public.is_admin());

-- ---------- 策略：habits ----------
-- 用户全权管理自己的习惯；管理员可读（用于热门习惯等统计）。
drop policy if exists habits_own on public.habits;
create policy habits_own on public.habits
  for all using (user_id = auth.uid()) with check (user_id = auth.uid());

drop policy if exists habits_admin_select on public.habits;
create policy habits_admin_select on public.habits
  for select using (public.is_admin());

-- ---------- 策略：checkins ----------
-- 用户全权管理自己的打卡；管理员可读（用于今日打卡数、活跃等统计）。
drop policy if exists checkins_own on public.checkins;
create policy checkins_own on public.checkins
  for all using (user_id = auth.uid()) with check (user_id = auth.uid());

drop policy if exists checkins_admin_select on public.checkins;
create policy checkins_admin_select on public.checkins
  for select using (public.is_admin());

-- ---------- 策略：daily_records（私人记录） ----------
-- 只有本人能读写。故意不给管理员任何策略：
-- 制作人看统计，但不翻看用户的私人日常。
drop policy if exists daily_records_own on public.daily_records;
create policy daily_records_own on public.daily_records
  for all using (user_id = auth.uid()) with check (user_id = auth.uid());

-- ---------- 策略：announcements ----------
-- 访客和登录用户都能读生效中的公告；只有管理员能写。
drop policy if exists announcements_read on public.announcements;
create policy announcements_read on public.announcements
  for select using (is_active = true or public.is_admin());

drop policy if exists announcements_admin_write on public.announcements;
create policy announcements_admin_write on public.announcements
  for insert with check (public.is_admin());

drop policy if exists announcements_admin_update on public.announcements;
create policy announcements_admin_update on public.announcements
  for update using (public.is_admin()) with check (public.is_admin());

drop policy if exists announcements_admin_delete on public.announcements;
create policy announcements_admin_delete on public.announcements
  for delete using (public.is_admin());

-- ---------- 策略：admin_logs ----------
-- 只有管理员能读、能以自己名义写，操作留痕。
drop policy if exists admin_logs_select on public.admin_logs;
create policy admin_logs_select on public.admin_logs
  for select using (public.is_admin());

drop policy if exists admin_logs_insert on public.admin_logs;
create policy admin_logs_insert on public.admin_logs
  for insert with check (public.is_admin() and admin_id = auth.uid());

-- ---------- 策略：app_settings ----------
-- 所有人可读（前端要知道是否邀请制），只有管理员可改。
drop policy if exists app_settings_read on public.app_settings;
create policy app_settings_read on public.app_settings
  for select using (true);

drop policy if exists app_settings_admin_write on public.app_settings;
create policy app_settings_admin_write on public.app_settings
  for update using (public.is_admin()) with check (public.is_admin());

-- ---------- Data API 表权限 ----------
-- RLS 策略决定“能看哪些行”，但角色先要有表级权限才能访问。
-- 新项目通过 SQL 建表时必须显式授权，否则报 permission denied。
grant select on public.announcements, public.app_settings to anon;
grant select, insert, update, delete on
  public.profiles, public.habits, public.checkins,
  public.daily_records, public.announcements,
  public.admin_logs, public.app_settings
to authenticated;
grant all on
  public.profiles, public.habits, public.checkins,
  public.daily_records, public.announcements,
  public.admin_logs, public.app_settings
to service_role;

-- ---------- 实时同步（Realtime / WebSocket） ----------
-- 把需要实时推送的表加入 supabase_realtime 发布。
-- 若某张表已加入会报错，所以用 do 块逐个尝试、忽略已存在。
do $$
declare
  t text;
begin
  foreach t in array array['habits', 'checkins', 'daily_records', 'announcements']
  loop
    begin
      execute format('alter publication supabase_realtime add table public.%I', t);
    exception when duplicate_object then
      null; -- 已在发布中，跳过
    end;
  end loop;
end;
$$;

-- 也可以在控制台手动确认：Database → Replication → supabase_realtime
-- 里 habits / checkins / daily_records / announcements 处于开启状态。

-- ============================================================
-- 把自己设为管理员（先在网站或控制台注册/邀请自己的邮箱后运行）：
--   update public.profiles set role = 'admin' where email = '你的邮箱';
-- ============================================================

-- ---------- 实时聊天（用户 <-> 制作人） ----------
create table if not exists public.support_messages (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  sender_id uuid not null references public.profiles(id) on delete cascade,
  sender_role text not null check (sender_role in ('user','admin')),
  content text not null check (char_length(content) between 1 and 1000),
  is_read boolean not null default false,
  created_at timestamptz not null default now()
);
create index if not exists support_messages_user_created_idx
  on public.support_messages (user_id, created_at);
alter table public.support_messages enable row level security;

drop policy if exists support_select on public.support_messages;
create policy support_select on public.support_messages
  for select using (user_id = auth.uid() or public.is_admin());
drop policy if exists support_insert_user on public.support_messages;
create policy support_insert_user on public.support_messages
  for insert with check (
    sender_id = auth.uid() and user_id = auth.uid() and sender_role = 'user'
  );
drop policy if exists support_insert_admin on public.support_messages;
create policy support_insert_admin on public.support_messages
  for insert with check (
    public.is_admin() and sender_id = auth.uid() and sender_role = 'admin'
  );
drop policy if exists support_update_read on public.support_messages;
create policy support_update_read on public.support_messages
  for update using (
    (user_id = auth.uid() and sender_role = 'admin')
    or (public.is_admin() and sender_role = 'user')
  ) with check (
    (user_id = auth.uid() and sender_role = 'admin')
    or (public.is_admin() and sender_role = 'user')
  );

grant select, insert, update, delete on public.support_messages to authenticated;
grant all on public.support_messages to service_role;

do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public'
      and tablename = 'support_messages'
  ) then
    alter publication supabase_realtime add table public.support_messages;
  end if;
end $$;
