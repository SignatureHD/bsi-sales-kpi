// Dashboard: the CRM-style overview (status, value, win rate, funnel, steps, sources, deals needing
// action, sales speed) plus the tracker (invoiced against target, activity against the p54 ratios).

const { compute, ym, monthStart, addMonths, stretchFactor } = require('./kpi');

const DAY = 864e5;
const sum = (xs, f = x => x) => xs.reduce((a, x) => a + (Number(f(x)) || 0), 0);
const scoped = (rows, owners, key = 'owner_crm_user_id') => owners ? rows.filter(r => owners.includes(r[key])) : rows;
const inRange = (iso, from, to) => { if (!iso) return false; const t = new Date(iso).getTime(); return t >= from.getTime() && t < to.getTime(); };
const amt = i => i.is_credit_note ? -Math.abs(Number(i.amount_excl_vat)) : Number(i.amount_excl_vat);
const LOST = new Set(['lost', 'abandoned']);
const STUCK_DAYS = 30;
// Step names in the BSI Sales FY27 pipeline, used when no deal currently sits at a step.
const STEP_NAMES = { 1: 'Discovery', 2: 'Prequalification', 3: 'Qualification', 4: 'Solution Design', 5: 'Evaluation', 6: 'Decision', 7: 'Negotiation', 8: 'Close' };

// When a deal was won or lost: the CRM's status-change date, else the close date (won) or last update.
const closedAt = o => o.last_status_change_at || (o.status === 'won' ? (o.close_date || o.updated_at) : o.updated_at);

function periodRange(period, today) {
  const m0 = monthStart(ym(today));
  const y0 = new Date(Date.UTC(today.getUTCFullYear(), 0, 1));
  switch (period) {
    case 'quarter': return { from: addMonths(m0, -2), to: addMonths(m0, 1), label: 'Last 3 months' };
    case 'year': return { from: y0, to: addMonths(y0, 12), label: `This year (${today.getUTCFullYear()})` };
    case 'last12': return { from: addMonths(m0, -11), to: addMonths(m0, 1), label: 'Last 12 months' };
    default: return { from: m0, to: addMonths(m0, 1), label: m0.toLocaleString('en-ZA', { month: 'long', year: 'numeric', timeZone: 'UTC' }) };
  }
}

