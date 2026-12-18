// Sales Radar (Colleen Francis, Nonstop Sales Boom ch. 2): every client and prospect placed in one
// of the four states of engagement, plus the benchmarks for each state and a tunnel vision check.
//
//   Attraction    new companies still on the work list: prospect, lead, prequalified, and deals at
//                 steps 1-2 (Discovery, Prequalification: "unqualified" in the pipeline).
//   Participation new companies from step 3 (Qualification) to Close, plus new clients won recently
//                 and still being delivered.
//   Growth        existing clients (Client tag, or invoiced before): open deals, recent wins, and
//                 accounts invoiced in the last 12 months with no deal open (the outer ring).
//   Leverage      referral sources (deal Source mentions a referral) and contacts tagged
//                 testimonial, case study or reference.
//
// Ring 1 is closest to money (quote out or won); ring 4 is furthest (prospect, or no deal open).

const { workList, monthStart, addMonths, ym } = require('./kpi');

const DAY = 864e5;
const RECENT_WIN_DAYS = 120;
const ACCOUNT_MIN = 25000; // existing clients below this (mostly individual learners) are counted, not plotted
const LEVERAGE_TAGS = { 'case study': 1, testimonial: 2, reference: 3 };
const GENERIC = new Set(['bank', 'first', 'credit', 'national', 'debt', 'south', 'african', 'africa', 'the', 'financial', 'finance', 'services', 'group', 'standard', 'old', 'new', 'private', 'sa', 'consulting', 'solutions', 'institute']);
const RING_NAMES = {
  A: { 2: 'Prequalified', 3: 'Lead', 4: 'Prospect' },
  P: { 1: 'Quote out / won', 2: 'Solution and evaluation', 3: 'Qualifying' },
  G: { 1: 'Quote out / won', 2: 'Solution and evaluation', 3: 'Qualifying', 4: 'No deal open' },
  L: { 1: 'Case study', 2: 'Referral or testimonial', 3: 'Reference' },
};
const STATE_NAMES = { A: 'Attraction', P: 'Participation', G: 'Growth', L: 'Leverage' };

const sum = (xs, f = x => x) => xs.reduce((a, x) => a + (Number(f(x)) || 0), 0);
const amt = i => i.is_credit_note ? -Math.abs(Number(i.amount_excl_vat)) : Number(i.amount_excl_vat);
const norm = s => String(s || '').toLowerCase()
  .replace(/\((pty)\)|\bpty\b|\bltd\b|\blimited\b|\bcc\b|\bnpc\b|\binc\b/g, ' ')
  .replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
const isPrivate = s => !norm(s) || norm(s) === 'private';
const closedAt = o => o.last_status_change_at || (o.status === 'won' ? (o.close_date || o.updated_at) : o.updated_at);
// When a won deal was signed: its close date (wins are often entered in the CRM after the fact).
const signedOn = o => o.close_date || closedAt(o);
const ringForStep = s => s >= 6 ? 1 : s >= 4 ? 2 : 3;

// Existing client accounts from the invoice file, and a matcher from a company name to an account.
// Names differ between the CRM and finance ("KND Finance" vs "FASTCASH TRUST t/a KND Finance",
// "FinFix Shared Services" vs "FINFIX"), so a name matches on its trading-as part, a whole-word
// prefix, or the same distinctive first word.
function accountBook(invoices) {
  const accounts = new Map();
  const alias = new Map();
  for (const i of invoices) {
    const raw = String(i.client || '');
    const key = norm(raw);
    if (!key) continue;
    let a = accounts.get(key);
    if (!a) {
      a = { key, name: raw.trim(), invoices: [] };
      accounts.set(key, a);
      const parts = raw.split(/\bt\/a\b|\btrading as\b/i).map(norm).filter(Boolean);
      for (const n of [key, ...parts]) if (!alias.has(n)) alias.set(n, key);
    }
    a.invoices.push(i);
  }
  const aliases = [...alias.keys()];
  function match(name) {
    const n = norm(name);
    if (!n || n === 'private') return null;
    if (alias.has(n)) return alias.get(n);
    const pre = aliases.filter(a => n.startsWith(a + ' ') || a.startsWith(n + ' '));
    if (pre.length) return alias.get(pre.sort((x, y) => y.length - x.length)[0]);
    const w = n.split(' ')[0];
    if (w.length < 4 || GENERIC.has(w)) return null;
    const same = [...new Set(aliases.filter(a => a.split(' ')[0] === w).map(a => alias.get(a)))];
    return same.length === 1 ? same[0] : null;
  }
  return { accounts, match };
}

