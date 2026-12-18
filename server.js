// BSI Sales KPI dashboard server.
// Serves the dashboard, keeps a copy of the BSI Sales FY27 pipeline in Supabase
// (synced every 10 minutes) and answers the dashboard's questions.

const path = require('path');
const express = require('express');
const { createClient } = require('@supabase/supabase-js');
const { syncAll, dealUrl, runJobs, checkAccess, api: crmApi } = require('./lib/crm');
const { dedupeTouches, compute, drill, drillPeople, workList, schedule, PCT_COMPLETE, STATUS } = require('./lib/kpi');
const { syncFunnel, funnelStatus, tagCounts } = require('./lib/funnel');
const { forecast, changes, takeSnapshot, snapshotDue, saDate } = require('./lib/forecast');
const { dashboard } = require('./lib/dashboard');
const { radar } = require('./lib/radar');
const goalsLib = require('./lib/goals');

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
  const [opps, history, invoices, targets, overrides, reps, access, lastSync, events, prospects, touches, jobs, goalsPlans, clientTouches] = await Promise.all([
    all('opportunities'), all('opportunity_stage_history'), all('invoices'), all('targets'),
    all('ratio_overrides'), all('reps'), all('access_list'),
    db.from('sync_runs').select('*').order('id', { ascending: false }).limit(1).then(r => r.data?.[0] || null),
    all('calendar_events'), all('prospects'), all('touches'), all('crm_jobs', 'opportunity_id,status'),
    all('goals_plans'), all('client_touches').catch(() => []),
  ]);
  const calendarsFound = (funnelStatus().calendars_found || []).length > 0;
  cache = { at: Date.now(), data: { opps, history, invoices, targets, overrides, reps, access, lastSync, events, prospects, touches: dedupeTouches(touches), clientTouches,
    jobs: jobs.filter(j => j.status === 'done' && j.opportunity_id), calendarsFound,
    goalsPlans: goalsPlans.map(g => ({ ...g, goal: Number(g.goal), floor: g.floor == null ? null : Number(g.floor), secured_start: Number(g.secured_start), new_share: Number(g.new_share), avg_first_sale: Number(g.avg_first_sale), contact_to_lead: Number(g.contact_to_lead), lead_to_prequal: Number(g.lead_to_prequal), prequal_to_sale: Number(g.prequal_to_sale) })) } };
  return cache.data;
}
const bust = () => { cache.at = 0; };

// ---------- sign-in: email + password. Who may sign in:
//   CRM users with a BSI email (pulled through automatically), managers in MANAGER_EMAILS,
//   and anyone the Sales Manager adds to the access list (manager or team viewer).
function whoIs(email, { reps, access }) {
  const rep = reps.find(r => r.active && (r.email || '').toLowerCase() === email) || null;
  const extra = access.find(a => a.email === email) || null;
  const isManager = managers.has(email) || rep?.role === 'manager' || extra?.role === 'manager';
  const canSeeTeam = isManager || extra?.role === 'viewer';
  const allowed = isManager || !!extra || (rep && email.endsWith('@' + ALLOWED_EMAIL_DOMAIN));
  return { rep, extra, isManager, canSeeTeam, allowed };
}

async function auth(req, res, next) {
  try {
    const token = (req.headers.authorization || '').replace(/^Bearer /, '');
    if (!token) return res.status(401).json({ error: 'Please sign in' });
    const { data, error } = await db.auth.getUser(token);
    if (error || !data?.user?.email) return res.status(401).json({ error: 'Please sign in again' });
    const email = data.user.email.toLowerCase();
    const w = whoIs(email, await loadAll());
    if (!w.allowed) return res.status(403).json({ error: 'You do not have access yet. Ask the Sales Manager to add you.' });
    req.user = { email, ...w };
    // Sales Manager "View as": see the app exactly as a rep sees it. Read only.
    const asId = String(req.headers['x-view-as'] || '');
    if (asId && w.isManager) {
      const { reps } = await loadAll();
      const rep = reps.find(r => r.active && r.crm_user_id === asId);
      if (!rep) return res.status(400).json({ error: 'That person is not an active rep' });
      req.user = { email: (rep.email || '').toLowerCase(), rep, extra: null, isManager: false, canSeeTeam: false, allowed: true, viewAs: { id: rep.crm_user_id, name: rep.name, by: email } };
      if (req.method !== 'GET') return res.status(403).json({ error: `You are viewing as ${rep.name}. Nothing can be changed in this view.` });
    }
    next();
  } catch (e) { next(e); }
}

const managerOnly = (req, res, next) => req.user.isManager ? next() : res.status(403).json({ error: 'Sales Manager only' });

