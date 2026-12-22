// Data layer: Supabase when assets/config.js has your project details, otherwise demo data.
window.GFData = (() => {
  'use strict';
  const cfg = window.GF_CONFIG || {};
  const live = Boolean(cfg.supabaseUrl && cfg.supabaseAnonKey);
  let sb = null;
  let demo = null;

  const unwrap = async (p) => {
    const { data, error } = await p;
    if (error) throw new Error(error.message || String(error));
    return data;
  };

  async function init() {
    if (live) {
      sb = window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseAnonKey, { auth: { persistSession: true } });
      const { data } = await sb.auth.getSession();
      return { mode: 'live', session: data.session };
    }
    const r = await fetch('demo/demo-data.json', { cache: 'no-cache' });
    if (!r.ok) throw new Error('Could not load demo data');
    demo = await r.json();
    return { mode: 'demo', session: { user: { email: 'demo mode' } } };
  }

  async function signIn(email, password) {
    const { error } = await sb.auth.signInWithPassword({ email, password });
    if (error) throw new Error(error.message);
  }
  async function signOut() { if (sb) await sb.auth.signOut(); }
  async function currentEmail() {
    if (!live) return 'demo mode';
    const { data } = await sb.auth.getUser();
    return data.user ? data.user.email : '';
  }
  async function isAllowed() {
    if (!live) return true;
    const rows = await unwrap(sb.from('allowed_users').select('email').limit(1));
    return rows.length > 0;
  }

  async function fetchAll(table) {
    const out = [];
    for (let from = 0; ; from += 1000) {
      const page = await unwrap(sb.from(table).select('*').range(from, from + 999));
      out.push(...page);
      if (page.length < 1000) return out;
    }
  }

  async function loadAll() {
    if (!live) return JSON.parse(JSON.stringify(demo));
    const [grants, tracking, history, runs, areas, keywords, settingsRows] = await Promise.all([
      fetchAll('grants'),
      unwrap(sb.from('tracking').select('*')),
      unwrap(sb.from('grant_history').select('*').order('changed_at', { ascending: false }).limit(300)),
      unwrap(sb.from('runs').select('*').order('started_at', { ascending: false }).limit(26)),
      unwrap(sb.from('areas').select('*').order('sort_order').order('name')),
      unwrap(sb.from('keywords').select('*').order('phrase')),
      unwrap(sb.from('settings').select('key,value')),
    ]);
    const settings = {};
    settingsRows.forEach((r) => { settings[r.key] = r.value; });
    return { grants, tracking, history, runs: runs.reverse(), areas, keywords, settings };
  }

  // ── Writes. In demo mode they change the in-memory copy only. ──
  let nextId = 1000;
  const demoTable = (t) => demo[t];

  async function saveTracking(grantId, fields) {
    const row = Object.assign({ grant_id: grantId, updated_at: new Date().toISOString() }, fields);
    if (!live) {
      const t = demoTable('tracking');
      const i = t.findIndex((r) => r.grant_id === grantId);
      if (i >= 0) t[i] = Object.assign(t[i], row); else t.push(row);
      return;
    }
    await unwrap(sb.from('tracking').upsert(row, { onConflict: 'grant_id' }));
  }
  async function removeTracking(grantId) {
    if (!live) { demo.tracking = demo.tracking.filter((r) => r.grant_id !== grantId); return; }
    await unwrap(sb.from('tracking').delete().eq('grant_id', grantId));
  }

  async function addArea(name, sortOrder) {
    if (!live) { demo.areas.push({ id: nextId++, name, enabled: true, sort_order: sortOrder }); return; }
    await unwrap(sb.from('areas').insert({ name, sort_order: sortOrder }));
  }
  async function updateArea(id, patch) {
    if (!live) { Object.assign(demo.areas.find((a) => a.id === id), patch); return; }
    await unwrap(sb.from('areas').update(patch).eq('id', id));
  }
  async function deleteArea(id) {
    if (!live) {
      demo.areas = demo.areas.filter((a) => a.id !== id);
      demo.keywords = demo.keywords.filter((k) => k.area_id !== id);
      return;
    }
    await unwrap(sb.from('areas').delete().eq('id', id));
  }
  async function addKeyword(areaId, phrase) {
    if (!live) { demo.keywords.push({ id: nextId++, area_id: areaId, phrase, enabled: true }); return; }
    await unwrap(sb.from('keywords').insert({ area_id: areaId, phrase }));
  }
  async function updateKeyword(id, patch) {
    if (!live) { Object.assign(demo.keywords.find((k) => k.id === id), patch); return; }
    await unwrap(sb.from('keywords').update(patch).eq('id', id));
  }
  async function deleteKeyword(id) {
    if (!live) { demo.keywords = demo.keywords.filter((k) => k.id !== id); return; }
    await unwrap(sb.from('keywords').delete().eq('id', id));
  }
  async function saveSetting(key, value) {
    if (!live) { demo.settings[key] = value; return; }
    await unwrap(sb.from('settings').upsert({ key, value, updated_at: new Date().toISOString() }, { onConflict: 'key' }));
  }
  async function updateGrant(id, patch) {
    if (!live) { Object.assign(demo.grants.find((g) => g.id === id), patch); return; }
    await unwrap(sb.from('grants').update(patch).eq('id', id));
  }
  async function addGrant(g) {
    const today = new Date().toISOString().slice(0, 10);
    const row = Object.assign({ source: 'curated', first_seen: today, last_seen: today }, g);
    if (!live) { demo.grants.push(Object.assign({ ai_score: null, ai_reason: null }, row)); return; }
    await unwrap(sb.from('grants').insert(row));
  }

  return {
    get live() { return live; },
    init, signIn, signOut, currentEmail, isAllowed, loadAll,
    saveTracking, removeTracking, addArea, updateArea, deleteArea,
    addKeyword, updateKeyword, deleteKeyword, saveSetting, addGrant, updateGrant,
    onAuthChange: (fn) => { if (sb) sb.auth.onAuthStateChange((_e, s) => fn(s)); },
  };
})();
