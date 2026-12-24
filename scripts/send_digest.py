#!/usr/bin/env python3
"""Monday decision email for Grant Finder.

Order: 1) Act on these: calls you can still apply to, next required step first.
       2) What changed: deadlines that moved, calls that opened or closed, new finds.
       3) Needs checking: dates being revised, steps or eligibility to confirm, stale records.
       4) Your pipeline: stage and next date only. Your private notes stay out of
          email unless DIGEST_INCLUDE_NOTES=true.

Required:  SUPABASE_URL, SUPABASE_SERVICE_KEY, DIGEST_TO (comma-separated)
Send with: RESEND_API_KEY, or SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASSWORD
Optional:  DIGEST_FROM, SITE_URL, DIGEST_INCLUDE_NOTES=true

Preview without sending (uses the sample data in demo/, never your database):
    python scripts/send_digest.py --preview digest.html
Preview with your live data (needs the Supabase variables; still sends nothing):
    python scripts/send_digest.py --preview digest.html --live
Standard library only.
"""
import html
import json
import os
import smtplib
import ssl
import sys
import urllib.error
import urllib.request
from datetime import date, datetime, timedelta
from email.message import EmailMessage

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

DOING = ("Preparing", "Submitted", "Awarded")
PIPE = ("Interested", "Preparing", "Submitted")
RULED_OUT = ("Not for me", "Declined")
STALE_DAYS = 30
AUTO_SOURCES = ("Grants.gov", "SAM.gov")   # same as weekly_search.py


# ───────────────────────── Data ─────────────────────────
def load_live():
    from weekly_search import sb, sb_all
    grants = sb_all("grants", {"select": "*"})
    tracking = sb("GET", "tracking", {"select": "*"})
    runs = sb("GET", "runs", {"select": "started_at,finished_at,new_grants,updated", "order": "started_at.asc", "limit": 60})
    history = sb("GET", "grant_history", {"select": "grant_id,field,old_value,new_value,changed_at", "order": "changed_at.desc", "limit": 200})
    settings = {r["key"]: r["value"] for r in sb("GET", "settings", {"select": "key,value"})}
    try:
        pages = sb("GET", "watch_pages", {"select": "label,url,new_lines,changed_at", "enabled": "eq.true", "reviewed": "eq.false"})
    except RuntimeError:  # before migration 006
        pages = []
    return grants, tracking, runs, history, settings, pages


def load_sample():
    with open(os.path.join(HERE, "..", "demo", "demo-data.json"), encoding="utf-8") as f:
        d = json.load(f)
    pages = [w for w in d.get("watch_pages", []) if w.get("enabled") and w.get("reviewed") is False]
    return d["grants"], d["tracking"], d["runs"], d["history"], d["settings"], pages


# ───────────────────────── Same readiness rules as the website ─────────────────────────
def fmt_date(d):
    d = date.fromisoformat(str(d)[:10])
    return f"{d:%b} {d.day}, {d.year}"  # no %-d: it fails on Windows


def days_until(d, today):
    return (date.fromisoformat(str(d)[:10]) - today).days if d else None


def score_of(g):
    if g.get("ai_score") is not None:
        return int(g["ai_score"])
    return {"High": 8, "Medium": 6, "Low": 3}.get(g.get("fit"))


def eligibility_of(g, profile, today):
    r, ten = g.get("eligibility_rules") or {}, (profile or {}).get("tenure")
    if r.get("tenure_track_only"):
        if not ten:
            return "check", "only for untenured tenure-track faculty"
        return ("yes", "") if ten == "tenure_track" else ("no", "only for untenured tenure-track faculty")
    if r.get("max_years_since_tenure") is not None:
        n = r["max_years_since_tenure"]
        if not ten:
            return "check", f"tenure-track, or tenured within {n} years"
        if ten == "tenure_track":
            return "yes", ""
        if ten == "non_tenure":
            return "no", "requires a tenure-track or tenured position"
        yr = (profile or {}).get("tenure_year")
        if not yr:
            return "check", f"only if tenured within {n} years"
        return ("yes", "") if today.year - int(yr) <= n else ("no", f"only for faculty tenured within {n} years")
    if r.get("team_not_individual"):
        return "check", "usually a state or institutional team, not a single PI"
    return "none", ""


