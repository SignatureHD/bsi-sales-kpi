// Finding new clients (Nonstop Sales Boom, p54) and meetings, read from the CRM.
//
// Tags on the contact, added by the rep:
//   Prospect      correct person found
//   Lead          real conversation, basic fit, interested  -> deal created at step 1 (Discovery)
//   Prequalified  Money, Authority and Desire confirmed      -> deal moved to step 2 (Prequalification)
//   Not a fit     off the working lists
//   Client        existing client, outside this funnel
// The date a tag is first seen is its date (sync runs every 10 minutes).
// Attempts: emails / WhatsApps / SMS / calls on the contact's conversation in the CRM. That includes
// emails sent from Outlook once the rep's mailbox is synced, and Linkus calls once they log to the CRM.
// "Call..." and "Email..." notes still count for anything not synced (the same contact, rep and day
// is counted once: see dedupeTouches in kpi.js).
// Meetings: CRM calendars named "New meeting" and "Client meeting", plus appointments synced from each
// rep's Outlook calendar (two-way sync) with a contact in this funnel. Internal meetings and personal
// appointments are never stored: no tagged contact, no row.

const { api, cfg, getStages } = require('./crm');

const TAGS = { prospect: 'prospect', lead: 'lead', prequalified: 'prequalified', notFit: 'not a fit', client: 'client' };
const FUNNEL_TAGS = [TAGS.prospect, TAGS.lead, TAGS.prequalified, TAGS.notFit];
// Leverage tags for the Sales Radar: clients who speak for us. Read, never written.
const LEVERAGE_TAGS = ['leverage asked', 'referral given', 'testimonial', 'case study', 'reference', 'key brand'];
const OUT_TYPES = new Set(['TYPE_EMAIL', 'TYPE_WHATSAPP', 'TYPE_SMS', 'TYPE_CALL']);
// Calls logged by a phone system can come through as TYPE_CALL or a custom call type.
const touchKind = t => OUT_TYPES.has(t) ? t.replace('TYPE_', '').toLowerCase() : /CALL/i.test(t || '') ? 'call' : null;
const INTERNAL = /@bsi-institute\.co\.za$/i;
const status = {}; // last result per part, shown on Settings > Data

const lower = a => (a || []).map(t => String(t).trim().toLowerCase());
const text = html => String(html || '').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();

async function pool(items, n, fn) {
  const out = []; let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) { const k = i++; out[k] = await fn(items[k]); }
  }));
  return out;
}

async function contactsWithTag(tag) {
  const { locationId } = cfg();
  const out = [];
  for (let page = 1; page <= 50; page++) {
    const d = await api('/contacts/search', {}, { method: 'POST', body: { locationId, page, pageLimit: 100, filters: [{ field: 'tags', operator: 'eq', value: tag }] } });
    const batch = d.contacts || [];
    out.push(...batch.filter(c => lower(c.tags).includes(tag)));
    if (batch.length < 100) break;
  }
  return out;
}

async function getKv(db, key) {
  const { data } = await db.from('kv').select('value').eq('key', key).maybeSingle();
  return data?.value ?? null;
}
const setKv = (db, key, value) => db.from('kv').upsert({ key, value });

