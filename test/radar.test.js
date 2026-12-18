const assert = require('assert');
const { radar, accountBook } = require('../lib/radar');

// Names differ between finance and the CRM.
const book = accountBook([
  { client: 'FASTCASH TRUST t/a KND Finance' }, { client: 'FINFIX' }, { client: 'Barko Loans' }, { client: 'Capitec Bank Ltd' }, { client: 'First Rand Bank Limited' },
]);
assert.strictEqual(book.match('KND Finance'), 'fastcash trust t a knd finance', 'trading-as name');
assert.strictEqual(book.match('FinFix Shared Services (Pty) Ltd'), 'finfix', 'whole-word prefix');
assert.strictEqual(book.match('Barko Financial Services (Pty) Ltd'), 'barko loans', 'same distinctive first word');
assert.strictEqual(book.match('Bank Windhoek'), null, 'generic first word does not match');
assert.strictEqual(book.match('First National Bank'), null, 'generic first word does not match');
assert.strictEqual(book.match('Private'), null);

const A = 'a', B = 'b';
const today = new Date('2026-12-18T10:00:00Z');
const data = {
  reps: [{ crm_user_id: A, name: 'Rep A', active: true }, { crm_user_id: B, name: 'Rep B', active: true }],
  invoices: [
    { client: 'Big Client Ltd', invoice_date: '2026-03-01', amount_excl_vat: 900000, programme: 'X', crm_user_id: A },
    { client: 'Big Client Ltd', invoice_date: '2026-06-01', amount_excl_vat: 100000, programme: 'Y', crm_user_id: A },
    { client: 'Repeat Co', invoice_date: '2026-02-01', amount_excl_vat: 200000, programme: 'X', crm_user_id: A },
    { client: 'Jane Learner', invoice_date: '2026-05-01', amount_excl_vat: 8000, programme: 'DC', crm_user_id: B },
  ],
  opps: [
    { id: 'o1', owner_crm_user_id: B, status: 'open', stage_order: 6, stage_name: 'Decision', value_zar: 50000, company: 'New Bank', contact_id: 'c1', created_at: '2026-11-01' },
    { id: 'o2', owner_crm_user_id: B, status: 'open', stage_order: 1, stage_name: 'Discovery', value_zar: 0, company: 'New Bank', contact_id: 'c2', created_at: '2026-11-01' },
    { id: 'o3', owner_crm_user_id: A, status: 'open', stage_order: 5, stage_name: 'Evaluation', value_zar: 70000, company: 'Repeat Co (Pty) Ltd', contact_id: 'c3', created_at: '2026-11-01' },
    { id: 'o4', owner_crm_user_id: A, status: 'won', stage_order: 8, value_zar: 300000, company: 'Fresh Co', contact_id: 'c4', created_at: '2026-10-01', close_date: '2026-12-01', source: 'Big Client Referral' },
    { id: 'o5', owner_crm_user_id: B, status: 'abandoned', stage_order: 1, value_zar: 0, company: 'Cold Co', contact_id: 'c5', created_at: '2026-09-01' },
    { id: 'o7', owner_crm_user_id: B, status: 'open', stage_order: 3, value_zar: 20000, company: 'Partnered Co', contact_id: 'c7', created_at: '2026-11-01', source: 'Partner X Referral' },
    { id: 'o6', owner_crm_user_id: A, status: 'won', stage_order: 8, value_zar: 99000, company: 'Old Win', contact_id: 'c6', created_at: '2026-01-01', close_date: '2026-02-01' },
  ],
  prospects: [
    { contact_id: 'p1', owner_crm_user_id: B, name: 'Pat', company: 'Prospect Co', tags: ['prospect'], prospect_at: '2026-12-15T08:00:00Z' },
    { contact_id: 'p2', owner_crm_user_id: B, name: 'Lee', company: 'Lead Co', tags: ['lead'], lead_at: '2026-10-01T08:00:00Z' },
    { contact_id: 'p3', owner_crm_user_id: A, name: 'Ann', company: 'Big Client Ltd', tags: ['client', 'testimonial'], is_client: true },
  ],
  touches: [],
};
const r = radar(data, { today, dealUrl: id => `deal/${id}` });
const at = name => r.dots.filter(d => d.name.startsWith(name)).map(d => `${d.state}${d.ring}`).sort();
assert.deepStrictEqual(at('New Bank'), ['P1'], 'quote out at a new company; its old Discovery deal does not keep it in Attraction');
assert.ok(at('Repeat Co').includes('G2'), 'existing client with an Evaluation deal');
assert.ok(at('Fresh Co').includes('P1'), 'new client won recently is still in Participation');
assert.deepStrictEqual(at('Old Win'), [], 'old wins drop off');
assert.ok(at('Big Client').includes('G4'), 'big client with no deal open sits on the outer ring');
assert.ok(at('Big Client').includes('L2'), 'referral source and testimonial put it in Leverage');
assert.deepStrictEqual(at('Prospect Co'), ['A4']);
assert.deepStrictEqual(at('Lead Co'), ['A3']);
assert.strictEqual(r.dots.find(d => d.name === 'Lead Co').cold, true, 'no touch in 14 days');
assert.strictEqual(r.dots.find(d => d.name === 'Prospect Co').cold, false);
assert.ok(!r.dots.some(d => d.name === 'Jane Learner'), 'small clients are counted, not plotted');
assert.strictEqual(r.benchmarks.growth.small.count, 1);
assert.strictEqual(r.benchmarks.growth.accounts, 2);
assert.strictEqual(r.benchmarks.growth.with_deal, 1, 'Repeat Co has a deal open');
assert.strictEqual(r.benchmarks.leverage.referrals, 1, 'a referral from a client');
assert.strictEqual(r.benchmarks.leverage.referral_value, 300000);
assert.deepStrictEqual(r.benchmarks.leverage.partners.map(p => p.name), ['Partner X'], 'a referrer who is not a client is a referral partner');
assert.ok(!r.dots.some(d => d.name === 'Partner X'), 'partners are not plotted');
assert.ok(at('Repeat Co').includes('L4'), 'client not asked yet: outer ring');
assert.ok(at('Fresh Co').includes('L4'), 'new client won recently is in Leverage too');
assert.strictEqual(r.dots.find(d => d.state === 'L' && d.name.startsWith('Big Client')).value, 1300000, 'return on client relationship: invoicing plus referred deals');
assert.strictEqual(r.benchmarks.leverage.asked, 1);
assert.strictEqual(r.benchmarks.leverage.testimonials, 1);
assert.strictEqual(r.benchmarks.attraction.dropped_early, 1);
assert.strictEqual(r.dots.find(d => d.name.startsWith('New Bank')).deals[0].url, 'deal/o1');

