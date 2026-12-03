// Sales maths for the BSI Sales FY27 pipeline (Colleen Francis, Pipeline 3.0).
// Pure functions: everything comes in as plain arrays so it can be tested.
//
// Steps: 1 Discovery, 2 Prequalification, 3 Qualification, 4 Solution Design,
//        5 Evaluation, 6 Decision, 7 Negotiation, 8 Close.
// Rules: a deal carries value from step 6 (quote presented). Percentage complete
// is set per stage in the CRM, not by the rep.

const PCT_COMPLETE = { 1: 0, 2: 0.10, 3: 0.25, 4: 0.40, 5: 0.60, 6: 0.75, 7: 0.90, 8: 1 };
const STATUS = { 1: 'Unqualified', 2: 'Unqualified', 3: 'Pipeline', 4: 'Pipeline', 5: 'Pipeline', 6: 'Forecast', 7: 'Forecast', 8: 'Signed' };
const STEP_MEETING = 3;   // Qualification = a meeting with a decision maker held
const STEP_QUOTE = 6;     // Decision = quote presented
const COVERAGE_TARGET = 3;
const MIN_DECIDED_FOR_OWN_RATIOS = 5; // a rep needs 5 decided quotes before their own ratios are used
// Team starting figures from the 2026 quote files (Glen's corporate quotes R20k+ and Peter's quotes):
// 47 decided deals, 16 won (34%), average won deal about R318 000. Replaced by measured CRM figures
// once there is enough history.
const DEFAULT_RATIOS = {
  avg_deal_zar: 318000, win_rate: 0.34, meetings_per_quote: 2,   // proposals over R100k
  small_avg_deal_zar: 8300, small_win_rate: 0.26,                 // small quotes (mostly individual delegates)
  large_share: 0.9,                                               // share of budget from proposals over R100k (2026: about 90-95%)
};
// Deals of R100k or more are "proposals"; below that "small quotes". They convert very differently
// (2026: proposals 50% / 34% team, small quotes 26%), so each gets its own ratios.
const LARGE_DEAL_ZAR = 100000;
const DISCOVERY_DAYS = 30;

const DAY = 864e5;
const monthStart = ym => new Date(`${ym}-01T00:00:00Z`);
const addMonths = (d, n) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + n, 1));
const inRange = (iso, from, to) => { if (!iso) return false; const t = new Date(iso).getTime(); return t >= from.getTime() && t < to.getTime(); };
const ym = d => d.toISOString().slice(0, 7);
// A won deal counts as signed on its close date when set (old agreements entered late), else when it was marked Won.
const signedAt = o => o.close_date || o.updated_at;
const sum = (xs, f = x => x) => xs.reduce((a, x) => a + (Number(f(x)) || 0), 0);

function quarterOf(d) {
  const q = Math.floor(d.getUTCMonth() / 3);
  return { from: new Date(Date.UTC(d.getUTCFullYear(), q * 3, 1)), to: new Date(Date.UTC(d.getUTCFullYear(), q * 3 + 3, 1)), label: `Q${q + 1} ${d.getUTCFullYear()}` };
}

function scoped(rows, owners, key = 'owner_crm_user_id') {
  if (!owners) return rows;
  const set = new Set(owners);
  return rows.filter(r => set.has(r[key]));
}

// Billing schedule for a deal. Once-off quotes (no terms) invoice in full in their start month.
// Agreements: deposit + first instalment in the start month, then the remaining instalments monthly.
// Start month: Billing Start, else the close date, else (won deals) the month they were won, else `fallback`.
function schedule(o, fallback) {
  const value = Number(o.value_zar) || 0;
  if (!value) return [];
  const startIso = o.billing_start || o.close_date || (o.status === 'won' ? o.updated_at : null) || fallback;
  if (!startIso) return [];
  const start = monthStart(String(startIso).slice(0, 7));
  const pct = o.deposit_pct === null || o.deposit_pct === undefined ? 100 : Math.min(100, Math.max(0, Number(o.deposit_pct)));
  const n = Math.max(1, Math.round(Number(o.instalments) || 1));
  const deposit = value * pct / 100;
  const inst = pct >= 100 ? 0 : (value - deposit) / n;
  if (!inst) return [{ month: ym(start), amount: value }];
  return Array.from({ length: n }, (_, k) => ({ month: ym(addMonths(start, k)), amount: (k === 0 ? deposit : 0) + inst }));
}