async function syncProspects(db, log) {
  const lists = await Promise.all([
    ...[...FUNNEL_TAGS, TAGS.client].map(t => contactsWithTag(t).catch(e => { throw e; })),
    ...LEVERAGE_TAGS.map(t => contactsWithTag(t).catch(e => { log.warn?.(`tag ${t}: ${e.message}`); return []; })),
  ]);
  const byId = new Map();
  for (const c of lists.flat()) byId.set(c.id, c);
  const { data: known } = await db.from('prospects').select('*');
  const old = new Map((known || []).map(p => [p.contact_id, p]));
  // The first run only records who already carries these tags; it doesn't date them or create deals.
  const baseline = !(await getKv(db, 'funnel_started_at'));
  const now = new Date().toISOString();
  const rows = [];
  for (const c of byId.values()) {
    const tags = lower(c.tags), was = old.get(c.id) || {};
    const has = t => tags.includes(t);
    const stamp = (t, prev) => prev || (has(t) && !baseline && !was.seeded ? now : null);
    const isFunnel = FUNNEL_TAGS.some(has);
    // Client-tagged contacts are kept too: the Sales Radar's Leverage state works with them.
    const tagDates = { ...(was.tag_dates || {}) };
    for (const t of LEVERAGE_TAGS) if (has(t) && !tagDates[t]) tagDates[t] = now;
    rows.push({
      contact_id: c.id,
      name: [c.firstName, c.lastName].filter(Boolean).join(' ') || c.contactName || c.email || c.phone || 'No name',
      company: c.companyName || null,
      owner_crm_user_id: c.assignedTo || was.owner_crm_user_id || null,
      tags: tags.filter(t => FUNNEL_TAGS.includes(t) || LEVERAGE_TAGS.includes(t) || t === TAGS.client || t === 'inbound'),
      prospect_at: stamp(TAGS.prospect, was.prospect_at),
      lead_at: stamp(TAGS.lead, was.lead_at),
      prequalified_at: stamp(TAGS.prequalified, was.prequalified_at),
      not_fit_at: has(TAGS.notFit) ? (was.not_fit_at || now) : null,
      is_client: has(TAGS.client),
      inbound: tags.includes('inbound'),
      seeded: baseline || !!was.seeded,
      opportunity_id: was.opportunity_id || null,
      last_touch_at: was.last_touch_at || null,
      tag_dates: tagDates,
      synced_at: now,
    });
  }
  for (let i = 0; i < rows.length; i += 500) {
    const { error } = await db.from('prospects').upsert(rows.slice(i, i + 500));
    if (error) throw error;
  }
  // Contacts that no longer carry any of these tags (tag removed, or contact deleted) drop off the work list.
  const gone = (known || []).filter(p => !byId.has(p.contact_id) && (p.tags || []).length).map(p => p.contact_id);
  for (let i = 0; i < gone.length; i += 200) await db.from('prospects').update({ tags: [] }).in('contact_id', gone.slice(i, i + 200));
  if (baseline) { await setKv(db, 'funnel_started_at', now); log.info?.(`funnel baseline: ${rows.length} contacts already tagged`); }
  return rows;
}

// Lead -> deal at step 1; Prequalified -> step 2. Never moves a deal backwards, never touches seeded contacts.
async function linkDeals(db, rows, log) {
  const { locationId, pipelineId } = cfg();
  const stages = await getStages();
  const step = n => stages.find(s => s.order === n);
  const { data: opps } = await db.from('opportunities').select('id,contact_id,status,stage_order,name').eq('pipeline_id', pipelineId);
  let made = 0, moved = 0;
  for (const p of rows.filter(r => !r.seeded && (r.lead_at || r.prequalified_at) && !r.not_fit_at && !r.is_client)) {
    try {
      let deal = (opps || []).find(o => o.id === p.opportunity_id) || (opps || []).find(o => o.contact_id === p.contact_id && o.status === 'open');
      const want = p.prequalified_at ? 2 : 1;
      if (!deal) {
        if (p.opportunity_id) continue; // made before and since closed or moved: leave it
        const d = await api('/opportunities/', {}, { method: 'POST', body: {
          locationId, pipelineId, pipelineStageId: step(want).id, status: 'open', contactId: p.contact_id,
          name: p.company ? `${p.company} - ${p.name}` : p.name, monetaryValue: 0, ...(p.owner_crm_user_id ? { assignedTo: p.owner_crm_user_id } : {}) } });
        const id = d.opportunity?.id || d.id;
        await db.from('prospects').update({ opportunity_id: id }).eq('contact_id', p.contact_id);
        made++; log.info?.(`deal created for ${p.name} at step ${want}`);
      } else {
        if (!p.opportunity_id) await db.from('prospects').update({ opportunity_id: deal.id }).eq('contact_id', p.contact_id);
        if (deal.status === 'open' && (deal.stage_order || 0) < want) {
          await api(`/opportunities/${deal.id}`, {}, { method: 'PUT', body: { pipelineId, pipelineStageId: step(want).id } });
          moved++; log.info?.(`${deal.name} moved to step ${want}`);
        }
      }
    } catch (e) { log.error?.(`deal for ${p.name}: ${e.message}`); if (/401|403/.test(e.message)) break; }
  }
  return { made, moved };
}

