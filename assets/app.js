(() => {
  'use strict';
  const D = window.GFData, C = window.GFCharts;
  const $ = (id) => document.getElementById(id);
  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };

  const STAGES = ['Interested', 'Preparing', 'Submitted', 'Awarded', 'Declined', 'Not for me'];
  const PIPE = ['Interested', 'Preparing', 'Submitted', 'Awarded'];
  const NEW_DAYS = 7;
  const AUTO = ['Grants.gov', 'SAM.gov'];               // found by the weekly search
  const isAuto = (g) => AUTO.includes(g.source);
  const SOURCE_LABEL = { 'Grants.gov': 'Grants.gov', 'SAM.gov': 'SAM.gov', 'Watched page': 'From a watched page', Imported: 'Imported' };
  const sourceLabel = (g) => SOURCE_LABEL[g.source] || 'Hand-picked';

  const S = {
    data: null, grants: [], areaNames: [],
    f: { q: '', area: '', group: 'active', source: '', sort: 'deadline', hide: true },
    open: new Set(),
  };

  // ───────── Dates ─────────
  const now = new Date();
  const TODAY = new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()));
  const parseD = (s) => new Date(String(s).slice(0, 10) + 'T00:00:00Z');
  const daysUntil = (s) => (s ? Math.round((parseD(s) - TODAY) / 86400000) : null);
  const fmtD = (s) => parseD(s).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
  const safeLink = (u) => (/^https?:\/\//i.test(u || '') ? u : null);

  // ───────── Errors ─────────
  function fail(msg) {
    const b = $('error-banner');
    b.textContent = msg; b.hidden = false;
    clearTimeout(fail.t); fail.t = setTimeout(() => { b.hidden = true; }, 8000);
  }
  async function attempt(fn, okMsgEl) {
    try { await fn(); if (okMsgEl) { okMsgEl.textContent = 'Saved'; setTimeout(() => { okMsgEl.textContent = ''; }, 2500); } return true; }
    catch (e) { fail('Could not save: ' + e.message); return false; }
  }

  // ───────── Derive ─────────
  const DOING = ['Preparing', 'Submitted', 'Awarded'];
  function stepsOf(g) {
    let ms = Array.isArray(g.milestones) ? g.milestones.filter((m) => m && m.date) : [];
    ms = ms.map((m) => Object.assign({}, m));
    if (g.deadline && !ms.some((m) => m.final)) ms.push({ label: g.status === 'Rolling' ? 'Closes' : 'Final deadline', date: g.deadline, required: true, final: true });
    ms.forEach((m) => { m.days = daysUntil(m.date); });
    return ms.sort((a, b) => String(a.date).localeCompare(String(b.date)));
  }
  function groupOf(g) {
    if (g.status === 'Closed') return 'closed';
    if (g.missed.length && g.status !== 'Expected' && g.status !== 'Next cycle') return 'missed';  // only marking the step done clears this, not the pipeline stage
    if (g.status === 'Expected' || g.status === 'Next cycle') return 'watch';
    if (g.days !== null && g.days < 0) return 'passed';
    if (g.status === 'Rolling' || g.days === null) return 'rolling';
    return 'open';
  }
  function scoreOf(g) {
    if (g.ai_score != null) return Number(g.ai_score);
    return { High: 8, Medium: 6, Low: 3 }[g.fit] ?? null;
  }
  function enrich() {
    const d = S.data;
    const track = new Map(d.tracking.map((t) => [t.grant_id, t]));
    const hist = new Map();
    d.history.forEach((h) => { if (!hist.has(h.grant_id)) hist.set(h.grant_id, []); hist.get(h.grant_id).push(h); });
    S.grants = d.grants.map((g) => {
      const x = Object.assign({}, g);
      x.days = daysUntil(g.deadline);
      x.track = track.get(g.id) || null;
      x.steps = stepsOf(g);
      const done = new Set((x.track && Array.isArray(x.track.steps_done)) ? x.track.steps_done : []);
      x.steps.forEach((m) => { m.key = `${m.label}|${m.date}`; m.done = done.has(m.key); });
      x.missed = x.steps.filter((m) => m.required === true && !m.final && m.days < 0 && !m.done);
      x.unsure = x.steps.filter((m) => m.required == null && !m.final && m.days < 0 && !m.done);
      x.next = x.steps.find((m) => m.days >= 0 && m.required !== false && !m.done) || x.steps.find((m) => m.days >= 0 && !m.done) || null;
      x.actionDays = x.next ? x.next.days : x.days;
      x.actionDate = x.next ? x.next.date : g.deadline;
      x.group = groupOf(x);
      x.elig = eligibilityOf(x);
      x.verified = verifiedOf(x);
      x.hist = hist.get(g.id) || [];
      x.score = scoreOf(g);
      x.isNew = g.first_seen ? (TODAY - parseD(g.first_seen)) / 86400000 <= NEW_DAYS : false;
      x.hay = [g.name, g.funder, g.area, g.eligibility, g.award, g.number, g.ai_reason, x.track && x.track.notes].join(' ').toLowerCase();
      return x;
    });
    const names = d.areas.map((a) => a.name);
    S.grants.forEach((g) => { if (g.area && !names.includes(g.area)) names.push(g.area); });
    S.grants.forEach((g) => { g.checks = checksFor(g); g.actionable = isActionable(g); });
    S.areaNames = names;
  }
  const PALETTE = ['--c1', '--c2', '--c3', '--c4', '--c5', '--c6', '--c7', '--c8'];
  const colorOf = (area) => {
    const i = S.areaNames.indexOf(area);
    return getComputedStyle(document.documentElement).getPropertyValue(PALETTE[(i < 0 ? 7 : i) % PALETTE.length]).trim();
  };
  const stageColor = (s) => getComputedStyle(document.documentElement).getPropertyValue({
    Interested: '--c6', Preparing: '--c3', Submitted: '--c1', Awarded: '--ok', Declined: '--muted', 'Not for me': '--muted' }[s]).trim();
  // ───────── Readiness: eligibility, verification, pending dates ─────────
  const STALE_DAYS = 30;
  function eligibilityOf(g) {
    const r = g.eligibility_rules || {}, p = (S.data.settings && S.data.settings.eligibility_profile) || {};
    const ten = p.tenure || '';
    if (r.tenure_track_only) {
      if (!ten) return { state: 'check', reason: 'Only for untenured tenure-track faculty. Set your eligibility in Settings.' };
      return ten === 'tenure_track' ? { state: 'yes', reason: 'Untenured tenure-track: eligible' } : { state: 'no', reason: 'Only for untenured tenure-track faculty' };
    }
    if (r.max_years_since_tenure != null) {
      const n = r.max_years_since_tenure;
      if (!ten) return { state: 'check', reason: `Tenure-track, or tenured within ${n} years. Set your eligibility in Settings.` };
      if (ten === 'tenure_track') return { state: 'yes', reason: 'Tenure-track: eligible' };
      if (ten === 'non_tenure') return { state: 'no', reason: 'Requires a tenure-track or tenured position' };
      if (!p.tenure_year) return { state: 'check', reason: `Eligible only if tenured within ${n} years. Add your tenure year in Settings.` };
      return (now.getFullYear() - Number(p.tenure_year)) <= n ? { state: 'yes', reason: `Tenured within ${n} years: eligible` } : { state: 'no', reason: `Only for faculty tenured within the last ${n} years` };
    }
    if (r.team_not_individual) return { state: 'check', reason: 'Usually a state or institutional team, not a single PI' };
    return { state: 'none', reason: '' };
  }
  function verifiedOf(g) {
    if (isAuto(g)) return g.last_seen ? { date: g.last_seen, label: 'Seen on ' + g.source } : null;
    return g.verified_at ? { date: g.verified_at, label: 'Verified' } : (g.first_seen ? { date: g.first_seen, label: 'Added' } : null);
  }
  function checksFor(g) {
    const out = [];
    if (g.date_status === 'pending') out.push('Date pending: the deadline is being revised. Check the call.');
    if (g.source === 'Watched page' && !g.verified_at) out.push('Found automatically on a watched page. Confirm the name, deadline and eligibility, then press "Mark verified today".');
    if (g.unsure.length) { const m = g.unsure[g.unsure.length - 1]; out.push(`${m.label} was due ${fmtD(m.date)}: check whether it was required.`); }
    if (g.steps_note && /mentions/i.test(g.steps_note) && !(g.milestones && g.milestones.length)) out.push(g.steps_note);
    if (g.elig.state === 'check' && g.group !== 'missed') out.push('Eligibility: ' + g.elig.reason);
    const ls = g.link_status || '';
    if (ls.startsWith('redirected:')) out.push(`Funder link now redirects to ${ls.slice(11)}. Check that page still describes this call.`);
    else if (ls.startsWith('broken:')) out.push(`Funder link is broken (HTTP ${ls.slice(7)}). Find the call's new page.`);
    const v = g.verified;
    if (!isAuto(g) && v && (TODAY - parseD(v.date)) / 86400000 > STALE_DAYS && isActive(g)) out.push(`Not verified since ${fmtD(v.date)}. Recheck the funder page.`);
    if (!g.deadline_time && g.next && g.next.required !== false && g.actionDays != null && g.actionDays <= 30) out.push('Submission time and time zone not recorded. Check the call.');
    return out;
  }
  const isActionable = (g) => (g.group === 'open' || g.group === 'rolling') && notRuledOut(g) && (g.elig.state === 'yes' || g.elig.state === 'none')
    && g.date_status !== 'pending' && g.date_status !== 'estimated' && g.next && g.next.required !== false;
  const isActive = (g) => g.group === 'open' || g.group === 'rolling' || g.group === 'watch';
  const notRuledOut = (g) => !(g.track && (g.track.status === 'Not for me' || g.track.status === 'Declined'));

  // ───────── Calendar file ─────────
  function downloadICS(g) {
    const date = (g.track && g.track.internal_deadline) || g.actionDate || g.deadline;
    const d = date.replace(/-/g, '');
    const end = new Date(parseD(date).getTime() + 86400000).toISOString().slice(0, 10).replace(/-/g, '');
    const esc = (s) => String(s || '').replace(/([,;\\])/g, '\\$1').replace(/\r?\n/g, ' ');
    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '');
    const label = (g.track && g.track.internal_deadline) ? 'Internal deadline: ' : (g.next && !g.next.final ? g.next.label + ': ' : 'Grant deadline: ');
    const ics = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Grant Finder//EN', 'BEGIN:VEVENT',
      `UID:${g.id}@grant-finder`, `DTSTAMP:${stamp}`, `DTSTART;VALUE=DATE:${d}`, `DTEND;VALUE=DATE:${end}`,
      `SUMMARY:${esc(label + g.name)}`, `DESCRIPTION:${esc((g.funder || '') + ' ' + (g.link || ''))}`, `URL:${esc(g.link)}`,
      'BEGIN:VALARM', 'TRIGGER:-P14D', 'ACTION:DISPLAY', `DESCRIPTION:${esc('Two weeks to: ' + g.name)}`, 'END:VALARM',
      'BEGIN:VALARM', 'TRIGGER:-P3D', 'ACTION:DISPLAY', `DESCRIPTION:${esc('Three days to: ' + g.name)}`, 'END:VALARM',
      'END:VEVENT', 'END:VCALENDAR'].join('\r\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([ics], { type: 'text/calendar' }));
    a.download = g.id.replace(/[^a-z0-9-]/gi, '_') + '.ics';
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 3000);
  }

  // ───────── Dashboard ─────────
  function renderDashboard() {
    const G = S.grants;
    const open = G.filter((g) => g.group === 'open' && notRuledOut(g));
    const act = G.filter((g) => g.actionable).sort((a, b) => (a.actionDays ?? 1e9) - (b.actionDays ?? 1e9) || (b.score ?? 0) - (a.score ?? 0));
    const due30 = act.filter((g) => g.actionDays != null && g.actionDays <= 30);
    const fresh = G.filter((g) => g.isNew && isActive(g));
    const pipe = G.filter((g) => g.track && PIPE.includes(g.track.status));
    $('k-open').textContent = open.length;
    $('k-30').textContent = due30.length;
    $('k-new').textContent = fresh.length;
    $('k-pipe').textContent = pipe.length;

    const next = act;
    const tk = $('takeaway'); tk.replaceChildren();
    if (next.length) {
      const b = el('b', null, next[0].name);
      const n0 = next[0], what = n0.next && !n0.next.final ? `${n0.next.label.toLowerCase()} for ` : 'deadline is ';
      tk.append(`${open.length} open call${open.length === 1 ? '' : 's'}. The next ${n0.next && !n0.next.final ? 'step is the ' + what : what}`, b,
        ` in ${n0.actionDays} day${n0.actionDays === 1 ? '' : 's'} (${fmtD(n0.actionDate)}).`,
        fresh.length ? ` ${fresh.length} new this week.` : '');
      const missedN = G.filter((g) => g.group === 'missed').length;
      if (missedN) tk.append(` ${missedN} call${missedN === 1 ? '' : 's'} closed to you because a required earlier step has passed.`);
    } else {
      tk.textContent = 'No open deadlines right now. Check the rolling and expected calls on the Grants tab.';
    }

    const cd = $('countdown'); cd.replaceChildren();
    next.slice(0, 6).forEach((g) => {
      const li = el('li', 'cd-item');
      const days = el('span', 'cd-days' + (g.actionDays < 30 ? ' bad' : g.actionDays < 60 ? ' warn' : ''), String(g.actionDays));
      const unit = el('span', 'cd-unit', g.actionDays === 1 ? 'day' : 'days');
      const left = el('div', 'cd-left'); left.append(days, unit);
      const body = el('div', 'cd-body');
      const a = el(safeLink(g.link) ? 'a' : 'span', 'cd-name', g.name);
      if (safeLink(g.link)) { a.href = g.link; a.target = '_blank'; a.rel = 'noopener noreferrer'; }
      const meta = el('div', 'cd-meta', `${g.next && !g.next.final ? g.next.label + ': ' : ''}${fmtD(g.actionDate)} · ${g.funder || ''}`);
      body.append(a, meta);
      if (g.deadline_time && (!g.next || g.next.required)) body.append(el('div', 'cd-meta', g.deadline_time));
      const tags = el('div', 'cd-tags');
      if (g.elig.state === 'yes') tags.append(el('span', 'pill ok', 'Eligible'));
      else if (g.elig.state === 'check') tags.append(el('span', 'pill warn', 'Check eligibility'));
      if (g.score != null) tags.append(el('span', 'pill', `Fit ${g.score}/10`));
      if (g.track) tags.append(el('span', 'pill stage', g.track.status));
      if (g.verified) tags.append(el('span', 'pill muted', `${g.verified.label} ${fmtD(g.verified.date)}`));
      body.append(tags);
      li.append(left, body); cd.append(li);
    });
    if (!next.length) cd.append(el('li', 'chart-empty', 'Nothing actionable right now.'));

    const nc = $('needs-check'); nc.replaceChildren();
    const changedPages = (S.data.watch_pages || []).filter((w) => w.enabled && w.reviewed === false);
    changedPages.forEach((w) => {
      const li = el('li', 'nc-page');
      const a = el(safeLink(w.url) ? 'a' : 'b', 'nc-name', 'Page changed: ' + w.label);
      if (safeLink(w.url)) { a.href = w.url; a.target = '_blank'; a.rel = 'noopener noreferrer'; }
      li.append(a);
      li.append(el('div', 'nc-why', `New text since ${w.changed_at ? new Date(w.changed_at).toLocaleDateString() : 'last week'}. Is there a new call?`));
      const lines = (w.new_lines || []).slice(0, 4);
      if (lines.length) { const q = el('ul', 'nc-lines'); lines.forEach((l) => q.append(el('li', null, l))); li.append(q); }
      const b = el('button', 'linkish', 'Reviewed'); b.type = 'button';
      b.addEventListener('click', async () => { if (await attempt(() => D.updateWatch(w.id, { reviewed: true }))) await refresh(); });
      li.append(b);
      nc.append(li);
    });
    const toCheck = G.filter((g) => g.checks.length && (isActive(g) || g.group === 'missed') && notRuledOut(g))
      .sort((a, b) => (a.actionDays ?? 1e9) - (b.actionDays ?? 1e9)).slice(0, 8);
    toCheck.forEach((g) => {
      const li = el('li');
      const a = el(safeLink(g.link) ? 'a' : 'b', 'nc-name', g.name);
      if (safeLink(g.link)) { a.href = g.link; a.target = '_blank'; a.rel = 'noopener noreferrer'; }
      li.append(a);
      g.checks.forEach((c) => li.append(el('div', 'nc-why', c)));
      nc.append(li);
    });
    if (!toCheck.length && !changedPages.length) nc.append(el('li', 'chart-empty', 'Nothing to check.'));

    const pts = G.filter((g) => (g.group === 'open' || g.group === 'rolling') && g.actionDate && g.actionDays >= 0 && notRuledOut(g))
      .map((g) => ({ name: (g.next && !g.next.final ? g.next.label + ': ' : '') + g.name, funder: g.funder, area: g.area || 'Other', date: parseD(g.actionDate), days: g.actionDays }));
    C.timeline($('ch-timeline'), pts, colorOf, TODAY);
    C.months($('ch-months'), $('lg-months'), pts.filter((p) => p.days >= 0), S.areaNames, colorOf, TODAY);

    const active = G.filter((g) => isActive(g) && notRuledOut(g));
    C.hbars($('ch-areas'), S.areaNames.map((a) => ({ label: a, value: active.filter((g) => g.area === a).length, color: colorOf(a) }))
      .filter((r) => r.value).sort((a, b) => b.value - a.value), { label: 'Active calls by research area' });
    const byFunder = d3.rollups(active, (v) => v.length, (g) => g.funder || 'Unknown').sort((a, b) => b[1] - a[1]).slice(0, 8);
    C.hbars($('ch-funders'), byFunder.map(([f, n]) => ({ label: f, value: n })), { label: 'Funders with the most active calls' });

    const counts = Object.fromEntries(STAGES.map((s) => [s, G.filter((g) => g.track && g.track.status === s).length]));
    C.funnel($('ch-funnel'), PIPE.map((s) => ({ label: s, value: counts[s], color: stageColor(s) })));
    C.weekly($('ch-weekly'), S.data.runs || []);

    const fits = $('best-fits'); fits.replaceChildren();
    active.filter((g) => g.score != null && g.group !== 'passed' && g.elig.state !== 'no').sort((a, b) => b.score - a.score || (a.days ?? 9999) - (b.days ?? 9999)).slice(0, 5)
      .forEach((g) => {
        const li = el('li', 'fit-item');
        const sc = el('span', 'fit-score', String(g.score));
        const body = el('div');
        const a = el(safeLink(g.link) ? 'a' : 'span', 'fit-name', g.name);
        if (safeLink(g.link)) { a.href = g.link; a.target = '_blank'; a.rel = 'noopener noreferrer'; }
        body.append(a, el('div', 'fit-why', g.ai_reason || `Hand-picked fit: ${g.fit}`));
        li.append(sc, body); fits.append(li);
      });
    if (!fits.children.length) fits.append(el('li', 'chart-empty', 'No scores yet.'));

    const ch = $('changes'); ch.replaceChildren();
    const byId = new Map(G.map((g) => [g.id, g]));
    S.data.history.slice(0, 8).forEach((h) => {
      const g = byId.get(h.grant_id); if (!g) return;
      const li = el('li');
      const when = new Date(h.changed_at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
      let what;
      if (h.field === 'deadline') what = `deadline moved ${h.old_value ? fmtD(h.old_value) : 'TBA'} → ${h.new_value ? fmtD(h.new_value) : 'TBA'}`;
      else what = `${h.field} changed ${h.old_value || '—'} → ${h.new_value || '—'}`;
      li.append(el('span', 'ch-when', when), el('b', null, g.name), document.createTextNode(': ' + what));
      ch.append(li);
    });
    if (!ch.children.length) ch.append(el('li', 'chart-empty', 'No changes recorded yet. Changes appear after the weekly search runs.'));
  }

  // ───────── Grant card (Grants and Pipeline tabs) ─────────
  function grantCard(g, { compact = false } = {}) {
    const card = el('article', 'gcard');
    if (g.track) card.classList.add('tracked');
    const top = el('div', 'g-top');
    const t = el('div', 'g-title');
    const name = el(safeLink(g.link) ? 'a' : 'span', 'g-name', g.name);
    if (safeLink(g.link)) { name.href = g.link; name.target = '_blank'; name.rel = 'noopener noreferrer'; }
    t.append(name, el('div', 'g-funder', g.funder || ''));
    const due = el('div', 'g-due');
    if (g.date_status === 'pending' && g.group !== 'missed' && g.group !== 'closed') {
      due.append(el('span', 'g-days warn', 'Date pending'));
      if (g.deadline) due.append(el('span', 'g-date', 'was ' + fmtD(g.deadline)));
    } else if (g.group === 'missed') {
      due.append(el('span', 'g-days bad', 'Step missed'));
      if (g.deadline) due.append(el('span', 'g-date', 'final ' + fmtD(g.deadline)));
    } else if (g.next && (g.group === 'open' || g.group === 'rolling')) {
      const d = g.next.days;
      due.append(el('span', 'g-days' + (d < 30 ? ' bad' : d < 60 ? ' warn' : ''), d === 0 ? 'today' : `${d} day${d === 1 ? '' : 's'}`));
      due.append(el('span', 'g-date', (g.next.final ? (g.group === 'rolling' ? 'until ' : '') : g.next.label + ' · ') + fmtD(g.next.date) + (g.date_status === 'estimated' ? ' (est.)' : '')));
      if (g.deadline_time) due.append(el('span', 'g-time', g.deadline_time));
    } else if (g.deadline) {
      due.append(el('span', 'g-date', (g.group === 'rolling' ? 'until ' : '') + fmtD(g.deadline)));
    } else {
      due.append(el('span', 'g-date', g.group === 'rolling' ? 'anytime' : 'date TBA'));
    }
    top.append(t, due);

    const tags = el('div', 'g-tags');
    if (g.isNew) tags.append(el('span', 'pill new', 'New'));
    if (g.actionable) tags.append(el('span', 'pill act', 'Actionable'));
    if (g.elig.state === 'yes') tags.append(el('span', 'pill ok', 'Eligible'));
    else if (g.elig.state === 'no') tags.append(el('span', 'pill bad', 'Not eligible'));
    else if (g.elig.state === 'check') tags.append(el('span', 'pill warn', 'Check eligibility'));
    const area = el('span', 'pill'); const dot = el('i', 'swatch'); dot.style.background = colorOf(g.area); area.append(dot, document.createTextNode(g.area || 'Other')); tags.append(area);
    tags.append(el('span', 'pill', sourceLabel(g)));
    if (g.ai_score != null) tags.append(el('span', 'pill score', `Fit ${g.ai_score}/10`));
    else if (g.fit && g.fit !== 'Auto') tags.append(el('span', 'pill fit-' + g.fit, `Fit: ${g.fit}`));
    if (g.group === 'watch' || g.group === 'closed') tags.append(el('span', 'pill', g.status));
    if (g.award) tags.append(el('span', 'pill', g.award));

    card.append(top, tags);
    if (g.missed.length) {
      const m = g.missed[g.missed.length - 1];
      card.append(el('p', 'g-warn', `⚠ Required step missed: ${m.label} was due ${fmtD(m.date)}. Unless you completed it, you can't apply this cycle. If you did submit it, press "Mark done" next to it below.`));
    } else if (g.unsure.length) {
      const m = g.unsure[g.unsure.length - 1];
      card.append(el('p', 'g-caution', `⚠ ${m.label} was due ${fmtD(m.date)}. Check the call to see whether it was required.`));
    }
    if (g.steps.length > 1 || (g.steps.length === 1 && !g.steps[0].final)) {
      const ul = el('ul', 'g-steps');
      g.steps.forEach((m) => {
        const past = m.days < 0;
        let cls = 'step', tag = '';
        if (m.done) { cls += ' done'; tag = '✓ you marked this done'; }
        else if (past && m.required === true && !m.final) { cls += ' missed'; tag = 'required · passed'; }
        else if (past) { cls += ' past'; tag = m.required === false ? 'optional · passed' : m.required == null ? 'passed · check if required' : 'passed'; }
        else if (g.next && m === g.next) { cls += ' next'; tag = `in ${m.days} day${m.days === 1 ? '' : 's'}` + (m.required == null ? ' · check if required' : m.required === false ? ' · optional' : ''); }
        else { tag = m.required === false ? 'optional' : m.required == null ? 'check if required' : ''; }
        const li = el('li', cls);
        li.append(el('span', 'step-date', fmtD(m.date)), el('span', 'step-label', m.label + (m.final && !/final/i.test(m.label) ? ' (final)' : '')));
        if (tag) li.append(el('span', 'step-tag', tag));
        if (!m.final && m.required !== false) {
          const b = el('button', 'linkish step-done', m.done ? 'Undo' : 'Mark done'); b.type = 'button';
          b.setAttribute('aria-label', (m.done ? 'Undo done for ' : 'Mark done: ') + m.label);
          b.addEventListener('click', async () => {
            const cur = new Set((g.track && Array.isArray(g.track.steps_done)) ? g.track.steps_done : []);
            m.done ? cur.delete(m.key) : cur.add(m.key);
            const ok = await attempt(() => D.saveTracking(g.id, Object.assign(
              g.track ? {} : { status: 'Interested' }, { steps_done: [...cur] })));
            if (ok) await refresh();
          });
          li.append(b);
        } else li.append(el('span'));
        ul.append(li);
      });
      card.append(ul);
    } else if (g.steps_note && /mentions/i.test(g.steps_note)) {
      card.append(el('p', 'g-caution', 'ⓘ ' + g.steps_note));
    }
    if (g.elig.state === 'no') card.append(el('p', 'g-warn', '⚠ Not eligible: ' + g.elig.reason + ' (from your Settings).'));
    if (g.date_status === 'pending') card.append(el('p', 'g-caution', '⚠ Date pending: the deadline is being revised. Check the funder page before planning around it.'));
    if (!compact && g.eligibility) card.append(el('p', 'g-elig', g.eligibility));
    if (g.verified) {
      const stale = !isAuto(g) && (TODAY - parseD(g.verified.date)) / 86400000 > STALE_DAYS;
      const vp = el('p', 'g-verified' + (stale ? ' stale' : ''), `${g.verified.label} ${fmtD(g.verified.date)}` + (stale ? ' · recheck the funder page' : ''));
      if ((g.link_status || '').startsWith('unverified:')) vp.append(' · link not checkable automatically');
      if (!isAuto(g) && D.live !== undefined) {
        const vb = el('button', 'linkish', 'Mark verified today'); vb.type = 'button';
        const patch = { verified_at: new Date().toLocaleDateString('en-CA') };
        if (g.source === 'Watched page' && g.date_status === 'estimated') patch.date_status = 'confirmed';  // you checked the page
        vb.addEventListener('click', async () => { if (await attempt(() => D.updateGrant(g.id, patch))) await refresh(); });
        vp.append(' · ', vb);
      }
      const pb = el('button', 'linkish', g.date_status === 'pending' ? 'Date confirmed' : 'Mark date pending'); pb.type = 'button';
      pb.addEventListener('click', async () => { if (await attempt(() => D.updateGrant(g.id, { date_status: g.date_status === 'pending' ? 'confirmed' : 'pending' }))) await refresh(); });
      vp.append(' · ', pb);
      card.append(vp);
    }
    if (g.ai_reason) card.append(el('p', 'g-why', 'Why it fits: ' + g.ai_reason));
    g.hist.filter((h) => h.field === 'deadline').slice(0, 2).forEach((h) => {
      card.append(el('p', 'g-hist', `Deadline moved from ${h.old_value ? fmtD(h.old_value) : 'TBA'} to ${h.new_value ? fmtD(h.new_value) : 'TBA'} (${new Date(h.changed_at).toLocaleDateString()})`));
    });
    if (g.track && g.track.notes && !S.open.has(g.id)) card.append(el('p', 'g-notes', 'Notes: ' + g.track.notes));
    if (g.track && g.track.internal_deadline && !S.open.has(g.id)) card.append(el('p', 'g-notes', 'Your internal deadline: ' + fmtD(g.track.internal_deadline)));

    // Actions
    const act = el('div', 'g-actions');
    const sel = el('select', 'stage-select'); sel.setAttribute('aria-label', 'Your status for this grant');
    sel.append(new Option('Track…', ''));
    STAGES.forEach((s) => sel.append(new Option(s, s)));
    sel.value = g.track ? g.track.status : '';
    sel.addEventListener('change', async () => {
      const ok = await attempt(async () => {
        if (sel.value) await D.saveTracking(g.id, { status: sel.value, notes: g.track ? g.track.notes : null, internal_deadline: g.track ? g.track.internal_deadline : null, collaborators: g.track ? g.track.collaborators : null });
        else await D.removeTracking(g.id);
      });
      if (ok) await refresh();
    });
    const notesBtn = el('button', 'btn small', S.open.has(g.id) ? 'Close notes' : 'Notes');
    notesBtn.type = 'button';
    notesBtn.addEventListener('click', () => { S.open.has(g.id) ? S.open.delete(g.id) : S.open.add(g.id); rerender(); });
    act.append(sel, notesBtn);
    const calDate = (g.track && g.track.internal_deadline) || g.actionDate;
    if (calDate && daysUntil(calDate) >= 0) {
      const cal = el('button', 'btn small', '+ Calendar'); cal.type = 'button';
      cal.addEventListener('click', () => downloadICS(g));
      act.append(cal);
    }
    card.append(act);

    if (S.open.has(g.id)) {
      const f = el('form', 'notes-form');
      const notes = el('textarea'); notes.rows = 3; notes.placeholder = 'Ideas, aims, who to ask…'; notes.value = (g.track && g.track.notes) || '';
      const idl = el('input'); idl.type = 'date'; idl.value = (g.track && g.track.internal_deadline) || '';
      const col = el('input'); col.placeholder = 'Collaborators'; col.value = (g.track && g.track.collaborators) || '';
      const l1 = el('label', 'field wide', 'Notes'); l1.append(notes);
      const l2 = el('label', 'field', 'Internal deadline'); l2.append(idl);
      const l3 = el('label', 'field', 'Collaborators'); l3.append(col);
      // Steps editor: add or remove dated steps (letter of intent, pre-proposal...)
      const stepsBox = el('div', 'steps-editor wide');
      stepsBox.append(el('div', 'field-label', 'Application steps (letter of intent, pre-proposal, executive summary…)'));
      const draft = (Array.isArray(g.milestones) ? g.milestones : []).map((m) => Object.assign({}, m));
      const listEl = el('ul', 'g-steps edit');
      const drawDraft = () => {
        listEl.replaceChildren();
        draft.slice().sort((a, b) => String(a.date).localeCompare(String(b.date))).forEach((m) => {
          const li = el('li', 'step');
          li.append(el('span', 'step-date', m.date ? fmtD(m.date) : '—'), el('span', 'step-label', m.label + (m.final ? ' (final)' : '')),
            el('span', 'step-tag', m.required === true ? 'required' : m.required === false ? 'optional' : 'not sure'));
          const x = el('button', 'kw-x', '×'); x.type = 'button'; x.setAttribute('aria-label', 'Remove step ' + m.label);
          x.addEventListener('click', () => { draft.splice(draft.indexOf(m), 1); drawDraft(); });
          li.append(x); listEl.append(li);
        });
        if (!draft.length) listEl.append(el('li', 'chart-empty', 'No steps yet. The final deadline is shown on its own.'));
      };
      drawDraft();
      const sl = el('input'); sl.placeholder = 'Step, e.g. Letter of intent';
      const sd = el('input'); sd.type = 'date';
      const sr = el('select'); [['true', 'Required'], ['false', 'Optional'], ['', 'Not sure']].forEach(([v, t]) => sr.append(new Option(t, v)));
      const sf = el('label', 'check'); const sfc = el('input'); sfc.type = 'checkbox'; sf.append(sfc, document.createTextNode(' Final'));
      const sa = el('button', 'btn small', 'Add step'); sa.type = 'button';
      sa.addEventListener('click', () => {
        if (!sl.value.trim() || !sd.value) { fail('Give the step a name and a date.'); return; }
        draft.push({ label: sl.value.trim(), date: sd.value, required: sr.value === '' ? null : sr.value === 'true', final: sfc.checked });
        sl.value = ''; sd.value = ''; sfc.checked = false; drawDraft();
      });
      const addRow = el('div', 'step-add'); addRow.append(sl, sd, sr, sf, sa);
      stepsBox.append(listEl, addRow);
      const save = el('button', 'btn primary small', 'Save notes'); save.type = 'submit';
      const msg = el('span', 'saved');
      const row = el('div', 'row-end wide'); row.append(save, msg);
      f.append(l1, l2, l3);
      f.append(stepsBox, row);
      f.addEventListener('submit', async (e) => {
        e.preventDefault();
        const ok = await attempt(async () => {
          await D.saveTracking(g.id, {
            status: (g.track && g.track.status) || 'Interested',
            notes: notes.value.trim() || null, internal_deadline: idl.value || null, collaborators: col.value.trim() || null,
          });
          if (JSON.stringify(draft) !== JSON.stringify(g.milestones || [])) await D.updateGrant(g.id, { milestones: draft });
        });
        if (ok) { S.open.delete(g.id); await refresh(); }
      });
      card.append(f);
    }
    return card;
  }

  // ───────── Grants tab ─────────
  function renderChips() {
    const box = $('f-areas'); box.replaceChildren();
    ['', ...S.areaNames].forEach((a) => {
      const b = el('button', 'chip', a || 'All areas'); b.type = 'button';
      b.setAttribute('aria-pressed', String(S.f.area === a));
      if (a) { const sw = el('i', 'swatch'); sw.style.background = colorOf(a); b.prepend(sw); }
      b.addEventListener('click', () => { S.f.area = a; renderGrants(); });
      box.append(b);
    });
  }
  function renderGrants() {
    renderChips();
    const f = S.f, words = f.q.trim().toLowerCase().split(/\s+/).filter(Boolean);
    let rows = S.grants.filter((g) =>
      (!f.area || g.area === f.area) && (!f.source || g.source === f.source) &&
      (!f.hide || !(g.track && g.track.status === 'Not for me')) &&
      (f.group === 'all' || (f.group === 'actionable' ? g.actionable : f.group === 'active' ? isActive(g) : f.group === 'passed' ? ['passed', 'closed', 'missed'].includes(g.group) : g.group === f.group)) &&
      words.every((w) => g.hay.includes(w)));
    const byDeadline = (a, b) => (b.actionable - a.actionable) || (a.group === 'open' ? 0 : a.group === 'rolling' ? 1 : 2) - (b.group === 'open' ? 0 : b.group === 'rolling' ? 1 : 2)
      || (a.actionDays ?? 99999) - (b.actionDays ?? 99999) || a.name.localeCompare(b.name);
    if (f.sort === 'score') rows.sort((a, b) => (b.score ?? -1) - (a.score ?? -1) || byDeadline(a, b));
    else if (f.sort === 'new') rows.sort((a, b) => String(b.first_seen).localeCompare(String(a.first_seen)) || byDeadline(a, b));
    else rows.sort(byDeadline);
    $('f-count').textContent = `${rows.length} grant${rows.length === 1 ? '' : 's'}`;
    const list = $('grant-list'); list.replaceChildren();
    if (!rows.length) list.append(el('p', 'chart-empty', 'No grants match these filters.'));
    rows.forEach((g) => list.append(grantCard(g)));
  }

  // ───────── Pipeline tab ─────────
  function renderPipeline() {
    const board = $('board'); board.replaceChildren();
    STAGES.forEach((s) => {
      const items = S.grants.filter((g) => g.track && g.track.status === s)
        .sort((a, b) => (daysUntil((a.track.internal_deadline) || a.deadline) ?? 9999) - (daysUntil((b.track.internal_deadline) || b.deadline) ?? 9999));
      const col = el('section', 'column');
      const h = el('h2', 'col-head'); const sw = el('i', 'swatch'); sw.style.background = stageColor(s);
      h.append(sw, document.createTextNode(`${s} `), el('span', 'count', String(items.length)));
      col.append(h);
      if (!items.length) col.append(el('p', 'chart-empty', s === 'Interested' ? 'Use "Track…" on any grant to add it here.' : 'None.'));
      items.forEach((g) => col.append(grantCard(g, { compact: true })));
      board.append(col);
    });
  }

  // ───────── Settings tab ─────────
  function renderSettings() {
    const d = S.data;
    const box = $('areas-editor'); box.replaceChildren();
    d.areas.forEach((a) => {
      const wrap = el('div', 'area-block' + (a.enabled ? '' : ' off'));
      const head = el('div', 'area-head');
      const sw = el('i', 'swatch'); sw.style.background = colorOf(a.name);
      const title = el('b', null, a.name);
      const tog = el('label', 'check'); const cb = el('input'); cb.type = 'checkbox'; cb.checked = a.enabled;
      tog.append(cb, document.createTextNode(' Searched'));
      cb.addEventListener('change', async () => { if (await attempt(() => D.updateArea(a.id, { enabled: cb.checked }))) await refresh(); });
      const del = el('button', 'btn small ghost', 'Delete'); del.type = 'button';
      del.addEventListener('click', async () => {
        if (!window.confirm(`Delete the area "${a.name}" and its keywords? Grants already found stay.`)) return;
        if (await attempt(() => D.deleteArea(a.id))) await refresh();
      });
      head.append(sw, title, tog, del);
      const kws = el('div', 'kw-list');
      d.keywords.filter((k) => k.area_id === a.id).forEach((k) => {
        const chip = el('span', 'kw' + (k.enabled ? '' : ' off'));
        const t = el('button', 'kw-text', k.phrase); t.type = 'button';
        t.title = k.enabled ? 'Click to pause this keyword' : 'Click to turn this keyword back on';
        t.addEventListener('click', async () => { if (await attempt(() => D.updateKeyword(k.id, { enabled: !k.enabled }))) await refresh(); });
        const x = el('button', 'kw-x', '×'); x.type = 'button'; x.setAttribute('aria-label', `Remove keyword ${k.phrase}`);
        x.addEventListener('click', async () => { if (await attempt(() => D.deleteKeyword(k.id))) await refresh(); });
        chip.append(t, x); kws.append(chip);
      });
      const add = el('form', 'inline-form');
      const inp = el('input'); inp.placeholder = 'Add a keyword or phrase'; inp.required = true;
      const btn = el('button', 'btn small', 'Add'); btn.type = 'submit';
      add.append(inp, btn);
      add.addEventListener('submit', async (e) => {
        e.preventDefault();
        const p = inp.value.trim(); if (!p) return;
        if (await attempt(() => D.addKeyword(a.id, p))) await refresh();
      });
      wrap.append(head, kws, add);
      box.append(wrap);
    });

    const st = d.settings || {};
    const ep = st.eligibility_profile || {};
    $('ep-rank').value = ep.rank || ''; $('ep-tenure').value = ep.tenure || ''; $('ep-year').value = ep.tenure_year || '';
    $('ep-cit').value = ep.citizenship || '';
    $('profile').value = st.research_profile || '';
    $('title-words').value = (st.title_must_match_any || []).join('\n');
    $('elig').value = st.eligibilities || '';

    const sel = $('add-grant-area'); sel.replaceChildren(...S.areaNames.map((a) => new Option(a, a)));
    $('imp-area').replaceChildren(...S.areaNames.map((a) => new Option(a, a)));
    renderWatchPages();

    const body = $('runs-body'); body.replaceChildren();
    (d.runs || []).slice().reverse().slice(0, 12).forEach((r) => {
      const tr = el('tr');
      [new Date(r.started_at).toLocaleDateString(), r.keywords ?? '—', r.hits ?? '—', r.new_grants ?? '—', r.updated ?? '—',
        r.ok === false ? 'Failed' : r.finished_at ? (r.errors ? 'Partial' : 'OK') : 'Running'].forEach((v) => tr.append(el('td', null, String(v))));
      body.append(tr);
    });
    if (!body.children.length) { const tr = el('tr'); const td = el('td', 'chart-empty', 'No runs yet.'); td.colSpan = 6; tr.append(td); body.append(tr); }
  }

  // ───────── Watched pages (Settings) ─────────
  function renderWatchPages() {
    const box = $('watch-list'); box.replaceChildren();
    const pages = S.data.watch_pages;
    $('watch-missing').hidden = pages !== null && pages !== undefined;
    (pages || []).forEach((w) => {
      const row = el('div', 'watch-row' + (w.enabled ? '' : ' off'));
      const a = el(safeLink(w.url) ? 'a' : 'b', 'watch-label', w.label);
      if (safeLink(w.url)) { a.href = w.url; a.target = '_blank'; a.rel = 'noopener noreferrer'; }
      let st = 'Not checked yet';
      if (w.check_status && w.check_status.startsWith('error:')) st = `Could not read the page (${w.check_status.slice(6)}). Check it by hand, or remove it.`;
      else if (w.checked_at) st = `Checked ${new Date(w.checked_at).toLocaleDateString()}` + (w.changed_at ? ` · last changed ${new Date(w.changed_at).toLocaleDateString()}` : '') + (w.reviewed === false ? ' · changed, not reviewed' : '');
      const info = el('div', 'watch-info'); info.append(a, el('div', 'muted small', st));
      const tog = el('label', 'check'); const cb = el('input'); cb.type = 'checkbox'; cb.checked = w.enabled;
      tog.append(cb, document.createTextNode(' Watched'));
      cb.addEventListener('change', async () => { if (await attempt(() => D.updateWatch(w.id, { enabled: cb.checked }))) await refresh(); });
      const del = el('button', 'btn small ghost', 'Remove'); del.type = 'button';
      del.addEventListener('click', async () => {
        if (!window.confirm(`Stop watching "${w.label}"?`)) return;
        if (await attempt(() => D.deleteWatch(w.id))) await refresh();
      });
      row.append(info, tog, del);
      box.append(row);
    });
    if (pages && !pages.length) box.append(el('p', 'chart-empty', 'No pages yet.'));
  }

  // ───────── Import from SPIN or a spreadsheet (CSV) ─────────
  function parseCSV(text) {
    const rows = []; let row = [], f = '', q = false;
    text = text.replace(/^\uFEFF/, '');
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (q) {
        if (c === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c;
      } else if (c === '"') q = true;
      else if (c === ',' || c === '\t' && text.indexOf(',') < 0) { row.push(f); f = ''; }
      else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(f); rows.push(row); row = []; f = ''; }
      else f += c;
    }
    if (f !== '' || row.length) { row.push(f); rows.push(row); }
    return rows.filter((r) => r.some((v) => v.trim() !== ''));
  }
  const COLS = {
    name: ['title', 'program title', 'opportunity title', 'program name', 'opportunity', 'name', 'funding opportunity'],
    funder: ['sponsor', 'sponsor name', 'funder', 'agency', 'organization', 'sponsoring organization', 'funding organization'],
    deadline: ['deadline', 'due date', 'next deadline', 'application deadline', 'close date', 'closing date', 'deadline date', 'submission deadline'],
    link: ['url', 'link', 'program url', 'web site', 'website', 'program website', 'web address'],
    award: ['amount', 'award', 'funding amount', 'max amount', 'award amount', 'upper amount', 'maximum amount', 'amount upper'],
    eligibility: ['eligibility', 'synopsis', 'description', 'abstract', 'summary', 'notes'],
  };
  function toISO(v) {
    v = (v || '').trim(); if (!v) return null;
    let m = v.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
    if (m) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
    m = v.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})/);
    if (m) { const y = m[3].length === 2 ? '20' + m[3] : m[3]; return `${y}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}`; }
    const d = new Date(v);
    return isNaN(d) ? null : new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate())).toISOString().slice(0, 10);
  }
  function hashId(s) { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return (h >>> 0).toString(36); }
  const normName = (s) => (s || '').toLowerCase().replace(/\([^)]*\)/g, '').replace(/[^a-z0-9]+/g, ' ').trim();

  let pendingImport = [];
  function readImport(text, area) {
    const rows = parseCSV(text);
    if (rows.length < 2) return { error: 'No rows found. Save the file as CSV with a header row.' };
    const head = rows[0].map((h) => h.trim().toLowerCase());
    const idx = {};
    Object.entries(COLS).forEach(([k, names]) => { idx[k] = head.findIndex((h) => names.includes(h)); });
    if (idx.name < 0) return { error: `No title column found. The first row has: ${rows[0].join(', ')}. Rename the title column to "Title".` };
    const have = new Set(S.grants.map((g) => normName(g.name)));
    const ids = new Set(S.grants.map((g) => g.id));
    const today = TODAY.toISOString().slice(0, 10);
    const out = []; let dup = 0, past = 0;
    rows.slice(1).forEach((r) => {
      const get = (k) => (idx[k] >= 0 ? (r[idx[k]] || '').trim() : '');
      const name = get('name').slice(0, 250); if (!name) return;
      const funder = get('funder').slice(0, 200) || null;
      const id = 'imp-' + hashId(normName(name) + '|' + (funder || '').toLowerCase());
      if (have.has(normName(name)) || ids.has(id)) { dup++; return; }
      const deadline = toISO(get('deadline'));
      if (deadline && deadline < today) { past++; return; }
      const link = get('link');
      const elig = get('eligibility');
      have.add(normName(name)); ids.add(id);
      out.push({ id, name, funder, funder_type: 'Other', area, status: deadline ? 'Open' : 'Rolling', deadline,
        award: get('award').slice(0, 200) || null, link: /^https?:\/\//i.test(link) ? link : null, fit: null,
        eligibility: ('Imported from your spreadsheet. ' + (elig ? elig.slice(0, 600) : '')).trim(), date_status: 'confirmed' });
    });
    return { rows: out, dup, past, cols: Object.entries(idx).filter(([, i]) => i >= 0).map(([k]) => k) };
  }

  // ───────── Shell ─────────
  const TABS = ['dashboard', 'grants', 'pipeline', 'settings'];
  const current = () => (TABS.includes(location.hash.slice(1)) ? location.hash.slice(1) : 'dashboard');
  function rerender() {
    const tab = current();
    TABS.forEach((t) => { $('tab-' + t).hidden = t !== tab; });
    document.querySelectorAll('.tabs a').forEach((a) => a.setAttribute('aria-current', a.dataset.tab === tab ? 'page' : 'false'));
    if (tab === 'dashboard') renderDashboard();
    else if (tab === 'grants') renderGrants();
    else if (tab === 'pipeline') renderPipeline();
    else renderSettings();
  }
  async function refresh() {
    const y = window.scrollY;
    S.data = await D.loadAll();
    enrich();
    const runs = (S.data.runs || []).filter((r) => r.finished_at);
    const last = runs[runs.length - 1];
    $('last-run').textContent = last ? `Last search ${new Date(last.started_at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })} · ${S.grants.length} grants` : `${S.grants.length} grants · weekly search not run yet`;
    rerender();
    window.scrollTo(0, y);
  }

  function wire() {
    window.addEventListener('hashchange', () => { rerender(); window.scrollTo(0, 0); });
    let t;
    $('f-q').addEventListener('input', (e) => { clearTimeout(t); t = setTimeout(() => { S.f.q = e.target.value; renderGrants(); }, 150); });
    $('f-group').addEventListener('change', (e) => { S.f.group = e.target.value; renderGrants(); });
    $('f-source').addEventListener('change', (e) => { S.f.source = e.target.value; renderGrants(); });
    $('f-sort').addEventListener('change', (e) => { S.f.sort = e.target.value; renderGrants(); });
    $('f-hide').addEventListener('change', (e) => { S.f.hide = e.target.checked; renderGrants(); });

    $('add-area').addEventListener('submit', async (e) => {
      e.preventDefault();
      const name = $('new-area').value.trim(); if (!name) return;
      const max = Math.max(0, ...S.data.areas.map((a) => a.sort_order || 0));
      if (await attempt(() => D.addArea(name, max + 10))) { $('new-area').value = ''; await refresh(); }
    });
    $('save-elig').addEventListener('click', async () => {
      const ep = { rank: $('ep-rank').value || null, tenure: $('ep-tenure').value || null,
        tenure_year: $('ep-year').value ? Number($('ep-year').value) : null, citizenship: $('ep-cit').value || null };
      if (await attempt(() => D.saveSetting('eligibility_profile', ep), $('elig-saved'))) await refresh();
    });
    $('save-profile').addEventListener('click', async () => {
      if (await attempt(() => D.saveSetting('research_profile', $('profile').value.trim()), $('profile-saved'))) S.data.settings.research_profile = $('profile').value.trim();
    });
    $('save-filters').addEventListener('click', async () => {
      const words = $('title-words').value.split('\n').map((w) => w.trim().toLowerCase()).filter(Boolean);
      const elig = $('elig').value.trim();
      await attempt(async () => { await D.saveSetting('title_must_match_any', words); await D.saveSetting('eligibilities', elig); }, $('filters-saved'));
    });
    $('add-grant').addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      const g = Object.fromEntries([...fd.entries()].map(([k, v]) => [k, String(v).trim() || null]));
      const slug = (g.name || 'grant').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 50);
      g.id = `manual-${slug}-${Date.now().toString(36)}`;
      if (await attempt(() => D.addGrant(g), $('grant-saved'))) { e.target.reset(); await refresh(); }
    });
    $('add-watch').addEventListener('submit', async (e) => {
      e.preventDefault();
      const label = $('watch-label').value.trim(), url = $('watch-url').value.trim();
      if (!label || !/^https?:\/\//i.test(url)) { fail('Give the page a name and a full address starting with https://'); return; }
      if (/^https?:\/\/([^/]*\.)?sam\.gov(\/|$|:)/i.test(url)) { fail("SAM.gov's terms don't allow automated reading of its website. The weekly SAM.gov search (official API) already covers it."); return; }
      if (await attempt(() => D.addWatch(label, url, $('watch-type').value || null), $('watch-saved'))) { e.target.reset(); await refresh(); }
    });
    $('imp-file').addEventListener('change', async (e) => {
      const file = e.target.files[0]; pendingImport = [];
      $('imp-go').disabled = true;
      if (!file) { $('imp-msg').textContent = ''; return; }
      if (!/\.(csv|txt|tsv)$/i.test(file.name)) { $('imp-msg').textContent = 'Save the file as CSV first (Excel: File → Save As → CSV).'; return; }
      const r = readImport(await file.text(), $('imp-area').value);
      if (r.error) { $('imp-msg').textContent = r.error; return; }
      pendingImport = r.rows;
      $('imp-msg').textContent = `${r.rows.length} new grant${r.rows.length === 1 ? '' : 's'} to import` +
        (r.dup ? ` · ${r.dup} already in your list` : '') + (r.past ? ` · ${r.past} with past deadlines skipped` : '') +
        ` · columns used: ${r.cols.join(', ')}`;
      $('imp-go').disabled = !r.rows.length;
    });
    $('imp-area').addEventListener('change', () => { pendingImport.forEach((g) => { g.area = $('imp-area').value; }); });
    $('imp-go').addEventListener('click', async () => {
      if (!pendingImport.length) return;
      const n = pendingImport.length;
      if (await attempt(() => D.addGrants(pendingImport))) {
        pendingImport = []; $('imp-go').disabled = true; $('imp-file').value = '';
        $('imp-msg').textContent = `Imported ${n}. They're in Grants (Source: Imported).`;
        await refresh();
      }
    });
    $('sign-out').addEventListener('click', async () => { await D.signOut(); location.reload(); });

    let rt;
    new ResizeObserver(() => { clearTimeout(rt); rt = setTimeout(() => { if (current() === 'dashboard' && S.data) renderDashboard(); }, 200); })
      .observe(document.querySelector('main'));
  }

  async function startApp() {
    $('login').hidden = true;
    $('app').hidden = false;
    $('demo-banner').hidden = D.live;
    $('who').textContent = 'Signed in as ' + (await D.currentEmail());
    await refresh();
  }

  async function boot() {
    try {
      const { mode, session } = await D.init();
      wire();
      if (mode === 'demo' || session) {
        if (mode === 'live' && !(await D.isAllowed())) {
          showLogin('This account is not on the allowed list. Add its email to the allowed_users table (see README, step 2).');
          await D.signOut();
        } else {
          await startApp();
        }
      } else {
        showLogin('');
      }
    } catch (e) {
      $('loading').textContent = 'Could not start: ' + e.message;
      return;
    }
    $('loading').hidden = true;
  }

  function showLogin(msg) {
    $('app').hidden = true;
    $('login').hidden = false;
    $('login-msg').textContent = msg;
  }

  $('login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    $('login-msg').textContent = 'Signing in…';
    try {
      await D.signIn($('login-email').value.trim(), $('login-pass').value);
      if (!(await D.isAllowed())) {
        await D.signOut();
        $('login-msg').textContent = 'Signed in, but this email is not on the allowed list. Add it to allowed_users (README, step 2).';
        return;
      }
      $('login-pass').value = '';
      await startApp();
    } catch (err) {
      $('login-msg').textContent = err.message;
    }
  });

  boot();
})();