function dashboard(data, { owners = null, period = 'month', today = new Date() }) {
  const { from, to, label } = periodRange(period, today);
  const repName = Object.fromEntries(data.reps.map(r => [r.crm_user_id, r.name]));
  const mine = scoped(data.opps, owners);
  const created = mine.filter(o => inRange(o.created_at, from, to));
  // Everything on the overview is about the same deals: those added in the period (as the CRM dashboard does).
  const closed = created.filter(o => o.status === 'won' || LOST.has(o.status));
  const won = closed.filter(o => o.status === 'won');
  const open = mine.filter(o => o.status === 'open');

  // Step names as the CRM names them.
  const stepName = { ...STEP_NAMES };
  for (const o of data.opps) if (o.stage_order && o.stage_name) stepName[o.stage_order] = o.stage_name;
  const steps = [...new Set([...Object.keys(stepName).map(Number), 1, 2, 3, 4, 5, 6, 7, 8])].sort((a, b) => a - b);

  // Funnel: deals created in the period, by the furthest step each reached.
  const furthest = new Map(created.map(o => [o.id, Number(o.stage_order) || 0]));
  for (const h of data.history) if (furthest.has(h.opportunity_id)) furthest.set(h.opportunity_id, Math.max(furthest.get(h.opportunity_id), Number(h.stage_order) || 0));
  const reach = k => created.filter(o => o.status === 'won' || furthest.get(o.id) >= k);
  const funnelRows = steps.map(k => ({ step: k, name: stepName[k] || `Step ${k}`, deals: reach(k) }));
  funnelRows.push({ step: 99, name: 'Won', deals: created.filter(o => o.status === 'won') });
  const top = funnelRows[0].deals.length;
  const funnel = funnelRows.map((r, i) => ({
    step: r.step, name: r.name, count: r.deals.length, value: sum(r.deals, o => o.value_zar), ids: r.deals.map(o => o.id),
    cumulative: top ? r.deals.length / top : null,
    next_step: i === 0 ? (top ? 1 : null) : (funnelRows[i - 1].deals.length ? r.deals.length / funnelRows[i - 1].deals.length : null),
  }));

  const byStatus = s => created.filter(o => s === 'lost' ? LOST.has(o.status) : o.status === s);
  const status = ['open', 'won', 'lost'].map(s => ({ status: s, count: byStatus(s).length, value: sum(byStatus(s), o => o.value_zar), ids: byStatus(s).map(o => o.id) }));

  const stages = steps.map(k => { const ds = open.filter(o => Number(o.stage_order) === k); return { step: k, name: stepName[k] || `Step ${k}`, count: ds.length, value: sum(ds, o => o.value_zar), ids: ds.map(o => o.id) }; });

  const srcMap = {};
  for (const o of created) {
    const k = o.source || 'Not set';
    const s = (srcMap[k] ||= { source: k, total: 0, total_value: 0, open: 0, open_value: 0, won: 0, won_value: 0, lost: 0, lost_value: 0, ids: [] });
    s.total++; s.total_value += Number(o.value_zar) || 0; s.ids.push(o.id);
    const key = o.status === 'won' ? 'won' : LOST.has(o.status) ? 'lost' : 'open';
    s[key]++; s[key + '_value'] += Number(o.value_zar) || 0;
  }
  const sources = Object.values(srcMap).map(s => ({ ...s, win_rate: s.won + s.lost ? s.won / (s.won + s.lost) : null })).sort((a, b) => b.total - a.total);

  const todayIso = today.toISOString().slice(0, 10);
  const action = open.map(o => {
    const why = [];
    if (!o.next_action || !o.next_action_due) why.push('No next action');
    else if (o.next_action_due < todayIso) why.push('Next action overdue');
    if (o.close_date && String(o.close_date) < todayIso) why.push('Close date passed');
    if (Number(o.stage_order) >= 6 && !o.close_date && !o.billing_start) why.push('No close date');
    if (o.last_stage_change_at && (today - new Date(o.last_stage_change_at)) / DAY > STUCK_DAYS) why.push(`Same step ${Math.round((today - new Date(o.last_stage_change_at)) / DAY)} days`);
    return why.length ? { id: o.id, why } : null;
  }).filter(Boolean);

  // Sales speed.
  const days = won.map(o => (new Date(closedAt(o)) - new Date(o.created_at)) / DAY).filter(d => d >= 0);
  const avgDays = days.length ? sum(days) / days.length : null;
  const winRate = closed.length ? won.length / closed.length : null;
  const avgWon = won.length ? sum(won, o => o.value_zar) / won.length : null;
  const openValued = open.filter(o => Number(o.value_zar) > 0);
  const velocity = avgDays && winRate != null && avgWon ? openValued.length * winRate * avgWon / Math.max(avgDays, 1) * 30 : null;

  // Tracker: invoiced against target by month (calendar year, or the last 12 months).
  const now = ym(today);
  const chartFrom = period === 'last12' ? from : new Date(Date.UTC(today.getUTCFullYear(), 0, 1));
  const months = Array.from({ length: 12 }, (_, k) => ym(addMonths(chartFrom, k)));
  const budgetedIds = owners || [...new Set(data.targets.filter(t => Number(t.budget_zar) > 0).map(t => t.crm_user_id))];
  const inv = scoped(data.invoices, budgetedIds, 'crm_user_id');
  const tg = scoped(data.targets, owners, 'crm_user_id');
  const invoiced = months.map(m => ({
    month: m,
    invoiced: m <= now ? sum(inv.filter(i => String(i.invoice_date).startsWith(m)), amt) : null,
    target: sum(tg.filter(t => String(t.month).startsWith(m)), t => t.budget_zar),
  })).map(r => ({ ...r, stretch: r.target * stretchFactor(data, r.month.slice(0, 4)) }));

  // Activity against the Nonstop Sales Boom p54 ratios, for the months of the period up to now.
  // Only from the month activity tracking started (first tag date or logged call), so empty months don't inflate what's needed.
  const firsts = [...(data.touches || []).map(t => t.at), ...(data.prospects || []).flatMap(p => [p.prospect_at, p.lead_at, p.prequalified_at, p.existing_at])].filter(Boolean).sort();
  const trackFrom = firsts.length ? monthStart(String(firsts[0]).slice(0, 7)) : monthStart(now);
  const actFrom = from > trackFrom ? from : trackFrom;
  const actMonths = [];
  for (let d = new Date(actFrom); d < to && ym(d) <= now; d = addMonths(d, 1)) actMonths.push(ym(d));
  const per = actMonths.map(m => compute(data, { owners, month: m, today }));
  const pair = (f, g) => ({ value: sum(per, f), target: sum(per, g) });
  const activity = [
    { key: 'attempts', label: 'Calls and messages', ...pair(k => k.finding.attempts, k => k.finding.need.attempts) },
    { key: 'prospects', label: 'New prospects', ...pair(k => k.finding.prospects, k => k.finding.need.prospects) },
    { key: 'leads', label: 'Leads', ...pair(k => k.finding.leads, k => k.finding.need.leads) },
    { key: 'prequalified', label: 'Prequalified', ...pair(k => k.finding.prequalified, k => k.finding.need.prequalified) },
    { key: 'meetings', label: 'Meetings (new clients)', ...pair(k => k.measures.meetings.value, k => k.measures.meetings.target) },
    { key: 'quotes', label: 'Quotes sent', ...pair(k => k.measures.quotes.value, k => k.measures.quotes.target) },
    { key: 'won', label: 'Deals won', ...pair(k => k.activity.won_count, k => k.activity.deals_needed) },
  ];

  const deals = mine.map(o => ({
    id: o.id, name: o.name, company: o.company || o.contact_name || '', rep: repName[o.owner_crm_user_id] || '',
    status: o.status, stage_name: o.stage_name, value: Number(o.value_zar) || 0, source: o.source || 'Not set',
    created_at: o.created_at, close_date: o.close_date, next_action: o.next_action, next_action_due: o.next_action_due,
  }));

  return {
    period, label, from: from.toISOString().slice(0, 10), to: to.toISOString().slice(0, 10),
    status, created_count: created.length, created_value: sum(created, o => o.value_zar),
    win_rate: { value: winRate, won: won.length, closed: closed.length, won_value: sum(won, o => o.value_zar), ids: closed.map(o => o.id) },
    funnel, stages, sources, action,
    efficiency: { avg_days: avgDays, won_value: sum(won, o => o.value_zar), won_ids: won.map(o => o.id), velocity, open_count: openValued.length },
    invoiced, activity, activity_from: actMonths[0] || null, deals,
    basis: per.length ? { plan: per[per.length - 1].needs_from_plan, source: per[per.length - 1].ratios.win_rate.source, decided: per[per.length - 1].ratios.team_decided_quotes_12m } : null,
  };
}

module.exports = { dashboard, closedAt, periodRange };