// Attempts for contacts still being worked: "Call..." and "Email..." notes, and messages sent from the CRM.
async function syncTouches(db, rows, log) {
  const { locationId } = cfg();
  const active = rows.filter(r => !r.not_fit_at && !r.is_client && (r.prospect_at || r.lead_at || r.prequalified_at || r.seeded));
  const touches = [];
  await pool(active, 4, async p => {
    try {
      const n = await api(`/contacts/${p.contact_id}/notes`);
      for (const note of n.notes || []) {
        const body = text(note.body);
        const m = body.match(/^(call|e-?mail)\b\s*[:\-]?\s*/i);
        if (!m) continue;
        touches.push({ id: `note:${note.id}`, contact_id: p.contact_id, owner_crm_user_id: note.userId || p.owner_crm_user_id,
          kind: /^call/i.test(m[1]) ? 'call_note' : 'email_note',
          at: note.dateAdded || note.createdAt, outcome: body.slice(m[0].length).slice(0, 200) || null });
      }
    } catch (e) { status.notes = e.message; }
    try {
      const cs = await api('/conversations/search', { locationId, contactId: p.contact_id, limit: 5 });
      for (const c of cs.conversations || []) {
        const m = await api(`/conversations/${c.id}/messages`, { limit: 100 });
        const msgs = m.messages?.messages || m.messages || [];
        for (const x of msgs) {
          const kind = touchKind(x.messageType);
          if (x.direction !== 'outbound' || !kind) continue;
          touches.push({ id: `msg:${x.id}`, contact_id: p.contact_id, owner_crm_user_id: x.userId || p.owner_crm_user_id,
            kind, at: x.dateAdded, outcome: kind === 'email' && x.subject ? String(x.subject).slice(0, 200) : null });
        }
      }
    } catch (e) { status.conversations = e.message; }
  });
  const clean = touches.filter(t => t.at);
  for (let i = 0; i < clean.length; i += 500) {
    const { error } = await db.from('touches').upsert(clean.slice(i, i + 500));
    if (error) throw error;
  }
  // Last touch per contact
  const last = new Map();
  for (const t of clean) if (!last.has(t.contact_id) || t.at > last.get(t.contact_id).at) last.set(t.contact_id, t);
  const ownerless = new Set(active.filter(p => !p.owner_crm_user_id).map(p => p.contact_id));
  for (const [cid, t] of last) {
    // No contact owner set: the person who last called or emailed them is treated as the owner.
    await db.from('prospects').update({ last_touch_at: t.at, ...(ownerless.has(cid) && t.owner_crm_user_id ? { owner_crm_user_id: t.owner_crm_user_id } : {}) }).eq('contact_id', cid);
  }
  return clean.length;
}

