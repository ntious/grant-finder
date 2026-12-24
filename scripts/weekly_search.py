#!/usr/bin/env python3
"""Weekly grant search for Grant Finder.

1. Reads your enabled research areas, keywords and search settings from Supabase.
2. Searches the public Grants.gov API (no key needed) for each keyword.
3. Reads each new call's full text and flags earlier steps (letter of intent,
   pre-proposal, executive summary); with AI set up, it also pulls out their dates.
   Adds grants it has never seen, updates ones whose deadline/status changed
   (the database keeps a history of those changes), and marks grants that
   disappeared from Grants.gov as Closed.
4. Optional: if an AI service is configured (your university's OpenAI-compatible
   API via AI_BASE_URL/AI_API_KEY/AI_MODEL, or ANTHROPIC_API_KEY), scores how well
   each unscored grant fits your research profile (0-10, with a one-line reason).
5. Optional: with SAM_API_KEY (free, from SAM.gov), searches SAM.gov for research
   announcements (BAAs) that are posted there and not on Grants.gov.
6. Checks your watched pages (university internal funding, state portals, company
   award pages) and flags any that changed; with AI set up, pulls out new calls.
7. Records the run and writes new_this_week.md for the GitHub issue email.

Environment: SUPABASE_URL, SUPABASE_SERVICE_KEY (required);
             AI_BASE_URL, AI_API_KEY, AI_MODEL or ANTHROPIC_API_KEY, ANTHROPIC_MODEL,
             SAM_API_KEY (optional).
Standard library only.
"""
import hashlib
import html
import json
import os
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import date, datetime, timedelta, timezone

GRANTS_GOV = "https://api.grants.gov/v1/api/search2"
GRANTS_GOV_DETAIL = "https://api.grants.gov/v1/api/fetchOpportunity"
STEPS_MAX_PER_RUN = 150         # call texts read per run for earlier steps
ANTHROPIC = "https://api.anthropic.com/v1/messages"
CLOSE_AFTER_DAYS = 21          # a Grants.gov grant unseen this long is marked Closed
AI_MAX_PER_RUN = 60            # cap on grants scored per run (keeps cost to cents)
NEW_MD = os.environ.get("NEW_MD_PATH", "new_this_week.md")
AUTO_SOURCES = ("Grants.gov", "SAM.gov")   # found by the weekly search; everything else you keep by hand


# ───────────────────────── Supabase REST helpers ─────────────────────────
def sb(method, table, params=None, body=None, prefer=None):
    url = os.environ["SUPABASE_URL"].rstrip("/") + "/rest/v1/" + table
    if params:
        url += "?" + urllib.parse.urlencode(params, safe=",.()*:")
    key = os.environ["SUPABASE_SERVICE_KEY"]
    headers = {"apikey": key, "Content-Type": "application/json"}
    if key.startswith("eyJ"):  # legacy service_role JWT; new sb_secret_ keys go in apikey only
        headers["Authorization"] = f"Bearer {key}"
    if prefer:
        headers["Prefer"] = prefer
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            raw = r.read()
    except urllib.error.HTTPError as e:
        raise RuntimeError(f"Supabase {method} {table}: {e.code} {e.read()[:300]!r}") from None
    return json.loads(raw) if raw else None


def sb_all(table, params):
    rows, offset = [], 0
    while True:
        page = sb("GET", table, dict(params, limit=1000, offset=offset))
        rows += page
        if len(page) < 1000:
            return rows
        offset += 1000


# ───────────────────────── Grants.gov ─────────────────────────
def search_grants_gov(keyword, settings):
    body = json.dumps({
        "keyword": keyword,
        "oppStatuses": settings.get("opp_statuses", "forecasted|posted"),
        "eligibilities": settings.get("eligibilities", ""),
        "rows": int(settings.get("rows_per_keyword", 100)),
    }).encode()
    req = urllib.request.Request(GRANTS_GOV, data=body, headers={"Content-Type": "application/json"})
    for attempt in range(3):
        try:
            with urllib.request.urlopen(req, timeout=60) as r:
                payload = json.load(r)
            return (payload.get("data") or {}).get("oppHits") or []
        except Exception as e:
            print(f"  ! {keyword!r} attempt {attempt + 1}: {e}", file=sys.stderr)
            time.sleep(3 * (attempt + 1))
    return None


