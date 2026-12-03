// BSI Sales KPI dashboard server.
// Serves the dashboard, keeps a copy of the BSI Sales FY27 pipeline in Supabase
// (synced every 10 minutes) and answers the dashboard's questions.

const path = require('path');
const express = require('express');
const { createClient } = require('@supabase/supabase-js');
const { syncAll, dealUrl } = require('./lib/crm');
const { compute, drill, PCT_COMPLETE, STATUS } = require('./lib/kpi');

const {
  PORT = 3000,
  SUPABASE_URL,
  SUPABASE_SERVICE_ROLE_KEY,
  SUPABASE_PUBLISHABLE_KEY,
  ALLOWED_EMAIL_DOMAIN = 'bsi-institute.co.za',
  MANAGER_EMAILS = 'glen.davies@bsi-institute.co.za',
  SYNC_MINUTES = '10',
} = process.env;

if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
  console.error('SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be set');
  process.exit(1);
}

const db = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });
const managers = new Set(MANAGER_EMAILS.split(',').map(s => s.trim().toLowerCase()).filter(Boolean));
const app = express();
app.use(express.json({ limit: '5mb' }));

// ---------- data cache (BSI volumes are small: load everything, refresh each minute)
let cache = { at: 0, data: null };
async function loadAll() {
  if (cache.data && Date.now() - cache.at < 60_000) return cache.data;
  const all = async (table, cols = '*') => {
    const out = [];
    for (let from = 0; ; from += 1000) {
      const { data, error } = await db.from(table).select(cols).range(from, from + 999);
      if (error) throw error;
      out.push(...data);
      if (data.length < 1000) break;
    }
    return out;
  };
  const [opps, history, invoices, targets, overrides, reps, lastSync] = await Promise.all([
    all('opportunities'), all('opportunity_stage_history'), all('invoices'), all('targets'),
    all('ratio_overrides'), all('reps'),
    db.from('sync_runs').select('*').order('id', { ascending: false }).limit(1).then(r => r.data?.[0] || null),
  ]);
  cache = { at: Date.now(), data: { opps, history, invoices, targets, overrides, reps, lastSync } };
  return cache.data;
}
const bust = () => { cache.at = 0; };

// ---------- sign-in: Supabase magic link, BSI email addresses only
async function auth(req, res, next) {
  try {
    const token = (req.headers.authorization || '').replace(/^Bearer /, '');
    if (!token) return res.status(401).json({ error: 'Please sign in' });
    const { data, error } = await db.auth.getUser(token);
    if (error || !data?.user?.email) return res.status(401).json({ error: 'Please sign in again' });
    const email = data.user.email.toLowerCase();
    if (!email.endsWith('@' + ALLOWED_EMAIL_DOMAIN)) return res.status(403).json({ error: 'Use your BSI email address' });
    const { reps } = await loadAll();
    const rep = reps.find(r => (r.email || '').toLowerCase() === email) || null;
    const isManager = managers.has(email) || rep?.role === 'manager';
    if (!rep && !isManager) return res.status(403).json({ error: 'Your email is not a user in the CRM yet. Ask the Sales Manager to add you.' });
    req.user = { email, rep, isManager };
    next();
  } catch (e) { next(e); }
}

const managerOnly = (req, res, next) => req.user.isManager ? next() : res.status(403).json({ error: 'Sales Manager only' });

// scope = 'me' | 'team' | <crm user id>. Reps can only see themselves.
function owners(req, scope) {
  if (scope === 'me' || !scope) {
    if (!req.user.rep) throw Object.assign(new Error('You have no deals of your own in the CRM'), { status: 400 });
    return [req.user.rep.crm_user_id];
  }
  if (!req.user.isManager) throw Object.assign(new Error('You can only see your own figures'), { status: 403 });
  if (scope === 'team') return null;
  return [scope];
}

const thisMonth = () => new Date().toISOString().slice(0, 7);
const validMonth = m => /^\d{4}-\d{2}$/.test(m || '') ? m : thisMonth();

// ---------- API
app.get('/api/config', (req, res) => res.json({ supabaseUrl: SUPABASE_URL, supabaseKey: SUPABASE_PUBLISHABLE_KEY }));

app.get('/api/me', auth, async (req, res) => {
  const { reps, lastSync } = await loadAll();
  res.json({
    email: req.user.email, name: req.user.rep?.name || req.user.email, isManager: req.user.isManager,
    crmUserId: req.user.rep?.crm_user_id || null,
    reps: req.user.isManager ? reps.filter(r => r.active).map(r => ({ id: r.crm_user_id, name: r.name })) : [],
    lastSync: lastSync ? { at: lastSync.finished_at, ok: !lastSync.error } : null,
    stages: Object.keys(PCT_COMPLETE).map(k => ({ step: Number(k), pct_complete: PCT_COMPLETE[k], status: STATUS[k] })),
  });
});

