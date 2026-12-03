const assert = require('assert');
const { compute, drill, chooseRatios, DEFAULT_RATIOS } = require('../lib/kpi');

const A = 'rep-a', B = 'rep-b';
const h = (opportunity_id, owner, stage_order, entered_at) => ({ opportunity_id, owner_crm_user_id: owner, stage_order, entered_at });
const opps = [
  { id: 'o1', owner_crm_user_id: A, status: 'open', stage_order: 6, value_zar: 300000, created_at: '2027-01-05', next_action: 'Call', next_action_due: '2027-01-30' },
  { id: 'o2', owner_crm_user_id: A, status: 'open', stage_order: 7, value_zar: 150000, created_at: '2026-12-10', next_action: null, next_action_due: null },
  { id: 'o3', owner_crm_user_id: A, status: 'won', stage_order: 8, value_zar: 200000, created_at: '2026-11-01', updated_at: '2027-01-12' },
  { id: 'o4', owner_crm_user_id: B, status: 'lost', stage_order: 6, value_zar: 100000, created_at: '2026-10-01', updated_at: '2026-12-20' },
  { id: 'o5', owner_crm_user_id: B, status: 'open', stage_order: 1, value_zar: 0, created_at: '2026-11-01', last_stage_change_at: '2026-11-01', next_action: 'Email', next_action_due: '2027-02-01' },
  { id: 'o6', owner_crm_user_id: B, status: 'open', stage_order: 3, value_zar: 0, created_at: '2027-01-08', next_action: 'Meet', next_action_due: '2027-01-25' },
];
const history = [
  h('o1', A, 3, '2027-01-06'), h('o1', A, 6, '2027-01-15'),
  h('o2', A, 3, '2026-12-11'), h('o2', A, 6, '2026-12-20'),
  h('o3', A, 3, '2026-11-05'), h('o3', A, 6, '2026-12-01'),
  h('o4', B, 3, '2026-10-05'), h('o4', B, 6, '2026-11-01'),
  h('o6', B, 3, '2027-01-09'),
];
const targets = [
  { crm_user_id: A, month: '2027-01-01', budget_zar: 211000 },
  { crm_user_id: B, month: '2027-01-01', budget_zar: 211000 },
  { crm_user_id: A, month: '2027-02-01', budget_zar: 100000 },
];
const invoices = [
  { crm_user_id: A, invoice_date: '2027-01-20', amount_excl_vat: 50000, is_credit_note: false },
  { crm_user_id: A, invoice_date: '2027-01-21', amount_excl_vat: 10000, is_credit_note: true },
];
const data = { opps, history, targets, invoices, overrides: [] };
const today = new Date('2027-01-22T08:00:00Z');

// Team view
const t = compute(data, { month: '2027-01', today });
assert.strictEqual(t.measures.meetings.value, 2, 'meetings in Jan: o1, o6');
assert.strictEqual(t.measures.quotes.value, 1, 'quotes in Jan: o1');
assert.strictEqual(t.measures.invoiced.value, 40000, 'invoice less credit note');
assert.strictEqual(t.measures.invoiced.target, 422000);
assert.strictEqual(t.measures.coverage.forecast_value_zar, 450000);
assert.strictEqual(t.measures.coverage.remaining_budget_quarter_zar, 522000 - 40000);
assert.strictEqual(t.activity.new_opportunities, 2);
assert.strictEqual(t.activity.won_count, 1);
assert.strictEqual(t.warnings.stale, 1, 'o2 has no next action');
assert.strictEqual(t.warnings.discovery_over_30_days, 1, 'o5 stuck in discovery');
assert.strictEqual(t.ratios.win_rate.value, 0.5, 'team: 1 won of 2 decided');
assert.strictEqual(t.ratios.avg_deal_zar.value, 200000);
assert.strictEqual(t.funnel.find(f => f.step === 7).value_zar, 150000);
assert.strictEqual(t.funnel.find(f => f.step === 3).value_zar, 0, 'no value before a quote');

// Rep A: only 1 decided quote, so team ratios are used
const a = compute(data, { owners: [A], month: '2027-01', today });
assert.strictEqual(a.ratios.win_rate.source, 'team');
assert.strictEqual(a.measures.meetings.value, 1);
assert.ok(Math.abs(a.activity.deals_needed - 211000 / 200000) < 1e-9);
assert.ok(Math.abs(a.measures.quotes.target - (211000 / 200000) / 0.5) < 1e-9);

// Overrides win
const r = chooseRatios({ ...data }, [A], new Date('2027-02-01'), [{ crm_user_id: A, ratio: 'win_rate', value: 0.3 }]);
assert.strictEqual(r.win_rate.value, 0.3);
assert.strictEqual(r.win_rate.source, 'override');

// Empty data falls back to defaults
const e = chooseRatios({ opps: [], history: [] }, [A], new Date('2027-02-01'));
assert.strictEqual(e.avg_deal_zar.value, DEFAULT_RATIOS.avg_deal_zar);
assert.strictEqual(e.avg_deal_zar.source, 'default');

// Drill-down matches the numbers and respects the rep filter
assert.deepStrictEqual(drill(data, { month: '2027-01', metric: 'meetings', today }).map(o => o.id).sort(), ['o1', 'o6']);
assert.deepStrictEqual(drill(data, { owners: [B], month: '2027-01', metric: 'meetings', today }).map(o => o.id), ['o6']);
assert.deepStrictEqual(drill(data, { month: '2027-01', metric: 'forecast', today }).map(o => o.id), ['o1', 'o2']);
assert.deepStrictEqual(drill(data, { month: '2027-01', metric: 'stale', today }).map(o => o.id), ['o2']);
assert.deepStrictEqual(drill(data, { month: '2027-01', metric: 'stage:1', today }).map(o => o.id), ['o5']);

console.log('All KPI tests passed');
