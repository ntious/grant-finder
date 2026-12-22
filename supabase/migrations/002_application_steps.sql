-- Grant Finder update 002: application steps (letters of intent, pre-proposals,
-- executive summaries) and corrections found on Dec 21, 2026.
-- Run once in Supabase: SQL Editor → New query → paste → Run. Safe to re-run.

-- 1) Each grant can now list its steps, e.g.
--    [{"label":"Executive summary","date":"2026-11-05","required":true},
--     {"label":"Full proposal","date":"2027-01-13","required":true,"final":true}]
--    required: true = must be done to apply; false = optional; null = not sure, check the call.
alter table public.grants add column if not exists milestones jsonb not null default '[]'::jsonb;
alter table public.grants add column if not exists steps_note text;          -- e.g. "Mentions a letter of intent"
alter table public.grants add column if not exists steps_checked_at timestamptz;  -- when the weekly job last read the call text

-- 2) Corrections to the hand-picked grants.

-- DARPA YFA 2027: the executive summary was REQUIRED (due Nov 5, 2026).
update public.grants set
  milestones = '[{"label":"Executive summary","date":"2026-11-05","required":true},
                 {"label":"Questions close","date":"2027-01-05","required":false},
                 {"label":"Full proposal","date":"2027-01-13","required":true,"final":true}]'::jsonb,
  eligibility = 'Tenure-track asst/assoc professor, or tenured within 3 years; no prior YFA. This year an executive summary submitted by Nov 5, 2026 is required to be eligible to submit a full proposal.',
  link = 'https://www.darpa.mil/news/2026/young-faculty-award-2027-topics-open-meet-2026-class'
where id = 'darpa-yfa-2027';

-- NSF Expeditions: required preliminary proposal was due Dec 2, 2026; full proposals by invitation.
update public.grants set
  milestones = '[{"label":"Preliminary proposal","date":"2026-12-02","required":true},
                 {"label":"Full proposal (by invitation)","date":"2027-07-27","required":true,"final":true}]'::jsonb,
  eligibility = 'A preliminary proposal was required by Dec 2, 2026; full proposals are by invitation only. Biennial: next preliminary round expected Dec 2028.',
  award = 'Up to $15M over 7 years; 2-4 awards',
  link = 'https://www.nsf.gov/funding/opportunities/expeditions-expeditions-computing/nsf26-525/solicitation'
where id = 'nsf-expeditions';

-- NSF TechAccess: round 2 letter of intent (required) was due Dec 15, 2026 -> track round 3 instead.
update public.grants set
  name = 'NSF TechAccess: AI-Ready America, Coordination Hubs round 3 (NSF 26-508)',
  deadline = '2027-07-01',
  milestones = '[{"label":"Letter of intent","date":"2027-06-01","required":true},
                 {"label":"Full proposal","date":"2027-07-01","required":true,"final":true}]'::jsonb,
  eligibility = 'State/territory AI-readiness hubs: usually a state-level team, not a single-PI research grant. Round 2 (LOI Dec 15, 2026) has passed.'
where id = 'nsf-techaccess-r2';

-- NSF CISE Core: NSF 24-589 was replaced by Future CoRe (NSF 25-543). Accepted anytime; next target Feb 4, 2027.
update public.grants set
  name = 'NSF CISE Future Computing Research (Future CoRe, NSF 25-543)',
  status = 'Rolling',
  deadline = null,
  milestones = '[{"label":"Target date (proposals accepted anytime)","date":"2027-02-04","required":false}]'::jsonb,
  award = 'Varies by project class',
  eligibility = 'Replaces the old CISE Core Programs (NSF 24-589). Proposals accepted anytime; target dates are the 2nd Thursday of September and 1st Thursday of February.',
  link = 'https://www.nsf.gov/funding/opportunities/future-core-computer-information-science-engineering-future-computing/nsf25-543/solicitation'
where id = 'nsf-cise-core';

-- Checked: AI Datasets has no letter of intent or pre-proposal.
update public.grants set milestones = '[{"label":"Full proposal","date":"2027-11-03","required":true,"final":true}]'::jsonb,
  steps_note = 'No letter of intent or pre-proposal (checked Dec 21, 2026).'
where id = 'nsf-ai-datasets';
