const assert = require('assert');
const { forecast, changes, snapshotDue, classifier } = require('../lib/forecast');

const A = 'rep-a', B = 'rep-b';
const today = new Date('2026-12-07T10:00:00Z');
const opps = [
  // signed agreement: R1.2m, 30% deposit, 12 instalments from Jan 2027, existing client (invoiced before)
  { id: 'w1', owner_crm_user_id: A, status: 'won', stage_order: 8, value_zar: 1200000, company: 'Capitec Bank', created_at: '2026-10-01', billing_start: '2027-01-01', deposit_pct: 30, instalments: 12 },
  // quoted, new client, closes Feb 2027
  { id: 'q1', owner_crm_user_id: A, status: 'open', stage_order: 6, value_zar: 300000, company: 'New Co', created_at: '2026-11-20', close_date: '2027-02-15' },
  // quoted, no close date -> current month, flagged; Client tag on contact -> Protect
  { id: 'q2', owner_crm_user_id: B, status: 'open', stage_order: 7, value_zar: 50000, company: 'Tagged Client', contact_id: 'c9', created_at: '2026-12-01' },
  // early-stage deal: not in the forecast
  { id: 'e1', owner_crm_user_id: B, status: 'open', stage_order: 3, value_zar: 90000, company: 'Early', created_at: '2026-12-01' },
];
const data = {
  opps,
  invoices: [
    { crm_user_id: A, invoice_date: '2026-03-10', amount_excl_vat: 400000, client: 'Capitec Bank (Pty) Ltd', is_credit_note: false },
    { crm_user_id: A, invoice_date: '2026-12-02', amount_excl_vat: 100000, client: 'Capitec Bank', is_credit_note: false },
    { crm_user_id: B, invoice_date: '2026-12-03', amount_excl_vat: 20000, client: 'Other', is_credit_note: false },
  ],
  targets: [
    { crm_user_id: A, month: '2026-12-01', budget_zar: 200000 },
    { crm_user_id: B, month: '2026-12-01', budget_zar: 100000 },
    { crm_user_id: A, month: '2027-01-01', budget_zar: 500000 },
    { crm_user_id: A, month: '2027-02-01', budget_zar: 300000 },
  ],
  prospects: [{ contact_id: 'c9', is_client: true }],
  reps: [{ crm_user_id: A, name: 'Rep A', active: true }, { crm_user_id: B, name: 'Rep B', active: true }],
};

// classification
const g = classifier(data);
assert.strictEqual(g(opps[0]), 'protect', 'invoiced before the deal -> Protect');
assert.strictEqual(g(opps[1]), 'grow', 'never invoiced -> Grow');
assert.strictEqual(g(opps[2]), 'protect', 'Client tag -> Protect');

// team, next 3 months
const f = forecast(data, { owners: null, month: '2026-12', today });
assert.deepStrictEqual(f.next3.months.map(m => m.month), ['2026-12', '2027-01', '2027-02', '2027-03']);
const [dec, jan, feb] = f.next3.months;
assert.strictEqual(dec.invoiced, 120000);
assert.strictEqual(dec.budget, 300000);
assert.strictEqual(dec.quoted, 50000, 'no-date quote lands in the current month');
assert.strictEqual(dec.quoted_protect, 50000);
assert.strictEqual(jan.signed, 360000 + 70000, 'deposit 30% + first instalment');
assert.strictEqual(jan.signed_protect, 430000);
assert.strictEqual(jan.gap, 70000);
assert.strictEqual(feb.signed, 70000);
assert.strictEqual(feb.quoted_grow, 300000);
assert.strictEqual(feb.gap, 230000);
assert.ok(Math.abs(feb.coverage - 300000 / 230000) < 1e-9);
assert.strictEqual(feb.status, 'behind');
assert.strictEqual(f.no_date.count, 1);
assert.strictEqual(f.deals.length, 3, 'early-stage deal left out');

// one rep
const fa = forecast(data, { owners: [A], month: '2026-12', today });
assert.strictEqual(fa.next3.months[0].invoiced, 100000);
assert.strictEqual(fa.next3.months[0].quoted, 0);

// full year and past years
const y = forecast(data, { owners: null, month: '2026-06', today });
assert.strictEqual(y.year, 2026);
assert.strictEqual(y.year_view.months.length, 12);
assert.strictEqual(y.year_view.months[2].expected, 400000, 'past month = invoiced');
assert.strictEqual(y.past[0].year, 2026);
assert.strictEqual(y.past[0].invoiced, 520000);

// weekly changes
const snap = { taken_on: '2026-12-04', rows: [
  { opportunity_id: 'w1', owner_crm_user_id: A, status: 'open', stage_order: 7, value_zar: 1200000, billing_start: '2027-01-01', deposit_pct: 30, instalments: 12 },
  { opportunity_id: 'q1', owner_crm_user_id: A, status: 'open', stage_order: 6, value_zar: 250000, close_date: '2027-01-20' },
  { opportunity_id: 'gone', owner_crm_user_id: B, status: 'open', stage_order: 6, value_zar: 80000, close_date: '2027-01-10' },
] };
const c = changes(data, snap, { today });
assert.deepStrictEqual(c.items.won.map(r => r.id), ['w1']);
assert.deepStrictEqual(c.items.added.map(r => r.id), ['q2']);
assert.deepStrictEqual(c.items.later.map(r => [r.id, r.from, r.to]), [['q1', '2027-01', '2027-02']]);
assert.strictEqual(c.items.value_up[0].change, 50000);
assert.deepStrictEqual(c.items.lost.map(r => r.id), ['gone']);
const cb = changes(data, snap, { owners: [B], today });
assert.deepStrictEqual(cb.items.won, [], 'scoped to rep B');
assert.strictEqual(changes(data, null), null);

// snapshot timing (South African time)
assert.strictEqual(snapshotDue(null, today), true, 'first one is the baseline');
assert.strictEqual(snapshotDue('2026-12-07', new Date('2026-12-10T10:00:00Z')), false, 'Thursday');
assert.strictEqual(snapshotDue('2026-12-07', new Date('2026-12-11T03:00:00Z')), false, 'Friday 05:00 SA');
assert.strictEqual(snapshotDue('2026-12-07', new Date('2026-12-11T05:00:00Z')), true, 'Friday 07:00 SA');
assert.strictEqual(snapshotDue('2026-12-11', new Date('2026-12-11T09:00:00Z')), false, 'already taken today');

console.log('forecast tests passed');
