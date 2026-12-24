-- Grant Finder update 006: more places to find grants.
--   * Watched pages: pages with no API (UC internal funding, Ohio's higher-education RFP
--     portal, company award pages). The weekly job flags any page that changed.
--   * State and University funder types, for state and internal calls.
--   * Small, internal, state and company programs checked on Dec 23, 2026.
-- Run once in Supabase: SQL Editor → New query → paste → Run. Safe to re-run.

-- 1) Funder types
alter table public.grants drop constraint if exists grants_funder_type_check;
alter table public.grants add constraint grants_funder_type_check
  check (funder_type in ('Federal','State','University','Industry','Foundation','International','Other'));

-- 2) Watched pages
create table if not exists public.watch_pages (
  id            bigint generated always as identity primary key,
  label         text not null,
  url           text not null unique,
  funder_type   text,
  enabled       boolean not null default true,
  content_hash  text,
  last_text     text,
  new_lines     jsonb not null default '[]'::jsonb,   -- lines that appeared at the last change
  reviewed      boolean not null default true,        -- false = changed and you haven't looked yet
  check_status  text,                                 -- ok | error:<code>
  checked_at    timestamptz,
  changed_at    timestamptz,
  created_at    timestamptz not null default now()
);
alter table public.watch_pages enable row level security;
drop policy if exists owner_all on public.watch_pages;
create policy owner_all on public.watch_pages for all to authenticated using (public.is_allowed()) with check (public.is_allowed());
grant select, insert, update, delete on public.watch_pages to authenticated;
revoke all on public.watch_pages from anon;

insert into public.watch_pages (label, url, funder_type) values
  ('UC Office of Research internal funding', 'https://research.uc.edu/funding/overview', 'University'),
  ('Ohio Dept. of Higher Education RFPs', 'https://rfp.ohiohighered.org/', 'State'),
  ('NVIDIA Academic Grant Program', 'https://www.nvidia.com/en-us/industries/higher-education-research/academic-grant-program/', 'Industry'),
  ('Google Academic Research Awards', 'https://research.google/programs-and-events/google-academic-research-awards/', 'Industry'),
  ('Amazon Research Awards', 'https://www.amazon.science/research-awards', 'Industry')
on conflict (url) do nothing;

-- 3) Small, internal, state and company programs (checked Dec 23, 2026)
insert into public.grants (id, source, name, funder, funder_type, area, status, deadline, award, eligibility, link, fit, milestones, steps_note, verified_at, deadline_time, eligibility_rules, date_status, first_seen, last_seen) values
('uc-pilot-2027', 'curated', 'UC Office of Research Internal Pilot Program 2027 (Tracks 1-4)', 'University of Cincinnati, Office of Research', 'University', 'Any ML', 'Open', '2027-02-25', '$25,000 over 2 years',
 'PI must be UC faculty at 80% FTE or more, with at least one co-investigator outside your department. One application as PI per cycle. Track 1 (UC collaborative): tenured PIs. Track 2 (early career): untenured tenure-track PIs, or non-tenure-track within their first 7 years. Track 3: with a co-PI at Cincinnati Children''s or the VA. Track 4: international partner, plus a research security review request.',
 'https://research.uc.edu/funding/overview', 'High',
 '[{"label": "Letter of intent (Wizehive, per-track link)", "date": "2027-01-21", "required": true}, {"label": "Full proposal (finalists only)", "date": "2027-02-25", "required": true, "final": true}]'::jsonb,
 'Invitations to full proposal expected the week of Feb 8, 2027; award start Jun 1, 2027.', '2026-12-23', '5:00 p.m. ET', '{}'::jsonb, 'confirmed', '2026-12-23', '2026-12-23'),
('uc-urc-gss-2027', 'curated', 'UC URC Graduate Student Stipend and Research Cost Program, Summer 2027 (Physical Sciences & Engineering track)', 'University of Cincinnati, University Research Council', 'University', 'Any ML', 'Open', '2027-01-14', '$8,500 ($7,500 student stipend + up to $1,000 research costs)',
 'Your graduate student applies, with you as faculty collaborator (UC faculty at 80% FTE or more). Students must be enrolled through December 2027 and under 174 UC credit hours. Each graduate program has an application limit and needs a Graduate Program Director form. Other tracks: Arts & Humanities, Life Sciences, Behavioral & Social Sciences.',
 'https://research.uc.edu/docs/default-source/internal-funding-opportunities/26-27-urc-gss-physical-sciences-and-engineering-rfp.pdf', 'Medium',
 '[{"label": "Application (Wizehive)", "date": "2027-01-14", "required": true, "final": true}]'::jsonb,
 'Check your graduate program''s internal limit early: the Director form is part of the application.', '2026-12-23', '5:00 p.m. ET', '{}'::jsonb, 'confirmed', '2026-12-23', '2026-12-23'),