def to_iso(mmddyyyy):
    try:
        return datetime.strptime((mmddyyyy or "").strip(), "%m/%d/%Y").date().isoformat()
    except ValueError:
        return None


def relevant(title, words):
    t = f" {title.lower()} "
    return not words or any(w in t for w in words)


# ───────────────────────── Optional AI fit scoring ─────────────────────────
# Two kinds of AI service work:
#   * Any OpenAI-compatible API, such as a university AI gateway:
#       AI_BASE_URL (e.g. https://ai.example.edu/v1), AI_API_KEY, AI_MODEL
#   * Anthropic's API: ANTHROPIC_API_KEY (and optionally ANTHROPIC_MODEL)
# If neither is set, scoring is skipped.
def ai_configured():
    return bool((os.environ.get("AI_BASE_URL") and os.environ.get("AI_MODEL")) or os.environ.get("ANTHROPIC_API_KEY"))


def _ask_ai(prompt):
    base = (os.environ.get("AI_BASE_URL") or "").rstrip("/")
    if base:
        headers = {"content-type": "application/json"}
        if os.environ.get("AI_API_KEY"):
            headers["authorization"] = f"Bearer {os.environ['AI_API_KEY']}"
            if "azure" in base.lower():  # Azure OpenAI (e.g. a university's private GPT) uses an api-key header
                headers["api-key"] = os.environ["AI_API_KEY"]
        path, _, query = base.partition("?")  # keep ?api-version=... for Azure
        path = path.rstrip("/")
        url = (path if path.endswith("/chat/completions") else path + "/chat/completions") + (f"?{query}" if query else "")
        req = urllib.request.Request(url, data=json.dumps({
            "model": os.environ["AI_MODEL"], "temperature": 0, "max_tokens": 1500,
            "messages": [{"role": "user", "content": prompt}],
        }).encode(), headers=headers)
        with urllib.request.urlopen(req, timeout=180) as r:
            return json.load(r)["choices"][0]["message"]["content"]
    req = urllib.request.Request(ANTHROPIC, data=json.dumps({
        "model": os.environ.get("ANTHROPIC_MODEL") or "claude-haiku-5-5", "max_tokens": 1500,
        "messages": [{"role": "user", "content": prompt}],
    }).encode(), headers={"x-api-key": os.environ["ANTHROPIC_API_KEY"], "anthropic-version": "2023-06-01",
                          "content-type": "application/json"})
    with urllib.request.urlopen(req, timeout=120) as r:
        return "".join(c.get("text", "") for c in json.load(r).get("content", []))


def ai_score(grants, profile):
    if not ai_configured() or not grants:
        return {}
    out = {}
    for i in range(0, len(grants), 10):
        batch = grants[i:i + 10]
        ids = {g["id"] for g in batch}
        listing = "\n".join(
            f'- id: {g["id"]} | title: {g["name"]} | funder: {g.get("funder") or ""} | area: {g.get("area") or ""}'
            f' | notes: {(g.get("eligibility") or "")[:300]}' for g in batch)
        prompt = (
            "You help a researcher decide which grant calls to look at.\n"
            f"Researcher profile: {profile}\n\n"
            "For each grant below, score from 0 to 10 how well it fits the profile and eligibility "
            "(10 = directly on topic and eligible; 0 = unrelated or ineligible), and give one short reason "
            "(max 20 words). Reply with only a JSON array of objects with keys id, score, reason.\n\n" + listing)
        try:
            text = _ask_ai(prompt)
            arr = json.loads(text[text.find("["): text.rfind("]") + 1])
            for item in arr:
                s = int(item.get("score"))
                if item.get("id") in ids and 0 <= s <= 10:
                    out[item["id"]] = (s, str(item.get("reason", ""))[:300])
        except Exception as e:
            print(f"  ! AI scoring batch failed: {e}", file=sys.stderr)
    return out



