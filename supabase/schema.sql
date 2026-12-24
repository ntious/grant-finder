-- Grant Finder database schema for Supabase (Postgres).
-- Run this once in Supabase: SQL Editor → New query → paste → Run.
-- Then run seed.sql. Safe to re-run: it only creates what is missing.

-- ───────────────────────── Who may use the app ─────────────────────────
-- Only emails listed here can read or change anything, even if someone
-- manages to create an account. Add yourself in seed.sql.
create table if not exists public.allowed_users (
  email text primary key
);

create or replace function public.is_allowed()
returns boolean
language sql stable security definer set search_path = public
as $$
  select exists (
    select 1 from public.allowed_users
    where lower(email) = lower(coalesce(auth.jwt() ->> 'email', ''))
  );
$$;

-- ───────────────────────── Your research areas and keywords ─────────────────────────
create table if not exists public.areas (
  id          bigint generated always as identity primary key,
  name        text not null unique,
  enabled     boolean not null default true,
  sort_order  int not null default 100,
  created_at  timestamptz not null default now()
);

create table if not exists public.keywords (
  id          bigint generated always as identity primary key,
  area_id     bigint not null references public.areas(id) on delete cascade,
  phrase      text not null,
  enabled     boolean not null default true,
  created_at  timestamptz not null default now(),
  unique (area_id, phrase)
);

-- Search settings as key/value pairs (eligibility codes, title filter words,
-- your research profile for optional AI scoring).
create table if not exists public.settings (
  key         text primary key,
  value       jsonb not null,
  updated_at  timestamptz not null default now()
);

-- ───────────────────────── Grants ─────────────────────────
create table if not exists public.grants (
  id           text primary key,                 -- 'gg-<grants.gov id>' or a hand-picked slug
  source       text not null default 'curated',  -- 'curated', 'Grants.gov', 'SAM.gov', 'Watched page' or 'Imported'
  external_id  text,
  number       text,
  name         text not null,
  funder       text,
  funder_type  text check (funder_type in ('Federal','State','University','Industry','Foundation','International','Other')),
  area         text,
  status       text not null default 'Open' check (status in ('Open','Rolling','Expected','Next cycle','Closed')),
  deadline     date,
  award        text,
  eligibility  text,
  link         text,
  fit          text check (fit in ('High','Medium','Low','Auto')),
  ai_score     smallint check (ai_score between 0 and 10),
  ai_reason    text,
  matched_keyword text,
  milestones   jsonb not null default '[]'::jsonb,   -- steps: [{label, date, required, final}]
  steps_note   text,
  steps_checked_at timestamptz,
  verified_at  date,                          -- last checked against the official call
  deadline_time text,                          -- e.g. "5:00 p.m. submitting organization's local time"
  date_status  text not null default 'confirmed' check (date_status in ('confirmed','pending','estimated')),
  eligibility_rules jsonb not null default '{}'::jsonb,
  link_status  text,                          -- weekly check of hand-picked links
  link_checked_at timestamptz,
  first_seen   date not null default current_date,
  last_seen    date not null default current_date,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
create index if not exists grants_deadline_idx on public.grants (deadline);
create index if not exists grants_area_idx on public.grants (area);
create index if not exists grants_first_seen_idx on public.grants (first_seen);

-- Every change to a grant's deadline, status or award is kept here.
create table if not exists public.grant_history (
  id          bigint generated always as identity primary key,
  grant_id    text not null references public.grants(id) on delete cascade,
  field       text not null,
  old_value   text,
  new_value   text,
  changed_at  timestamptz not null default now()
);
create index if not exists grant_history_grant_idx on public.grant_history (grant_id, changed_at desc);

create or replace function public.log_grant_changes()
returns trigger language plpgsql as $$
begin
  if new.deadline is distinct from old.deadline then
    insert into public.grant_history (grant_id, field, old_value, new_value)
    values (new.id, 'deadline', old.deadline::text, new.deadline::text);
  end if;
  if new.status is distinct from old.status then
    insert into public.grant_history (grant_id, field, old_value, new_value)
    values (new.id, 'status', old.status, new.status);
  end if;
  if new.award is distinct from old.award then
    insert into public.grant_history (grant_id, field, old_value, new_value)
    values (new.id, 'award', old.award, new.award);
  end if;
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists grants_log_changes on public.grants;
create trigger grants_log_changes
  before update on public.grants
  for each row execute function public.log_grant_changes();

-- ───────────────────────── Your decisions on each grant ─────────────────────────
create table if not exists public.tracking (
  grant_id           text primary key references public.grants(id) on delete cascade,
  status             text not null check (status in ('Interested','Preparing','Submitted','Awarded','Declined','Not for me')),
  notes              text,
  internal_deadline  date,
  collaborators      text,
  steps_done         jsonb not null default '[]'::jsonb,  -- steps you completed: ["label|date"]
  updated_at         timestamptz not null default now()
);

-- ───────────────────────── Weekly search runs ─────────────────────────
create table if not exists public.runs (
  id            bigint generated always as identity primary key,
  started_at    timestamptz not null default now(),
  finished_at   timestamptz,
  keywords      int,
  hits          int,
  new_grants    int,
  updated       int,
  scored        int,
  errors        text,
  ok            boolean
);

-- ───────────────────────── Watched pages ─────────────────────────
-- Funding pages with no API. The weekly job reads each one and flags new lines.
create table if not exists public.watch_pages (
  id            bigint generated always as identity primary key,
  label         text not null,
  url           text not null unique,
  funder_type   text,
  enabled       boolean not null default true,
  content_hash  text,
  last_text     text,
  new_lines     jsonb not null default '[]'::jsonb,
  reviewed      boolean not null default true,
  check_status  text,
  checked_at    timestamptz,
  changed_at    timestamptz,
  created_at    timestamptz not null default now()
);

-- ───────────────────────── Security: row-level security on every table ─────────────────────────
-- The website signs in with your account and gets access through is_allowed().
-- The weekly job uses the service role key (kept in GitHub secrets), which bypasses these rules.
do $$
declare t text;
begin
  foreach t in array array['areas','keywords','settings','grants','grant_history','tracking','runs','allowed_users','watch_pages']
  loop
    execute format('alter table public.%I enable row level security', t);
  end loop;

  foreach t in array array['areas','keywords','settings','grants','tracking','watch_pages']
  loop
    execute format('drop policy if exists owner_all on public.%I', t);
    execute format('create policy owner_all on public.%I for all to authenticated using (public.is_allowed()) with check (public.is_allowed())', t);
  end loop;

  foreach t in array array['grant_history','runs']
  loop
    execute format('drop policy if exists owner_read on public.%I', t);
    execute format('create policy owner_read on public.%I for select to authenticated using (public.is_allowed())', t);
  end loop;

  drop policy if exists self_read on public.allowed_users;
  create policy self_read on public.allowed_users for select to authenticated
    using (lower(email) = lower(coalesce(auth.jwt() ->> 'email', '')));
end $$;

grant usage on schema public to authenticated;
grant select, insert, update, delete on public.areas, public.keywords, public.settings, public.grants, public.tracking, public.watch_pages to authenticated;
grant select on public.grant_history, public.runs, public.allowed_users to authenticated;
revoke all on all tables in schema public from anon;
