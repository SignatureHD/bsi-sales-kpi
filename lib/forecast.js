// Forecast: what each month will invoice, against budget, split into Grow (new clients) and
// Protect (existing clients). Also the weekly snapshot and "What changed this week".
//
// Rules (same as the main screen):
//   Expected for a month = invoiced for past months; max(invoiced, signed deals due) for the
//   current month; signed deals due for future months. Agreements bill deposit + instalments.
//   Pipeline = open deals with a quote (steps 6-7), placed in the month they would invoice.
//   Pipeline should be 3x the gap (Nonstop Sales Boom: about 1 in 3 quotes signs).

const { schedule, monthStart, addMonths, ym, stretchFactor } = require('./kpi');

const STEP_QUOTE = 6;
const COVERAGE_TARGET = 3;
const sum = (xs, f = x => x) => xs.reduce((a, x) => a + (Number(f(x)) || 0), 0);
const scoped = (rows, owners, key = 'owner_crm_user_id') => owners ? rows.filter(r => owners.includes(r[key])) : rows;
const amt = i => i.is_credit_note ? -Math.abs(Number(i.amount_excl_vat)) : Number(i.amount_excl_vat);
const clientKey = c => String(c || '').toLowerCase().replace(/\(pty\)|ltd|limited|t\/a.*$|[^a-z0-9 ]/g, '').replace(/\s+/g, ' ').trim();

// Existing client (Protect): the contact carries the Client tag, or the company invoiced before the deal was created.
function classifier(data) {
  const clientContacts = new Set((data.prospects || []).filter(p => p.is_client).map(p => p.contact_id));
  const firstInvoice = new Map();
  for (const i of data.invoices || []) {
    const k = clientKey(i.client); if (!k) continue;
    if (!firstInvoice.has(k) || i.invoice_date < firstInvoice.get(k)) firstInvoice.set(k, String(i.invoice_date));
  }
  return o => {
    if (o.contact_id && clientContacts.has(o.contact_id)) return 'protect';
    for (const name of [o.company, o.contact_name]) {
      const first = firstInvoice.get(clientKey(name));
      if (first && (!o.created_at || first < String(o.created_at).slice(0, 10))) return 'protect';
    }
    return 'grow';
  };
}

const isQuoted = o => o.status === 'open' && Number(o.stage_order) >= STEP_QUOTE && Number(o.value_zar) > 0;
const isSigned = o => o.status === 'won' && Number(o.value_zar) > 0;
const hasDate = o => !!(o.billing_start || o.close_date);

function budgetedOwners(data, year) {
  return [...new Set(data.targets.filter(t => String(t.month).startsWith(String(year)) && Number(t.budget_zar) > 0).map(t => t.crm_user_id))];
}

// One scope (null = team) over a list of months 'YYYY-MM'.
function monthsFor(data, owners, months, today) {
  const now = ym(today);
  const group = classifier(data);
  const opps = scoped(data.opps, owners);
  const deals = opps.filter(o => isSigned(o) || isQuoted(o)).map(o => ({ o, kind: isSigned(o) ? 'signed' : 'quoted', group: group(o), sch: schedule(o, now) }));
  const years = [...new Set(months.map(m => m.slice(0, 4)))];
  // Team totals count only people with a budget (office sales are shown on the main screen, not here).
  const invOwners = owners || [...new Set(years.flatMap(y => budgetedOwners(data, y)))];
  const inv = scoped(data.invoices, invOwners, 'crm_user_id');
  const tg = scoped(data.targets, owners, 'crm_user_id');
  return months.map(m => {
    const budget = sum(tg.filter(t => String(t.month).startsWith(m)), t => t.budget_zar);
    const invoiced = m <= now ? sum(inv.filter(i => String(i.invoice_date).startsWith(m)), amt) : null;
    const due = (kind, g) => sum(deals.filter(d => d.kind === kind && (!g || d.group === g)), d => sum(d.sch.filter(x => x.month === m), x => x.amount));
    const signed = due('signed');
    const expected = m < now ? invoiced : m === now ? Math.max(invoiced || 0, signed) : signed;
    const gap = Math.max(0, budget - expected);
    const quoted = m < now ? 0 : due('quoted');
    const coverage = gap > 0 ? quoted / gap : null;
    return {
      month: m, past: m < now, current: m === now, budget, stretch: budget * stretchFactor(data, m.slice(0, 4)), invoiced, signed, expected, gap,
      signed_grow: due('signed', 'grow'), signed_protect: due('signed', 'protect'),
      quoted, quoted_grow: m < now ? 0 : due('quoted', 'grow'), quoted_protect: m < now ? 0 : due('quoted', 'protect'),
      coverage, status: m < now ? (budget ? (expected >= budget ? 'met' : 'missed') : 'none')
        : !budget ? 'none' : gap <= 0 ? 'met' : coverage >= COVERAGE_TARGET ? 'good' : coverage >= 2 ? 'close' : 'behind',
    };
  });
}

