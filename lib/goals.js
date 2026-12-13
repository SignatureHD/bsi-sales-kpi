// Prospecting goals (Nonstop Sales Boom, pp50-54).
//   Step 1: net new revenue goal = (goal - already secured) x share from new clients
//   Step 2: new clients needed  = net new revenue goal / average first sale per new client
//   Step 3: attempts            = new clients / prequalified->sale / lead->prequalified / contact->lead
// Each person carries a share. "Secured" starts from a figure typed in and grows by itself as
// deals are won after the plan was set. The actual average first sale and the actual activity are
// shown next to the plan and can't be switched off.

const { compute, schedule, ym } = require('./kpi');
const { classifier } = require('./forecast');

const DEFAULTS = { new_share: 0.6, avg_first_sale: 320000, contact_to_lead: 0.38, lead_to_prequal: 0.39, prequal_to_sale: 0.29 };
const WORK_DAYS_MONTH = 21.7;
const sum = (xs, f = x => x) => xs.reduce((a, x) => a + (Number(f(x)) || 0), 0);
const wonAt = o => o.last_status_change_at || o.close_date || o.updated_at;

// Funnel for a number of new clients.
function funnel(newClients, p) {
  const prequalified = newClients / p.prequal_to_sale;
  const leads = prequalified / p.lead_to_prequal;
  const contacts = leads / p.contact_to_lead;
  // Colleen's rule: one attempt a day for every new sale needed in the year.
  return { new_clients: newClients, prequalified, leads, contacts, attempts_per_day: newClients, attempts_month: newClients * WORK_DAYS_MONTH };
}

// Deals won after the plan was set, invoicing in the plan year (adds to "secured").
function wonSince(data, plan, owners = null) {
  if (!plan.created_at) return { value: 0, deals: [] };
  const y = String(plan.year);
  const deals = data.opps.filter(o => o.status === 'won' && Number(o.value_zar) > 0 && (!owners || owners.includes(o.owner_crm_user_id))
    && wonAt(o) && new Date(wonAt(o)) >= new Date(plan.created_at));
  const rows = deals.map(o => ({ id: o.id, name: o.name, owner: o.owner_crm_user_id, value: sum(schedule(o, ym(new Date())).filter(s => s.month.startsWith(y)), s => s.amount) })).filter(r => r.value > 0);
  return { value: sum(rows, r => r.value), deals: rows };
}

function numbers(plan, data) {
  const p = { ...DEFAULTS, ...plan };
  const won = data ? wonSince(data, p) : { value: 0, deals: [] };
  const secured = Number(p.secured_start || 0) + won.value;
  const still = Math.max(0, Number(p.goal) - secured);
  const netNew = still * p.new_share;
  const team = { goal: Number(p.goal), secured_start: Number(p.secured_start || 0), won_since: won.value, secured, still, net_new: netNew, existing: still - netNew,
    ...funnel(netNew / p.avg_first_sale, p) };
  const floor = p.floor ? (() => { const s = Math.max(0, Number(p.floor) - secured); return { goal: Number(p.floor), still: s, net_new: s * p.new_share, ...funnel(s * p.new_share / p.avg_first_sale, p) }; })() : null;
  const people = Object.entries(p.shares || {}).filter(([, s]) => Number(s) > 0).map(([id, s]) => {
    const share = Number(s);
    return { id, share, goal: team.goal * share, net_new: netNew * share, ...funnel(netNew * share / p.avg_first_sale, p) };
  });
  return { team, floor, people, won_since: won.deals };
}

// What a person (or the team) needs each month, for the KPI screens. null = no plan covers it.
function monthlyNeeds(plan, owners) {
  if (!plan) return null;
  const n = numbers(plan, null);
  const pick = owners ? n.people.filter(x => owners.includes(x.id)) : n.people;
  if (owners && !pick.length) return null;
  const t = k => sum(pick, x => x[k]);
  const newClients = t('new_clients');
  return { new_sales: newClients / 12, prequalified: t('prequalified') / 12, leads: t('leads') / 12, prospects: t('contacts') / 12,
    attempts_per_day: newClients, attempts: newClients * WORK_DAYS_MONTH, from_plan: { year: plan.year, version: plan.version, label: plan.label } };
}

// Actual results so far in the plan year: new clients won, their first sale, and the activity.
function actuals(plan, data, today = new Date()) {
  const y = Number(plan.year), now = ym(today);
  const months = Array.from({ length: 12 }, (_, k) => `${y}-${String(k + 1).padStart(2, '0')}`).filter(m => m <= now);
  const elapsed = months.length; // months of the year started so far
  const group = classifier(data);
  const newWins = data.opps.filter(o => o.status === 'won' && Number(o.value_zar) > 0 && String(wonAt(o)).startsWith(String(y)) && group(o) === 'grow');
  const repName = Object.fromEntries(data.reps.map(r => [r.crm_user_id, r.name]));
  const avg = newWins.length ? sum(newWins, o => o.value_zar) / newWins.length : null;
  const ids = Object.keys(plan.shares || {}).filter(id => Number(plan.shares[id]) > 0);
  const activity = owners => {
    const per = months.map(m => compute(data, { owners, month: m, today }));
    return { contacts: sum(per, k => k.finding.prospects), leads: sum(per, k => k.finding.leads), prequalified: sum(per, k => k.finding.prequalified), attempts: sum(per, k => k.finding.attempts) };
  };
  const person = id => {
    const w = newWins.filter(o => o.owner_crm_user_id === id);
    return { id, new_clients: w.length, new_value: sum(w, o => o.value_zar), ...activity([id]) };
  };
  return {
    elapsed_months: elapsed,
    new_clients: newWins.length, new_value: sum(newWins, o => o.value_zar), avg_first_sale: avg,
    new_wins: newWins.map(o => ({ id: o.id, name: o.name, company: o.company || o.contact_name || '', rep: repName[o.owner_crm_user_id] || '', value: Number(o.value_zar) })),
    team: elapsed ? { ...activity(ids.length ? ids : null) } : { contacts: 0, leads: 0, prequalified: 0, attempts: 0 },
    people: elapsed ? ids.map(person) : ids.map(id => ({ id, new_clients: 0, new_value: 0, contacts: 0, leads: 0, prequalified: 0, attempts: 0 })),
  };
}

// The flag that can't be hidden: actual first sale well away from the plan.
function drift(plan, n, a) {
  if (!a.avg_first_sale || a.new_clients < 2) return null;
  const ratio = a.avg_first_sale / plan.avg_first_sale;
  if (ratio > 0.8 && ratio < 1.25) return null;
  const need = n.team.net_new / a.avg_first_sale;
  return { actual: a.avg_first_sale, planned: Number(plan.avg_first_sale), new_clients_at_actual: need, new_clients_planned: n.team.new_clients, below: ratio < 1 };
}

module.exports = { DEFAULTS, numbers, monthlyNeeds, actuals, drift, funnel };
