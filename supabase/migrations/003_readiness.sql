-- Grant Finder update 003: readiness before fit.
-- Adds: when each grant was last verified, the deadline's time and time zone,
-- a "date pending" state, and eligibility rules checked against your profile.
-- Run once in Supabase: SQL Editor → New query → paste → Run. Safe to re-run.
-- (Run 002_application_steps.sql first if you haven't.)

alter table public.grants add column if not exists verified_at date;              -- last checked against the official call
alter table public.grants add column if not exists deadline_time text;            -- e.g. "5:00 p.m. submitting organization's local time"
alter table public.grants add column if not exists date_status text not null default 'confirmed';
alter table public.grants add column if not exists eligibility_rules jsonb not null default '{}'::jsonb;

do $$ begin
  alter table public.grants add constraint grants_date_status_check check (date_status in ('confirmed','pending','estimated'));
exception when duplicate_object then null; end $$;

-- Hand-picked grants: verification dates and deadline times from the official calls.
update public.grants set verified_at = coalesce(verified_at, first_seen) where source = 'curated';
update public.grants set verified_at = '2026-12-21'
  where id in ('darpa-yfa-2027','nsf-expeditions','nsf-techaccess-r2','nsf-cise-core','nsf-ai-datasets','nsf-cici');
update public.grants set deadline_time = '5:00 p.m. submitting organization''s local time'
  where id in ('nsf-expeditions','nsf-techaccess-r2','nsf-ai-datasets') and deadline_time is null;

-- Eligibility rules the app can check against your profile (Settings → Eligibility).
update public.grants set eligibility_rules = '{"tenure_track_only": true}'::jsonb where id = 'nsf-career';
update public.grants set eligibility_rules = '{"max_years_since_tenure": 3}'::jsonb where id = 'darpa-yfa-2027';
update public.grants set eligibility_rules = '{"team_not_individual": true}'::jsonb where id = 'nsf-techaccess-r2';

-- Grants.gov forecasts have estimated dates.
update public.grants set date_status = 'estimated' where source = 'Grants.gov' and status = 'Expected' and date_status = 'confirmed';

-- Your eligibility profile (fill it in on the Settings page).
insert into public.settings (key, value) values ('eligibility_profile', '{}'::jsonb) on conflict (key) do nothing;