# ───────────────────────── Earlier application steps ─────────────────────────
# Many calls need something before the final deadline: a letter of intent, a
# pre-proposal, an executive summary or a white paper. The search results only give
# the final date, so the job reads each new call's full text and flags these steps.
STEP_TERMS = {
    "letter of intent": "Letter of intent", "letters of intent": "Letter of intent",
    "notice of intent": "Notice of intent", "preliminary proposal": "Preliminary proposal",
    "pre-proposal": "Pre-proposal", "preproposal": "Pre-proposal",
    "pre-application": "Pre-application", "preapplication": "Pre-application",
    "executive summary": "Executive summary", "white paper": "White paper", "concept paper": "Concept paper",
}
NEGATIONS = re.compile(r"(not required|not applicable|not accepted|not be accepted|not permitted|\bnone\b|\bn/a\b|not needed)")


def fetch_call_text(external_id):
    try:
        req = urllib.request.Request(GRANTS_GOV_DETAIL, data=json.dumps({"opportunityId": int(external_id)}).encode(),
                                     headers={"Content-Type": "application/json"})
        with urllib.request.urlopen(req, timeout=60) as r:
            data = json.load(r).get("data") or {}
    except Exception as e:
        print(f"  ! could not read call {external_id}: {e}", file=sys.stderr)
        return None
    parts = []
    def walk(x):
        if isinstance(x, dict):
            for v in x.values():
                walk(v)
        elif isinstance(x, list):
            for v in x:
                walk(v)
        elif isinstance(x, str) and len(x) > 2:
            parts.append(x)
    walk(data)
    text = re.sub(r"<[^>]+>", " ", " \n".join(parts))
    return re.sub(r"[ \t\r\f\v]+", " ", text)


def detect_steps(text):
    found = []
    low = (text or "").lower()
    for term, label in STEP_TERMS.items():
        for m in re.finditer(re.escape(term), low):
            after = low[m.end(): m.end() + 70]
            if NEGATIONS.search(after.split(".")[0]):
                continue
            if label not in found:
                found.append(label)
            break
    return found


def ai_extract_steps(name, text):
    if not ai_configured() or not text:
        return None
    prompt = (
        "From this grant call text, list every dated submission step an applicant must or may complete, "
        "such as a letter of intent, preliminary proposal, executive summary, white paper and the full application. "
        "Use only dates stated in the text. Reply with only a JSON array of objects with keys "
        "label (short), date (YYYY-MM-DD), required (true, false, or null if unclear), final (true only for the full application).\n\n"
        f"Call: {name}\n\nText:\n{text[:12000]}")
    try:
        out = _ask_ai(prompt)
        arr = json.loads(out[out.find("["): out.rfind("]") + 1])
    except Exception as e:
        print(f"  ! AI step extraction failed: {e}", file=sys.stderr)
        return None
    steps = []
    for it in arr if isinstance(arr, list) else []:
        try:
            d = date.fromisoformat(str(it.get("date"))[:10]).isoformat()
        except ValueError:
            continue
        req = it.get("required")
        steps.append({"label": str(it.get("label") or "Step")[:60], "date": d,
                      "required": req if req in (True, False) else None, "final": bool(it.get("final"))})
    return sorted(steps, key=lambda x: x["date"])[:8] or None


def check_steps(today):
    todo = sb("GET", "grants", {"select": "id,name,external_id,milestones", "source": "eq.Grants.gov",
                                "steps_checked_at": "is.null", "status": "neq.Closed",
                                "order": "first_seen.desc", "limit": STEPS_MAX_PER_RUN})
    flagged = 0
    for g in todo:
        text = fetch_call_text(g.get("external_id")) if g.get("external_id") else None
        patch = {"steps_checked_at": datetime.now(timezone.utc).isoformat()}
        if text:
            labels = detect_steps(text)
            patch["steps_note"] = (
                "The call text mentions: " + ", ".join(labels).lower() + ". Check whether it is required and when it is due."
                if labels else "No letter of intent, pre-proposal or similar step mentioned in the call text.")
            if labels:
                flagged += 1
                if not g.get("milestones"):
                    steps = ai_extract_steps(g["name"], text)
                    if steps:
                        patch["milestones"] = steps
        sb("PATCH", "grants", {"id": f"eq.{g['id']}"}, patch, prefer="return=minimal")
        time.sleep(0.3)
    return len(todo), flagged



