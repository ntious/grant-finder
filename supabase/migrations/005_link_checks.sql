-- Grant Finder update 005: check hand-picked funder links every week, and fix the
-- J.P. Morgan record (no public call or application process found, Dec 21, 2026).
-- Run once in Supabase: SQL Editor → New query → paste → Run. Safe to re-run.

alter table public.grants add column if not exists link_status text;          -- ok | redirected:<url> | broken:<code> | unverified:<code>
alter table public.grants add column if not exists link_checked_at timestamptz;

update public.grants set
  link = 'https://www.jpmorgan.com/technology/artificial-intelligence/research-awards',
  fit = 'Low',
  award = 'Not published',
  eligibility = 'J.P. Morgan describes annual awards for partnerships with university faculty, but its page lists no open call, deadline, eligibility or application process (checked Dec 21, 2026). Not something you can apply to directly; ask your research office whether UC has a J.P. Morgan contact.',
  steps_note = 'No public application process found.',
  verified_at = '2026-12-21'
where id = 'jpm-ai-awards';
