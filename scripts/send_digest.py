#!/usr/bin/env python3
"""Weekly Grant Finder digest email.

Reads your grants and pipeline from Supabase and emails a summary:
due in the next 30 days, your best fits, new this week, and pipeline items
with deadlines coming up.

Required:  SUPABASE_URL, SUPABASE_SERVICE_KEY, DIGEST_TO (one or more addresses, comma-separated)
Send with: RESEND_API_KEY  (free at resend.com)
      or:  SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASSWORD  (e.g. Gmail with an app password)
Optional:  DIGEST_FROM, SITE_URL (defaults to your GitHub Pages address)

Preview without sending:  python scripts/send_digest.py --preview digest.html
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
from datetime import date, timedelta
from email.message import EmailMessage

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from weekly_search import sb, sb_all  # noqa: E402

PIPE = ("Interested", "Preparing", "Submitted")
RULED_OUT = ("Not for me", "Declined")


def site_url():
    if os.environ.get("SITE_URL"):
        return os.environ["SITE_URL"]
    repo = os.environ.get("GITHUB_REPOSITORY", "")
    if "/" in repo:
        owner, name = repo.split("/", 1)
        return f"https://{owner.lower()}.github.io/{name}/"
    return ""


def days_until(d, today):
    return (date.fromisoformat(d[:10]) - today).days if d else None


def score_of(g):
    if g.get("ai_score") is not None:
        return int(g["ai_score"])
    return {"High": 8, "Medium": 6, "Low": 3}.get(g.get("fit"))


def build(grants, tracking, runs, today):
    track = {t["grant_id"]: t for t in tracking}
    for g in grants:
        g["days"] = days_until(g.get("deadline"), today)
        g["score"] = score_of(g)
        g["track"] = track.get(g["id"])
        g["ruled_out"] = bool(g["track"] and g["track"]["status"] in RULED_OUT)
        steps = [dict(m) for m in (g.get("milestones") or []) if isinstance(m, dict) and m.get("date")]
        if g.get("deadline") and not any(m.get("final") for m in steps):
            steps.append({"label": "Final deadline", "date": g["deadline"], "required": True, "final": True})
        for m in steps:
            m["days"] = days_until(m["date"], today)
        steps.sort(key=lambda m: m["date"])
        g["missed"] = [m for m in steps if m.get("required") is True and not m.get("final") and m["days"] < 0]
        g["unsure"] = [m for m in steps if m.get("required") is None and not m.get("final") and m["days"] < 0]
        nxt = next((m for m in steps if m["days"] >= 0 and m.get("required") is not False), None) or next((m for m in steps if m["days"] >= 0), None)
        g["next"] = nxt
        g["action_days"] = nxt["days"] if nxt else g["days"]
        g["action_date"] = nxt["date"] if nxt else g.get("deadline")
        doing = g["track"] and g["track"]["status"] in ("Preparing", "Submitted", "Awarded")
        g["blocked"] = bool(g["missed"]) and not doing
        st = g.get("status")
        g["active"] = (st in ("Rolling", "Expected", "Next cycle") or (st == "Open" and (g["days"] is None or g["days"] >= 0))) and not g["blocked"]
    live = [g for g in grants if g["active"] and not g["ruled_out"]]

    due = sorted([g for g in live if g.get("status") in ("Open", "Rolling") and g["action_days"] is not None and 0 <= g["action_days"] <= 30],
                 key=lambda g: g["action_days"])
    fits = sorted([g for g in live if (g["score"] or 0) >= 7],
                  key=lambda g: (-(g["score"] or 0), g["days"] if g["days"] is not None else 9999))[:8]
    week_ago = (today - timedelta(days=7)).isoformat()
    new = sorted([g for g in live if (g.get("first_seen") or "") >= week_ago],
                 key=lambda g: (-(g["score"] or 0), g["days"] if g["days"] is not None else 9999))[:15]
    pipe = []
    for g in grants:
        t = g["track"]
        if not t or t["status"] not in PIPE:
            continue
        when = t.get("internal_deadline") or g.get("deadline")
        dd = days_until(when, today)
        if dd is not None and 0 <= dd <= 21:
            pipe.append((dd, when, g))
    pipe.sort(key=lambda x: x[0])
    last = next((r for r in reversed(runs) if r.get("finished_at")), None)
    return {"due": due, "fits": fits, "new": new, "pipe": pipe, "last": last, "open": sum(1 for g in live if g.get("status") == "Open")}


def fmt_date(d):
    return date.fromisoformat(d[:10]).strftime("%b %-d, %Y")


def subject_for(c, today):
    parts = []
    if c["due"]:
        parts.append(f"{len(c['due'])} due in 30 days")
    if c["new"]:
        parts.append(f"{len(c['new'])} new")
    if c["fits"]:
        parts.append(f"top fit {c['fits'][0]['score']}/10")
    return f"Grant Finder weekly, {today.strftime('%b %-d')}: " + (", ".join(parts) if parts else "no changes")


def render(c, today, url):
    e = html.escape
    def link(g):
        u = g.get("link") or ""
        name = e(g["name"])
        return f'<a href="{e(u)}" style="color:#1f4f45;font-weight:600;text-decoration:none">{name}</a>' if u.startswith(("http://", "https://")) else f"<b>{name}</b>"

    def row(g, right, extra=""):
        return (f'<tr><td style="padding:10px 0;border-bottom:1px solid #eee;vertical-align:top">{link(g)}'
                f'<div style="color:#666;font-size:13px;margin-top:2px">{e(g.get("funder") or "")} · {e(g.get("area") or "")}</div>'
                f'{extra}</td><td style="padding:10px 0 10px 12px;border-bottom:1px solid #eee;text-align:right;white-space:nowrap;vertical-align:top;font-size:13px">{right}</td></tr>')

    def due_cell(g):
        d = g["action_days"]
        if d is None:
            return '<span style="color:#666">date TBA</span>' if g.get("status") != "Rolling" else '<span style="color:#666">anytime</span>'
        color = "#c0392b" if d < 30 else "#b36b00" if d < 60 else "#333"
        step = g["next"]
        label = "" if not step or step.get("final") else e(step["label"]) + "<br>"
        return f'<b style="color:{color}">{d} days</b><br><span style="color:#666">{label}{fmt_date(g["action_date"])}</span>'

    def section(title, sub, rows, empty):
        body = "".join(rows) if rows else f'<tr><td style="color:#888;padding:8px 0;font-size:14px">{empty}</td></tr>'
        return (f'<h2 style="font-size:17px;margin:26px 0 2px">{title}</h2><div style="color:#666;font-size:13px;margin-bottom:6px">{sub}</div>'
                f'<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border-collapse:collapse">{body}</table>')

    def why(g):
        out = (f'<div style="color:#1f7a4d;font-size:13px;margin-top:3px">Fit {g["score"]}/10 · {e(g.get("ai_reason") or "hand-picked: " + str(g.get("fit")))}</div>'
               if g["score"] is not None else "")
        if g["next"] and not g["next"].get("final"):
            req = {True: "required", False: "optional"}.get(g["next"].get("required"), "check if required")
            out += f'<div style="color:#b36b00;font-size:13px;margin-top:3px">Next step: {e(g["next"]["label"])} ({req}), due {fmt_date(g["next"]["date"])}</div>'
        if g["unsure"]:
            m = g["unsure"][-1]
            out += f'<div style="color:#b36b00;font-size:13px;margin-top:3px">⚠ {e(m["label"])} was due {fmt_date(m["date"])}: check whether it was required.</div>'
        elif g.get("steps_note") and "mentions" in (g.get("steps_note") or "") and not g["next"]:
            out += f'<div style="color:#b36b00;font-size:13px;margin-top:3px">ⓘ {e(g["steps_note"])}</div>'
        return out
    parts = [
        section("Due in the next 30 days", "Open calls you haven't ruled out.",
                [row(g, due_cell(g), why(g)) for g in c["due"]], "Nothing due in the next 30 days."),
        section("Your best fits", "Highest fit scores among open, rolling and expected calls.",
                [row(g, f'<b style="color:#1f7a4d;font-size:16px">{g["score"]}/10</b><br>{due_cell(g)}',
                     why(g))
                 for g in c["fits"]], "No grants scored 7 or higher yet."),
        section("New this week", "Found by the Monday search or added by you in the last 7 days.",
                [row(g, due_cell(g), why(g)) for g in c["new"]], "No new grants this week."),
        section("Your pipeline: next 3 weeks", "Grants you're tracking with a deadline (or your internal deadline) coming up.",
                [row(g, f'<b>{dd} days</b><br><span style="color:#666">{fmt_date(when)}</span>',
                     f'<div style="font-size:13px;margin-top:3px"><span style="background:#e8f1ee;color:#1f4f45;border-radius:10px;padding:1px 8px">{e(g["track"]["status"])}</span>'
                     + (f' <span style="color:#555">{e(g["track"]["notes"][:140])}</span>' if g["track"].get("notes") else "") + "</div>")
                 for dd, when, g in c["pipe"]], "Nothing in your pipeline is due in the next 3 weeks."),
    ]
    last = c["last"]
    run_line = (f'Last search: {fmt_date(last["started_at"])}, {last.get("new_grants") or 0} new, {last.get("updated") or 0} updated.'
                if last else "The weekly search hasn't run yet.")
    button = (f'<p style="margin:28px 0 8px"><a href="{e(url)}" style="background:#1f4f45;color:#fff;padding:10px 18px;border-radius:8px;text-decoration:none;font-weight:600">Open your dashboard</a></p>'
              if url else "")
    return f"""<!DOCTYPE html><html><body style="margin:0;background:#f6f5f1;font-family:-apple-system,Segoe UI,Roboto,Arial,sans-serif;color:#1c1f1e">