function scheduledIn(o, from, to, fallback) {
  return sum(schedule(o, fallback).filter(x => inRange(`${x.month}-01`, from, to)), x => x.amount);
}

// Ratios over the 12 months up to the end of `to`, split by deal size.
function measureRatios({ opps, history }, owners, to) {
  const from = addMonths(to, -12);
  const valueOf = new Map(opps.map(o => [o.id, Number(o.value_zar) || 0]));
  const h = scoped(history, owners).filter(r => inRange(r.entered_at, from, to));
  const reachedMeeting = new Set(h.filter(r => r.stage_order === STEP_MEETING).map(r => r.opportunity_id));
  const reachedLargeQuote = new Set(h.filter(r => r.stage_order === STEP_QUOTE && (valueOf.get(r.opportunity_id) || 0) >= LARGE_DEAL_ZAR).map(r => r.opportunity_id));
  const quotedEver = new Set(scoped(history, owners).filter(r => r.stage_order === STEP_QUOTE).map(r => r.opportunity_id));
  const decided = scoped(opps, owners).filter(o =>
    (o.status === 'won' || o.status === 'lost') && quotedEver.has(o.id) && inRange(signedAt(o), from, to));
  const large = decided.filter(o => Number(o.value_zar) >= LARGE_DEAL_ZAR);
  const small = decided.filter(o => Number(o.value_zar) < LARGE_DEAL_ZAR);
  const wonL = large.filter(o => o.status === 'won'), wonS = small.filter(o => o.status === 'won' && Number(o.value_zar) > 0);
  const wonValue = sum(wonL, o => o.value_zar) + sum(wonS, o => o.value_zar);
  return {
    decided: decided.length,
    avg_deal_zar: wonL.length ? sum(wonL, o => o.value_zar) / wonL.length : null,
    win_rate: large.length ? wonL.length / large.length : null,
    small_avg_deal_zar: wonS.length ? sum(wonS, o => o.value_zar) / wonS.length : null,
    small_win_rate: small.length ? wonS.length / small.length : null,
    meetings_per_quote: reachedLargeQuote.size ? reachedMeeting.size / reachedLargeQuote.size : null,
    large_share: wonValue ? sum(wonL, o => o.value_zar) / wonValue : null,
  };
}

// Own ratios once there is enough history, else the team's, else the defaults.
// A manager override (or the agreed plan) always wins for that ratio.
function chooseRatios(data, owners, to, overrides = []) {
  const team = measureRatios(data, null, to);
  const own = owners ? measureRatios(data, owners, to) : team;
  const useOwn = !owners || own.decided >= MIN_DECIDED_FOR_OWN_RATIOS;
  const out = {};
  for (const k of Object.keys(DEFAULT_RATIOS)) {
    const ov = overrides.find(o => o.ratio === k && (owners ? owners.length === 1 && o.crm_user_id === owners[0] : o.crm_user_id === null));
    if (ov) { out[k] = { value: Number(ov.value), source: 'override' }; continue; }
    const v = useOwn ? own[k] : team[k];
    if (v) out[k] = { value: v, source: useOwn ? (owners ? 'own' : 'team') : 'team' };
    else out[k] = { value: DEFAULT_RATIOS[k], source: 'default' };
  }
  out.decided_quotes_12m = own.decided;
  return out;
}

// What a budget needs, split into proposals (R100k+) and small quotes.
function needsFor(budget, r) {
  const share = Math.min(1, Math.max(0, r.large_share.value));
  const dealsL = budget * share / r.avg_deal_zar.value, dealsS = budget * (1 - share) / r.small_avg_deal_zar.value;
  const proposals = dealsL / r.win_rate.value, smallQuotes = dealsS / r.small_win_rate.value;
  return { deals: dealsL + dealsS, deals_large: dealsL, deals_small: dealsS, proposals, small_quotes: smallQuotes,
    quotes: proposals + smallQuotes, meetings: proposals * r.meetings_per_quote.value };
}