def prepare(grants, tracking, settings, today):
    track = {t["grant_id"]: t for t in tracking}
    profile = settings.get("eligibility_profile") or {}
    for g in grants:
        g["days"] = days_until(g.get("deadline"), today)
        g["score"] = score_of(g)
        g["track"] = track.get(g["id"])
        g["ruled_out"] = bool(g["track"] and g["track"]["status"] in RULED_OUT)
        steps = [dict(m) for m in (g.get("milestones") or []) if isinstance(m, dict) and m.get("date")]
        if g.get("deadline") and not any(m.get("final") for m in steps):
            steps.append({"label": "Final deadline", "date": g["deadline"], "required": True, "final": True})
        done = set((g["track"] or {}).get("steps_done") or [])
        for m in steps:
            m["days"] = days_until(m["date"], today)
            m["done"] = f"{m['label']}|{m['date']}" in done
        steps.sort(key=lambda m: m["date"])
        g["missed"] = [m for m in steps if m.get("required") is True and not m.get("final") and m["days"] < 0 and not m["done"]]
        g["unsure"] = [m for m in steps if m.get("required") is None and not m.get("final") and m["days"] < 0 and not m["done"]]
        g["next"] = (next((m for m in steps if m["days"] >= 0 and m.get("required") is not False and not m["done"]), None)
                     or next((m for m in steps if m["days"] >= 0 and not m["done"]), None))
        g["action_days"] = g["next"]["days"] if g["next"] else g["days"]
        st = g.get("status")
        if st == "Closed":
            grp = "closed"
        elif g["missed"] and st not in ("Expected", "Next cycle"):  # only marking the step done clears this
            grp = "missed"
        elif st in ("Expected", "Next cycle"):
            grp = "watch"
        elif g["days"] is not None and g["days"] < 0:
            grp = "passed"
        elif st == "Rolling" or g["days"] is None:
            grp = "rolling"
        else:
            grp = "open"
        g["group"] = grp
        g["elig"], g["elig_reason"] = eligibility_of(g, profile, today)
        g["verified"] = g.get("last_seen") if g.get("source") in AUTO_SOURCES else (g.get("verified_at") or g.get("first_seen"))
        g["actionable"] = (grp in ("open", "rolling") and not g["ruled_out"] and g["elig"] in ("yes", "none")
                           and g.get("date_status") not in ("pending", "estimated") and bool(g["next"])
                           and g["next"].get("required") is not False)
        checks = []
        active = grp in ("open", "rolling", "watch")
        if g.get("date_status") == "pending":
            checks.append("Date pending: the deadline is being revised.")
        if g["unsure"]:
            m = g["unsure"][-1]
            checks.append(f"{m['label']} was due {fmt_date(m['date'])}: confirm whether it was required.")
        if "mentions" in (g.get("steps_note") or "") and not g.get("milestones"):
            checks.append(g["steps_note"])
        if g["elig"] == "check" and grp != "missed":
            checks.append("Eligibility: " + g["elig_reason"] + ".")
        ls = g.get("link_status") or ""
        if ls.startswith("redirected:"):
            checks.append(f"Funder link now redirects to {ls[11:]}. Check that page still describes this call.")
        elif ls.startswith("broken:"):
            checks.append(f"Funder link is broken (HTTP {ls[7:]}). Find the call's new page.")
        if g.get("source") == "Watched page" and not g.get("verified_at"):
            checks.append("Found automatically on a watched page: confirm the details.")
        if active and g.get("source") not in AUTO_SOURCES and g["verified"] and (today - date.fromisoformat(str(g["verified"])[:10])).days > STALE_DAYS:
            checks.append(f"Not verified since {fmt_date(g['verified'])}.")
        g["checks"] = checks if (active or grp == "missed") and not g["ruled_out"] else []
    return grants


def build(grants, tracking, runs, history, settings, pages, today):
    prepare(grants, tracking, settings, today)
    by_id = {g["id"]: g for g in grants}
    act = sorted([g for g in grants if g["actionable"] and g["action_days"] is not None and g["action_days"] <= 60],
                 key=lambda g: (g["action_days"], -(g["score"] or 0)))[:5]
    week_ago = today - timedelta(days=7)
    changed = []
    for h in history:
        try:
            when = datetime.fromisoformat(str(h["changed_at"]).replace("Z", "+00:00")).date()
        except ValueError:
            continue
        if when >= week_ago and h["grant_id"] in by_id:
            changed.append((when, h, by_id[h["grant_id"]]))
    new = sorted([g for g in grants if str(g.get("first_seen") or "") >= week_ago.isoformat()
                  and g["group"] in ("open", "rolling", "watch") and g["elig"] != "no" and not g["ruled_out"]],
                 key=lambda g: -(g["score"] or 0))
    check = sorted([g for g in grants if g["checks"]], key=lambda g: g["action_days"] if g["action_days"] is not None else 9999)[:6]
    pipe = []
    for g in grants:
        t = g["track"]
        if t and t["status"] in PIPE:
            when = t.get("internal_deadline") or (g["next"] or {}).get("date")
            pipe.append((days_until(when, today), when, g))
    pipe.sort(key=lambda x: x[0] if x[0] is not None else 9999)
    last = next((r for r in reversed(runs) if r.get("finished_at")), None)
    return {"act": act, "changed": changed, "new": new, "check": check, "pipe": pipe, "last": last, "pages": pages or [],
            "actionable_total": sum(1 for g in grants if g["actionable"])}


