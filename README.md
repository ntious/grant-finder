# Grant Finder

A personal dashboard for research grants in applied machine learning (cybersecurity, agriculture, finance, education and any new area you add). Every Monday it searches Grants.gov (and SAM.gov, if you add a free key) for new calls that match your keywords, checks the funding pages you watch, saves everything in your own Postgres database, and emails you what's new.

- **Dashboard:** next deadlines, a 12-month deadline timeline, deadlines per month, opportunities by area and funder, your application pipeline, weekly finds, best fits and recent deadline changes.
- **Grants:** search and filter, mark each grant Interested / Preparing / Submitted / Awarded / Declined / Not for me, keep notes, an internal deadline and collaborators, and add deadlines to your calendar.
- **Pipeline:** the grants you're working on, by stage.
- **Settings:** add research areas and keywords, pause or remove them, tune the search filters, watch funding pages, import a SPIN export or spreadsheet, add grants by hand, and see the search history.

Everything runs on free plans: GitHub Pages (website), GitHub Actions (weekly search) and Supabase (Postgres database).

## How it works

```
 GitHub Actions, every Monday           Supabase (Postgres)              GitHub Pages
 scripts/weekly_search.py  ───────────▶ grants, grant_history,  ◀─────── index.html
   1. reads your keywords                tracking, areas, keywords,        (you sign in;
   2. asks Grants.gov's public API       settings, runs                     only your email
   3. adds new grants, updates changed                                      is allowed)
      deadlines, closes vanished ones
   4. opens a GitHub issue → email
```

- The search is plain code, not AI: it sends each enabled keyword to the official Grants.gov search API (free, no key), keeps calls open to universities, and drops expired ones and titles without any of your filter words.
- See **Where grants come from** below for SAM.gov, watched pages and imports.
- A grant is stored once, by its Grants.gov ID. Next week the job only adds IDs it hasn't seen, so nothing is duplicated. If a deadline or status changes, the database records the old and new value in `grant_history`.
- Optional AI fit scoring: add an Anthropic API key and the job asks Claude to score each new grant 0–10 against your research profile, with a one-line reason. It costs cents a month; leave the key out to skip it.

## Set it up (about 20 minutes, once)

### 1. Create the database (Supabase)
1. Sign up at https://supabase.com and create a new project (Free plan). Save the database password somewhere safe.
2. Open **SQL Editor → New query**, paste the contents of `supabase/schema.sql`, and press **Run**.
3. Open `supabase/seed.sql`, replace `YOUR-EMAIL@your-university.edu` with the email you'll sign in with, paste it into a new query, and **Run**. This loads 5 research areas, 21 keywords, search settings and 19 hand-picked grants, with their application steps. **Don't commit the edited file**: the repository is public.
4. Run the files in `supabase/migrations/` the same way, in number order: `002_application_steps.sql`, `003_readiness.sql`, `004_step_completion.sql`, `005_link_checks.sql`, `006_more_sources.sql`.

### 2. Create your login
1. **Authentication → Users → Add user → Create new user**: same email as in step 1.3, a strong password, and tick **Auto Confirm User**.
2. **Authentication → Sign In / Providers**: turn **off** "Allow new users to sign up". Only you can get in. Even if sign-ups were left on, the database lets in only the emails in `allowed_users`.

### 3. Connect the website to the database
In Supabase, **Project Settings → API Keys**, copy the **Project URL** and the **publishable** key (older projects call it the **anon** key). Put them in `assets/config.js`:

```js
window.GF_CONFIG = {
  supabaseUrl: "https://YOUR-PROJECT.supabase.co",
  supabaseAnonKey: "sb_publishable_... or eyJ..."
};
```

This key is meant to be public; the database's security rules protect your data. **Never** put the secret / service_role key in this file.

### 4. Put it on GitHub
1. Move the three files in `setup/workflows/` into `.github/workflows/` (create that folder), then commit and push:
   ```
   mkdir -p .github/workflows
   git mv setup/workflows/*.yml .github/workflows/
   git commit -m "Add GitHub Actions workflows"
   git push -u origin main
   ```
   (On Windows PowerShell: `mkdir .github\workflows -Force; git mv setup/workflows/deploy.yml setup/workflows/keepalive.yml setup/workflows/weekly.yml .github/workflows/`.) GitHub only runs workflows from `.github/workflows/`.