function totals(rows) {
  const t = k => sum(rows, r => r[k]);
  const gap = Math.max(0, t('budget') - t('expected'));
  const quoted = t('quoted');
  return { budget: t('budget'), stretch: t('stretch'), invoiced: t('invoiced'), signed: t('signed'), expected: t('expected'), gap, quoted,
    quoted_grow: t('quoted_grow'), quoted_protect: t('quoted_protect'), signed_grow: t('signed_grow'), signed_protect: t('signed_protect'),
    coverage: gap > 0 ? quoted / gap : null, coverage_target: COVERAGE_TARGET };
}

function forecast(data, { owners = null, month, today = new Date() }) {
  const now = ym(today);
  const start = monthStart(now);
  const next3 = Array.from({ length: 4 }, (_, k) => ym(addMonths(start, k)));
  const year = Number(String(month || now).slice(0, 4));
  const yearMonths = Array.from({ length: 12 }, (_, k) => `${year}-${String(k + 1).padStart(2, '0')}`);

  const n3 = monthsFor(data, owners, next3, today);
  const yr = monthsFor(data, owners, yearMonths, today);

  // Past financial years (calendar years) from the invoice file.
  const invYears = [...new Set(data.invoices.map(i => Number(String(i.invoice_date).slice(0, 4))))].filter(y => y < Number(now.slice(0, 4)) || y === Number(now.slice(0, 4)));
  const past = invYears.sort((a, b) => b - a).map(y => {
    const ms = Array.from({ length: 12 }, (_, k) => `${y}-${String(k + 1).padStart(2, '0')}`);
    const rows = monthsFor(data, owners, ms, today);
    const inv = scoped(data.invoices, owners || budgetedOwners(data, y), 'crm_user_id').filter(i => String(i.invoice_date).startsWith(String(y)));
    const before = new Set(data.invoices.filter(i => String(i.invoice_date) < `${y}-01-01`).map(i => clientKey(i.client)));
    const byClient = {};
    inv.forEach(i => { const k = clientKey(i.client); byClient[k] = (byClient[k] || 0) + amt(i); });
    const repeat = Object.entries(byClient).filter(([k]) => before.has(k));
    return { year: y, complete: y < Number(now.slice(0, 4)), invoiced: sum(rows, r => r.invoiced), budget: sum(rows, r => r.budget),
      clients: Object.keys(byClient).length, repeat_clients: repeat.length, repeat_value: sum(repeat, ([, v]) => v),
      has_earlier_year: data.invoices.some(i => String(i.invoice_date) < `${y}-01-01`), months: rows };
  });

  const group = classifier(data);
  const mine = scoped(data.opps, owners);
  const noDate = mine.filter(o => isQuoted(o) && !hasDate(o));
  const repName = Object.fromEntries(data.reps.map(r => [r.crm_user_id, r.name]));
  const deals = mine.filter(o => isSigned(o) || isQuoted(o)).map(o => ({
    id: o.id, name: o.name, company: o.company || o.contact_name || '', rep: repName[o.owner_crm_user_id] || '',
    status: isSigned(o) ? 'Closed won' : 'Quoted', group: group(o) === 'grow' ? 'Grow' : 'Protect', value: Number(o.value_zar),
    stage_name: o.stage_name, close_date: o.close_date, no_date: isQuoted(o) && !hasDate(o),
    schedule: schedule(o, now),
  }));

  return {
    today: now, year,
    next3: { months: n3, totals: totals(n3) },
    year_view: { months: yr, totals: totals(yr.filter(r => r.month >= now)), full: totals(yr) },
    past,
    no_date: { count: noDate.length, value: sum(noDate, o => o.value_zar) },
    deals,
  };
}