// Leverage: calls, emails and "Survey:" notes with Client-tagged contacts. Kept in client_touches, apart from
// the prospecting attempts in touches.
async function syncClientTouches(db, rows, log) {
  const { locationId } = cfg();
  const clients = rows.filter(r => r.is_client);
  const out = [];
  await pool(clients, 4, async p => {
    try {
      const n = await api(`/contacts/${p.contact_id}/notes`);
      for (const note of n.notes || []) {
        const body = text(note.body);
        const m = body.match(/^(survey|call|e-?mail)\b\s*[:\-]?\s*/i);
        if (!m) continue;
        out.push({ id: `note:${note.id}`, contact_id: p.contact_id, owner_crm_user_id: note.userId || p.owner_crm_user_id,
          kind: /^survey/i.test(m[1]) ? 'survey_note' : /^call/i.test(m[1]) ? 'call_note' : 'email_note',
          at: note.dateAdded || note.createdAt, outcome: body.slice(m[0].length).slice(0, 200) || null });
      }
    } catch (e) { status.client_notes = e.message; }
    try {
      const cs = await api('/conversations/search', { locationId, contactId: p.contact_id, limit: 5 });
      for (const c of cs.conversations || []) {
        const m = await api(`/conversations/${c.id}/messages`, { limit: 100 });
        for (const x of m.messages?.messages || m.messages || []) {
          const kind = touchKind(x.messageType);
          if (x.direction !== 'outbound' || !kind) continue;
          out.push({ id: `msg:${x.id}`, contact_id: p.contact_id, owner_crm_user_id: x.userId || p.owner_crm_user_id, kind, at: x.dateAdded,
            outcome: kind === 'email' && x.subject ? String(x.subject).slice(0, 200) : null });
        }
      }
    } catch (e) { status.client_conversations = e.message; }
  });
  const clean = out.filter(t => t.at);
  for (let i = 0; i < clean.length; i += 500) {
    const { error } = await db.from('client_touches').upsert(clean.slice(i, i + 500));
    if (error) throw error;
  }
  return clean.length;
}

// Appointments synced from each rep's Outlook calendar (two-way sync). Only meetings with a contact in this
// funnel (tagged Prospect, Lead, Prequalified or Client) are kept; the rest (internal, personal, blocked time)
// are skipped and never stored. Kind: the calendar's own if it is "New meeting" / "Client meeting",
// otherwise Client meeting for a Client-tagged contact, else New meeting.
async function syncOutlookMeetings(db, { cals, wanted, ps, ownerOf, from, to, locationId, log }) {
  const { data: reps } = await db.from('reps').select('crm_user_id,email,active');
  const users = (reps || []).filter(r => r.active !== false && r.crm_user_id);
  const known = new Map(ps.map(p => [p.contact_id, p]));
  const named = new Map(wanted.map(c => [c.id, c.kind]));
  const calName = new Map(cals.map(c => [c.id, c.name]));
  let n = 0, skipped = 0;
  for (const u of users) {
    let events;
    try { events = (await api('/calendars/events', { locationId, userId: u.crm_user_id, startTime: from, endTime: to })).events || []; }
    catch (e) { status.outlook_meetings = `${u.email || u.crm_user_id}: ${e.message}`; continue; }
    const rows = [];
    for (const e of events) {
      if (named.has(e.calendarId)) continue; // already read from the named calendars
      const p = e.contactId && known.get(e.contactId);
      if (!p || INTERNAL.test(e.email || '')) { skipped++; continue; }
      rows.push({
        id: e.id, calendar_id: e.calendarId || `user:${u.crm_user_id}`, calendar_name: calName.get(e.calendarId) || 'Outlook (synced)',
        kind: p.is_client ? 'client' : 'new', contact_id: e.contactId,
        owner_crm_user_id: e.assignedUserId || u.crm_user_id || ownerOf.get(e.contactId) || null, title: e.title || null,
        start_at: new Date(e.startTime).toISOString(), status: e.appointmentStatus || e.status || null, synced_at: new Date().toISOString(),
      });
    }
    if (rows.length) { const { error } = await db.from('calendar_events').upsert(rows); if (error) throw error; }
    // Remove synced meetings that were deleted (or moved off this rep), leaving the named calendars alone.
    const ids = rows.map(r => r.id);
    let del = db.from('calendar_events').delete().eq('owner_crm_user_id', u.crm_user_id).gte('start_at', new Date(from).toISOString());
    if (wanted.length) del = del.not('calendar_id', 'in', `(${wanted.map(c => `"${c.id}"`).join(',')})`);
    if (ids.length) del = del.not('id', 'in', `(${ids.map(i => `"${i}"`).join(',')})`);
    await del;
    n += rows.length;
  }
  status.outlook_meetings_skipped = skipped;
  return n;
}

