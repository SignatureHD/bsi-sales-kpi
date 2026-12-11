const assert = require('assert');
const { dashboard } = require('../lib/dashboard');
const A = 'a';
const today = new Date('2026-12-11T08:00:00Z');
const data = {
  opps: [
    { id: 'w', owner_crm_user_id: A, status: 'won', stage_order: 8, stage_name: 'Close', value_zar: 100000, created_at: '2026-12-01', last_status_change_at: '2026-12-11', source: 'Referral' },
    { id: 'o', owner_crm_user_id: A, status: 'open', stage_order: 6, stage_name: 'Decision', value_zar: 50000, created_at: '2026-12-02', next_action: 'Call', next_action_due: '2026-12-20', close_date: '2027-01-15', last_stage_change_at: '2026-12-05' },
    { id: 'l', owner_crm_user_id: A, status: 'lost', stage_order: 3, stage_name: 'Qualification', value_zar: 0, created_at: '2026-12-03', source: 'Referral' },
    { id: 'x', owner_crm_user_id: A, status: 'open', stage_order: 1, stage_name: 'Discovery', value_zar: 0, created_at: '2026-10-01', last_stage_change_at: '2026-10-01' },
  ],
  history: [{ opportunity_id: 'l', stage_order: 4 }],
  invoices: [{ crm_user_id: A, invoice_date: '2026-12-05', amount_excl_vat: 10000 }],
  targets: [{ crm_user_id: A, month: '2026-12-01', budget_zar: 200000 }],
  reps: [{ crm_user_id: A, name: 'Rep A', active: true }], prospects: [], touches: [], events: [], overrides: [], jobs: [],
};
const d = dashboard(data, { period: 'month', today });
assert.deepStrictEqual(d.status.map(s => s.count), [1, 1, 1], 'open/won/lost added this month');
assert.strictEqual(d.win_rate.value, 0.5);
assert.strictEqual(d.funnel[0].count, 3);
assert.strictEqual(d.funnel.find(f => f.name === 'Solution Design').count, 3, 'won + decision deal + lost deal that reached step 4');
assert.strictEqual(d.funnel[d.funnel.length - 1].name, 'Won');
assert.strictEqual(d.funnel[1].name, 'Prequalification', 'default step name');
assert.strictEqual(d.sources.find(s => s.source === 'Referral').total, 2);
assert.deepStrictEqual(d.action.map(a => a.id), ['x'], 'old deal with no next action, stuck');
assert.strictEqual(Math.round(d.efficiency.avg_days), 10);
assert.strictEqual(d.invoiced.find(m => m.month === '2026-12').invoiced, 10000);
assert.strictEqual(d.invoiced.length, 12);
console.log('dashboard tests passed');