// ---------- weekly snapshot
const SNAP_COLS = ['id', 'owner_crm_user_id', 'name', 'company', 'contact_name', 'status', 'stage_order', 'value_zar', 'close_date', 'billing_start', 'deposit_pct', 'instalments'];
// South African date (UTC+2), so a Friday-morning snapshot lands on Friday.
const saDate = (d = new Date()) => new Date(d.getTime() + 2 * 3600e3);

function snapshotDue(lastTakenOn, now = new Date()) {
  const sa = saDate(now);
  const today = sa.toISOString().slice(0, 10);
  if (!lastTakenOn) return true;                               // first one: the baseline
  return sa.getUTCDay() === 5 && sa.getUTCHours() >= 6 && lastTakenOn < today; // Friday from 06:00
}

async function takeSnapshot(db, opps, now = new Date()) {
  const takenOn = saDate(now).toISOString().slice(0, 10);
  const rows = opps.map(o => ({ taken_on: takenOn, opportunity_id: o.id, ...Object.fromEntries(SNAP_COLS.slice(1).map(k => [k, o[k] ?? null])) }));
  for (let i = 0; i < rows.length; i += 500) {
    const { error } = await db.from('forecast_snapshots').upsert(rows.slice(i, i + 500), { onConflict: 'taken_on,opportunity_id' });
    if (error) throw error;
  }
  return { taken_on: takenOn, rows: rows.length };
}

// Compare deals now with the snapshot. Only deals with money on them (quoted or signed) count.
function changes(data, snap, { owners = null, today = new Date() } = {}) {
  if (!snap || !snap.rows.length) return null;
  const now = ym(today);
  const firstMonth = o => schedule(o, now)[0]?.month || null;
  const inPlay = o => isQuoted(o) || isSigned(o);
  const then = new Map(scoped(snap.rows.map(r => ({ ...r, id: r.opportunity_id })), owners).map(r => [r.id, r]));
  const cur = new Map(scoped(data.opps, owners).map(o => [o.id, o]));
  const repName = Object.fromEntries(data.reps.map(r => [r.crm_user_id, r.name]));
  const out = { added: [], won: [], lost: [], later: [], earlier: [], value_up: [], value_down: [] };
  const row = (o, extra = {}) => ({ id: o.id, name: o.name, company: o.company || o.contact_name || '', rep: repName[o.owner_crm_user_id] || '', value: Number(o.value_zar) || 0, ...extra });
  for (const [id, o] of cur) {
    const b = then.get(id);
    const wasIn = b && inPlay(b);
    if (inPlay(o) && !wasIn) { (isSigned(o) && b?.status === 'open' ? out.won : out.added).push(row(o)); continue; }
    if (!wasIn) continue;
    if (isSigned(o) && b.status === 'open') { out.won.push(row(o)); continue; }
    if (!inPlay(o)) { out.lost.push(row(b, { now: o.status === 'open' ? `moved back to ${o.stage_name || 'an earlier step'}` : o.status })); continue; }
    const fm0 = firstMonth(b), fm1 = firstMonth(o);
    if (isQuoted(o) && fm0 && fm1 && fm1 !== fm0) (fm1 > fm0 ? out.later : out.earlier).push(row(o, { from: fm0, to: fm1 }));
    const dv = (Number(o.value_zar) || 0) - (Number(b.value_zar) || 0);
    if (Math.abs(dv) >= 1) (dv > 0 ? out.value_up : out.value_down).push(row(o, { change: dv, was: Number(b.value_zar) }));
  }
  for (const [id, b] of then) if (!cur.has(id) && inPlay(b)) out.lost.push(row(b, { now: 'deleted' }));
  const tot = k => sum(out[k], r => r.value);
  return {
    since: snap.taken_on,
    items: out,
    totals: { added: tot('added'), won: tot('won'), lost: tot('lost'), later: tot('later'), earlier: tot('earlier'),
      value_change: sum(out.value_up, r => r.change) + sum(out.value_down, r => r.change) },
  };
}

module.exports = { forecast, changes, takeSnapshot, snapshotDue, classifier, saDate, COVERAGE_TARGET };