<div style="max-width:640px;margin:0 auto;padding:20px">
<div style="background:#1f4f45;color:#fff;border-radius:12px 12px 0 0;padding:18px 22px">
<div style="font-size:20px;font-weight:700">Grant Finder</div>
<div style="opacity:.85;font-size:14px">Week of {today.strftime('%B %-d, %Y')} · {c['open']} open calls</div></div>
<div style="background:#fff;border-radius:0 0 12px 12px;padding:6px 22px 22px">
{''.join(parts)}
{button}
<p style="color:#888;font-size:12px;margin-top:18px">{run_line} Always confirm deadlines with the funder and your sponsored programs office.</p>
</div></div></body></html>"""


def as_text(c, today, url):
    lines = [f"Grant Finder, week of {today.strftime('%B %-d, %Y')}", ""]
    def g_line(g):
        step = "" if not g["next"] or g["next"].get("final") else g["next"]["label"] + " "
        when = f"{step}in {g['action_days']} days ({fmt_date(g['action_date'])})" if g["action_days"] is not None else "no fixed date"
        sc = f" | fit {g['score']}/10" if g["score"] is not None else ""
        return f"- {g['name']} | {g.get('funder') or ''} | {when}{sc}\n  {g.get('link') or ''}"
    for title, items in (("DUE IN 30 DAYS", c["due"]), ("BEST FITS", c["fits"]), ("NEW THIS WEEK", c["new"])):
        lines += [title] + ([g_line(g) for g in items] or ["- none"]) + [""]
    lines += ["PIPELINE, NEXT 3 WEEKS"] + ([f"- {g['name']} [{g['track']['status']}] {dd} days ({fmt_date(w)})" for dd, w, g in c["pipe"]] or ["- none"])
    if url:
        lines += ["", f"Dashboard: {url}"]
    return "\n".join(lines) + "\n"


def send_resend(to, subject, html_body, text_body):
    sender = os.environ.get("DIGEST_FROM") or "Grant Finder <onboarding@resend.dev>"
    req = urllib.request.Request("https://api.resend.com/emails", data=json.dumps({
        "from": sender, "to": to, "subject": subject, "html": html_body, "text": text_body,
    }).encode(), headers={"Authorization": f"Bearer {os.environ['RESEND_API_KEY']}", "Content-Type": "application/json",
                          "User-Agent": "grant-finder/1.0"})
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            print("Sent with Resend:", json.load(r).get("id"))
    except urllib.error.HTTPError as err:
        raise RuntimeError(f"Resend refused the email: {err.code} {err.read()[:300]!r}") from None


def send_smtp(to, subject, html_body, text_body):
    msg = EmailMessage()
    msg["Subject"] = subject
    msg["From"] = os.environ.get("DIGEST_FROM") or os.environ["SMTP_USER"]
    msg["To"] = ", ".join(to)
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


def main():
    preview = sys.argv[2] if len(sys.argv) > 2 and sys.argv[1] == "--preview" else None
    to = [a.strip() for a in (os.environ.get("DIGEST_TO") or "").split(",") if a.strip()]
    if not preview and not to:
        print("DIGEST_TO is not set; skipping the digest email.")
        return
    today = date.today()
    grants = sb_all("grants", {"select": "id,name,funder,area,status,deadline,link,fit,ai_score,ai_reason,first_seen,eligibility,milestones,steps_note"})
    tracking = sb("GET", "tracking", {"select": "grant_id,status,notes,internal_deadline"})
    runs = sb("GET", "runs", {"select": "started_at,finished_at,new_grants,updated", "order": "started_at.asc", "limit": 60})
    c = build(grants, tracking, runs, today)
    url = site_url()
    subject, html_body, text_body = subject_for(c, today), render(c, today, url), as_text(c, today, url)
    if preview:
        with open(preview, "w") as f:
            f.write(html_body)
        print("Preview written to", preview, "| subject:", subject)
        return
    if os.environ.get("RESEND_API_KEY"):
        send_resend(to, subject, html_body, text_body)
    elif os.environ.get("SMTP_HOST"):
        send_smtp(to, subject, html_body, text_body)
    else:
        print("No email service set (RESEND_API_KEY or SMTP_HOST); skipping the digest email.")


if __name__ == "__main__":
    main()