# ───────────────────────── Hand-picked link check ─────────────────────────
# Funder pages move. Each week, open every hand-picked grant's link and record what
# happened, so a dead or redirected link shows up under "Needs checking".
LINK_RECHECK_DAYS = 7


def check_link(url):
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0 (grant-finder link check)"})
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            final = r.geturl()
    except urllib.error.HTTPError as e:
        if e.code in (401, 403, 405, 429, 503):
            return f"unverified:{e.code}"   # site blocks automated checks: open it by hand
        return f"broken:{e.code}"
    except Exception as e:
        return f"unverified:{type(e).__name__}"
    norm = lambda u: u.lower().split("#")[0].split("?")[0].rstrip("/").replace("://www.", "://")
    return "ok" if norm(final) == norm(url) else f"redirected:{final}"


def check_links():
    cutoff = (datetime.now(timezone.utc) - timedelta(days=LINK_RECHECK_DAYS)).isoformat()
    rows = sb("GET", "grants", {"select": "id,link,link_checked_at", "source": "not.in.(Grants.gov,SAM.gov)", "status": "neq.Closed"})
    flagged = 0
    for g in rows:
        if not g.get("link") or not str(g["link"]).startswith(("http://", "https://")):
            continue
        if g.get("link_checked_at") and g["link_checked_at"] > cutoff:
            continue
        status = check_link(g["link"])
        flagged += status != "ok"
        sb("PATCH", "grants", {"id": f"eq.{g['id']}"},
           {"link_status": status, "link_checked_at": datetime.now(timezone.utc).isoformat()}, prefer="return=minimal")
        time.sleep(0.3)
    return flagged

# ───────────────────────── SAM.gov (optional) ─────────────────────────
# Many Defense and Homeland Security research announcements (BAAs) are posted on
# SAM.gov, not Grants.gov. Its public API needs a free key from SAM.gov → Account
# Details → Public API Key. A personal key without a SAM.gov role allows only about
# 10 requests a day, so each run makes a few broad requests and filters them here.
SAM_API = "https://api.sam.gov/opportunities/v2/search"
SAM_MAX_CALLS = 6
SAM_SKIP_TYPES = ("award", "justification", "surplus", "intent to bundle")
SAM_RESEARCH = re.compile(r"broad agency announcement|\bbaa\b|research announcement|\bresearch\b", re.I)


def sam_queries(settings):
    """The broad requests made each week; change them in the sam_queries setting."""
    return settings.get("sam_queries") or [
        {"title": "Broad Agency Announcement"},
        {"title": "Research Announcement"},
        {"ncode": "541715"},   # R&D in physical, engineering and life sciences (includes computer science)
        {"ncode": "541720"},   # R&D in social sciences and humanities
    ]


def sam_get(params, key):
    q = dict(params, api_key=key)
    req = urllib.request.Request(SAM_API + "?" + urllib.parse.urlencode(q), headers={"Accept": "application/json"})
    with urllib.request.urlopen(req, timeout=90) as r:
        return json.load(r)