app.get('/api/kpis', auth, async (req, res, next) => {
  try {
    const data = await loadAll();
    const month = validMonth(req.query.month);
    const scope = req.query.scope || 'me';
    const result = compute(data, { owners: owners(req, scope), month });
    if (scope === 'team') {
      const active = data.reps.filter(r => r.active);
      result.byRep = active.map(r => ({ id: r.crm_user_id, name: r.name, ...compute(data, { owners: [r.crm_user_id], month }) }))
        .filter(r => r.measures.invoiced.target > 0 || r.funnel.some(f => f.count) || r.measures.invoiced.value);
    }
    res.json(result);
  } catch (e) { next(e); }
});

app.get('/api/drill', auth, async (req, res, next) => {
  try {
    const data = await loadAll();
    const month = validMonth(req.query.month);
    const list = drill(data, { owners: owners(req, req.query.scope || 'me'), month, metric: String(req.query.metric || '') });
    const repName = Object.fromEntries(data.reps.map(r => [r.crm_user_id, r.name]));
    res.json(list.map(o => ({
      id: o.id, name: o.name, client: o.company || o.contact_name, rep: repName[o.owner_crm_user_id] || 'Unassigned',
      step: o.stage_order, stage: o.stage_name, status: o.status, value_zar: Number(o.value_zar) || 0,
      quote_number: o.quote_number, next_action: o.next_action, next_action_due: o.next_action_due,
      close_date: o.close_date, url: dealUrl(o.id),
    })));
  } catch (e) { next(e); }
});

app.get('/api/targets', auth, managerOnly, async (req, res) => {
  const year = /^\d{4}$/.test(req.query.year || '') ? req.query.year : String(new Date().getUTCFullYear() + 1);
  const { targets, reps, overrides } = await loadAll();
  res.json({
    year,
    reps: reps.filter(r => r.active).map(r => ({ id: r.crm_user_id, name: r.name, role: r.role })),
    targets: targets.filter(t => String(t.month).startsWith(year)),
    overrides,
  });
});

app.put('/api/targets', auth, managerOnly, async (req, res, next) => {
  try {
    const { crm_user_id, month, budget_zar } = req.body || {};
    if (!crm_user_id || !/^\d{4}-\d{2}$/.test(month || '')) return res.status(400).json({ error: 'Rep and month are required' });
    const amount = Number(budget_zar);
    if (!(amount >= 0)) return res.status(400).json({ error: 'Budget must be a number' });
    const { error } = await db.from('targets').upsert(
      { crm_user_id, month: `${month}-01`, budget_zar: amount, updated_by: req.user.email, updated_at: new Date().toISOString() },
      { onConflict: 'crm_user_id,month' });
    if (error) throw error;
    bust(); res.json({ ok: true });
  } catch (e) { next(e); }
});

app.put('/api/overrides', auth, managerOnly, async (req, res, next) => {
  try {
    const { crm_user_id = null, ratio, value } = req.body || {};
    if (!['avg_deal_zar', 'win_rate', 'meetings_per_quote'].includes(ratio)) return res.status(400).json({ error: 'Unknown ratio' });
    let q = db.from('ratio_overrides').delete().eq('ratio', ratio);
    q = crm_user_id ? q.eq('crm_user_id', crm_user_id) : q.is('crm_user_id', null);
    await q;
    if (value !== null && value !== '' && value !== undefined) {
      const { error } = await db.from('ratio_overrides').insert({ crm_user_id, ratio, value: Number(value), set_by: req.user.email });
      if (error) throw error;
    }
    bust(); res.json({ ok: true });
  } catch (e) { next(e); }
});

app.put('/api/reps/:id/role', auth, managerOnly, async (req, res, next) => {
  try {
    const role = req.body?.role === 'manager' ? 'manager' : 'rep';
    const { error } = await db.from('reps').update({ role }).eq('crm_user_id', req.params.id);
    if (error) throw error;
    bust(); res.json({ ok: true });
  } catch (e) { next(e); }
});

app.post('/api/sync', auth, managerOnly, async (req, res, next) => {
  try { const r = await syncAll(db); bust(); res.json(r); } catch (e) { next(e); }
});

app.get('/healthz', (req, res) => res.json({ ok: true }));

app.use(express.static(path.join(__dirname, 'public')));
app.get('*', (req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));

app.use((err, req, res, next) => {
  console.error(err);
  res.status(err.status || 500).json({ error: err.status ? err.message : 'Something went wrong. Try again in a minute.' });
});

app.listen(PORT, () => console.log(`BSI Sales KPI on :${PORT}`));

// ---------- background sync
const every = Math.max(5, Number(SYNC_MINUTES) || 10) * 60_000;
async function tick() {
  if (!process.env.CRM_TOKEN) { console.warn('CRM_TOKEN not set yet: sync skipped'); return; }
  try { await syncAll(db); bust(); } catch (e) { /* logged in syncAll */ }
}
setTimeout(tick, 5_000);
setInterval(tick, every);