async function syncCalendars(db, log) {
  const { locationId } = cfg();
  const cals = (await api('/calendars/', { locationId })).calendars || [];
  const pick = re => cals.filter(c => re.test(c.name || ''));
  const wanted = [...pick(/new\s*meeting/i).map(c => ({ ...c, kind: 'new' })), ...pick(/client\s*meeting/i).map(c => ({ ...c, kind: 'client' })),
    ...pick(/client\s*event/i).map(c => ({ ...c, kind: 'event' }))]; // Client event: the Leverage community events (webinars, breakfasts)
  status.calendars_found = wanted.map(c => c.name);
  const from = Date.now() - 400 * 864e5, to = Date.now() + 120 * 864e5;
  // Who the meeting belongs to: the team member it is assigned to; if none, the contact's owner.
  const { data: ps } = await db.from('prospects').select('contact_id,owner_crm_user_id,is_client');
  const ownerOf = new Map((ps || []).map(p => [p.contact_id, p.owner_crm_user_id]));
  let n = 0;
  n += await syncOutlookMeetings(db, { cals, wanted, ps: ps || [], ownerOf, from, to, locationId, log });
  for (const c of wanted) {
    const d = await api('/calendars/events', { locationId, calendarId: c.id, startTime: from, endTime: to });
    const rows = (d.events || []).map(e => ({
      id: e.id, calendar_id: c.id, calendar_name: c.name, kind: c.kind, contact_id: e.contactId || null,
      owner_crm_user_id: e.assignedUserId || e.userId || ownerOf.get(e.contactId) || null, title: e.title || null,
      start_at: new Date(e.startTime).toISOString(), status: e.appointmentStatus || e.status || null, synced_at: new Date().toISOString(),
    }));
    if (rows.length) { const { error } = await db.from('calendar_events').upsert(rows); if (error) throw error; }
    // Remove bookings deleted in the CRM
    const ids = rows.map(r => r.id);
    let del = db.from('calendar_events').delete().eq('calendar_id', c.id).gte('start_at', new Date(from).toISOString());
    if (ids.length) del = del.not('id', 'in', `(${ids.map(i => `"${i}"`).join(',')})`);
    await del;
    n += rows.length;
  }
  return n;
}

let runs = 0;
async function syncFunnel(db, log = console) {
  runs++;
  const part = async (name, fn) => {
    try { const r = await fn(); status[name] = { ok: true, at: new Date().toISOString(), result: r }; return r; }
    catch (e) { status[name] = { ok: false, at: new Date().toISOString(), error: String(e.message).slice(0, 300) }; log.error?.(`${name}: ${e.message}`); return null; }
  };
  await part('calendars', () => syncCalendars(db, log));
  const rows = await part('tags', () => syncProspects(db, log));
  if (rows) {
    await part('deals', () => linkDeals(db, rows, log));
    // Notes and messages are slower to read: every third run (about every 30 minutes), and on start-up.
    if (runs % 3 === 1) await part('attempts', () => syncTouches(db, rows, log));
    if (runs % 3 === 1) await part('client_touches', () => syncClientTouches(db, rows, log));
  }
  return status;
}

// How many contacts carry each tag (for tag clean-ups). Read only.
async function tagCounts(tags) {
  const out = {};
  for (const t of tags) {
    try { const list = await contactsWithTag(String(t).toLowerCase()); out[t] = { count: list.length, sample: list.slice(0, 5).map(c => [c.firstName, c.lastName].filter(Boolean).join(' ') || c.email || c.id) }; }
    catch (e) { out[t] = { error: e.message }; }
  }
  return out;
}

module.exports = { syncFunnel, funnelStatus: () => status, tagCounts, TAGS };