def sam_record(n, kw_areas, words, today):
    """Turn a SAM.gov notice into a grant row, or None if it isn't a fit."""
    title = (n.get("title") or "").strip()
    ntype = (n.get("type") or n.get("baseType") or "").lower()
    if not title or any(t in ntype for t in SAM_SKIP_TYPES):
        return None
    low = f" {title.lower()} "
    match = next(((kw, area) for kw, area in kw_areas if kw.lower() in low), None)
    if not match and not (SAM_RESEARCH.search(title) and relevant(title, words)) \
            and not re.search(r"broad agency announcement|\bbaa\b", title, re.I):
        return None
    rdl = (n.get("responseDeadLine") or "").strip()
    deadline = rdl[:10] if re.match(r"\d{4}-\d{2}-\d{2}", rdl) else None
    if deadline and deadline < today:
        return None
    path = [p.strip() for p in (n.get("fullParentPathName") or "").split(".") if p.strip()]
    nice = lambda t: re.sub(r"\(([A-Za-z]+)\)", lambda m: f"({m.group(1).upper()})", t.title())
    funder = (nice(path[0]) + (f" / {nice(path[-1])}" if len(path) > 1 else "")) if path else "Federal agency"
    nid = n.get("noticeId")
    num = n.get("solicitationNumber")
    return {
        "id": f"sam-{nid}", "source": "SAM.gov", "external_id": nid, "number": num,
        "name": title + (f" ({num})" if num else ""),
        "funder": funder, "funder_type": "Federal", "area": match[1] if match else "Any ML",
        "status": "Open" if deadline else "Rolling", "deadline": deadline,
        "deadline_time": (f"{rdl[11:16]} (UTC offset {rdl[19:]})" if len(rdl) > 16 else None),
        "award": None,
        "eligibility": (f'Found on SAM.gov by the keyword "{match[0]}".' if match else
                        "Research announcement found on SAM.gov. Read its topics to see whether your work fits.")
                       + " SAM.gov notices can be contracts rather than grants: check the instrument type and who may respond.",
        "link": n.get("uiLink") if str(n.get("uiLink") or "").startswith("https://") else f"https://sam.gov/opp/{nid}/view",
        "fit": "Auto", "matched_keyword": match[0] if match else None,
        "date_status": "confirmed", "first_seen": today, "last_seen": today,
    }


def search_sam(settings, kw_areas, words, today, errors):
    key = os.environ.get("SAM_API_KEY")
    if not key:
        return {}, None
    start = date.fromisoformat(settings.get("sam_checked_through") or (date.today() - timedelta(days=8)).isoformat())
    start = max(start - timedelta(days=1), date.today() - timedelta(days=60))
    window = {"postedFrom": start.strftime("%m/%d/%Y"), "postedTo": date.today().strftime("%m/%d/%Y"), "limit": 1000}
    found, calls, complete = {}, 0, True
    for q in sam_queries(settings):
        offset = 0
        while calls < SAM_MAX_CALLS:
            calls += 1
            try:
                data = sam_get(dict(window, offset=offset, **q), key)
            except urllib.error.HTTPError as e:
                errors.append(f"SAM.gov {e.code}" + (" (daily request limit reached)" if e.code == 429 else ""))
                return found, None
            except Exception as e:
                errors.append(f"SAM.gov: {type(e).__name__}")
                return found, None
            rows = data.get("opportunitiesData") or []
            for n in rows:
                g = sam_record(n, kw_areas, words, today)
                if g:
                    found.setdefault(g["id"], g)
            offset += 1
            if len(rows) < 1000 or offset * 1000 >= int(data.get("totalRecords") or 0):
                break
        else:
            complete = False
        time.sleep(1)
    print(f"SAM.gov: {calls} requests, {len(found)} matching notices since {window['postedFrom']}")
    return found, (today if complete else None)


# ───────────────────────── Watched pages ─────────────────────────
# Pages without an API (university internal funding, state RFP portals, company award
# pages). Each week the job reads the page's text; if new lines appeared since last
# week, the page is flagged under Needs checking with the new lines. With AI set up,
# it also reads the new lines and adds any funding calls it finds as grants to confirm.
WATCH_MAX_CHARS = 60000


def page_text(raw, ctype):
    if "html" not in ctype and not raw.lstrip()[:200].lower().startswith((b"<!doctype", b"<html")):
        return None
    t = raw.decode("utf-8", "replace")
    t = re.sub(r"(?is)<(script|style|noscript|svg|head)\b.*?</\1>", " ", t)
    t = re.sub(r"(?is)<!--.*?-->", " ", t)
    t = re.sub(r"(?i)<(br|/p|/div|/li|/tr|/h[1-6]|/td|/th|/a|/section|/article)\b[^>]*>", "\n", t)
    t = html.unescape(re.sub(r"(?s)<[^>]+>", " ", t))
    lines = []
    for line in t.split("\n"):
        line = re.sub(r"\s+", " ", line).strip()
        if len(line) >= 4 and line not in lines[-3:]:
            lines.append(line[:300])
    return "\n".join(lines)[:WATCH_MAX_CHARS]


def fetch_page(url):
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0 (grant-finder page watch)",
                                               "Accept": "text/html,application/xhtml+xml,*/*"})
    with urllib.request.urlopen(req, timeout=45) as r:
        return r.read(3_000_000), r.headers.get("content-type", "").lower()