# ───────────────────────── Rendering ─────────────────────────
def subject_for(c, today):
    parts = [f"{len(c['act'])} to act on"]
    if c["changed"] or c["new"]:
        parts.append(f"{len(c['changed']) + len(c['new'])} changed or new")
    if c["check"] or c["pages"]:
        parts.append(f"{len(c['check']) + len(c['pages'])} to check")
    return "Grant Finder, %s %d: " % (f"{today:%b}", today.day) + ", ".join(parts)


def render(c, today, url, include_notes):
    e = html.escape
    G, MUTED, WARN, BAD, OK = "#1f4f45", "#666", "#9a5b00", "#b42318", "#1f7a4d"

    def link(g):
        u = g.get("link") or ""
        n = e(g["name"])
        return f'<a href="{e(u)}" style="color:{G};font-weight:600;text-decoration:none">{n}</a>' if u.startswith(("http://", "https://")) else f"<b>{n}</b>"

    def pill(text, color):
        return f'<span style="display:inline-block;border:1px solid {color};color:{color};border-radius:10px;padding:0 7px;font-size:12px;margin:3px 4px 0 0">{e(text)}</span>'

    def section(title, sub, body):
        return (f'<h2 style="font-size:17px;margin:26px 0 2px">{title}</h2>'
                f'<div style="color:{MUTED};font-size:13px;margin-bottom:8px">{sub}</div>{body}')

    def empty(t):
        return f'<p style="color:#888;font-size:14px;margin:6px 0">{t}</p>'

    rows = []
    for g in c["act"]:
        n = g["next"]
        color = BAD if g["action_days"] < 30 else WARN if g["action_days"] < 60 else "#333"
        step = "" if n.get("final") else f"{e(n['label'])}: "
        when = f'{step}{fmt_date(n["date"])}' + (f' · {e(g["deadline_time"])}' if g.get("deadline_time") else " · time: check the call")
        tags = ""
        if g["elig"] == "yes":
            tags += pill("Eligible", OK)
        elif g["elig"] == "check":
            tags += pill("Check eligibility", WARN)
        if g["score"] is not None:
            tags += pill(f"Fit {g['score']}/10", MUTED)
        if g["verified"]:
            tags += pill(("Seen on Grants.gov " if g.get("source") == "Grants.gov" else "Verified ") + fmt_date(g["verified"]), MUTED)
        rows.append(
            f'<tr><td style="padding:10px 0;border-bottom:1px solid #eee;vertical-align:top;width:64px">'
            f'<div style="font-size:22px;font-weight:700;color:{color};line-height:1">{g["action_days"]}</div><div style="font-size:11px;color:{MUTED}">days</div></td>'
            f'<td style="padding:10px 0;border-bottom:1px solid #eee;vertical-align:top">{link(g)}'
            f'<div style="font-size:13px;color:#333;margin-top:2px">{when}</div>'
            f'<div style="font-size:12px;color:{MUTED}">{e(g.get("funder") or "")}</div><div>{tags}</div></td></tr>')
    more = c["actionable_total"] - len(c["act"])
    act_html = (f'<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border-collapse:collapse">{"".join(rows)}</table>'
                if rows else empty("Nothing to act on in the next 60 days."))
    if more > 0:
        act_html += f'<div style="font-size:13px;color:{MUTED};margin-top:6px">{more} more actionable call{"s" if more != 1 else ""} on your dashboard.</div>'

    items = []
    for when, h, g in c["changed"][:8]:
        if h["field"] == "deadline":
            what = f'deadline moved {fmt_date(h["old_value"]) if h.get("old_value") else "TBA"} → {fmt_date(h["new_value"]) if h.get("new_value") else "TBA"}'
        else:
            what = f'{e(h["field"])}: {e(h.get("old_value") or "—")} → {e(h.get("new_value") or "—")}'
        items.append(f'<li style="margin:6px 0">{link(g)}: {what}</li>')
    for g in c["new"][:5]:
        sc = f" · fit {g['score']}/10" if g["score"] is not None else ""
        items.append(f'<li style="margin:6px 0">New: {link(g)} <span style="color:{MUTED}">({e(g.get("funder") or "")}{sc})</span></li>')
    if len(c["new"]) > 5:
        items.append(f'<li style="margin:6px 0;color:{MUTED}">and {len(c["new"]) - 5} more new on your dashboard</li>')
    changed_html = f'<ul style="padding-left:18px;margin:0;font-size:14px">{"".join(items)}</ul>' if items else empty("No changes this week.")

    chk = []
    for w in c["pages"]:
        lines = "".join(f'<div style="color:{MUTED};font-size:12px">{e(str(l)[:160])}</div>' for l in (w.get("new_lines") or [])[:3])
        chk.append(f'<li style="margin:8px 0"><a href="{e(w["url"])}" style="color:{G};font-weight:600">Page changed: {e(w["label"])}</a>'
                   f'<div style="color:{WARN};font-size:13px">New text this week. Is there a new call?</div>{lines}</li>')
    for g in c["check"]:
        reasons = "".join(f'<div style="color:{WARN};font-size:13px">{e(r)}</div>' for r in g["checks"])
        chk.append(f'<li style="margin:8px 0">{link(g)}{reasons}</li>')
    check_html = f'<ul style="padding-left:18px;margin:0;font-size:14px">{"".join(chk)}</ul>' if chk else empty("Nothing to check.")

    prow = []
    for dd, when, g in c["pipe"][:8]:
        due = f"{dd} days · {fmt_date(when)}" if dd is not None and dd >= 0 else (fmt_date(when) if when else "no date")
        note = ""
        if include_notes and g["track"].get("notes"):
            note = f'<div style="color:#555;font-size:13px">{e(g["track"]["notes"][:160])}</div>'
        prow.append(f'<li style="margin:6px 0">{link(g)} <span style="color:{G};font-size:13px">[{e(g["track"]["status"])}]</span> '
                    f'<span style="color:{MUTED};font-size:13px">{due}</span>{note}</li>')
    pipe_html = f'<ul style="padding-left:18px;margin:0;font-size:14px">{"".join(prow)}</ul>' if prow else empty("Nothing in your pipeline yet.")

    last = c["last"]
    run_line = (f'Weekly search: {fmt_date(last["started_at"])}, {last.get("new_grants") or 0} new, {last.get("updated") or 0} updated.'
                if last else "The weekly search hasn't run yet.")
    button = (f'<p style="margin:26px 0 6px"><a href="{e(url)}" style="background:{G};color:#fff;padding:10px 18px;border-radius:8px;text-decoration:none;font-weight:600">Open your dashboard</a></p>'
              if url else "")
    return f"""<!DOCTYPE html><html><body style="margin:0;background:#f6f5f1;font-family:-apple-system,Segoe UI,Roboto,Arial,sans-serif;color:#1c1f1e">
<div style="max-width:640px;margin:0 auto;padding:20px">
<div style="background:{G};color:#fff;border-radius:12px 12px 0 0;padding:18px 22px">
<div style="font-size:20px;font-weight:700">Grant Finder</div>
<div style="opacity:.85;font-size:14px">Week of {today:%B} {today.day}, {today.year}</div></div>
<div style="background:#fff;border-radius:0 0 12px 12px;padding:4px 22px 22px">
{section("1. Act on these", "You can still apply: no required step missed, eligibility confirmed or not restricted, date confirmed. Soonest required step first.", act_html)}
{section("2. What changed", "Last 7 days.", changed_html)}
{section("3. Needs checking", "Confirm these on the funder's page.", check_html)}
{section("4. Your pipeline", "Stage and next date." + ("" if include_notes else " Your notes stay on the dashboard."), pipe_html)}
{button}
<p style="color:#888;font-size:12px;margin-top:18px">{run_line} Deadlines can change: always confirm with the funder and your sponsored programs office.</p>
</div></div></body></html>"""