// scope = 'me' | 'team' | <crm user id>.
// Performance is public (Dec 2026): everyone signed in sees the team's and each person's figures.
// Private things (work list, plan, review and coaching) use owners(req, scope, { private: true }): reps see only their own.
function owners(req, scope, { private: priv = false } = {}) {
  if (scope === 'me' || !scope) {
    if (!req.user.rep) throw Object.assign(new Error('You have no deals of your own in the CRM'), { status: 400 });
    return [req.user.rep.crm_user_id];
  }
  if (priv && !req.user.canSeeTeam) throw Object.assign(new Error('You can only see your own'), { status: 403 });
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
    email: req.user.email, name: req.user.rep?.name || req.user.extra?.name || req.user.email,
    isManager: req.user.isManager, canSeeTeam: req.user.canSeeTeam,
    crmUserId: req.user.rep?.crm_user_id || null,
    reps: reps.filter(r => r.active).map(r => ({ id: r.crm_user_id, name: r.name })),
    viewAs: req.user.viewAs || null,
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

// Sales trend: invoiced per month this year vs budget vs last year, YTD, top clients, new vs repeat.
app.get('/api/trend', auth, async (req, res, next) => {
  try {
    const data = await loadAll();
    const own = owners(req, req.query.scope || 'me');
    const month = validMonth(req.query.month);
    const year = Number(month.slice(0, 4)), upto = Number(month.slice(5, 7));
    const mine = i => !own || own.includes(i.crm_user_id);
    const amt = i => i.is_credit_note ? -Math.abs(Number(i.amount_excl_vat)) : Number(i.amount_excl_vat);
    const inv = data.invoices.filter(mine);
    const tg = data.targets.filter(t => !own || own.includes(t.crm_user_id));
    const budgetedIds = own || [...new Set(data.targets.filter(t => String(t.month).startsWith(String(year)) && Number(t.budget_zar) > 0).map(t => t.crm_user_id))];
    const budgetedMonth = (y, m) => data.invoices.filter(i => budgetedIds.includes(i.crm_user_id) && String(i.invoice_date).startsWith(`${y}-${String(m).padStart(2, '0')}`)).reduce((a, i) => a + amt(i), 0);
    const sumMonth = (y, m) => inv.filter(i => String(i.invoice_date).startsWith(`${y}-${String(m).padStart(2, '0')}`)).reduce((a, i) => a + amt(i), 0);
    const budMonth = (y, m) => tg.filter(t => String(t.month).startsWith(`${y}-${String(m).padStart(2, '0')}`)).reduce((a, t) => a + Number(t.budget_zar), 0);
    const months = Array.from({ length: 12 }, (_, k) => k + 1).map(m => ({
      month: `${year}-${String(m).padStart(2, '0')}`, invoiced: m <= upto ? sumMonth(year, m) : null, budgeted: m <= upto ? budgetedMonth(year, m) : null, budget: budMonth(year, m), last_year: sumMonth(year - 1, m),
    }));
    const ytd = months.filter((_, k) => k < upto);
    const hasLastYear = data.invoices.some(i => String(i.invoice_date).startsWith(String(year - 1)));
    // clients this year to date
    const key = c => String(c || '').toLowerCase().replace(/\(pty\)|ltd|limited|t\/a.*$|[^a-z0-9 ]/g, '').replace(/\s+/g, ' ').trim();
    const before = new Set(data.invoices.filter(i => String(i.invoice_date) < `${year}-01-01`).map(i => key(i.client)));
    const thisYear = inv.filter(i => String(i.invoice_date) >= `${year}-01-01` && String(i.invoice_date) <= `${month}-31`);
    const byClient = {};
    thisYear.forEach(i => { const k = key(i.client); (byClient[k] ||= { client: i.client, value: 0, invoices: 0 }); byClient[k].value += amt(i); byClient[k].invoices++; });
    const clients = Object.entries(byClient).map(([k, c]) => ({ ...c, repeat: before.has(k) })).sort((a, b) => b.value - a.value);
    const total = clients.reduce((a, c) => a + c.value, 0);
    res.json({
      year, upto: month, months, hasLastYear,
      ytd: { invoiced: ytd.reduce((a, m) => a + m.invoiced, 0), budgeted: ytd.reduce((a, m) => a + m.budgeted, 0), budget: ytd.reduce((a, m) => a + m.budget, 0), last_year: ytd.reduce((a, m) => a + m.last_year, 0) },
      full_year_budget: months.reduce((a, m) => a + m.budget, 0),
      clients: { count: clients.length, total, top: clients.slice(0, 10).map(c => ({ ...c, share: total ? c.value / total : 0 })),
        top5_share: total ? clients.slice(0, 5).reduce((a, c) => a + c.value, 0) / total : 0,
        repeat_value: clients.filter(c => c.repeat).reduce((a, c) => a + c.value, 0), new_value: clients.filter(c => !c.repeat).reduce((a, c) => a + c.value, 0),
        repeat_count: clients.filter(c => c.repeat).length },
    });
  } catch (e) { next(e); }
});

// Forecast: everyone signed in may see the team and each person (agreed Dec 2026).
function forecastOwners(req, scope) {
  if (scope === 'me' || !scope) return req.user.rep ? [req.user.rep.crm_user_id] : null;
  if (scope === 'team') return null;
  return [scope];
}

async function lastSnapshot() {
  const today = saDate().toISOString().slice(0, 10);
  const pick = async before => {
    let q = db.from('forecast_snapshots').select('taken_on').order('taken_on', { ascending: false }).limit(1);
    if (before) q = q.lt('taken_on', today);
    const { data, error } = await q;
    if (error) throw error;
    return data?.[0]?.taken_on || null;
  };
  const day = (await pick(true)) || (await pick(false));
  if (!day) return null;
  const { data, error } = await db.from('forecast_snapshots').select('*').eq('taken_on', day);
  if (error) throw error;
  return { taken_on: day, rows: data || [] };
}

app.get('/api/forecast', auth, async (req, res, next) => {
  try {
    const data = await loadAll();
    const scope = req.query.scope || 'team';
    const own = forecastOwners(req, scope);
    const month = validMonth(req.query.month);
    const result = forecast(data, { owners: own, month });
    const people = data.reps.filter(r => r.active);
    result.people = people.map(r => ({ id: r.crm_user_id, name: r.name }));
    result.me = req.user.rep?.crm_user_id || null;
    if (!own) {
      result.by_person = people.map(r => {
        const f = forecast(data, { owners: [r.crm_user_id], month });
        return { id: r.crm_user_id, name: r.name, this_month: f.next3.months[0], next3: f.next3.totals, year: f.year_view.full };
      }).filter(p => p.year.budget || p.year.expected || p.next3.quoted);
    }
    let snap = null;
    try { snap = await lastSnapshot(); } catch (e) { console.error('snapshot read failed', e.message); }
    result.changes = changes(data, snap, { owners: own });
    result.deals = result.deals.map(d => ({ ...d, url: dealUrl(d.id) }));
    if (result.changes) for (const list of Object.values(result.changes.items)) list.forEach(d => { d.url = dealUrl(d.id); });
    res.json(result);
  } catch (e) { next(e); }
});

// Dashboard: same visibility as the Forecast (everyone sees the team and each person).
app.get('/api/dashboard', auth, async (req, res, next) => {
  try {
    const data = await loadAll();
    const own = forecastOwners(req, req.query.scope || 'team');
    const period = ['month', 'quarter', 'year', 'last12'].includes(req.query.period) ? req.query.period : 'month';
    const result = dashboard(data, { owners: own, period });
    result.people = data.reps.filter(r => r.active).map(r => ({ id: r.crm_user_id, name: r.name }));
    result.me = req.user.rep?.crm_user_id || null;
    result.deals = result.deals.map(d => ({ ...d, url: dealUrl(d.id) }));
    res.json(result);
  } catch (e) { next(e); }
});

// Sales Radar (Nonstop Sales Boom ch. 2): performance is public, so everyone sees the team and each person.
app.get('/api/radar', auth, async (req, res, next) => {
  try {
    const data = await loadAll();
    const base = process.env.CRM_APP_URL || 'https://login.signatureai.co.za';
    const result = radar(data, { owners: forecastOwners(req, req.query.scope || 'team'), dealUrl,
      contactUrl: id => `${base}/v2/location/${process.env.CRM_LOCATION_ID}/contacts/detail/${id}` });
    result.people_all = data.reps.filter(r => r.active).map(r => ({ id: r.crm_user_id, name: r.name }));
    result.me = req.user.rep?.crm_user_id || null;
    res.json(result);
  } catch (e) { next(e); }
});

// Prospecting goals (Nonstop Sales Boom pp50-54). Everyone sees them; the Sales Manager edits.
// Each quarterly review saves a new version; the original stays as it was.
const GOAL_FIELDS = ['goal', 'floor', 'secured_start', 'new_share', 'avg_first_sale', 'contact_to_lead', 'lead_to_prequal', 'prequal_to_sale'];
const latestPlan = (data, year) => (data.goalsPlans || []).filter(g => g.year === year).sort((a, b) => b.version - a.version)[0] || null;

app.get('/api/goals', auth, async (req, res, next) => {
  try {
    const data = await loadAll();
    const year = Number(req.query.year) || new Date().getUTCFullYear() + 1;
    const versions = (data.goalsPlans || []).filter(g => g.year === year).sort((a, b) => a.version - b.version);
    const latest = versions[versions.length - 1] || null;
    const chosen = versions.find(v => v.version === Number(req.query.version)) || latest;
    const people = data.reps.filter(r => r.active).map(r => ({ id: r.crm_user_id, name: r.name }));
    const plan = chosen || { year, version: 0, label: 'New plan', goal: 0, floor: null, secured_start: 0, ...goalsLib.DEFAULTS, shares: {} };
    const n = goalsLib.numbers(plan, chosen ? data : null);
    const a = goalsLib.actuals(plan, data);
    res.json({
      year, plan, exists: !!chosen, is_latest: !!chosen && chosen === latest,
      versions: versions.map(v => ({ version: v.version, label: v.label, created_at: v.created_at, locked_at: v.locked_at })),
      numbers: n, actuals: a, drift: chosen ? goalsLib.drift(plan, n, a) : null, people,
      can: { edit: req.user.isManager },
    });
  } catch (e) { next(e); }
});

app.put('/api/goals', auth, managerOnly, async (req, res, next) => {
  try {
    const b = req.body || {};
    const year = Number(b.year);
    if (!(year >= 2020 && year <= 2100)) return res.status(400).json({ error: 'Year is required' });
    const row = {};
    for (const k of GOAL_FIELDS) {
      if (b[k] === '' || b[k] == null) { if (k === 'floor') row[k] = null; continue; }
      const v = Number(b[k]);
      if (!(v >= 0)) return res.status(400).json({ error: `${k} must be a number` });
      if (['new_share', 'contact_to_lead', 'lead_to_prequal', 'prequal_to_sale'].includes(k) && !(v > 0 && v <= 1)) return res.status(400).json({ error: `${k} must be between 1% and 100%` });
      if (k === 'avg_first_sale' && !(v > 0)) return res.status(400).json({ error: 'Average first sale must be more than zero' });
      row[k] = v;
    }
    if (b.shares) {
      const shares = {};
      for (const [id, v] of Object.entries(b.shares)) { const x = Number(v); if (x > 0) shares[id] = x; }
      const total = Object.values(shares).reduce((s, x) => s + x, 0);
      if (total > 1.0001) return res.status(400).json({ error: 'Shares add up to more than 100%' });
      row.shares = shares;
    }
    const data = await loadAll();
    const latest = latestPlan(data, year);
    const now = new Date().toISOString();
    if (latest && latest.locked_at) return res.status(409).json({ error: 'This plan is locked. Start a quarterly review to change it.' });
    if (latest) {
      const { error } = await db.from('goals_plans').update({ ...row, updated_at: now, updated_by: req.user.email }).eq('id', latest.id);
      if (error) throw error;
    } else {
      const { error } = await db.from('goals_plans').insert({ year, version: 1, label: 'Original', ...goalsLib.DEFAULTS, goal: 0, secured_start: 0, shares: {}, ...row, created_by: req.user.email, updated_by: req.user.email });
      if (error) throw error;
    }
    bust(); res.json({ ok: true });
  } catch (e) { next(e); }
});

app.post('/api/goals/lock', auth, managerOnly, async (req, res, next) => {
  try {
    const data = await loadAll();
    const latest = latestPlan(data, Number(req.body?.year));
    if (!latest) return res.status(404).json({ error: 'Save the plan first' });
    const { error } = await db.from('goals_plans').update({ locked_at: new Date().toISOString(), locked_by: req.user.email }).eq('id', latest.id);
    if (error) throw error;
    bust(); res.json({ ok: true });
  } catch (e) { next(e); }
});

// Unlock: Sales Manager only, and only before the plan year starts (after that, use a quarterly review).
app.post('/api/goals/unlock', auth, managerOnly, async (req, res, next) => {
  try {
    const data = await loadAll();
    const year = Number(req.body?.year);
    const latest = latestPlan(data, year);
    if (!latest || !latest.locked_at) return res.status(400).json({ error: 'This plan is not locked' });
    if (saDate().getUTCFullYear() >= year) return res.status(400).json({ error: `${year} has started. Use a quarterly review to change the plan.` });
    const { error } = await db.from('goals_plans').update({ locked_at: null, locked_by: null, updated_at: new Date().toISOString(), updated_by: req.user.email }).eq('id', latest.id);
    if (error) throw error;
    bust(); res.json({ ok: true });
  } catch (e) { next(e); }
});

app.post('/api/goals/review', auth, managerOnly, async (req, res, next) => {
  try {
    const data = await loadAll();
    const year = Number(req.body?.year);
    const latest = latestPlan(data, year);
    if (!latest || !latest.locked_at) return res.status(400).json({ error: 'Lock the current plan before starting a review' });
    const label = String(req.body?.label || '').trim().slice(0, 60) || `Review ${latest.version}`;
    const copy = Object.fromEntries([...GOAL_FIELDS, 'shares'].map(k => [k, latest[k]]));
    // The review starts from today's secured figure, so won deals aren't counted twice.
    copy.secured_start = goalsLib.numbers(latest, data).team.secured;
    const { error } = await db.from('goals_plans').insert({ year, version: latest.version + 1, label, ...copy, created_by: req.user.email, updated_by: req.user.email });
    if (error) throw error;
    bust(); res.json({ ok: true });
  } catch (e) { next(e); }
});

// Sets each person's monthly targets for the year from the plan's budget (the floor; the goal if no floor),
// x share, spread evenly. The goal stays the stretch that the prospecting activity is planned on.
app.post('/api/goals/targets', auth, managerOnly, async (req, res, next) => {
  try {
    const data = await loadAll();
    const year = Number(req.body?.year);
    const latest = latestPlan(data, year);
    if (!latest) return res.status(404).json({ error: 'Save the plan first' });
    const now = new Date().toISOString();
    const rows = Object.entries(latest.shares || {}).flatMap(([id, share]) => Array.from({ length: 12 }, (_, i) => ({
      crm_user_id: id, month: `${year}-${String(i + 1).padStart(2, '0')}-01`, budget_zar: Math.round((latest.floor || latest.goal) * Number(share) / 12 * 100) / 100, updated_by: req.user.email, updated_at: now })));
    if (!rows.length) return res.status(400).json({ error: 'Give each person a share first' });
    const { error } = await db.from('targets').upsert(rows, { onConflict: 'crm_user_id,month' });
    if (error) throw error;
    bust(); res.json({ ok: true, people: Object.keys(latest.shares).length });
  } catch (e) { next(e); }
});

// Delete a deal (e.g. a test deal) in the CRM and here. Sales Manager only; permanent.
app.post('/api/deals/:id/delete', auth, managerOnly, async (req, res, next) => {
  try {
    const id = String(req.params.id || '');
    if (!/^[A-Za-z0-9_-]{6,64}$/.test(id)) return res.status(400).json({ error: 'Not a deal id' });
    const { data: deal } = await db.from('opportunities').select('id,name').eq('id', id).maybeSingle();
    if (!deal) return res.status(404).json({ error: 'Deal not found' });
    try { await crmApi(`/opportunities/${id}`, {}, { method: 'DELETE' }); }
    catch (e) { if (!/404|not found/i.test(String(e.message))) return res.status(502).json({ error: `The CRM did not delete it: ${e.message}` }); }
    await db.from('opportunity_stage_history').delete().eq('opportunity_id', id);
    await db.from('crm_jobs').delete().eq('opportunity_id', id);
    const { error } = await db.from('opportunities').delete().eq('id', id);
    if (error) throw error;
    console.log(`deal deleted by ${req.user.email}: ${deal.name} (${id})`);
    bust(); res.json({ ok: true, name: deal.name });
  } catch (e) { next(e); }
});

// Expected invoicing: what signed deals and quoted deals (steps 6-7) will invoice, month by month,
// using each deal's billing terms (deposit + monthly instalments). Shows this year and next.
app.get('/api/expected', auth, async (req, res, next) => {
  try {
    const data = await loadAll();
    const own = owners(req, req.query.scope || 'me');
    const month = validMonth(req.query.month);
    const year = Number(month.slice(0, 4));
    const thisMonth = new Date().toISOString().slice(0, 7);
    const mine = data.opps.filter(o => !own || own.includes(o.owner_crm_user_id));
    const signed = mine.filter(o => o.status === 'won');
    const quoted = mine.filter(o => o.status === 'open' && o.stage_order >= 6);
    const repName = Object.fromEntries(data.reps.map(r => [r.crm_user_id, r.name]));
    const byMonth = {};
    const add = (list, key) => list.forEach(o => schedule(o, thisMonth).forEach(x => {
      (byMonth[x.month] ||= { signed: 0, quoted: 0 }); byMonth[x.month][key] += x.amount;
    }));
    add(signed, 'signed'); add(quoted, 'quoted');
    const tg = data.targets.filter(t => !own || own.includes(t.crm_user_id));
    const amt = i => i.is_credit_note ? -Math.abs(Number(i.amount_excl_vat)) : Number(i.amount_excl_vat);
    const months = Array.from({ length: 12 }, (_, k) => `${year}-${String(k + 1).padStart(2, '0')}`).map(m => ({
      month: m, signed: byMonth[m]?.signed || 0, quoted: byMonth[m]?.quoted || 0,
      budget: tg.filter(t => String(t.month).startsWith(m)).reduce((a, t) => a + Number(t.budget_zar), 0),
      invoiced: m <= thisMonth ? data.invoices.filter(i => (!own || own.includes(i.crm_user_id)) && String(i.invoice_date).startsWith(m)).reduce((a, i) => a + amt(i), 0) : null,
    }));
    const yearTotal = (y, key) => Object.entries(byMonth).filter(([m]) => m.startsWith(String(y))).reduce((a, [, v]) => a + v[key], 0);
    const agreements = [...signed, ...quoted].filter(o => (Number(o.instalments) || 1) > 1 && Number(o.deposit_pct ?? 100) < 100).map(o => {
      const sch = schedule(o, thisMonth);
      return { id: o.id, name: o.name, rep: repName[o.owner_crm_user_id] || '', status: o.status === 'won' ? 'Signed' : 'Quoted', value: Number(o.value_zar),
        start: sch[0]?.month, end: sch[sch.length - 1]?.month, deposit_pct: Number(o.deposit_pct), instalments: Number(o.instalments),
        monthly: sch[1]?.amount || 0, first: sch[0]?.amount || 0,
        this_year: sch.filter(x => x.month.startsWith(String(year))).reduce((a, x) => a + x.amount, 0),
        later: sch.filter(x => x.month > `${year}-12`).reduce((a, x) => a + x.amount, 0) };
    }).sort((a, b) => b.value - a.value);
    res.json({ year, months, agreements,
      totals: { signed: yearTotal(year, 'signed'), quoted: yearTotal(year, 'quoted'), budget: months.reduce((a, m) => a + m.budget, 0),
        next_signed: yearTotal(year + 1, 'signed'), next_quoted: yearTotal(year + 1, 'quoted') } });
  } catch (e) { next(e); }
});

app.get('/api/drill', auth, async (req, res, next) => {
  try {
    const data = await loadAll();
    const month = validMonth(req.query.month);
    if (req.query.metric === 'invoiced') {
      const own = owners(req, req.query.scope || 'me');
      const rows = data.invoices.filter(i => String(i.invoice_date).startsWith(month) && (!own || own.includes(i.crm_user_id)))
        .sort((a, b) => String(a.invoice_date).localeCompare(String(b.invoice_date)));
      return res.json(rows.map(i => ({ invoice_number: i.invoice_number, invoice_date: i.invoice_date, client: i.client, programme: i.programme,
        rep: i.rep_name || i.seller_code, status: i.status, amount: i.is_credit_note ? -Math.abs(Number(i.amount_excl_vat)) : Number(i.amount_excl_vat) })));
    }
    // Optional exact range (a week), else the month.
    const iso = v => v && !isNaN(new Date(v)) ? new Date(v) : undefined;
    const range = { from: iso(req.query.from), to: iso(req.query.to) };
    if (!range.from || !range.to) { range.from = undefined; range.to = undefined; }
    const people = drillPeople(data, { owners: owners(req, req.query.scope || 'me'), month, metric: String(req.query.metric || ''), ...range });
    if (people) {
      const rn = Object.fromEntries(data.reps.map(r => [r.crm_user_id, r.name]));
      const loc = process.env.CRM_LOCATION_ID;
      return res.json(people.map(p => ({ ...p, kind: 'person', rep: rn[p.owner] || 'Unassigned',
        url: p.contact_id ? `${process.env.CRM_APP_URL || "https://login.signatureai.co.za"}/v2/location/${loc}/contacts/detail/${p.contact_id}` : null })));
    }
    const list = drill(data, { owners: owners(req, req.query.scope || 'me'), month, metric: String(req.query.metric || ''), ...range });
    const repName = Object.fromEntries(data.reps.map(r => [r.crm_user_id, r.name]));
    res.json(list.map(o => ({
      id: o.id, name: o.name, client: o.company || o.contact_name, rep: repName[o.owner_crm_user_id] || 'Unassigned',
      step: o.stage_order, stage: o.stage_name, status: o.status, value_zar: Number(o.value_zar) || 0,
      quote_number: o.quote_number, quote_file: o.quote_file && /^https?:/.test(o.quote_file) ? o.quote_file : null, next_action: o.next_action, next_action_due: o.next_action_due,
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

app.put('/api/targets/bulk', auth, managerOnly, async (req, res, next) => {
  try {
    const { crm_user_id, year } = req.body || {};
    const amount = Number(req.body?.budget_zar);
    if (!crm_user_id || !/^\d{4}$/.test(String(year)) || !(amount >= 0)) return res.status(400).json({ error: 'Rep, year and amount are required' });
    const now = new Date().toISOString();
    const rows = Array.from({ length: 12 }, (_, i) => ({ crm_user_id, month: `${year}-${String(i + 1).padStart(2, '0')}-01`, budget_zar: amount, updated_by: req.user.email, updated_at: now }));
    const { error } = await db.from('targets').upsert(rows, { onConflict: 'crm_user_id,month' });
    if (error) throw error;
    bust(); res.json({ ok: true });
  } catch (e) { next(e); }
});

app.put('/api/overrides', auth, managerOnly, async (req, res, next) => {
  try {
    const { crm_user_id = null, ratio, value } = req.body || {};
    if (!['avg_deal_zar', 'win_rate', 'meetings_per_quote', 'small_avg_deal_zar', 'small_win_rate', 'large_share', 'new_share', 'contact_to_lead', 'lead_to_prequal', 'prequal_to_sale'].includes(ratio)) return res.status(400).json({ error: 'Unknown ratio' });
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

// ---------- who can sign in (Sales Manager)
async function authUsersByEmail() {
  const out = new Map();
  for (let page = 1; ; page++) {
    const { data, error } = await db.auth.admin.listUsers({ page, perPage: 200 });
    if (error) throw error;
    data.users.forEach(u => u.email && out.set(u.email.toLowerCase(), u));
    if (data.users.length < 200) break;
  }
  return out;
}

app.get('/api/access', auth, managerOnly, async (req, res, next) => {
  try {
    const data = await loadAll();
    const users = await authUsersByEmail();
    const people = new Map();
    data.reps.filter(r => r.active && r.email).forEach(r => people.set(r.email.toLowerCase(),
      { email: r.email.toLowerCase(), name: r.name, kind: 'CRM user', role: r.role === 'manager' || managers.has(r.email.toLowerCase()) ? 'Sales Manager' : 'Rep', removable: false }));
    data.access.forEach(a => people.set(a.email, {
      email: a.email, name: a.name, kind: people.has(a.email) ? 'CRM user' : 'Added', role: a.role === 'manager' ? 'Sales Manager' : 'Team view', removable: true }));
    res.json([...people.values()].map(p => ({ ...p, lastSignIn: users.get(p.email)?.last_sign_in_at || null, hasAccount: users.has(p.email) }))
      .sort((a, b) => a.name.localeCompare(b.name)));
  } catch (e) { next(e); }
});

app.put('/api/access', auth, managerOnly, async (req, res, next) => {
  try {
    const email = String(req.body?.email || '').trim().toLowerCase();
    const name = String(req.body?.name || '').trim();
    const role = req.body?.role === 'manager' ? 'manager' : 'viewer';
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || !name) return res.status(400).json({ error: 'Name and a valid email are required' });
    const { error } = await db.from('access_list').upsert({ email, name, role, added_by: req.user.email });
    if (error) throw error;
    bust(); res.json({ ok: true });
  } catch (e) { next(e); }
});

app.delete('/api/access/:email', auth, managerOnly, async (req, res, next) => {
  try {
    const email = req.params.email.toLowerCase();
    if (email === req.user.email) return res.status(400).json({ error: 'You cannot remove yourself' });
    const { error } = await db.from('access_list').delete().eq('email', email);
    if (error) throw error;
    bust(); res.json({ ok: true });
  } catch (e) { next(e); }
});

app.post('/api/access/password', auth, managerOnly, async (req, res, next) => {
  try {
    const email = String(req.body?.email || '').trim().toLowerCase();
    const password = String(req.body?.password || '');
    if (password.length < 8) return res.status(400).json({ error: 'Password must be at least 8 characters' });
    if (!whoIs(email, await loadAll()).allowed) return res.status(400).json({ error: 'Add this person first' });
    const existing = (await authUsersByEmail()).get(email);
    const { error } = existing
      ? await db.auth.admin.updateUserById(existing.id, { password, email_confirm: true })
      : await db.auth.admin.createUser({ email, password, email_confirm: true });
    if (error) throw error;
    res.json({ ok: true });
  } catch (e) { next(e); }
});

// ---------- data: CRM refresh status, invoices, sales person codes (Sales Manager)
app.get('/api/data-status', auth, managerOnly, async (req, res, next) => {
  try {
    const data = await loadAll();
    const inv = data.invoices;
    const amt = i => i.is_credit_note ? -Math.abs(Number(i.amount_excl_vat)) : Number(i.amount_excl_vat);
    const latest = inv.reduce((a, i) => (!a || i.loaded_at > a.loaded_at ? i : a), null);
    const dates = inv.map(i => String(i.invoice_date)).sort();
    const year = String(new Date().getUTCFullYear());
    res.json({
      deals: data.opps.length, lastSync: data.lastSync, crm: funnelStatus(),
      funnel: { contacts: data.prospects.length, meetings: data.events.length, attempts: data.touches.length },
      invoices: { count: inv.length, total: inv.reduce((a, i) => a + amt(i), 0), from: dates[0], to: dates[dates.length - 1], loaded_at: latest?.loaded_at, source_file: latest?.source_file },
      sellers: data.reps.filter(r => r.active).map(r => ({ id: r.crm_user_id, name: r.name, code: r.invoice_code, kind: r.kind,
        ytd: inv.filter(i => i.crm_user_id === r.crm_user_id && String(i.invoice_date).startsWith(year)).reduce((a, i) => a + amt(i), 0) })),
    });
  } catch (e) { next(e); }
});

app.put('/api/reps/:id/code', auth, managerOnly, async (req, res, next) => {
  try {
    const code = String(req.body?.code || '').trim().toUpperCase() || null;
    const { error } = await db.from('reps').update({ invoice_code: code }).eq('crm_user_id', req.params.id);
    if (error) throw Object.assign(new Error(error.code === '23505' ? 'That code is already used by someone else' : error.message), { status: 400 });
    if (code) {
      const rep = (await loadAll()).reps.find(r => r.crm_user_id === req.params.id);
      await db.from('invoices').update({ crm_user_id: req.params.id, rep_name: rep?.name }).eq('seller_code', code);
    }
    bust(); res.json({ ok: true });
  } catch (e) { next(e); }
});

app.post('/api/sellers', auth, managerOnly, async (req, res, next) => {
  try {
    const name = String(req.body?.name || '').trim();
    const code = String(req.body?.code || '').trim().toUpperCase();
    if (!name || !/^[A-Z0-9]{1,6}$/.test(code)) return res.status(400).json({ error: 'Name and a short code (letters) are required' });
    const id = 'seller-' + code.toLowerCase();
    const { error } = await db.from('reps').insert({ crm_user_id: id, name, role: 'rep', active: true, kind: 'seller', invoice_code: code });
    if (error) throw Object.assign(new Error(error.code === '23505' ? 'That code is already used' : error.message), { status: 400 });
    await db.from('invoices').update({ crm_user_id: id, rep_name: name }).eq('seller_code', code);
    bust(); res.json({ ok: true });
  } catch (e) { next(e); }
});

app.post('/api/invoices/import', auth, managerOnly, async (req, res, next) => {
  try {
    const rows = Array.isArray(req.body?.rows) ? req.body.rows : [];
    const file = String(req.body?.file || 'upload').slice(0, 200);
    if (!rows.length || rows.length > 20000) return res.status(400).json({ error: 'No invoice lines received' });
    const { reps } = await loadAll();
    const byCode = Object.fromEntries(reps.filter(r => r.invoice_code).map(r => [r.invoice_code.toUpperCase(), r]));
    const unknown = new Set();
    const now = new Date().toISOString();
    const clean = rows.filter(r => r.invoice_number && /^\d{4}-\d{2}-\d{2}$/.test(r.invoice_date) && Number.isFinite(Number(r.amount_excl_vat))).map(r => {
      const code = String(r.seller_code || '').trim().toUpperCase();
      const rep = byCode[code];
      if (!rep) unknown.add(code || '(none)');
      return { invoice_number: String(r.invoice_number).trim(), invoice_date: r.invoice_date, client: r.client ? String(r.client) : null,
        programme: r.programme ? String(r.programme) : null, amount_excl_vat: Number(r.amount_excl_vat), is_credit_note: !!r.is_credit_note,
        seller_code: code || null, status: r.status ? String(r.status) : null, rep_name: rep?.name || null, crm_user_id: rep?.crm_user_id || null,
        source_file: file, loaded_at: now };
    });
    for (let i = 0; i < clean.length; i += 500) {
      const { error } = await db.from('invoices').upsert(clean.slice(i, i + 500), { onConflict: 'invoice_number,is_credit_note' });
      if (error) throw error;
    }
    bust(); res.json({ loaded: clean.length, unknownCodes: [...unknown] });
  } catch (e) { next(e); }
});

// ---------- yearly KPI plan: business target (manager), rep commitment, notes, quarter focus, sign-off
const PLAN_RATIOS = ['avg_deal_zar', 'win_rate', 'meetings_per_quote', 'small_avg_deal_zar', 'small_win_rate', 'large_share', 'new_share', 'contact_to_lead', 'lead_to_prequal', 'prequal_to_sale'];
function canSeeRep(req, rep) { return req.user.canSeeTeam || req.user.rep?.crm_user_id === rep; }
function canEditRep(req, rep) { return req.user.isManager || req.user.rep?.crm_user_id === rep; }

async function loadPlan(rep, year) {
  const { data: plan } = await db.from('plans').select('*').eq('crm_user_id', rep).eq('year', year).maybeSingle();
  const { data: months } = plan ? await db.from('plan_months').select('*').eq('plan_id', plan.id) : { data: [] };
  return { plan, months: months || [] };
}

app.get('/api/plan', auth, async (req, res, next) => {
  try {
    const rep = String(req.query.rep || req.user.rep?.crm_user_id || '');
    const year = Number(req.query.year) || new Date().getUTCFullYear() + 1;
    if (!rep || !canSeeRep(req, rep)) return res.status(403).json({ error: 'Not your plan' });
    const data = await loadAll();
    const { plan, months } = await loadPlan(rep, year);
    // Starting point for a new plan: current budgets and the ratios the dashboard uses today.
    const { chooseRatios } = require('./lib/kpi');
    const r = chooseRatios(data, [rep], new Date(Date.UTC(year, 0, 1)), data.overrides);
    const current = Object.fromEntries(PLAN_RATIOS.map(k => [k, r[k].value]));
    const budget = m => data.targets.filter(t => t.crm_user_id === rep && String(t.month).startsWith(`${year}-${String(m).padStart(2, '0')}`)).reduce((a, t) => a + Number(t.budget_zar), 0);
    const repRow = data.reps.find(x => x.crm_user_id === rep);
    // Goals for the year: the budget share is the target (not negotiable); the stretch drives the activity.
    const g = (data.goalsPlans || []).filter(x => x.year === year).sort((a, b) => b.version - a.version)[0] || null;
    const share = g ? Number((g.shares || {})[rep] || 0) : 0;
    const factor = require('./lib/kpi').stretchFactor(data, year);
    const pn = g ? goalsLib.monthlyNeeds(g, [rep]) : null;
    const yearTargets = id => data.targets.filter(t => t.crm_user_id === id && String(t.month).startsWith(`${year}-`)).reduce((a, t) => a + Number(t.budget_zar), 0);
    const ids = g ? Object.keys(g.shares || {}).filter(id => Number(g.shares[id]) > 0) : [];
    const { data: allPlans } = await db.from('plans').select('id,crm_user_id').eq('year', year);
    const { data: allMonths } = allPlans?.length ? await db.from('plan_months').select('plan_id,committed_zar').in('plan_id', allPlans.map(x => x.id)) : { data: [] };
    const commitOf = id => { const pl = (allPlans || []).find(x => x.crm_user_id === id); const ms = pl ? (allMonths || []).filter(x => x.plan_id === pl.id) : []; return ms.length ? ms.reduce((a, x) => a + Number(x.committed_zar || 0), 0) : yearTargets(id); };
    res.json({
      goals: g ? { label: g.label, budget_share: (Number(g.floor) || Number(g.goal)) * share, stretch_share: Number(g.goal) * share, share, factor,
        prospects_month: pn ? pn.prospects : null, leads_month: pn ? pn.leads : null } : null,
      team: g ? { budget: Number(g.floor) || Number(g.goal), stretch: Number(g.goal), business: ids.reduce((a, id) => a + yearTargets(id), 0), committed: ids.reduce((a, id) => a + commitOf(id), 0),
        people: ids.map(id => ({ id, name: data.reps.find(x => x.crm_user_id === id)?.name || id, business: yearTargets(id), committed: commitOf(id), budget_share: (Number(g.floor) || Number(g.goal)) * Number(g.shares[id]) })) } : null,
      rep: { id: rep, name: repRow?.name || rep }, year, exists: !!plan,
      ratios: { ...current, ...(plan?.ratios || {}) },
      quarter_focus: plan?.quarter_focus || ['', '', '', ''],
      months: Array.from({ length: 12 }, (_, k) => {
        const row = months.find(x => x.month === k + 1);
        // Business needs always comes from the targets (set from the Goals budget), so it can't go stale.
        return { month: k + 1, business_zar: budget(k + 1), stretch_zar: budget(k + 1) * factor, committed_zar: Number(row?.committed_zar ?? budget(k + 1)), note: row?.note || '' };
      }),
      signed: { rep: plan?.rep_signed_at ? { at: plan.rep_signed_at, by: plan.rep_signed_by } : null, manager: plan?.manager_signed_at ? { at: plan.manager_signed_at, by: plan.manager_signed_by } : null },
      can: { edit: canEditRep(req, rep), business: req.user.isManager, sign_rep: req.user.rep?.crm_user_id === rep, sign_manager: req.user.isManager },
      updated: plan ? { at: plan.updated_at, by: plan.updated_by } : null,
    });
  } catch (e) { next(e); }
});

app.put('/api/plan', auth, async (req, res, next) => {
  try {
    const { rep, year, months = [], ratios = {}, quarter_focus } = req.body || {};
    if (!rep || !canEditRep(req, rep)) return res.status(403).json({ error: 'Not your plan' });
    const { plan: existing } = await loadPlan(rep, year);
    if (existing?.rep_signed_at && existing?.manager_signed_at) return res.status(400).json({ error: 'This plan is agreed and locked. The Sales Manager can reopen it.' });
    const cleanRatios = Object.fromEntries(PLAN_RATIOS.filter(k => Number(ratios[k]) > 0).map(k => [k, Number(ratios[k])]));
    const row = { crm_user_id: rep, year: Number(year), ratios: cleanRatios, updated_at: new Date().toISOString(), updated_by: req.user.email,
      rep_signed_at: null, rep_signed_by: null, manager_signed_at: null, manager_signed_by: null }; // any change needs fresh sign-off
    if (Array.isArray(quarter_focus)) row.quarter_focus = quarter_focus.slice(0, 4).map(x => String(x || '').slice(0, 300));
    const { data: plan, error } = await db.from('plans').upsert(row, { onConflict: 'crm_user_id,year' }).select().single();
    if (error) throw error;
    const { months: old } = await loadPlan(rep, year);
    const rows = months.filter(m => m.month >= 1 && m.month <= 12).map(m => {
      const prev = old.find(x => x.month === m.month);
      return { plan_id: plan.id, month: m.month,
        business_zar: req.user.isManager ? Number(m.business_zar) || 0 : Number(prev?.business_zar ?? m.business_zar) || 0,
        committed_zar: Number(m.committed_zar) || 0, note: String(m.note || '').slice(0, 300) };
    });
    if (rows.length) { const { error: e2 } = await db.from('plan_months').upsert(rows, { onConflict: 'plan_id,month' }); if (e2) throw e2; }
    // The Sales Manager can shape the business need across the months; that writes the targets.
    if (req.user.isManager) {
      const now = new Date().toISOString();
      const t = months.filter(m => m.month >= 1 && m.month <= 12 && m.business_zar != null).map(m => ({ crm_user_id: rep, month: `${year}-${String(m.month).padStart(2, '0')}-01`, budget_zar: Number(m.business_zar) || 0, updated_by: req.user.email, updated_at: now }));
      if (t.length) { const { error: e3 } = await db.from('targets').upsert(t, { onConflict: 'crm_user_id,month' }); if (e3) throw e3; }
      bust();
    }
    res.json({ ok: true });
  } catch (e) { next(e); }
});

app.post('/api/plan/sign', auth, async (req, res, next) => {
  try {
    const { rep, year, as } = req.body || {};
    const { plan, months } = await loadPlan(rep, year);
    if (!plan) return res.status(400).json({ error: 'Save the plan first' });
    {
      const data = await loadAll();
      const g = (data.goalsPlans || []).filter(x => x.year === Number(year)).sort((a, b) => b.version - a.version)[0];
      const share = g ? Number((g.shares || {})[rep] || 0) : 0;
      if (share > 0) {
        const need = (Number(g.floor) || Number(g.goal)) * share;
        const have = data.targets.filter(t => t.crm_user_id === rep && String(t.month).startsWith(`${year}-`)).reduce((a, t) => a + Number(t.budget_zar), 0);
        if (Math.abs(need - have) > 12) return res.status(400).json({ error: `Business needs add up to R ${Math.round(have).toLocaleString('en-ZA')}, not the budget share of R ${Math.round(need).toLocaleString('en-ZA')}. Fix the months first.` });
      }
    }
    const patch = {};
    if (as === 'rep' && req.user.rep?.crm_user_id === rep) Object.assign(patch, { rep_signed_at: new Date().toISOString(), rep_signed_by: req.user.email });
    else if (as === 'manager' && req.user.isManager) Object.assign(patch, { manager_signed_at: new Date().toISOString(), manager_signed_by: req.user.email });
    else return res.status(403).json({ error: 'You cannot sign this as ' + as });
    const { data: signed, error } = await db.from('plans').update(patch).eq('id', plan.id).select().single();
    if (error) throw error;
    // Both signed: the plan's ratios become the rep's ratios. The target stays the budget (business needs);
    // the commitment is recorded next to it.
    if (signed.rep_signed_at && signed.manager_signed_at) {
      for (const [ratio, value] of Object.entries(signed.ratios || {})) {
        await db.from('ratio_overrides').delete().eq('crm_user_id', rep).eq('ratio', ratio);
        await db.from('ratio_overrides').insert({ crm_user_id: rep, ratio, value, note: `Agreed ${year} plan`, set_by: req.user.email });
      }
      bust();
    }
    res.json({ ok: true, locked: !!(signed.rep_signed_at && signed.manager_signed_at) });
  } catch (e) { next(e); }
});

app.post('/api/plan/reopen', auth, managerOnly, async (req, res, next) => {
  try {
    const { rep, year } = req.body || {};
    const { error } = await db.from('plans').update({ rep_signed_at: null, rep_signed_by: null, manager_signed_at: null, manager_signed_by: null, updated_at: new Date().toISOString(), updated_by: req.user.email })
      .eq('crm_user_id', rep).eq('year', year);
    if (error) throw error;
    res.json({ ok: true });
  } catch (e) { next(e); }
});

// ---------- monthly review: scorecard vs plan, why + actions, follow-up of last month, two sign-offs
const monthIso = m => `${m}-01`;
const prevMonth = m => { const d = new Date(`${m}-01T00:00:00Z`); d.setUTCMonth(d.getUTCMonth() - 1); return d.toISOString().slice(0, 7); };
async function loadReview(rep, m) {
  const { data: review } = await db.from('reviews').select('*').eq('crm_user_id', rep).eq('month', monthIso(m)).maybeSingle();
  const { data: items } = review ? await db.from('review_items').select('*').eq('review_id', review.id).order('position') : { data: [] };
  return { review, items: items || [] };
}

app.get('/api/review', auth, async (req, res, next) => {
  try {
    const rep = String(req.query.rep || req.user.rep?.crm_user_id || '');
    const m = validMonth(req.query.month);
    if (!rep || !canSeeRep(req, rep)) return res.status(403).json({ error: 'Not your review' });
    const data = await loadAll();
    const year = m.slice(0, 4), mm = Number(m.slice(5, 7)), q0 = Math.floor((mm - 1) / 3) * 3 + 1;
    const per = {};
    for (let k = 1; k <= mm; k++) {
      const mk = `${year}-${String(k).padStart(2, '0')}`;
      const c = compute(data, { owners: [rep], month: mk });
      per[mk] = {
        invoiced: [c.measures.invoiced.value, c.measures.invoiced.target],
        signed: [c.activity.won_value_zar, null],
        attempts: [c.finding.attempts, c.finding.need.attempts],
        leads: [c.finding.leads, c.finding.need.leads],
        prequalified: [c.finding.prequalified, c.finding.need.prequalified],
        meetings: [c.measures.meetings.value, c.measures.meetings.target],
        client_meetings: [c.measures.meetings.client, null],
        proposals: [c.measures.proposals.value, c.measures.proposals.target],
        small_quotes: [c.measures.small_quotes.value, c.measures.small_quotes.target],
        added: [c.activity.new_opportunities, null],
      };
      if (mk === m) per.current = c;
    }
    const keys = Object.keys(per).filter(k => k !== 'current');
    const agg = list => Object.fromEntries(['invoiced', 'signed', 'attempts', 'leads', 'prequalified', 'meetings', 'client_meetings', 'proposals', 'small_quotes', 'added'].map(kpi =>
      [kpi, list.reduce((a, mk) => [a[0] + per[mk][kpi][0], per[mk][kpi][1] == null ? null : (a[1] || 0) + per[mk][kpi][1]], [0, null])]));
    const c = per.current;
    const { review, items } = await loadReview(rep, m);
    const prev = await loadReview(rep, prevMonth(m));
    const repRow = data.reps.find(x => x.crm_user_id === rep);
    res.json({
      rep: { id: rep, name: repRow?.name || rep }, month: m, quarter: `Q${Math.floor((mm - 1) / 3) + 1} ${year}`,
      score: { month: agg([m]), quarter: agg(keys.filter(k => Number(k.slice(5)) >= q0)), year: agg(keys) },
      coverage: c.measures.coverage, stale: c.warnings.stale, discovery_old: c.warnings.discovery_over_30_days, ratios: c.ratios,
      review: review ? { rep_comment: review.rep_comment || '', manager_comment: review.manager_comment || '', updated: { at: review.updated_at, by: review.updated_by } } : null,
      items, prev_items: prev.items, prev_month: prevMonth(m),
      signed: { rep: review?.rep_signed_at ? { at: review.rep_signed_at, by: review.rep_signed_by } : null, manager: review?.manager_signed_at ? { at: review.manager_signed_at, by: review.manager_signed_by } : null },
      can: { edit: canEditRep(req, rep), manager: req.user.isManager, sign_rep: req.user.rep?.crm_user_id === rep, sign_manager: req.user.isManager },
    });
  } catch (e) { next(e); }
});

app.put('/api/review', auth, async (req, res, next) => {
  try {
    const { rep, month, rep_comment, manager_comment, items = [], prev_items = [] } = req.body || {};
    const m = validMonth(month);
    if (!rep || !canEditRep(req, rep)) return res.status(403).json({ error: 'Not your review' });
    const { review: existing } = await loadReview(rep, m);
    if (existing?.rep_signed_at && existing?.manager_signed_at) return res.status(400).json({ error: 'This review is signed and locked. The Sales Manager can reopen it.' });
    const row = { crm_user_id: rep, month: monthIso(m), updated_at: new Date().toISOString(), updated_by: req.user.email,
      rep_signed_at: null, rep_signed_by: null, manager_signed_at: null, manager_signed_by: null,
      rep_comment: String(rep_comment ?? existing?.rep_comment ?? '').slice(0, 2000) };
    row.manager_comment = req.user.isManager ? String(manager_comment || '').slice(0, 2000) : (existing?.manager_comment || null);
    const { data: review, error } = await db.from('reviews').upsert(row, { onConflict: 'crm_user_id,month' }).select().single();
    if (error) throw error;
    await db.from('review_items').delete().eq('review_id', review.id);
    const clean = items.slice(0, 50).map((it, i) => ({ review_id: review.id, position: i,
      kpi: String(it.kpi || '').slice(0, 60) || null, reason: String(it.reason || '').slice(0, 120) || null, note: String(it.note || '').slice(0, 500) || null,
      action: String(it.action || '').slice(0, 500) || null, owner: ['rep', 'manager', 'team'].includes(it.owner) ? it.owner : 'rep',
      due: /^\d{4}-\d{2}-\d{2}$/.test(it.due || '') ? it.due : null, status: ['open', 'done', 'not_done', 'carried'].includes(it.status) ? it.status : 'open',
      from_item_id: Number(it.from_item_id) || null }));
    if (clean.length) { const { error: e2 } = await db.from('review_items').insert(clean); if (e2) throw e2; }
    // Follow-up on last month's actions.
    const prev = await loadReview(rep, prevMonth(m));
    for (const p of prev_items) {
      if (!prev.items.some(x => x.id === p.id) || !['open', 'done', 'not_done', 'carried'].includes(p.status)) continue;
      await db.from('review_items').update({ status: p.status }).eq('id', p.id);
    }
    res.json({ ok: true });
  } catch (e) { next(e); }
});

app.post('/api/review/sign', auth, async (req, res, next) => {
  try {
    const { rep, month, as } = req.body || {};
    const { review } = await loadReview(rep, validMonth(month));
    if (!review) return res.status(400).json({ error: 'Save the review first' });
    const patch = {};
    if (as === 'rep' && req.user.rep?.crm_user_id === rep) Object.assign(patch, { rep_signed_at: new Date().toISOString(), rep_signed_by: req.user.email });
    else if (as === 'manager' && req.user.isManager) Object.assign(patch, { manager_signed_at: new Date().toISOString(), manager_signed_by: req.user.email });
    else return res.status(403).json({ error: 'You cannot sign this as ' + as });
    const { error } = await db.from('reviews').update(patch).eq('id', review.id);
    if (error) throw error;
    res.json({ ok: true });
  } catch (e) { next(e); }
});

app.post('/api/review/reopen', auth, managerOnly, async (req, res, next) => {
  try {
    const { rep, month } = req.body || {};
    const { error } = await db.from('reviews').update({ rep_signed_at: null, rep_signed_by: null, manager_signed_at: null, manager_signed_by: null })
      .eq('crm_user_id', rep).eq('month', monthIso(validMonth(month)));
    if (error) throw error;
    res.json({ ok: true });
  } catch (e) { next(e); }
});

app.post('/api/sync', auth, managerOnly, async (req, res, next) => {
  try { const r = await syncAll(db); bust(); res.json(r); } catch (e) { next(e); }
});

// The rep's work list (contacts tagged prospect, lead or prequalified, still being worked).
app.get('/api/worklist', auth, async (req, res, next) => {
  try {
    const data = await loadAll();
    const rn = Object.fromEntries(data.reps.map(r => [r.crm_user_id, r.name]));
    const base = process.env.CRM_APP_URL || 'https://login.signatureai.co.za';
    res.json(workList(data, owners(req, req.query.scope || 'me', { private: true })).map(r => ({ ...r, rep: rn[r.owner] || 'Unassigned',
      url: `${base}/v2/location/${process.env.CRM_LOCATION_ID}/contacts/detail/${r.contact_id}` })));
  } catch (e) { next(e); }
});

// After a rep's list is cleaned up: tags already on their contacts stay, but stop counting as this month's new work.
app.post('/api/prospects/mark-existing', auth, managerOnly, async (req, res, next) => {
  try {
    let q = db.from('prospects').update({ existing_at: new Date().toISOString() }).not('contact_id', 'is', null);
    if (req.body?.owner) q = q.eq('owner_crm_user_id', String(req.body.owner));
    const { error } = await q;
    if (error) throw error;
    bust();
    res.json({ ok: true });
  } catch (e) { next(e); }
});

app.get('/api/crm-check', auth, managerOnly, async (req, res, next) => {
  try { res.json({ access: await checkAccess(), funnel: funnelStatus() }); } catch (e) { next(e); }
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
  try { if (await runJobs(db)) await new Promise(r => setTimeout(r, 2000)); } catch (e) { console.error('jobs failed', e); }
  try { await syncAll(db); bust(); } catch (e) { /* logged in syncAll */ }
  try { await syncFunnel(db); bust(); } catch (e) { console.error('funnel sync failed', e); }
  try { await weeklySnapshot(); } catch (e) { console.error('forecast snapshot failed', e.message); }
}
// Friday-morning copy of the pipeline (plus a first one as the baseline), for "What changed this week".
async function weeklySnapshot() {
  const { data, error } = await db.from('forecast_snapshots').select('taken_on').order('taken_on', { ascending: false }).limit(1);
  if (error) throw error;
  if (!snapshotDue(data?.[0]?.taken_on || null)) return;
  const { opps } = await loadAll();
  const r = await takeSnapshot(db, opps);
  console.log(`forecast snapshot ${r.taken_on}: ${r.rows} deals`);
}
setTimeout(tick, 5_000);
// On start-up, note in the logs what the CRM key can read (scopes), for setup checks.
setTimeout(async () => {
  try { for (const c of await checkAccess()) console.log(`crm access ${c.label}: ${c.ok ? 'ok ' + JSON.stringify(c.sample).slice(0, 1500) : 'NO ' + c.error}`); }
  catch (e) { console.error('crm access check failed', e.message); }
}, 3_000);
// Tag clean-up check: contacts per tag (TAG_AUDIT = comma-separated tag names).
if (process.env.TAG_AUDIT) setTimeout(async () => {
  const r = await tagCounts(process.env.TAG_AUDIT.split(',').map(t => t.trim()).filter(Boolean));
  for (const [t, v] of Object.entries(r)) console.log(`tag audit "${t}": ${v.error ? 'ERROR ' + v.error : v.count + ' contacts, e.g. ' + v.sample.join('; ')}`);
}, 8_000);
setInterval(tick, every);