def new_lines(old_text, new_text):
    old = set((old_text or "").split("\n"))
    out = [l for l in new_text.split("\n") if l not in old]
    return out


def ai_calls_from_page(label, url, added, areas):
    if not ai_configured() or not added:
        return []
    prompt = (
        f"These lines are new this week on the funding page \"{label}\" ({url}).\n"
        "List each distinct funding opportunity (grant, award, fellowship, RFP, seed fund) they announce for "
        "university faculty. Ignore news, events, past winners and menus. For each give: name, deadline "
        "(YYYY-MM-DD or null), award (short text or null), eligibility (one sentence or null), link (full URL "
        f"if one appears, else null), area (one of: {', '.join(areas)}). "
        'Reply with JSON only: {"calls": [ ... ]}. If none, reply {"calls": []}.\n\nNEW LINES:\n'
        + "\n".join(added[:120])[:12000])
    try:
        out = _ask_ai(prompt)
        m = re.search(r"\{.*\}", out, re.S)
        calls = json.loads(m.group(0)).get("calls", []) if m else []
    except Exception as e:
        print(f"  ! AI read of {label} failed: {e}", file=sys.stderr)
        return []
    return [c for c in calls if isinstance(c, dict) and (c.get("name") or "").strip()][:10]


def is_sam_site(url):
    host = urllib.parse.urlparse(url).hostname or ""
    return host == "sam.gov" or host.endswith(".sam.gov")


def check_watch_pages(today, areas, existing_names, errors):
    try:
        pages = sb("GET", "watch_pages", {"select": "*", "enabled": "eq.true", "order": "id"})
    except RuntimeError as e:
        if "watch_pages" in str(e) or "42P01" in str(e) or "404" in str(e):
            print("No watch_pages table yet (run migration 006); skipping watched pages.")
            return 0, 0
        raise
    changed = added_grants = 0
    now = datetime.now(timezone.utc).isoformat()
    for p in pages:
        patch = {"checked_at": now}
        if is_sam_site(p["url"]):   # SAM.gov's terms forbid automated reading of its website
            sb("PATCH", "watch_pages", {"id": f"eq.{p['id']}"},
               {"checked_at": now, "check_status": "error:SAM.gov pages can't be watched; the SAM.gov search covers it"}, prefer="return=minimal")
            continue
        try:
            raw, ctype = fetch_page(p["url"])
            text = page_text(raw, ctype)
            digest = hashlib.sha256((text if text is not None else raw.decode("latin-1")).encode()).hexdigest()
            patch["check_status"] = "ok"
            if digest != p.get("content_hash"):
                patch["content_hash"] = digest
                patch["last_text"] = text
                added = new_lines(p.get("last_text"), text) if text is not None else ["(The file changed; open it to see what is new.)"]
                if p.get("content_hash") and added:   # skip the first visit, which only records the page
                    changed += 1
                    patch.update({"changed_at": now, "reviewed": False, "new_lines": added[:15]})
                    for c in ai_calls_from_page(p["label"], p["url"], added, areas):
                        name = c["name"].strip()[:250]
                        if name.lower() in existing_names:
                            continue
                        dl = c.get("deadline") if re.match(r"^\d{4}-\d{2}-\d{2}$", str(c.get("deadline") or "")) else None
                        if dl and dl < today:
                            continue
                        link = c.get("link") if str(c.get("link") or "").startswith(("http://", "https://")) else p["url"]
                        slug = re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-")[:40]
                        row = {"id": f"wp-{p['id']}-{slug}-{hashlib.sha1(name.encode()).hexdigest()[:6]}",
                               "source": "Watched page", "name": name, "funder": p["label"], "funder_type": p.get("funder_type") or "Other",
                               "area": c.get("area") if c.get("area") in areas else (areas[-1] if areas else None),
                               "status": "Open" if dl else "Expected", "deadline": dl,
                               "award": (c.get("award") or None), "link": link, "fit": "Auto", "date_status": "estimated",
                               "eligibility": f"Found automatically on {p['label']}: confirm the details on the page, then mark it verified. "
                                              + (c.get("eligibility") or ""),
                               "first_seen": today, "last_seen": today}
                        sb("POST", "grants", body=row, prefer="return=minimal,resolution=ignore-duplicates")
                        existing_names.add(name.lower())
                        added_grants += 1
        except urllib.error.HTTPError as e:
            patch["check_status"] = f"error:{e.code}"
        except Exception as e:
            patch["check_status"] = f"error:{type(e).__name__}"
        if patch.get("check_status", "ok") != "ok":
            errors.append(f"watched page {p['label']}: {patch['check_status']}")
        sb("PATCH", "watch_pages", {"id": f"eq.{p['id']}"}, patch, prefer="return=minimal")
        time.sleep(0.5)
    return changed, added_grants