def as_text(c, today, url, include_notes):
    L = [f"Grant Finder, week of {today:%B} {today.day}, {today.year}", "", "1. ACT ON THESE"]
    for g in c["act"]:
        n = g["next"]
        step = "" if n.get("final") else n["label"] + " "
        L.append(f"- {g['action_days']} days: {g['name']} | {step}{fmt_date(n['date'])} {g.get('deadline_time') or '(time: check the call)'}\n  {g.get('link') or ''}")
    if not c["act"]:
        L.append("- nothing in the next 60 days")
    L += ["", "2. WHAT CHANGED"]
    L += [f"- {g['name']}: {h['field']} {h.get('old_value') or '—'} -> {h.get('new_value') or '—'}" for _, h, g in c["changed"][:8]]
    L += [f"- New: {g['name']} ({g.get('funder') or ''})" for g in c["new"][:5]]
    if not c["changed"] and not c["new"]:
        L.append("- no changes")
    L += ["", "3. NEEDS CHECKING"] + ([f"- Page changed: {w['label']} {w['url']}" for w in c["pages"]]
                                      + [f"- {g['name']}: " + " ".join(g["checks"]) for g in c["check"]] or ["- nothing"])
    L += ["", "4. YOUR PIPELINE"]
    for dd, when, g in c["pipe"][:8]:
        L.append(f"- [{g['track']['status']}] {g['name']}" + (f" | {fmt_date(when)}" if when else "")
                 + (f" | {g['track']['notes'][:120]}" if include_notes and g["track"].get("notes") else ""))
    if not c["pipe"]:
        L.append("- empty")
    if url:
        L += ["", f"Dashboard: {url}"]
    return "\n".join(L) + "\n"