function invoicedIn(invoices, owners, from, to) {
  return sum(scoped(invoices, owners, 'crm_user_id').filter(i => inRange(i.invoice_date, from, to)),
    i => (i.is_credit_note ? -Math.abs(i.amount_excl_vat) : i.amount_excl_vat));
}

function budgetIn(targets, owners, from, to) {
  return sum(scoped(targets, owners, 'crm_user_id').filter(t => inRange(t.month, from, to)), t => t.budget_zar);
}

// The seven measures + warnings for one scope (a rep, or the whole team) and month.
function compute(data, { owners = null, month, today = new Date() }) {
  const { opps, history, invoices, targets, overrides } = data;
  const m0 = monthStart(month), m1 = addMonths(m0, 1);
  const q = quarterOf(m0);
  const y0 = new Date(Date.UTC(m0.getUTCFullYear(), 0, 1));

  const myOpps = scoped(opps, owners);
  const myHist = scoped(history, owners);
  const open = myOpps.filter(o => o.status === 'open');

  const budgetMonth = budgetIn(targets, owners, m0, m1);
  const ratios = chooseRatios(data, owners, m1, overrides);
  const need = needsFor(budgetMonth, ratios);
  const dealsNeeded = need.deals, quotesNeeded = need.quotes, meetingsNeeded = need.meetings;

  const meetings = new Set(myHist.filter(r => r.stage_order === STEP_MEETING && inRange(r.entered_at, m0, m1)).map(r => r.opportunity_id));
  const quoteRows = myHist.filter(r => r.stage_order === STEP_QUOTE && inRange(r.entered_at, m0, m1));
  const quotes = new Map(quoteRows.map(r => [r.opportunity_id, r]));
  const oppValue = new Map(myOpps.map(o => [o.id, Number(o.value_zar) || 0]));
  const isLargeQuote = r => (oppValue.get(r.opportunity_id) ?? Number(r.value_zar) ?? 0) >= LARGE_DEAL_ZAR;
  const proposalsSent = [...quotes.values()].filter(isLargeQuote).length;
  // Added to the pipeline this month; deals entered late whose close date is before the month are history, not new.
  const isNew = o => inRange(o.created_at, m0, m1) && !(o.close_date && new Date(o.close_date) < m0);
  const newOpps = myOpps.filter(isNew);
  const wonMonth = myOpps.filter(o => o.status === 'won' && inRange(signedAt(o), m0, m1));

  const forecast = open.filter(o => o.stage_order >= STEP_QUOTE);
  const forecastValue = sum(forecast, o => o.value_zar);
  // Coverage counts only what quoted deals will invoice inside this quarter (agreements bill monthly).
  const forecastQuarter = sum(forecast, o => scheduledIn(o, q.from, q.to, ym(m0)));
  const weightedValue = sum(forecast, o => o.value_zar * (PCT_COMPLETE[o.stage_order] || 0));
  const budgetQuarter = budgetIn(targets, owners, q.from, q.to);
  // Sales by people without a budget (e.g. office sales) are shown, but never counted against budget.
  const budgeted = owners || [...new Set(targets.filter(t => inRange(t.month, y0, addMonths(y0, 12)) && Number(t.budget_zar) > 0).map(t => t.crm_user_id))];
  const invoicedQuarter = invoicedIn(invoices, budgeted, q.from, q.to);
  const remainingQuarter = Math.max(0, budgetQuarter - invoicedQuarter);
  const coverage = remainingQuarter > 0 ? forecastQuarter / remainingQuarter : null;

  const invoicedMonth = invoicedIn(invoices, owners, m0, m1);
  const invoicedYtd = invoicedIn(invoices, owners, y0, m1);
  const budgetedMonth = invoicedIn(invoices, budgeted, m0, m1);
  const budgetedYtd = invoicedIn(invoices, budgeted, y0, m1);
  const budgetYtd = budgetIn(targets, owners, y0, m1);

  const todayIso = today.toISOString().slice(0, 10);
  const stale = open.filter(o => !o.next_action || !o.next_action_due || o.next_action_due < todayIso);
  const discoveryOld = open.filter(o => o.stage_order === 1 && o.last_stage_change_at &&
    (today.getTime() - new Date(o.last_stage_change_at).getTime()) / DAY > DISCOVERY_DAYS);

  // "How's my month?": invoiced so far, plus what signed deals are due to invoice this month and haven't yet.
  const dueSigned = sum(myOpps.filter(o => o.status === 'won'), o => scheduledIn(o, m0, m1, ym(m0)));
  const dueQuoted = sum(forecast, o => scheduledIn(o, m0, m1, ym(m0)));
  const invoicedForMonth = owners ? invoicedMonth : budgetedMonth;
  const monthTotal = Math.max(invoicedForMonth, dueSigned);
  const monthView = {
    target: budgetMonth, total: monthTotal, invoiced: invoicedForMonth, due_signed: dueSigned,
    due_not_invoiced: Math.max(0, dueSigned - invoicedForMonth), quoted_could_close: dueQuoted,
    still_to_find: Math.max(0, budgetMonth - monthTotal), office_sales: owners ? 0 : invoicedMonth - budgetedMonth,
    new_signed_count: wonMonth.length, new_signed_value: sum(wonMonth, o => o.value_zar),
  };

  // Week view (Monday to Sunday, South African time) for the weekly team meetings.
  const sast = new Date(today.getTime() + 2 * 3600e3);
  const dow = (sast.getUTCDay() + 6) % 7;
  const weekStart = new Date(Date.UTC(sast.getUTCFullYear(), sast.getUTCMonth(), sast.getUTCDate() - dow) - 2 * 3600e3);
  const weekCounts = (from) => {
    const to = new Date(from.getTime() + 7 * 864e5);
    const met = new Set(myHist.filter(r => r.stage_order === STEP_MEETING && inRange(r.entered_at, from, to)).map(r => r.opportunity_id));
    const q = new Map(myHist.filter(r => r.stage_order === STEP_QUOTE && inRange(r.entered_at, from, to)).map(r => [r.opportunity_id, r]));
    const large = [...q.values()].filter(isLargeQuote).length;
    return { meetings: met.size, proposals: large, small_quotes: q.size - large, added: myOpps.filter(o => inRange(o.created_at, from, to)).length };
  };
  const daysInMonth = (addMonths(m0, 1) - m0) / 864e5;
  const weekView = {
    start: weekStart.toISOString(), this: weekCounts(weekStart), last: weekCounts(new Date(weekStart.getTime() - 7 * 864e5)),
    need: { meetings: meetingsNeeded * 7 / daysInMonth, proposals: need.proposals * 7 / daysInMonth, small_quotes: need.small_quotes * 7 / daysInMonth },
  };

  const yearEnd = addMonths(y0, 12);
  const pipelineView = {
    unqualified: open.filter(o => o.stage_order <= 2).length,
    pipeline: open.filter(o => o.stage_order >= 3 && o.stage_order <= 5).length,
    forecast_count: forecast.length, forecast_value: forecastValue, weighted_value: weightedValue,
    invoicing_this_month: dueQuoted,
    invoicing_this_year: sum(forecast, o => scheduledIn(o, m0, yearEnd, ym(m0))),
    year: m0.getUTCFullYear(), coverage, coverage_target: COVERAGE_TARGET, quarter: q.label,
  };

  const funnel = [1, 2, 3, 4, 5, 6, 7, 8].map(step => {
    const here = open.filter(o => o.stage_order === step);
    return { step, status: STATUS[step], pct_complete: PCT_COMPLETE[step], count: here.length, value_zar: step >= STEP_QUOTE ? sum(here, o => o.value_zar) : 0 };
  });

  return {
    month, quarter: q.label,
    ratios,
    measures: {
      coverage: { value: coverage, target: COVERAGE_TARGET, forecast_value_zar: forecastValue, forecast_quarter_zar: forecastQuarter, weighted_value_zar: weightedValue, remaining_budget_quarter_zar: remainingQuarter, budget_quarter_zar: budgetQuarter, invoiced_quarter_zar: invoicedQuarter },
      meetings: { value: meetings.size, target: meetingsNeeded },
      quotes: { value: quotes.size, value_zar: sum([...quotes.values()], r => r.value_zar), target: quotesNeeded },
      proposals: { value: proposalsSent, target: need.proposals },
      small_quotes: { value: quotes.size - proposalsSent, target: need.small_quotes },
      meeting_to_quote: { value: ratios.meetings_per_quote.value ? 1 / ratios.meetings_per_quote.value : null, target: 0.5, source: ratios.meetings_per_quote.source },
      win_rate: { value: ratios.win_rate.value, source: ratios.win_rate.source },
      avg_deal: { value: ratios.avg_deal_zar.value, source: ratios.avg_deal_zar.source },
      invoiced: { value: invoicedMonth, target: budgetMonth, ytd: invoicedYtd, ytd_target: budgetYtd, budgeted_value: budgetedMonth, budgeted_ytd: budgetedYtd },
    },
    activity: { new_opportunities: newOpps.length, won_count: wonMonth.length, won_value_zar: sum(wonMonth, o => o.value_zar), deals_needed: dealsNeeded },
    warnings: { stale: stale.length, discovery_over_30_days: discoveryOld.length },
    funnel,
    month_view: monthView,
    week_view: weekView,
    pipeline_view: pipelineView,
  };
}

