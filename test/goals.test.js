const assert = require('assert');
const { numbers, monthlyNeeds, actuals, drift } = require('../lib/goals');
const { compute } = require('../lib/kpi');
const near = (a, b, tol = 0.01) => assert.ok(Math.abs(a - b) <= tol, `${a} != ${b}`);

const plan = { year: 2027, version: 1, label: 'Original', goal: 16000000, floor: 12500000, secured_start: 1138282, new_share: 0.6, avg_first_sale: 320000,
  contact_to_lead: 0.38, lead_to_prequal: 0.39, prequal_to_sale: 0.29, shares: { c: 0.05, g: 0.475, p: 0.475 }, created_at: '2027-01-05T00:00:00Z' };

// Worked example agreed with Glen (Dec 2026)
const n = numbers(plan, null);
near(n.team.still, 14861718);
near(n.team.net_new, 8917030.8);
near(n.team.new_clients, 8917030.8 / 320000, 1e-6);
near(n.team.prequalified, 96.09, 0.01);
near(n.team.leads, 246.4, 0.1);
near(n.team.contacts, 648.4, 0.1);
near(n.people.find(x => x.id === 'g').contacts, 648.4 * 0.475, 0.1);
assert.ok(n.floor.new_clients < n.team.new_clients);

// Monthly needs for the KPI screens
const mg = monthlyNeeds(plan, ['g']);
near(mg.prospects, n.team.contacts * 0.475 / 12, 1e-6);
near(mg.attempts_per_day, n.team.new_clients * 0.475, 1e-6);
const mt = monthlyNeeds(plan, null);
near(mt.prospects, n.team.contacts / 12, 1e-6);
assert.strictEqual(monthlyNeeds(plan, ['someone-else']), null);

// Deals won after the plan was set add to "secured"
const data = {
  opps: [
    { id: 'w', owner_crm_user_id: 'g', status: 'won', value_zar: 300000, company: 'NewCo', created_at: '2027-01-10', last_status_change_at: '2027-02-01', billing_start: '2027-03-01', deposit_pct: 100, instalments: 1 },
    { id: 'w2', owner_crm_user_id: 'p', status: 'won', value_zar: 60000, company: 'OtherCo', created_at: '2027-01-10', last_status_change_at: '2027-02-15', close_date: '2027-02-15' },
    { id: 'old', owner_crm_user_id: 'g', status: 'won', value_zar: 500000, company: 'Old', created_at: '2026-10-01', last_status_change_at: '2026-12-01', billing_start: '2027-01-01', deposit_pct: 100, instalments: 1 },
  ],
  history: [], invoices: [], targets: [], overrides: [], prospects: [], touches: [], events: [], jobs: [],
  reps: [{ crm_user_id: 'g', name: 'Glen' }, { crm_user_id: 'p', name: 'Peter' }, { crm_user_id: 'c', name: 'Cindee' }],
};
const n2 = numbers(plan, data);
near(n2.team.won_since, 360000);
near(n2.team.secured, 1138282 + 360000);

// Actuals and the drift flag (2 new clients averaging R180k, well below R320k)
const a = actuals(plan, data, new Date('2027-03-10'));
assert.strictEqual(a.new_clients, 2);
near(a.avg_first_sale, 180000);
const d = drift(plan, n2, a);
assert.ok(d && d.below);
near(d.new_clients_at_actual, n2.team.net_new / 180000, 1e-6);

// compute() takes finding-new-clients needs from the plan
const k = compute({ ...data, goalsPlans: [plan] }, { owners: ['g'], month: '2027-03', today: new Date('2027-03-10') });
near(k.finding.need.prospects, mg.prospects, 1e-6);
assert.strictEqual(k.needs_from_plan.label, 'Original');
// Activity is planned on the stretch: quotes/meetings needed use target x (goal / budget)
const { needsFor, stretchFactor } = require('../lib/kpi');
const withTarget = { ...data, goalsPlans: [plan], targets: [{ crm_user_id: 'g', month: '2027-03-01', budget_zar: 494792 }] };
near(stretchFactor(withTarget, 2027), 16000000 / 12500000, 1e-9);
const k2 = compute(withTarget, { owners: ['g'], month: '2027-03', today: new Date('2027-03-10') });
near(k2.measures.invoiced.target, 494792, 1e-6);
near(k2.month_view.stretch, 494792 * 1.28, 1e-6);
near(k2.measures.quotes.target, needsFor(494792 * 1.28, k2.ratios).quotes, 1e-6);
console.log('goals tests passed');