# ───────────────────────── Main ─────────────────────────
def main():
    today = date.today().isoformat()
    run = sb("POST", "runs", body={"started_at": datetime.now(timezone.utc).isoformat()}, prefer="return=representation")[0]
    errors = []

    settings = {r["key"]: r["value"] for r in sb("GET", "settings", {"select": "key,value"})}
    areas = sb("GET", "areas", {"select": "name,sort_order,keywords(phrase,enabled)", "enabled": "eq.true", "order": "sort_order"})
    plan = [(a["name"], k["phrase"]) for a in areas for k in (a.get("keywords") or []) if k.get("enabled")]
    words = [w.lower() for w in settings.get("title_must_match_any", [])]
    print(f"{len(plan)} keywords across {len(areas)} areas")

    existing = {g["id"]: g for g in sb_all("grants", {"select": "id,source,deadline,status,name,funder,link,date_status"})}

    found, hits_total, failed = {}, 0, 0
    for area, kw in plan:
        hits = search_grants_gov(kw, settings)
        if hits is None:
            failed += 1
            errors.append(f"search failed: {kw}")
            continue
        hits_total += len(hits)
        print(f"  {area:14} {kw!r}: {len(hits)} hits")
        for h in hits:
            title = (h.get("title") or "").strip()
            gid = f"gg-{h.get('id')}"
            if not title or gid in found or not relevant(title, words):
                continue
            deadline = to_iso(h.get("closeDate"))
            if deadline and deadline < today:
                continue
            forecast = (h.get("oppStatus") or "").lower() == "forecasted"
            found[gid] = {
                "id": gid, "source": "Grants.gov", "external_id": str(h.get("id")),
                "number": h.get("number"),
                "name": title + (f" ({h['number']})" if h.get("number") else ""),
                "funder": h.get("agency") or h.get("agencyCode") or "Federal agency",
                "funder_type": "Federal", "area": area,
                "status": "Expected" if forecast else ("Open" if deadline else "Rolling"),
                "deadline": deadline, "award": None,
                "eligibility": f'Found on Grants.gov by the keyword "{kw}". Check eligibility and scope before applying.',
                "link": f"https://www.grants.gov/search-results-detail/{h.get('id')}",
                "fit": "Auto", "matched_keyword": kw, "deadline_time": None,
                "date_status": "estimated" if forecast else "confirmed",
                "first_seen": today, "last_seen": today,
            }
        time.sleep(0.4)

    kw_areas = [(kw, area) for area, kw in plan]
    sam_found, sam_through = search_sam(settings, kw_areas, words, today, errors)
    for gid, g in sam_found.items():
        found.setdefault(gid, g)
    if sam_through:
        sb("POST", "settings", body={"key": "sam_checked_through", "value": sam_through},
           prefer="resolution=merge-duplicates,return=minimal")

    if plan and failed == len(plan):
        sb("PATCH", "runs", {"id": f"eq.{run['id']}"}, {"finished_at": datetime.now(timezone.utc).isoformat(),
                                                        "ok": False, "errors": "Every Grants.gov search failed"})
        print("Every Grants.gov search failed; nothing changed.", file=sys.stderr)
        sys.exit(1)

    new = [g for gid, g in found.items() if gid not in existing]
    for i in range(0, len(new), 200):
        sb("POST", "grants", body=new[i:i + 200], prefer="return=minimal")

    updated = 0
    for gid, g in found.items():
        old = existing.get(gid)
        if not old:
            continue
        if old.get("source") not in (None,) + AUTO_SOURCES:
            continue  # never overwrite a hand-picked grant
        keys = ("deadline", "status", "name", "funder", "link", "date_status")
        if old.get("date_status") == "pending" and g["deadline"] == old.get("deadline"):
            keys = keys[:-1]  # you marked the date pending and Grants.gov hasn't changed it: keep your flag
        changes = {k: g[k] for k in keys if (old.get(k) or None) != (g[k] or None)}
        if changes:
            sb("PATCH", "grants", {"id": f"eq.{gid}"}, changes, prefer="return=minimal")
            updated += 1
    seen = [gid for gid in found if gid in existing]
    for i in range(0, len(seen), 100):
        sb("PATCH", "grants", {"id": "in.(" + ",".join(seen[i:i + 100]) + ")"}, {"last_seen": today}, prefer="return=minimal")

    cutoff = (date.today() - timedelta(days=CLOSE_AFTER_DAYS)).isoformat()
    sb("PATCH", "grants", {"source": "eq.Grants.gov", "last_seen": f"lt.{cutoff}", "status": "neq.Closed"},
       {"status": "Closed"}, prefer="return=minimal")
    # SAM.gov is searched by posting date, so a notice isn't "unseen" when it drops out:
    # close it when its response date passes, or after 180 days if it has none.
    sb("PATCH", "grants", {"source": "eq.SAM.gov", "deadline": f"lt.{today}", "status": "neq.Closed"},
       {"status": "Closed"}, prefer="return=minimal")
    sb("PATCH", "grants", {"source": "eq.SAM.gov", "deadline": "is.null", "status": "neq.Closed",
                           "first_seen": f"lt.{(date.today() - timedelta(days=180)).isoformat()}"},
       {"status": "Closed"}, prefer="return=minimal")

    try:
        names = {(g.get("name") or "").lower() for g in existing.values()} | {g["name"].lower() for g in new}
        pages_changed, page_grants = check_watch_pages(today, [a["name"] for a in areas], names, errors)
        print(f"Watched pages: {pages_changed} changed, {page_grants} calls added for you to confirm.")
    except Exception as e:  # never let page checks stop the weekly search
        errors.append(f"watched pages: {e}")

    try:
        bad_links = check_links()
        print(f"Hand-picked links needing a look: {bad_links}")
    except Exception as e:  # never let the link check stop the weekly search
        errors.append(f"link check: {e}")
    checked, flagged = check_steps(date.today())
    print(f"Read {checked} call texts; {flagged} mention an earlier step.")

    scored = 0
    if ai_configured():
        todo = sb("GET", "grants", {"select": "id,name,funder,area,eligibility", "ai_score": "is.null",
                                    "status": "neq.Closed", "order": "first_seen.desc", "limit": AI_MAX_PER_RUN})
        for gid, (score, reason) in ai_score(todo, settings.get("research_profile", "")).items():
            sb("PATCH", "grants", {"id": f"eq.{gid}"}, {"ai_score": score, "ai_reason": reason}, prefer="return=minimal")
            scored += 1

    sb("PATCH", "runs", {"id": f"eq.{run['id']}"}, {
        "finished_at": datetime.now(timezone.utc).isoformat(), "keywords": len(plan), "hits": hits_total,
        "new_grants": len(new), "updated": updated, "scored": scored, "ok": True,
        "errors": "; ".join(errors) or None})

    # GitHub-issue notice, used only when the digest email is not set up (DIGEST_TO).
    if new and existing and not os.environ.get("DIGEST_TO"):  # skip the very first run, when everything is new
        lines = [f"{len(new)} new grant(s) found this week:\n"]
        for g in sorted(new, key=lambda g: g["deadline"] or "9999"):
            lines.append(f"- **{g['name']}** — {g['funder']} · {g['area']} · due {g['deadline'] or 'TBA'} · {g['source']}\n  {g['link']}")
        with open(NEW_MD, "w") as f:
            f.write("\n".join(lines) + "\n")
    elif os.path.exists(NEW_MD):
        os.remove(NEW_MD)
    print(f"Done: {len(new)} new, {updated} updated, {scored} scored, {hits_total} hits.")


if __name__ == "__main__":
    main()
