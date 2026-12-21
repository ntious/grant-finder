#!/usr/bin/env python3
"""Weekly grant search for Grant Finder.

1. Reads your enabled research areas, keywords and search settings from Supabase.
2. Searches the public Grants.gov API (no key needed) for each keyword.
3. Adds grants it has never seen, updates ones whose deadline/status changed
   (the database keeps a history of those changes), and marks grants that
   disappeared from Grants.gov as Closed.
4. Optional: if an AI service is configured (your university's OpenAI-compatible
   API via AI_BASE_URL/AI_API_KEY/AI_MODEL, or ANTHROPIC_API_KEY), scores how well
   each unscored grant fits your research profile (0-10, with a one-line reason).
5. Records the run and writes new_this_week.md for the GitHub issue email.

Environment: SUPABASE_URL, SUPABASE_SERVICE_KEY (required);
             AI_BASE_URL, AI_API_KEY, AI_MODEL or ANTHROPIC_API_KEY, ANTHROPIC_MODEL (optional).
Standard library only.
"""
import json
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import date, datetime, timedelta, timezone

GRANTS_GOV = "https://api.grants.gov/v1/api/search2"
ANTHROPIC = "https://api.anthropic.com/v1/messages"
CLOSE_AFTER_DAYS = 21          # a Grants.gov grant unseen this long is marked Closed
AI_MAX_PER_RUN = 60            # cap on grants scored per run (keeps cost to cents)
NEW_MD = os.environ.get("NEW_MD_PATH", "new_this_week.md")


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

    existing = {g["id"]: g for g in sb_all("grants", {"select": "id,deadline,status,name,funder,link"})}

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
                "fit": "Auto", "matched_keyword": kw,
                "first_seen": today, "last_seen": today,
            }
        time.sleep(0.4)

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
        changes = {k: g[k] for k in ("deadline", "status", "name", "funder", "link") if (old.get(k) or None) != (g[k] or None)}
        if changes:
            sb("PATCH", "grants", {"id": f"eq.{gid}"}, changes, prefer="return=minimal")
            updated += 1
    seen = [gid for gid in found if gid in existing]
    for i in range(0, len(seen), 100):
        sb("PATCH", "grants", {"id": "in.(" + ",".join(seen[i:i + 100]) + ")"}, {"last_seen": today}, prefer="return=minimal")

    cutoff = (date.today() - timedelta(days=CLOSE_AFTER_DAYS)).isoformat()
    sb("PATCH", "grants", {"source": "eq.Grants.gov", "last_seen": f"lt.{cutoff}", "status": "neq.Closed"},
       {"status": "Closed"}, prefer="return=minimal")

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
            lines.append(f"- **{g['name']}** — {g['funder']} · {g['area']} · due {g['deadline'] or 'TBA'}\n  {g['link']}")
        with open(NEW_MD, "w") as f:
            f.write("\n".join(lines) + "\n")
    elif os.path.exists(NEW_MD):
        os.remove(NEW_MD)
    print(f"Done: {len(new)} new, {updated} updated, {scored} scored, {hits_total} hits.")


if __name__ == "__main__":
    main()