// The deals behind a number, for click-through.
function drill(data, { owners = null, month, metric, today = new Date() }) {
  const { opps, history } = data;
  const m0 = monthStart(month), m1 = addMonths(m0, 1);
  const myOpps = scoped(opps, owners);
  const byId = new Map(myOpps.map(o => [o.id, o]));
  const fromHistory = step => {
    const ids = new Set(scoped(history, owners).filter(r => r.stage_order === step && inRange(r.entered_at, m0, m1)).map(r => r.opportunity_id));
    return [...ids].map(id => byId.get(id)).filter(Boolean);
  };
  const open = myOpps.filter(o => o.status === 'open');
  const todayIso = today.toISOString().slice(0, 10);
  let list;
  if (metric === 'new') list = myOpps.filter(o => inRange(o.created_at, m0, m1) && !(o.close_date && new Date(o.close_date) < m0));
  else if (metric === 'band:unqualified') list = open.filter(o => o.stage_order <= 2);
  else if (metric === 'band:pipeline') list = open.filter(o => o.stage_order >= 3 && o.stage_order <= 5);
  else if (metric === 'meetings') list = fromHistory(STEP_MEETING);
  else if (metric === 'quotes') list = fromHistory(STEP_QUOTE);
  else if (metric === 'won') list = myOpps.filter(o => o.status === 'won' && inRange(signedAt(o), m0, m1));
  else if (metric === 'forecast') list = open.filter(o => o.stage_order >= STEP_QUOTE);
  else if (metric === 'stale') list = open.filter(o => !o.next_action || !o.next_action_due || o.next_action_due < todayIso);
  else if (metric === 'discovery_old') list = open.filter(o => o.stage_order === 1 && o.last_stage_change_at && (today - new Date(o.last_stage_change_at)) / DAY > DISCOVERY_DAYS);
  else if (/^stage:\d$/.test(metric)) { const s = Number(metric.slice(6)); list = open.filter(o => o.stage_order === s); }
  else throw new Error(`Unknown metric ${metric}`);
  return list.sort((a, b) => (b.value_zar || 0) - (a.value_zar || 0));
}

module.exports = { compute, drill, schedule, scheduledIn, chooseRatios, measureRatios, needsFor, LARGE_DEAL_ZAR, PCT_COMPLETE, STATUS, DEFAULT_RATIOS, ym, monthStart, addMonths };