2. **Settings → Secrets and variables → Actions → New repository secret**, add:
   - `SUPABASE_URL`: your Project URL
   - `SUPABASE_SERVICE_KEY`: the **secret** key (or legacy **service_role** key) from Project Settings → API Keys. The weekly job uses it to write to the database; it stays hidden in GitHub.
   - *(optional)* `ANTHROPIC_API_KEY`: turns on AI fit scoring. You can also add a repository **variable** `ANTHROPIC_MODEL` to choose the model.
3. **Settings → Pages → Build and deployment → Source: GitHub Actions.**
4. **Actions → Weekly grant search → Run workflow** to run the first search now. It then runs every Monday at about 7:17 AM Eastern.

Your site: `https://<your-github-username>.github.io/grant-finder/`

### 5. Get the weekly email
The job opens a GitHub issue listing new grants. GitHub emails you about new issues in your own repositories, as long as you're watching the repository (the default) and email notifications are on in GitHub settings.

## Weekly email digest (free)
Every Monday, after the search, you can get one email laid out as a decision list: **1. Act on these** (up to 5 calls you can still apply to, next required step first), **2. What changed** (deadlines that moved, calls that opened or closed, new finds), **3. Needs checking**, and **4. Your pipeline** (stage and next date). Your private notes are **not** included. To include them, add a repository variable `DIGEST_INCLUDE_NOTES` = `true` and the line `DIGEST_INCLUDE_NOTES: ${{ vars.DIGEST_INCLUDE_NOTES }}` under the email step's `env` in `.github/workflows/weekly.yml`.

1. **Update the workflow:** copy `setup/workflows/weekly.yml` over `.github/workflows/weekly.yml`, then commit and push. (GitHub only runs files in `.github/workflows/`.)
2. **Get a free Resend key:** sign up at https://resend.com **with the same email address the digest should go to**, then API Keys → Create API key. Without your own domain, Resend's test sender (`onboarding@resend.dev`) delivers only to your account's own address, which is all you need here.
3. **Add GitHub secrets** (Settings → Secrets and variables → Actions):
   - `DIGEST_TO`: the address to send to. It's a secret so it stays out of this public repository.
   - `RESEND_API_KEY`: the key from step 2.
4. Actions → Weekly grant search → Run workflow, to get the first digest now.

Prefer Gmail? Instead of `RESEND_API_KEY`, add `SMTP_HOST` = `smtp.gmail.com`, `SMTP_PORT` = `587`, `SMTP_USER` = your Gmail address and `SMTP_PASSWORD` = a Gmail **app password** (Google Account → Security → 2-Step Verification → App passwords).

When the digest is set up, the GitHub-issue notice is turned off so you don't get two emails. Preview the email without sending anything: `python scripts/send_digest.py --preview digest.html` uses the **sample data** in `demo/`, never your database. Add `--live` to preview with your own data (needs the Supabase environment variables).

## AI fit scoring with your university's AI (optional)
The weekly search can score each new grant 0–10 against your research profile (Settings → Research profile) using any OpenAI-compatible API, including a university AI gateway or an Azure OpenAI deployment. Only public grant details and your profile are sent.

Add these in Settings → Secrets and variables → Actions:
- Secret `AI_BASE_URL`: the API's base URL, for example `https://your-gateway.example.edu/v1`, or for Azure OpenAI `https://NAME.openai.azure.com/openai/deployments/DEPLOYMENT?api-version=2024-10-21`
- Secret `AI_API_KEY`: your key
- Variable (Variables tab) `AI_MODEL`: the model or deployment name

The API must be reachable from the internet: GitHub's servers can't use a campus-only network or VPN. Check your university's AI and data policies before connecting it. Anthropic's API also works: set `ANTHROPIC_API_KEY` instead.

## Ready to apply vs. good fit
A high fit score doesn't mean you can apply. The dashboard puts readiness first:

- **Actionable now** lists only calls you can still apply to: no required step missed (or you marked it done), eligibility confirmed or not restricted ("Check eligibility" grants wait under Needs checking until you fill in Settings → Eligibility), date confirmed, and not one you marked "Not for me". It's sorted by the next *required* step, then by fit. Each entry shows that step's date and submission time (for example "5:00 p.m. submitting organization's local time"), the funder link, your eligibility, and when the record was last verified.
- **Date pending:** if a deadline is being revised (an amendment, "dates to be announced"), press *Mark date pending* on the grant. The countdown becomes "Date pending" and the grant leaves Actionable now until you press *Date confirmed*. Grants.gov forecasts are marked "est." and are never actionable.
- **Eligibility:** fill in Settings → Eligibility (rank, tenure status, year tenured). Grants with rules the app can check, such as NSF CAREER (untenured only) and DARPA YFA (tenure-track or tenured within 3 years), are marked Eligible or Not eligible. Without your profile they say "Check eligibility".
- **Last verified:** hand-picked grants show when they were last checked against the official call. After 30 days they appear under **Needs checking**; press *Mark verified today* after you recheck. Grants.gov results show when the weekly search last saw them.
- **Link check:** every week the search opens each hand-picked grant's funder link. A link that's broken or now redirects somewhere else appears under Needs checking (some sites block automatic checks; those are noted on the card instead).
- **Needs checking** collects what to confirm: pending dates, steps whose "required" status is unclear, eligibility, stale records, and calls due within 30 days with no submission time recorded.

## Application steps and missed deadlines
Many calls have a step before the final deadline: a letter of intent, a preliminary proposal, an executive summary or a white paper. If a required one has passed, you usually can't apply that cycle, even though the final deadline is still ahead.

- Each grant can list its steps with dates, marked **required**, **optional** or **not sure**. The grant card shows them in order, highlights the next one, and the countdown uses that next step's date, not just the final deadline.
- If a **required** step has passed, the grant moves out of "Open" and shows "⚠ Required step missed". If you did complete it, press **Mark done** next to that step. Changing the pipeline stage (Preparing, Submitted) does **not** clear a missed step: the stage isn't proof the step was submitted.
- The weekly search reads the full text of each new Grants.gov call and flags any mention of a letter of intent, pre-proposal, executive summary or white paper. With AI scoring set up, it also pulls out those steps' dates.
- Add or fix steps yourself: open **Notes** on any grant → *Application steps* → Add step → Save notes.

**Updating an existing database:** run each file in `supabase/migrations/` once, in number order (002, 003, 004, 005), in Supabase's SQL Editor. Run each one only once. It adds the steps columns and fixes four hand-picked grants (DARPA YFA, NSF Expeditions, NSF TechAccess, NSF CISE Core → Future CoRe). New installs run it right after `seed.sql`.

## Where grants come from
Grants.gov lists federal grants only. Four other sources fill the gaps:

| Source | What it finds | How it works | Setup |
|---|---|---|---|
| **Grants.gov** | Federal grants (NSF, NIH, USDA, ED, DoD grants) | Your keywords, every Monday | None |
| **SAM.gov** | Defense and Homeland Security research announcements (BAAs) posted only on SAM.gov | Four broad requests a week (BAAs, research announcements, two research NAICS codes), filtered by your keywords | Free key: sign in at SAM.gov → Account Details → Public API Key. Add it as the GitHub secret `SAM_API_KEY`. |
| **Watched pages** | University internal funding, state portals (Ohio's higher-education RFPs), company award pages | The job reads each page weekly. New text puts the page under **Needs checking**. With AI set up, new calls are added as grants marked *From a watched page*, to confirm | Settings → Watched pages. Five are added by migration 006. |
| **Import** | SPIN (UC's funding database), or any list of calls | Settings → Import: CSV with Title, Sponsor, Deadline, URL, Amount, Synopsis columns. Duplicates and past deadlines are skipped | Export from SPIN or Excel as CSV |
| **By hand** | Anything else | Settings → Add a grant by hand | None |

Notes:
- A personal SAM.gov key without a SAM.gov role allows about 10 requests a day; the weekly job uses 4. Don't run the workflow by hand more than once or twice on the same day. SAM.gov notices can be contracts rather than grants, so each one says to check the instrument type.
- A watched page that blocks automated reading shows "Could not read the page" in Settings. Check those by hand, or remove them.
- A grant found on a watched page stays out of **Actionable now** until you open it, confirm the details and press *Mark verified today*.

## Day to day
- **New research area:** Settings → "Add area", then add keywords under it. The next Monday search includes it. Click a keyword to pause it; × removes it.
- **Too much noise?** Settings → Search filters: a Grants.gov result is kept only if its title contains one of those words. Remove broad words like `data` to tighten it.
- **Found a grant elsewhere?** Settings → "Add a grant by hand".
- **Run the search now:** GitHub → Actions → Weekly grant search → Run workflow.

## What it costs
| Piece | Free allowance | This app uses |
|---|---|---|
| GitHub Actions | Free on public repos; 2,000 min/month on private repos | ~2 min a week |
| GitHub Pages | Free for public repos | 1 small site |
| Supabase Free | 500 MB database, 2 projects | well under 5 MB |
| Grants.gov API | Free, no key | ~20 searches a week |
| SAM.gov API (optional) | Free key, ~10 requests a day | 4 requests a week |
| Claude API (optional) | Paid per use | a few cents a month |

Supabase pauses free projects after about a week without activity. The Monday search and the Thursday **Keep database awake** workflow prevent that. If it ever pauses, nothing is lost: press Restore in the Supabase dashboard.

## Try it without a database
Leave `assets/config.js` empty and run, from this folder:
```
python -m http.server 8000
```
Open http://localhost:8000 to see the app in demo mode with sample data (names starting "Sample:" are invented). Changes aren't saved in demo mode.

## Files
| Path | What it is |
|---|---|
| `index.html`, `assets/app.js`, `assets/charts.js`, `assets/style.css` | The website |
| `assets/data.js` | Talks to Supabase (or demo data) |
| `assets/config.js` | Your Supabase URL and public key |
| `assets/vendor/` | d3 (charts) and supabase-js, bundled so the site has no outside dependencies |
| `supabase/schema.sql` | Tables, security rules, change-history trigger |
| `supabase/seed.sql` | Your starting areas, keywords, settings and grants |
| `scripts/weekly_search.py` | The weekly search (Python standard library only) |
| `scripts/send_digest.py` | The Monday decision email (`--preview` shows it with sample data) |
| `scripts/check_access.py` | Checks what a signed-out visitor can read from your database |
| `supabase/migrations/` | Updates for an existing database, run in number order |
| `.github/workflows/` (starts in `setup/workflows/`) | Weekly search, keep-awake ping, site publishing |
| `demo/demo-data.json` | Sample data for demo mode |

## What's public and what's private
This repository is public so others can reuse the code. Your personal workspace is not in it.

| Public (in this repo) | Private (only you, after signing in) |
|---|---|
| The website and weekly-job code | Your pipeline: stages, notes, internal deadlines, collaborators |
| Sample data for demo mode (`demo/`) | Your keywords, eligibility and research profile |
| The starter list of public grant calls (`supabase/seed.sql`) | Everything the weekly search stores, and its history |
| Your Supabase URL and **publishable** key (`assets/config.js`), which are designed to be public | Your login and the `allowed_users` list |
| | Keys and your email address (GitHub secrets only, never in files) |

**Check it yourself any time:** `python scripts/check_access.py` reads your database exactly as a signed-out visitor would, using only the public URL and key. Every table should say "private" and sign-ups "off". It only reads.

Keep it that way: never commit a file with your email, a secret key or exported data. Put your real email only in Supabase's SQL Editor and in GitHub secrets. If you'd rather keep the code private too, make the repository private; private repositories use your GitHub Actions minutes, and GitHub Pages on a private repository needs a paid plan.

## Security
- Row-level security is on for every table: only signed-in users whose email is in `allowed_users` can read or change anything.
- The secret key lives only in GitHub secrets and is used only by the weekly job.
- If the repository is public, the code and your public key are visible, but your data is not.

Always confirm deadlines on the funder's page and with your sponsored programs office, whose internal deadline is often 5–10 business days earlier.
