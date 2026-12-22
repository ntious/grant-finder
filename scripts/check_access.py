#!/usr/bin/env python3
"""Check what a signed-out visitor can read from your Grant Finder database.

Uses only the public Supabase URL and publishable key from assets/config.js,
exactly what anyone who opens your website can see. It reads; it changes nothing.

    python scripts/check_access.py

Every table should say "private". Sign-ups should be "off".
Standard library only.
"""
import json
import os
import re
import sys
import urllib.error
import urllib.request

TABLES = ["grants", "tracking", "grant_history", "keywords", "areas", "settings", "runs", "allowed_users"]
HERE = os.path.dirname(os.path.abspath(__file__))


def read_config():
    with open(os.path.join(HERE, "..", "assets", "config.js"), encoding="utf-8") as f:
        text = f.read()
    url = re.search(r'supabaseUrl:\s*"([^"]*)"', text)
    key = re.search(r'supabaseAnonKey:\s*"([^"]*)"', text)
    return (url.group(1).rstrip("/") if url else ""), (key.group(1) if key else "")


def get(url, key):
    headers = {"apikey": key}
    if key.startswith("eyJ"):
        headers["Authorization"] = f"Bearer {key}"
    try:
        with urllib.request.urlopen(urllib.request.Request(url, headers=headers), timeout=30) as r:
            return r.status, json.loads(r.read() or b"null")
    except urllib.error.HTTPError as e:
        return e.code, None
    except (urllib.error.URLError, OSError) as e:
        print(f"Could not reach {url.split('/rest/')[0].split('/auth/')[0]}: {getattr(e, 'reason', e)}")
        print("Check your internet connection (or VPN/proxy) and run this again.")
        sys.exit(3)


def main():
    url, key = read_config()
    if not url or not key:
        print("assets/config.js has no Supabase URL or key (demo mode): nothing to check.")
        return 0
    if key.startswith("sb_secret_") or '"role":"service_role"' in key:
        print("STOP: assets/config.js contains a SECRET key. Replace it with the publishable key and rotate the secret in Supabase.")
        return 2
    print(f"Checking {url} as a signed-out visitor…\n")
    exposed = 0
    for t in TABLES:
        status, body = get(f"{url}/rest/v1/{t}?select=*&limit=1", key)
        if status == 200 and isinstance(body, list) and body:
            print(f"  {t:14} EXPOSED: a signed-out visitor can read rows")
            exposed += 1
        elif status == 200:
            print(f"  {t:14} private (no rows visible)")
        else:
            print(f"  {t:14} private (refused, HTTP {status})")
    status, body = get(f"{url}/auth/v1/settings", key)
    signup = "unknown"
    if status == 200 and isinstance(body, dict) and "disable_signup" in body:
        signup = "off" if body["disable_signup"] else "ON"
    print(f"\n  New sign-ups:  {signup}" + ("  ← turn off in Supabase: Authentication → Sign In / Providers" if signup == "ON" else ""))
    print("\nResult:", "OK, nothing is readable without signing in." if not exposed else f"{exposed} table(s) exposed. Re-run supabase/schema.sql to restore the security rules.")
    return 1 if exposed or signup == "ON" else 0


if __name__ == "__main__":
    sys.exit(main())