('uc-resubmission-2027', 'curated', 'UC Extramural Proposal Resubmission Support', 'University of Cincinnati, Office of Research', 'University', 'Any ML', 'Rolling', '2027-05-31', '$25,000, one-year project',
 'For an external proposal that was not funded, was reviewed within the last 12 months, and that you are resubmitting to the same call. Rolling until May 31, 2027.',
 'https://research.uc.edu/funding/overview', 'Medium', '[]'::jsonb, null, '2026-12-23', null, '{}'::jsonb, 'confirmed', '2026-12-23', '2026-12-23'),
('uc-undergrad-support-2027', 'curated', 'UC Undergraduate Research, Creative and Scholarly Activity Support', 'University of Cincinnati, Office of Research', 'University', 'Education', 'Rolling', '2027-05-31', 'Up to $2,000',
 'UC faculty mentoring undergraduates, any college. Rolling until May 31, 2027.',
 'https://research.uc.edu/funding/overview', 'Low', '[]'::jsonb, null, '2026-12-23', null, '{}'::jsonb, 'confirmed', '2026-12-23', '2026-12-23'),
('nvidia-academic-grants', 'curated', 'NVIDIA Academic Grant Program (GPU hours and hardware)', 'NVIDIA', 'Industry', 'Any ML', 'Next cycle', null, 'In kind: up to 30,000 H100 GPU-hours and/or DGX Spark units, depending on the call',
 'Not accepting new applications (checked Dec 23, 2026); the page is on your watched list. When open: one proposal per quarter (up to four a year), one award per calendar year, 4-page proposal, and projects must use NVIDIA models or software.',
 'https://www.nvidia.com/en-us/industries/higher-education-research/academic-grant-program/', 'High', '[]'::jsonb, null, '2026-12-23', null, '{}'::jsonb, 'confirmed', '2026-12-23', '2026-12-23'),
('aws-research-credits', 'curated', 'AWS Cloud Credit for Research', 'Amazon Web Services', 'Industry', 'Any ML', 'Rolling', null, 'AWS credits (no cap for faculty; students up to $5,000)',
 'Full-time faculty, research staff or graduate students at accredited research institutions. For finite projects that build cloud-hosted tools or services, move a research workload or open data to the cloud, or train others; not ongoing lab work. Reviews take 90-120 days, so apply well before you need the compute.',
 'https://aws.amazon.com/government-education/research-and-technical-computing/cloud-credit-for-research/', 'Medium', '[]'::jsonb, null, '2026-12-23', null, '{}'::jsonb, 'confirmed', '2026-12-23', '2026-12-23'),
('google-gara-general', 'curated', 'Google Academic Research Awards (GARA), all topic calls', 'Google Research', 'Industry', 'Any ML', 'Next cycle', null, 'Up to $100K unrestricted gift, usually with Google Cloud credits',
 'Faculty at degree-granting institutions; proposals must fit one of the topic calls. The 2026 calls closed in August 2026; the next cycle has not been announced. The page is on your watched list.',
 'https://research.google/programs-and-events/google-academic-research-awards/', 'High', '[]'::jsonb, null, '2026-12-23', null, '{}'::jsonb, 'confirmed', '2026-12-23', '2026-12-23'),
('intuit-ifra', 'curated', 'Intuit Faculty Research Awards (IFRA)', 'Intuit', 'Industry', 'Finance', 'Next cycle', null, 'Research gift (see RFP)',
 'Assistant, associate or full professors at accredited U.S. degree-granting institutions, for AI research in computing or technology. The first call (Foundational AI for Autonomous Decision Intelligence) was issued in December 2025; a new call has not been found yet.',
 'https://www.intuit.com/blog/global-stories/intuit-faculty-research-awards/', 'High', '[]'::jsonb, null, '2026-12-23', null, '{}'::jsonb, 'confirmed', '2026-12-23', '2026-12-23'),
('ohio-ppr-consortium', 'curated', 'Ohio Public Policy Research Consortium on Higher Education (ODHE)', 'Ohio Department of Higher Education', 'State', 'Education', 'Expected', null, 'See RFP',
 'Faculty and post-graduate students at Ohio state institutions and private nonprofit colleges. The 2026 call was released Jan 9 and due Feb 20, 2026; a 2027 call is not posted yet. The ODHE RFP page is on your watched list.',
 'https://rfp.ohiohighered.org/', 'Medium', '[]'::jsonb, null, '2026-12-23', null, '{}'::jsonb, 'estimated', '2026-12-23', '2026-12-23'),
('ohio-third-frontier-ri', 'curated', 'Ohio Third Frontier Research Incentive (ODHE)', 'Ohio Department of Higher Education', 'State', 'Cybersecurity', 'Next cycle', null, 'Varies (state budget)',
 'Institutional program. The 2026 cybersecurity round (Mar 31-Apr 27, 2026) was open only to previously funded programs such as the Ohio Cyber Range Institute. Ask UC''s Office of Research whether a new round will allow new projects.',
 'https://rfp.ohiohighered.org/', 'Low', '[]'::jsonb, null, '2026-12-23', null, '{"team_not_individual": true}'::jsonb, 'confirmed', '2026-12-23', '2026-12-23')
on conflict (id) do nothing;
