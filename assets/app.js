(() => {
  'use strict';
  const D = window.GFData, C = window.GFCharts;
  const $ = (id) => document.getElementById(id);
  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };

  const STAGES = ['Interested', 'Preparing', 'Submitted', 'Awarded', 'Declined', 'Not for me'];
  const PIPE = ['Interested', 'Preparing', 'Submitted', 'Awarded'];
  const NEW_DAYS = 7;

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
  function groupOf(g) {
    if (g.status === 'Closed') return 'closed';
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
      x.group = groupOf(x);
      x.track = track.get(g.id) || null;
      x.hist = hist.get(g.id) || [];
      x.score = scoreOf(g);
      x.isNew = g.first_seen ? (TODAY - parseD(g.first_seen)) / 86400000 <= NEW_DAYS : false;
      x.hay = [g.name, g.funder, g.area, g.eligibility, g.award, g.number, g.ai_reason, x.track && x.track.notes].join(' ').toLowerCase();
      return x;
    });
    const names = d.areas.map((a) => a.name);
    S.grants.forEach((g) => { if (g.area && !names.includes(g.area)) names.push(g.area); });
    S.areaNames = names;
  }
  const PALETTE = ['--c1', '--c2', '--c3', '--c4', '--c5', '--c6', '--c7', '--c8'];
  const colorOf = (area) => {
    const i = S.areaNames.indexOf(area);
    return getComputedStyle(document.documentElement).getPropertyValue(PALETTE[(i < 0 ? 7 : i) % PALETTE.length]).trim();
  };
  const stageColor = (s) => getComputedStyle(document.documentElement).getPropertyValue({
    Interested: '--c6', Preparing: '--c3', Submitted: '--c1', Awarded: '--ok', Declined: '--muted', 'Not for me': '--muted' }[s]).trim();
  const isActive = (g) => g.group === 'open' || g.group === 'rolling' || g.group === 'watch';
  const notRuledOut = (g) => !(g.track && (g.track.status === 'Not for me' || g.track.status === 'Declined'));

  // ───────── Calendar file ─────────
  function downloadICS(g) {
    const date = (g.track && g.track.internal_deadline) || g.deadline;
    const d = date.replace(/-/g, '');
    const end = new Date(parseD(date).getTime() + 86400000).toISOString().slice(0, 10).replace(/-/g, '');
    const esc = (s) => String(s || '').replace(/([,;\\])/g, '\\$1').replace(/\r?\n/g, ' ');
    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '');
    const label = (g.track && g.track.internal_deadline) ? 'Internal deadline: ' : 'Grant deadline: ';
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
    const due30 = open.filter((g) => g.days <= 30);
    const fresh = G.filter((g) => g.isNew && isActive(g));
    const pipe = G.filter((g) => g.track && PIPE.includes(g.track.status));
    $('k-open').textContent = open.length;
    $('k-30').textContent = due30.length;
    $('k-new').textContent = fresh.length;
    $('k-pipe').textContent = pipe.length;

    const next = open.slice().sort((a, b) => a.days - b.days);
    const tk = $('takeaway'); tk.replaceChildren();
    if (next.length) {
      const b = el('b', null, next[0].name);
      tk.append(`${open.length} open call${open.length === 1 ? '' : 's'}. The next deadline is `, b,
        ` in ${next[0].days} day${next[0].days === 1 ? '' : 's'} (${fmtD(next[0].deadline)}).`,
        fresh.length ? ` ${fresh.length} new this week.` : '');
    } else {
      tk.textContent = 'No open deadlines right now. Check the rolling and expected calls on the Grants tab.';
    }

    const cd = $('countdown'); cd.replaceChildren();
    next.slice(0, 5).forEach((g) => {
      const li = el('li', 'cd-item');
      const days = el('span', 'cd-days' + (g.days < 30 ? ' bad' : g.days < 60 ? ' warn' : ''), String(g.days));
      const unit = el('span', 'cd-unit', g.days === 1 ? 'day' : 'days');
      const left = el('div', 'cd-left'); left.append(days, unit);
      const body = el('div', 'cd-body');
      const a = el(safeLink(g.link) ? 'a' : 'span', 'cd-name', g.name);
      if (safeLink(g.link)) { a.href = g.link; a.target = '_blank'; a.rel = 'noopener noreferrer'; }
      const meta = el('div', 'cd-meta', `${fmtD(g.deadline)} · ${g.funder || ''}`);
      body.append(a, meta);
      if (g.track) body.append(el('span', 'pill stage', g.track.status));
      li.append(left, body); cd.append(li);
    });
    if (!next.length) cd.append(el('li', 'chart-empty', 'Nothing due right now.'));

    const pts = G.filter((g) => (g.group === 'open' || g.group === 'rolling') && g.deadline && g.days >= 0 && notRuledOut(g))
      .map((g) => ({ name: g.name, funder: g.funder, area: g.area || 'Other', date: parseD(g.deadline), days: g.days }));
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
    active.filter((g) => g.score != null && g.group !== 'passed').sort((a, b) => b.score - a.score || (a.days ?? 9999) - (b.days ?? 9999)).slice(0, 5)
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
    if (g.deadline) {
      if (g.group === 'open') due.append(el('span', 'g-days' + (g.days < 30 ? ' bad' : g.days < 60 ? ' warn' : ''), g.days === 0 ? 'today' : `${g.days} day${g.days === 1 ? '' : 's'}`));
      due.append(el('span', 'g-date', (g.group === 'rolling' ? 'until ' : '') + fmtD(g.deadline)));
    } else {
      due.append(el('span', 'g-date', g.group === 'rolling' ? 'anytime' : 'date TBA'));
    }
    top.append(t, due);

    const tags = el('div', 'g-tags');
    if (g.isNew) tags.append(el('span', 'pill new', 'New'));
    const area = el('span', 'pill'); const dot = el('i', 'swatch'); dot.style.background = colorOf(g.area); area.append(dot, document.createTextNode(g.area || 'Other')); tags.append(area);
    tags.append(el('span', 'pill', g.source === 'Grants.gov' ? 'Grants.gov' : 'Hand-picked'));
    if (g.ai_score != null) tags.append(el('span', 'pill score', `Fit ${g.ai_score}/10`));
    else if (g.fit && g.fit !== 'Auto') tags.append(el('span', 'pill fit-' + g.fit, `Fit: ${g.fit}`));
    if (g.group === 'watch' || g.group === 'closed') tags.append(el('span', 'pill', g.status));
    if (g.award) tags.append(el('span', 'pill', g.award));

    card.append(top, tags);
    if (!compact && g.eligibility) card.append(el('p', 'g-elig', g.eligibility));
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
    const calDate = (g.track && g.track.internal_deadline) || g.deadline;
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
      const save = el('button', 'btn primary small', 'Save notes'); save.type = 'submit';
      const msg = el('span', 'saved');
      const row = el('div', 'row-end wide'); row.append(save, msg);
      f.append(l1, l2, l3, row);
      f.addEventListener('submit', async (e) => {
        e.preventDefault();
        const ok = await attempt(() => D.saveTracking(g.id, {
          status: (g.track && g.track.status) || 'Interested',
          notes: notes.value.trim() || null, internal_deadline: idl.value || null, collaborators: col.value.trim() || null,
        }));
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
      (f.group === 'all' || (f.group === 'active' ? isActive(g) : f.group === 'passed' ? (g.group === 'passed' || g.group === 'closed') : g.group === f.group)) &&
      words.every((w) => g.hay.includes(w)));
    const byDeadline = (a, b) => (a.group === 'open' ? 0 : a.group === 'rolling' ? 1 : 2) - (b.group === 'open' ? 0 : b.group === 'rolling' ? 1 : 2)
      || (a.days ?? 99999) - (b.days ?? 99999) || a.name.localeCompare(b.name);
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
    $('profile').value = st.research_profile || '';
    $('title-words').value = (st.title_must_match_any || []).join('\n');
    $('elig').value = st.eligibilities || '';

    const sel = $('add-grant-area'); sel.replaceChildren(...S.areaNames.map((a) => new Option(a, a)));

    const body = $('runs-body'); body.replaceChildren();
    (d.runs || []).slice().reverse().slice(0, 12).forEach((r) => {
      const tr = el('tr');
      [new Date(r.started_at).toLocaleDateString(), r.keywords ?? '—', r.hits ?? '—', r.new_grants ?? '—', r.updated ?? '—',
        r.ok === false ? 'Failed' : r.finished_at ? (r.errors ? 'Partial' : 'OK') : 'Running'].forEach((v) => tr.append(el('td', null, String(v))));
      body.append(tr);
    });
    if (!body.children.length) { const tr = el('tr'); const td = el('td', 'chart-empty', 'No runs yet.'); td.colSpan = 6; tr.append(td); body.append(tr); }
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
