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

async function api(path, params = {}) {
  const { token } = cfg();
  const url = new URL(BASE + path);
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null) url.searchParams.set(k, v);
  for (let attempt = 0; attempt < 4; attempt++) {
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${token}`, Version: VERSION, Accept: 'application/json' },
    });
    if (res.status === 429 || res.status >= 500) {
      await new Promise(r => setTimeout(r, 1000 * (attempt + 1)));
      continue;
    }
    if (!res.ok) {
      const body = await res.text();
      throw new Error(`CRM ${res.status} on ${path}: ${body.slice(0, 300)}`);
    }
    return res.json();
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
  return f.fieldValueString ?? f.fieldValue ?? f.value ?? null;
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
      const { data: existing } = await db.from('reps').select('crm_user_id');
      const known = new Set((existing || []).map(r => r.crm_user_id));
      const fresh = users.filter(u => !known.has(u.crm_user_id));
      if (fresh.length) await db.from('reps').insert(fresh);
      for (const u of users.filter(u => known.has(u.crm_user_id))) {
        await db.from('reps').update({ name: u.name, email: u.email, active: u.active }).eq('crm_user_id', u.crm_user_id);
      }
      await mergeSellers(db, users);
    }

    const rows = opps.map(o => {
      const st = stageById[o.pipelineStageId] || {};
      return {
        id: o.id,
        name: o.name,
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
        next_action: fieldValue(o, fields.nextAction),
        next_action_due: toDate(fieldValue(o, fields.nextActionDue)),
        close_date: toDate(o.forecastCloseDate || o.expectedCloseDate),
        lost_reason: o.lostReasonId ? (o.lostReason?.name || o.lostReasonId) : null,
        created_at: o.createdAt || null,
        updated_at: o.updatedAt || null,
        last_stage_change_at: o.lastStageChangeAt || o.updatedAt || o.createdAt || null,
        synced_at: new Date().toISOString(),
      };
    });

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
    return { deals: rows.length, stageChanges: changes, stages };
  } catch (e) {
    await db.from('sync_runs').update({ finished_at: new Date().toISOString(), error: String(e.message || e) }).eq('id', runId);
    log.error?.('sync failed', e);
    throw e;
  }
}

function dealUrl(id) {
  const { locationId } = cfg();
  return `https://app.gohighlevel.com/v2/location/${locationId}/opportunities/${id}`;
}

// A sales person added by hand (invoices only) who later becomes a CRM user with the same
// email: move their invoice code, invoices, targets and ratio overrides to the CRM user.
async function mergeSellers(db, users) {
  const { data: sellers } = await db.from('reps').select('*').eq('kind', 'seller').eq('active', true).not('email', 'is', null);
  for (const s of sellers || []) {
    const u = users.find(x => (x.email || '').toLowerCase() === s.email.toLowerCase());
    if (!u) continue;
    const to = u.crm_user_id;
    await db.from('reps').update({ invoice_code: null, active: false }).eq('crm_user_id', s.crm_user_id);
    await db.from('reps').update({ invoice_code: s.invoice_code, role: s.role }).eq('crm_user_id', to);
    await db.from('invoices').update({ crm_user_id: to, rep_name: u.name }).eq('crm_user_id', s.crm_user_id);
    const { data: tg } = await db.from('targets').select('*').eq('crm_user_id', s.crm_user_id);
    if (tg?.length) {
      await db.from('targets').upsert(tg.map(({ id, ...t }) => ({ ...t, crm_user_id: to })), { onConflict: 'crm_user_id,month' });
      await db.from('targets').delete().eq('crm_user_id', s.crm_user_id);
    }
    await db.from('ratio_overrides').update({ crm_user_id: to }).eq('crm_user_id', s.crm_user_id);
    console.log(`merged sales person ${s.name} into CRM user ${u.name}`);
  }
}

module.exports = { syncAll, dealUrl, getStages };
