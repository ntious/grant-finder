-- Grant Finder update 004: record that YOU completed a step (separately from the
-- pipeline stage), and mark NSF TechAccess as Date pending.
-- Run once in Supabase: SQL Editor → New query → paste → Run. Safe to re-run.
-- (Run 002 and 003 first if you haven't.)

-- Steps you've completed, e.g. ["Executive summary|2026-11-05"]. A missed required step
-- only stops counting as missed when you mark it done; the pipeline stage alone no longer does.
alter table public.tracking add column if not exists steps_done jsonb not null default '[]'::jsonb;

-- NSF TechAccess (NSF 26-508): NSF says (notice dated Dec 10, 2026) an updated solicitation will
-- revise the letter-of-intent and full-proposal deadlines, including for round two.
update public.grants set
  name = 'NSF TechAccess: AI-Ready America, Coordination Hubs (NSF 26-508; revised solicitation coming)',
  date_status = 'pending',
  steps_note = 'NSF notice (Dec 10, 2026): an updated solicitation will revise the letter-of-intent and full-proposal deadlines, including round two. Dates below are from the current call and may change.',
  eligibility = 'State/territory AI-readiness hubs: usually a state-level team, not a single-PI research grant. Wait for the revised solicitation before planning.',
  link = 'https://www.nsf.gov/funding/opportunities/techaccess-ai-ready-america',
  verified_at = '2026-12-21'
where id = 'nsf-techaccess-r2';