# ───────────────────────── Sending ─────────────────────────
def site_url():
    if os.environ.get("SITE_URL"):
        return os.environ["SITE_URL"]
    repo = os.environ.get("GITHUB_REPOSITORY", "")
    if "/" in repo:
        owner, name = repo.split("/", 1)
        return f"https://{owner.lower()}.github.io/{name}/"
    return ""


def send_resend(to, subject, html_body, text_body):
    req = urllib.request.Request("https://api.resend.com/emails", data=json.dumps({
        "from": os.environ.get("DIGEST_FROM") or "Grant Finder <onboarding@resend.dev>",
        "to": to, "subject": subject, "html": html_body, "text": text_body,
    }).encode(), headers={"Authorization": f"Bearer {os.environ['RESEND_API_KEY']}", "Content-Type": "application/json",
                          "User-Agent": "grant-finder/1.0"})
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            print("Sent with Resend:", json.load(r).get("id"))
    except urllib.error.HTTPError as err:
        raise RuntimeError(f"Resend refused the email: {err.code} {err.read()[:300]!r}") from None


def send_smtp(to, subject, html_body, text_body):
    msg = EmailMessage()
    msg["Subject"], msg["From"], msg["To"] = subject, os.environ.get("DIGEST_FROM") or os.environ["SMTP_USER"], ", ".join(to)
    msg.set_content(text_body)
    msg.add_alternative(html_body, subtype="html")
    host, port = os.environ["SMTP_HOST"], int(os.environ.get("SMTP_PORT") or 587)
    ctx = ssl.create_default_context()
    if port == 465:
        with smtplib.SMTP_SSL(host, port, context=ctx, timeout=60) as s:
            s.login(os.environ["SMTP_USER"], os.environ["SMTP_PASSWORD"]); s.send_message(msg)
    else:
        with smtplib.SMTP(host, port, timeout=60) as s:
            s.starttls(context=ctx); s.login(os.environ["SMTP_USER"], os.environ["SMTP_PASSWORD"]); s.send_message(msg)
    print("Sent with SMTP via", host)


def main(argv):
    preview = argv[argv.index("--preview") + 1] if "--preview" in argv else None
    live = "--live" in argv or not preview
    include_notes = (os.environ.get("DIGEST_INCLUDE_NOTES") or "").lower() in ("1", "true", "yes")
    to = [a.strip() for a in (os.environ.get("DIGEST_TO") or "").split(",") if a.strip()]
    if not preview and not to:
        print("DIGEST_TO is not set; skipping the digest email.")
        return
    today = date.today()
    data = load_live() if live else load_sample()
    c = build(*data, today)
    url = site_url()
    subject = subject_for(c, today)
    html_body, text_body = render(c, today, url, include_notes), as_text(c, today, url, include_notes)
    if preview:
        with open(preview, "w", encoding="utf-8") as f:
            f.write(html_body)
        print(f"Preview ({'your live data' if live else 'sample data'}) written to {preview}. Subject: {subject}. Nothing was sent.")
        return
    if os.environ.get("RESEND_API_KEY"):
        send_resend(to, subject, html_body, text_body)
    elif os.environ.get("SMTP_HOST"):
        send_smtp(to, subject, html_body, text_body)
    else:
        print("No email service set (RESEND_API_KEY or SMTP_HOST); skipping the digest email.")


if __name__ == "__main__":
    main(sys.argv[1:])