const rb = radar(data, { today, owners: [B] });
assert.ok(rb.dots.every(d => d.owner === B), 'scoped to one person');
assert.strictEqual(radar(data, { today, owners: [A] }).benchmarks.growth.small.count, 0, 'small clients counted for their own rep only');
const pb = rb.people.find(p => p.id === B);
assert.deepStrictEqual(pb.counts, { A: 2, P: 2, G: 0, L: 0 });
const pa = r.people.find(p => p.id === A);
assert.ok(pa.flags.some(f => f.kind === 'farming'), 'no new companies being attracted');
assert.ok(pa.flags.some(f => f.kind === 'table'), 'R1m with no deal open');
// ROCR matrix and Leverage KPIs
const lev = r.benchmarks.leverage;
const q = name => lev.matrix.find(m => m.name.startsWith(name))?.quadrant;
assert.strictEqual(q('Big Client'), 'Dynamic', 'two programmes and a referral');
assert.strictEqual(q('Fresh Co'), 'Transient', 'new client, one purchase, no referral');
assert.strictEqual(lev.matrix.find(m => m.name.startsWith('Big Client')).rocr, 1300000, 'ROCR = bought + referred');
const data2 = { ...data, prospects: [...data.prospects, { contact_id: 'c4', owner_crm_user_id: A, name: 'Fay', company: 'Fresh Co', tags: ['client', 'leverage asked', 'key brand'], is_client: true, tag_dates: { 'leverage asked': '2026-12-10T08:00:00Z' } }],
  clientTouches: [{ contact_id: 'c4', kind: 'survey_note', at: '2026-12-05T08:00:00Z' }, { contact_id: 'p3', kind: 'call_note', at: '2026-12-01T08:00:00Z' }],
  events: [{ kind: 'event', start_at: '2026-11-20T08:00:00Z' }] };
data2.opps = data2.opps.map(o => o.id === 'o4' ? { ...o, close_date: '2026-11-01' } : o);
const l2 = radar(data2, { today }).benchmarks.leverage;
assert.strictEqual(l2.asks_month, 1, 'leverage asked this month');
assert.strictEqual(l2.checkins_due, 1); assert.strictEqual(l2.checkins_done, 1, 'Survey: note after the win');
assert.strictEqual(l2.contacted_30d, 2, 'Fresh Co and Big Client touched in the last 30 days');
assert.strictEqual(l2.events_quarter, 1);
assert.ok(l2.matrix.find(m => m.name.startsWith('Fresh Co')).brand, 'key brand tag');
console.log('radar tests passed');