function radar(data, { owners = null, today = new Date(), dealUrl = () => null, contactUrl = () => null } = {}) {
  const inScope = id => !owners || owners.includes(id);
  const repName = Object.fromEntries(data.reps.map(r => [r.crm_user_id, r.name]));
  const yearAgo = addMonths(monthStart(ym(today)), -11);
  const recentInv = (data.invoices || []).filter(i => new Date(i.invoice_date) >= yearAgo && new Date(i.invoice_date) <= today);
  const book = accountBook(data.invoices || []);
  const firstInvoice = key => (book.accounts.get(key)?.invoices || []).map(i => String(i.invoice_date)).sort()[0] || null;
  const prospect = new Map((data.prospects || []).map(p => [p.contact_id, p]));

  // Each account's last 12 months: value, programmes, last invoice, and whose account it is (the
  // person with the most invoiced).
  const acct = new Map();
  for (const i of recentInv) {
    const key = norm(i.client); if (!key) continue;
    const a = acct.get(key) || { key, name: book.accounts.get(key)?.name || i.client, total: 0, programmes: new Set(), last: null, by: {} };
    const v = amt(i);
    a.total += v;
    if (i.programme) a.programmes.add(i.programme);
    if (!a.last || i.invoice_date > a.last) a.last = String(i.invoice_date);
    if (i.crm_user_id) a.by[i.crm_user_id] = (a.by[i.crm_user_id] || 0) + v;
    acct.set(key, a);
  }
  for (const a of acct.values()) a.owner = Object.entries(a.by).sort((x, y) => y[1] - x[1])[0]?.[0] || null;

  const dots = new Map();
  function add(d) {
    const k = `${d.state}|${d.key}`;
    const was = dots.get(k);
    if (!was) { dots.set(k, { ...d, deals: d.deals || [], notes: d.note ? [d.note] : [] }); return; }
    was.ring = Math.min(was.ring, d.ring);
    was.value += d.value || 0;
    was.deals.push(...(d.deals || []));
    if (d.note) was.notes.push(d.note);
    was.cold = was.cold === null ? d.cold : d.cold === null ? was.cold : was.cold && d.cold;
    if (was.private) { was.count += d.count || 1; was.name = `Private learners (${was.count})`; }
  }
  const existingFor = (o, key) => {
    const p = prospect.get(o.contact_id);
    if (p?.is_client) return true;
    const first = key ? firstInvoice(key) : null;
    return !!first && (!o.created_at || first < String(o.created_at).slice(0, 10));
  };
  const money = v => 'R' + Math.round(v || 0).toLocaleString('en-ZA');

  // 1. Deals: open ones, and wins still being delivered.
  const dealt = new Set(); // account keys with a live deal
  const activeContacts = new Set(); // contacts whose deal has reached Participation
  for (const o of data.opps) {
    const step = Number(o.stage_order) || 1;
    const recentWin = o.status === 'won' && signedOn(o) && (today - new Date(signedOn(o))) / DAY <= RECENT_WIN_DAYS;
    if (o.status !== 'open' && !recentWin) continue;
    const key = book.match(o.company) || book.match(o.contact_name);
    const existing = existingFor(o, key);
    const priv = !key && isPrivate(o.company);
    const ident = key || (priv ? `private|${o.owner_crm_user_id}` : norm(o.company) || `contact:${o.contact_id}`);
    let state, ring;
    if (existing) { state = 'G'; ring = o.status === 'won' ? 1 : ringForStep(step); }
    else if (o.status === 'won' || step >= 3) { state = 'P'; ring = o.status === 'won' ? 1 : ringForStep(step); }
    else { state = 'A'; ring = step >= 2 ? 2 : 3; }
    if (state !== 'A' && o.contact_id) activeContacts.add(o.contact_id);
    if (key && state === 'G') dealt.add(key);
    const v = Number(o.value_zar) || 0;
    add({
      key: ident, state, ring, owner: o.owner_crm_user_id, value: v, private: priv, count: 1,
      name: priv ? 'Private learners (1)' : (key ? (acct.get(key)?.name || book.accounts.get(key)?.name) : null) || o.company || o.contact_name || 'No name',
      cold: state === 'A' ? null : false, deals: [{ id: o.id, name: o.name, url: dealUrl(o.id) }],
      note: o.status === 'won' ? `Won ${String(signedOn(o)).slice(0, 10)}, ${money(v)}: ${o.name}` : `${o.stage_name || 'Step ' + step}, ${v ? money(v) : 'no quote value yet'}: ${o.name}`,
    });
  }

  // 2. The work list: tagged contacts with no deal past step 2 yet.
  for (const r of workList(data, null, today)) {
    if (activeContacts.has(r.contact_id)) continue;
    const key = book.match(r.company);
    const existing = !!key || !!prospect.get(r.contact_id)?.is_client;
    const ring = r.stage === 'Prequalified' ? 2 : r.stage === 'Lead' ? 3 : 4;
    const ident = key || (isPrivate(r.company) ? `contact:${r.contact_id}` : norm(r.company));
    add({
      key: ident, state: existing ? 'G' : 'A', ring: existing ? Math.max(3, ring) : ring, owner: r.owner, value: 0, cold: r.cold,
      name: (key && acct.get(key)?.name) || r.company || r.name, url: contactUrl(r.contact_id),
      note: `${r.stage}: ${r.name}${r.cold ? ' (no call or email in 14 days)' : ''}`,
    });
    if (key && existing) dealt.add(key);
  }

  // 3. Existing accounts with nothing open: the money on the table.
  for (const a of acct.values()) {
    if (a.total < ACCOUNT_MIN) continue;
    if (dealt.has(a.key)) continue;
    add({ key: a.key, state: 'G', ring: 4, owner: a.owner, value: a.total, name: a.name, cold: false,
      note: `Invoiced ${money(a.total)} in the last 12 months (${a.programmes.size} programme${a.programmes.size === 1 ? '' : 's'}), last invoice ${a.last}. No deal open.` });
  }

  // 4. Leverage: referral sources on deals, and advocacy tags on contacts.
  for (const o of data.opps) {
    if (!/referr/i.test(o.source || '') || new Date(o.created_at) < yearAgo) continue;
    const who = String(o.source).replace(/\b(referral|referred|referrer)\b/ig, '').replace(/\s+/g, ' ').trim();
    const v = Number(o.value_zar) || 0;
    add({ key: norm(who) || `ref:${o.id}`, state: 'L', ring: 2, owner: o.owner_crm_user_id, value: v, name: who || 'Referral',
      cold: false, deals: [{ id: o.id, name: o.name, url: dealUrl(o.id) }], note: `Referred ${o.company || o.contact_name || o.name} (${o.status}, ${money(v)})` });
  }
  for (const p of data.prospects || []) {
    const t = Object.keys(LEVERAGE_TAGS).filter(x => (p.tags || []).includes(x));
    if (!t.length) continue;
    const key = book.match(p.company) || norm(p.company) || `contact:${p.contact_id}`;
    add({ key, state: 'L', ring: Math.min(...t.map(x => LEVERAGE_TAGS[x])), owner: p.owner_crm_user_id || acct.get(key)?.owner, value: acct.get(key)?.total || 0,
      name: (acct.get(key)?.name) || p.company || p.name, cold: false, url: contactUrl(p.contact_id), note: `${t.join(', ')}: ${p.name}` });
  }

  // A company already in Participation or Growth is no longer in Attraction (an old Discovery deal
  // or a second contact there doesn't put it back).
  const engaged = new Set([...dots.values()].filter(d => d.state === 'P' || d.state === 'G').map(d => d.key));
  for (const [k, d] of dots) if (d.state === 'A' && engaged.has(d.key)) dots.delete(k);

  const all = [...dots.values()].map(d => ({ ...d, cold: !!d.cold, state_name: STATE_NAMES[d.state], ring_name: RING_NAMES[d.state][d.ring] || '', rep: repName[d.owner] || 'Unassigned' }));
  const shown = all.filter(d => inScope(d.owner));

  // ---------- benchmarks per state (the book's pp40-43, those our data can measure)
  const mine = data.opps.filter(o => inScope(o.owner_crm_user_id));
  const wl = workList(data, owners, today);
  const created12 = mine.filter(o => new Date(o.created_at) >= yearAgo);
  const dead = created12.filter(o => ['lost', 'abandoned'].includes(o.status));
  const open = mine.filter(o => o.status === 'open');
  const openQual = open.filter(o => (Number(o.stage_order) || 0) >= 3);
  const won90 = mine.filter(o => o.status === 'won' && signedOn(o) && (today - new Date(signedOn(o))) / DAY <= 90 && new Date(signedOn(o)) <= today);
  const accts = [...acct.values()].filter(a => a.total >= ACCOUNT_MIN && inScope(a.owner)).sort((a, b) => b.total - a.total);
  const smallOnes = [...acct.values()].filter(a => a.total < ACCOUNT_MIN && inScope(a.owner));
  const small = { count: smallOnes.length, total: sum(smallOnes, a => a.total) };
  const allAcctTotal = sum([...acct.values()].filter(a => inScope(a.owner)), a => a.total);
  const liveDeal = key => {
    const ds = all.filter(d => d.key === key && d.state === 'G' && d.ring < 4 && d.deals.length);
    if (!ds.length) return null;
    const d = ds[0];
    return { ring: d.ring, value: d.value, note: d.notes[0] || '', url: d.deals[0]?.url || null };
  };
  const referrals = created12.filter(o => /referr/i.test(o.source || ''));
  const tagCount = t => (data.prospects || []).filter(p => inScope(p.owner_crm_user_id) && (p.tags || []).includes(t)).length;

  const benchmarks = {
    attraction: {
      prospects: wl.filter(r => r.stage === 'Prospect').length,
      leads: wl.filter(r => r.stage === 'Lead').length,
      prequalified: wl.filter(r => r.stage === 'Prequalified').length,
      cold: wl.filter(r => r.cold).length,
      dropped_early: dead.filter(o => (Number(o.stage_order) || 0) <= 2).length,
      new_won_12m: mine.filter(o => o.status === 'won' && new Date(signedOn(o)) >= yearAgo && !existingFor(o, book.match(o.company) || book.match(o.contact_name))).length,
    },
    participation: {
      open_qualified: openQual.length,
      with_quote: openQual.filter(o => Number(o.value_zar) > 0).length,
      quote_value: sum(openQual, o => o.value_zar),
      won_90d: sum(won90, o => o.value_zar), won_90d_count: won90.length,
      lost_12m: dead.length, lost_with_reason: dead.filter(o => String(o.lost_reason || '').trim()).length,
    },
    growth: {
      accounts: accts.length, total: sum(accts, a => a.total), all_total: allAcctTotal,
      top3_share: allAcctTotal ? sum(accts.slice(0, 3), a => a.total) / allAcctTotal : null,
      avg_value: accts.length ? sum(accts, a => a.total) / accts.length : null,
      programmes_avg: accts.length ? sum(accts, a => a.programmes.size) / accts.length : null,
      with_deal: accts.filter(a => liveDeal(a.key)).length,
      small,
      top: accts.slice(0, 10).map(a => ({ name: a.name, rep: repName[a.owner] || '–', total: a.total, programmes: a.programmes.size, last: a.last, deal: liveDeal(a.key) })),
    },
    leverage: {
      referrals: referrals.length, referral_value: sum(referrals.filter(o => o.status !== 'lost' && o.status !== 'abandoned'), o => o.value_zar),
      testimonials: tagCount('testimonial'), case_studies: tagCount('case study'), references: tagCount('reference'),
    },
  };

  // ---------- tunnel vision check per person (Nonstop Sales Boom pp25-31)
  const people = [...new Set(shown.map(d => d.owner).filter(Boolean))].map(id => {
    const ds = shown.filter(d => d.owner === id);
    const n = s => ds.filter(d => d.state === s).length;
    const counts = { A: n('A'), P: n('P'), G: n('G'), L: n('L') };
    const total = ds.length;
    const theirs = data.opps.filter(o => o.owner_crm_user_id === id);
    const quotes = theirs.filter(o => o.status === 'open' && Number(o.stage_order) >= 6 && Number(o.value_zar) > 0).length;
    const dropped = theirs.filter(o => ['lost', 'abandoned'].includes(o.status) && (Number(o.stage_order) || 0) <= 2 && new Date(o.created_at) >= yearAgo).length;
    const table = ds.filter(d => d.state === 'G' && d.ring === 4).sort((a, b) => b.value - a.value);
    const flags = [];
    if (!counts.A && total) flags.push({ kind: 'farming', title: 'Too much farming', text: `No new companies in Attraction. ${counts.G} of ${total} are existing clients.` });
    if (counts.A >= 5 && quotes <= 1) flags.push({ kind: 'prospecting', title: 'Too much prospecting', text: `${counts.A} in Attraction but ${quotes ? 'only 1 quote' : 'no quotes'} out.${dropped ? ` ${dropped} deal${dropped === 1 ? '' : 's'} dropped at Discovery or Prequalification.` : ''}` });
    if (counts.A && quotes >= 2 && counts.A < 3) flags.push({ kind: 'closing', title: 'Too much closing', text: `${quotes} quotes out but only ${counts.A} in Attraction: the pipeline will run dry after these close.` });
    if (sum(table, d => d.value) >= 500000) flags.push({ kind: 'table', title: 'Money on the table', text: `R${(sum(table, d => d.value) / 1e6).toFixed(1)}m of clients with no deal open (${table.slice(0, 3).map(d => d.name).join(', ')}).` });
    return { id, name: repName[id] || 'Unassigned', counts, total, flags };
  }).sort((a, b) => b.total - a.total);

  return { dots: shown, rings: RING_NAMES, states: STATE_NAMES, benchmarks, people, account_min: ACCOUNT_MIN, invoices_from: ym(yearAgo) };
}

module.exports = { radar, accountBook, norm, LEVERAGE_TAGS };
