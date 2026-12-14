// CRM client + sync. Reads the BSI Sales FY27 pipeline, its stages, the users
// and the opportunity custom fields, and mirrors them into Supabase.
// Stage history is recorded the first time we see a deal in a stage, so the
// dashboard can count "deals that reached step X in month M".

const BASE = 'https://services.leadconnectorhq.com';
const VERSION = '2021-07-28';

function cfg() {
  const token = process.env.CRM_TOKEN;
  const locationId = process.env.CRM_LOCATION_ID;
  const pipelineId = process.env.CRM_PIPELINE_ID;
  if (!token || !locationId || !pipelineId) {
    throw new Error('CRM_TOKEN, CRM_LOCATION_ID and CRM_PIPELINE_ID must be set');
  }
  return { token, locationId, pipelineId };
}

async function api(path, params = {}, { method = 'GET', body } = {}) {
  const { token } = cfg();
  const url = new URL(BASE + path);
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null) url.searchParams.set(k, v);
  for (let attempt = 0; attempt < 4; attempt++) {
    const res = await fetch(url, {
      method,
      headers: { Authorization: `Bearer ${token}`, Version: VERSION, Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (res.status === 429 || res.status >= 500) {
      await new Promise(r => setTimeout(r, 1000 * (attempt + 1)));
      continue;
    }
    if (!res.ok) {
      const body = await res.text();
      throw new Error(`CRM ${res.status} on ${path}: ${body.slice(0, 300)}`);
    }
    const text = await res.text();
    return text ? JSON.parse(text) : {};
  }
  throw new Error(`CRM kept failing on ${path}`);
}

async function getStages() {
  const { locationId, pipelineId } = cfg();
  const data = await api('/opportunities/pipelines', { locationId });
  const p = (data.pipelines || []).find(x => x.id === pipelineId);
  if (!p) throw new Error(`Pipeline ${pipelineId} not found`);
  // Order by the pipeline's own position; step numbers 1..8.
  const stages = [...p.stages].sort((a, b) => (a.position ?? 0) - (b.position ?? 0));
  return stages.map((s, i) => ({ id: s.id, name: s.name, order: i + 1 }));
}

async function getUsers() {
  const { locationId } = cfg();
  const data = await api('/users/', { locationId });
  return (data.users || []).map(u => ({
    crm_user_id: u.id,
    name: [u.firstName, u.lastName].filter(Boolean).join(' ') || u.name || u.email,
    email: (u.email || '').toLowerCase(),
    active: !u.deleted,
  }));
}

async function getOpportunityFieldIds() {
  const { locationId } = cfg();
  const data = await api(`/locations/${locationId}/customFields`, { model: 'opportunity' });
  const byName = {};
  for (const f of data.customFields || []) byName[(f.name || '').trim().toLowerCase()] = f.id;
  return {
    quoteNumber: byName['quote number'],
    quotePdf: byName['quote (pdf)'] || byName['quote pdf'] || byName['quote document'],
    billingStart: byName['billing start'],
    closeDate: byName['forecast expected close date'] || byName['close date'],
    depositPct: byName['deposit %'] || byName['deposit'],
    instalments: byName['instalments'] || byName['installments'],
    nextAction: byName['next action'],
    nextActionDue: byName['next action due'],
  };
}

async function getOpportunities() {
  const { locationId, pipelineId } = cfg();
  const out = [];
  let page = 1;
  // 100 per page; stop when a page comes back short.
  for (;;) {
    const data = await api('/opportunities/search', {
      location_id: locationId, pipeline_id: pipelineId, status: 'all', limit: 100, page,
    });
    const batch = data.opportunities || [];
    out.push(...batch);
    if (batch.length < 100) break;
    page += 1;
    if (page > 200) break; // 20,000 deals: far beyond BSI's volume, guards against loops
  }
  return out;
}

function fieldValue(opp, id) {
  if (!id) return null;
  const f = (opp.customFields || []).find(c => c.id === id);
  if (!f) return null;
  return f.fieldValueString ?? f.fieldValueNumber ?? f.fieldValueDate ?? f.fieldValue ?? f.value
    ?? (Array.isArray(f.fieldValueArray) && f.fieldValueArray.length ? f.fieldValueArray[0] : null);
}

// File-upload fields come back in a few shapes; return the first file URL, or null if empty.
function fileUrl(opp, id) {
  if (!id) return null;
  const f = (opp.customFields || []).find(c => c.id === id);
  if (!f) return null;
  const v = f.fieldValueFiles ?? f.fieldValue ?? f.value ?? null;
  if (!v || (typeof v === 'object' && !Object.keys(v).length)) return null;
  const m = JSON.stringify(v).match(/https?:[^"\\]+/);
  return m ? m[0] : (typeof v === 'string' && v.trim() ? v.trim() : 'attached');
}

// Quote numbers: when a quote PDF is attached and Quote Number is empty, give the deal the
// owner's next number, e.g. GD-2026-015 (invoice code or initials, year, running number).
async function autoNumberQuotes(db, rows, fields, log) {
  if (!fields.quotePdf || !fields.quoteNumber) return 0;
  const todo = rows.filter(r => r.quote_file && !(r.quote_number || '').trim() && r.owner_crm_user_id);
  if (!todo.length) return 0;
  const { data: reps } = await db.from('reps').select('crm_user_id,name,invoice_code');
  const year = new Date(Date.now() + 2 * 3600e3).getUTCFullYear(); // SAST
  const { data: used } = await db.from('opportunities').select('quote_number').like('quote_number', `%-${year}-%`);
  const taken = [...(used || []).map(u => u.quote_number), ...rows.map(r => r.quote_number)].filter(Boolean);
  let done = 0;
  for (const r of todo.sort((a, b) => String(a.updated_at).localeCompare(String(b.updated_at)))) {
    const rep = (reps || []).find(x => x.crm_user_id === r.owner_crm_user_id);
    const prefix = (rep?.invoice_code || (rep?.name || 'XX').split(/\s+/).map(w => w[0]).join('').slice(0, 3)).toUpperCase();
    const re = new RegExp(`^${prefix}-${year}-(\\d+)$`);
    const next = Math.max(0, ...taken.map(q => Number((String(q).match(re) || [])[1] || 0))) + 1;
    const number = `${prefix}-${year}-${String(next).padStart(3, '0')}`;
    try {
      await api(`/opportunities/${r.id}`, {}, { method: 'PUT', body: { customFields: [{ id: fields.quoteNumber, field_value: number }] } });
      r.quote_number = number; taken.push(number); done++;
      log.info?.(`quote number ${number} given to ${r.name}`);
    } catch (e) {
      log.error?.(`could not set quote number on ${r.name}: ${e.message}`);
      if (/401|403/.test(e.message)) break; // token lacks "Edit Opportunities": stop trying this run
    }
  }
  return done;
}

function numOrNull(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(String(v).replace(/[^\d.]/g, ''));
  return Number.isFinite(n) ? n : null;
}

function toDate(v) {
  if (!v) return null;
  const d = new Date(typeof v === 'number' ? v : String(v));
  return isNaN(d) ? null : d.toISOString().slice(0, 10);
}

async function syncAll(db, log = console) {
  const run = await db.from('sync_runs').insert({}).select().single();
  const runId = run.data?.id;
  try {
    const [stages, users, fields, opps] = await Promise.all([
      getStages(), getUsers(), getOpportunityFieldIds(), getOpportunities(),
    ]);
    const stageById = Object.fromEntries(stages.map(s => [s.id, s]));

    // Reps: insert new users, refresh names/emails, never overwrite role.
    if (users.length) {
      await mergeSellers(db, users);
      const { data: existing } = await db.from('reps').select('crm_user_id');
      const known = new Set((existing || []).map(r => r.crm_user_id));
      const fresh = users.filter(u => !known.has(u.crm_user_id));
      if (fresh.length) { const { error } = await db.from('reps').insert(fresh); if (error) throw new Error('adding CRM users: ' + error.message); }
      for (const u of users.filter(u => known.has(u.crm_user_id))) {
        await db.from('reps').update({ name: u.name, email: u.email, active: u.active }).eq('crm_user_id', u.crm_user_id);
      }
    }

    const rows = opps.map(o => {
      const st = stageById[o.pipelineStageId] || {};
      return {
        id: o.id,
        name: o.name,
        contact_id: o.contactId || o.contact?.id || null,
        contact_name: o.contact?.name || null,
        company: o.contact?.companyName || null,
        pipeline_id: o.pipelineId,
        stage_id: o.pipelineStageId,
        stage_name: st.name || null,
        stage_order: st.order || null,
        status: o.status,
        value_zar: Number(o.monetaryValue || 0),
        owner_crm_user_id: o.assignedTo || null,
        quote_number: fieldValue(o, fields.quoteNumber),
        quote_file: fileUrl(o, fields.quotePdf),
        billing_start: toDate(fieldValue(o, fields.billingStart)),
        deposit_pct: numOrNull(fieldValue(o, fields.depositPct)),
        instalments: numOrNull(fieldValue(o, fields.instalments)) ? Math.round(numOrNull(fieldValue(o, fields.instalments))) : null,
        next_action: fieldValue(o, fields.nextAction),
        next_action_due: toDate(fieldValue(o, fields.nextActionDue)),
        close_date: toDate(o.forecastExpectedCloseDate) || toDate(fieldValue(o, fields.closeDate)),
        lost_reason: o.lostReasonId ? (o.lostReason?.name || o.lostReasonId) : null,
        created_at: o.createdAt || null,
        updated_at: o.updatedAt || null,
        last_stage_change_at: o.lastStageChangeAt || o.updatedAt || o.createdAt || null,
        last_status_change_at: o.lastStatusChangeAt || null,
        source: o.source || null,
        synced_at: new Date().toISOString(),
      };
    });

    const numbered = await autoNumberQuotes(db, rows, fields, log);

    for (let i = 0; i < rows.length; i += 500) {
      const { error } = await db.from('opportunities').upsert(rows.slice(i, i + 500));
      if (error) throw error;
    }

    // Stage history: one row per (deal, stage, status) the first time we see it.
    // A deal that jumps ahead (e.g. straight to Decision) is recorded as having
    // passed every earlier step too, so "reached step X" counts stay complete.
    const nameByOrder = Object.fromEntries(stages.map(s => [s.order, s.name]));
    const history = [];
    for (const r of rows.filter(r => r.stage_order)) {
      const when = r.last_stage_change_at || new Date().toISOString();
      for (let k = 1; k <= r.stage_order; k++) {
        history.push({
          opportunity_id: r.id,
          owner_crm_user_id: r.owner_crm_user_id,
          stage_name: nameByOrder[k] || r.stage_name,
          stage_order: k,
          status: k === r.stage_order ? r.status : 'open',
          value_zar: r.value_zar,
          entered_at: when,
        });
      }
    }
    let changes = 0;
    for (let i = 0; i < history.length; i += 500) {
      const { data, error } = await db.from('opportunity_stage_history')
        .upsert(history.slice(i, i + 500), { onConflict: 'opportunity_id,stage_order,status', ignoreDuplicates: true })
        .select('id');
      if (error) throw error;
      changes += (data || []).length;
    }

    await db.from('sync_runs').update({
      finished_at: new Date().toISOString(), opportunities_seen: rows.length, stage_changes: changes,
    }).eq('id', runId);
    log.info?.(`sync ok: ${rows.length} deals, ${changes} new stage entries`);
    return { deals: rows.length, stageChanges: changes, quotesNumbered: numbered, stages };
  } catch (e) {
    await db.from('sync_runs').update({ finished_at: new Date().toISOString(), error: String(e.message || e) }).eq('id', runId);
    log.error?.('sync failed', e);
    throw e;
  }
}

// Job list for one-off CRM changes (e.g. moving requalified deals into BSI Sales FY27).
// Rows are added to crm_jobs; each refresh applies the pending ones and records the result.
async function runJobs(db, log = console) {
  const { data: jobs } = await db.from('crm_jobs').select('*').eq('status', 'pending').order('id').limit(100);
  if (!jobs?.length) return 0;
  const { locationId, pipelineId } = cfg();
  const stages = await getStages();
  const fieldsRaw = (await api(`/locations/${locationId}/customFields`, { model: 'opportunity' })).customFields || [];
  const field = name => fieldsRaw.find(f => (f.name || '').trim().toLowerCase().startsWith(name.toLowerCase()));
  let done = 0;
  for (const j of jobs) {
    try {
      const p = j.payload || {};
      let body;
      if (j.kind === 'status') body = { status: p.status };
      else {
        const st = stages.find(x => x.order === Number(p.stage_order));
        if (!st) throw new Error('no stage ' + p.stage_order);
        const cf = [];
        const exact = n => fieldsRaw.find(f => (f.name || '').trim().toLowerCase() === n);
        const put = (f, value) => { if (f && value !== undefined && value !== null && value !== '') cf.push({ id: f.id, field_value: value }); };
        put(exact('next action'), p.next_action);
        put(exact('next action due'), p.next_action_due);
        put(exact('forecast expected close date'), p.close_date);
        put(field('mad - money'), p.money); put(field('mad - authority'), p.authority); put(field('mad - desire'), p.desire);
        const fixed = cf;
        body = { pipelineId, pipelineStageId: st.id, status: p.status || 'open', monetaryValue: Number(p.value) || 0, customFields: fixed };
      }
      await api(`/opportunities/${j.opportunity_id}`, {}, { method: 'PUT', body });
      await db.from('crm_jobs').update({ status: 'done', result: 'ok', done_at: new Date().toISOString() }).eq('id', j.id);
      done++;
    } catch (e) {
      await db.from('crm_jobs').update({ status: 'failed', result: String(e.message).slice(0, 500), done_at: new Date().toISOString() }).eq('id', j.id);
      log.error?.(`crm job ${j.id} failed: ${e.message}`);
    }
  }
  log.info?.(`crm jobs: ${done} of ${jobs.length} done`);
  return done;
}

// What the CRM key can read. Shown on Settings > Data so missing scopes are obvious.
async function checkAccess() {
  const { locationId } = cfg();
  const tryIt = async (label, fn) => {
    try { const d = await fn(); return { label, ok: true, sample: d }; }
    catch (e) { return { label, ok: false, error: String(e.message).slice(0, 300) }; }
  };
  return Promise.all([
    tryIt('tags', async () => ((await api(`/locations/${locationId}/tags`)).tags || []).map(t => t.name)),
    tryIt('calendars', async () => ((await api('/calendars/', { locationId })).calendars || []).map(c => ({ id: c.id, name: c.name }))),
    tryIt('contacts', async () => {
      const d = await api('/contacts/search', {}, { method: 'POST', body: { locationId, pageLimit: 2, page: 1 } });
      return { total: d.total, keys: Object.keys((d.contacts || [])[0] || {}) };
    }),
    tryIt('conversations', async () => {
      const d = await api('/conversations/search', { locationId, limit: 1 });
      return { total: d.total, keys: Object.keys((d.conversations || [])[0] || {}) };
    }),
  ]);
}

function dealUrl(id) {
  const { locationId } = cfg();
  return `${process.env.CRM_APP_URL || "https://login.signatureai.co.za"}/v2/location/${locationId}/opportunities/${id}`;
}

// A sales person added by hand (invoices only) who later becomes a CRM user with the same
// email: move their invoice code, invoices, targets, plans, reviews, ratio overrides and goal
// shares to the CRM user. Runs BEFORE new CRM users are inserted, because the hand-added row
// holds the same email (unique) and would block the insert. Picks up inactive sellers too, so
// a merge that failed half-way heals on the next sync.
async function mergeSellers(db, users) {
  const { data: sellers } = await db.from('reps').select('*').eq('kind', 'seller').not('email', 'is', null);
  for (const s of sellers || []) {
    const u = users.find(x => (x.email || '').toLowerCase() === s.email.toLowerCase());
    if (!u) continue;
    const from = s.crm_user_id, to = u.crm_user_id;
    const must = async (q, what) => { const { error } = await q; if (error) throw new Error(`merge ${s.name}: ${what}: ${error.message}`); };
    // Invoice code: the seller's own, or (if an earlier failed merge cleared it) the code on their invoices.
    let code = s.invoice_code;
    if (!code) {
      const { data: inv } = await db.from('invoices').select('seller_code').eq('crm_user_id', from).not('seller_code', 'is', null).limit(1);
      code = inv?.[0]?.seller_code || null;
    }
    await must(db.from('reps').update({ email: null, invoice_code: null, active: false }).eq('crm_user_id', from), 'retire seller');
    const { data: have } = await db.from('reps').select('crm_user_id').eq('crm_user_id', to);
    if (!have?.length) await must(db.from('reps').insert({ ...u, role: s.role }), 'add CRM user');
    await must(db.from('reps').update({ name: u.name, email: u.email, active: u.active, role: s.role, ...(code ? { invoice_code: code } : {}) }).eq('crm_user_id', to), 'update CRM user');
    await must(db.from('invoices').update({ crm_user_id: to, rep_name: u.name }).eq('crm_user_id', from), 'move invoices');
    const { data: tg } = await db.from('targets').select('*').eq('crm_user_id', from);
    if (tg?.length) {
      await must(db.from('targets').upsert(tg.map(({ id, ...t }) => ({ ...t, crm_user_id: to })), { onConflict: 'crm_user_id,month' }), 'move targets');
      await must(db.from('targets').delete().eq('crm_user_id', from), 'clear old targets');
    }
    for (const t of ['ratio_overrides', 'plans', 'reviews']) await must(db.from(t).update({ crm_user_id: to }).eq('crm_user_id', from), `move ${t}`);
    const { data: gp } = await db.from('goals_plans').select('id,shares');
    for (const g of gp || []) {
      if (!g.shares || !(from in g.shares)) continue;
      const { [from]: share, ...rest } = g.shares;
      await must(db.from('goals_plans').update({ shares: { ...rest, [to]: (Number(rest[to]) || 0) + Number(share) } }).eq('id', g.id), 'move goal share');
    }
    console.log(`merged sales person ${s.name} into CRM user ${u.name}`);
  }
}

module.exports = { runJobs, syncAll, dealUrl, getStages, checkAccess, api, cfg };
