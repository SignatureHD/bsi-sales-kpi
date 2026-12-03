import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const rand = v => v == null ? '–' : 'R ' + Math.round(v).toLocaleString('en-ZA');
const pct = v => v == null ? '–' : Math.round(v * 100) + '%';
const num = (v, d = 0) => v == null ? '–' : Number(v).toLocaleString('en-ZA', { maximumFractionDigits: d, minimumFractionDigits: d });
const STATUS_COLOUR = { Unqualified: 'bg-slate-400', Pipeline: 'bg-blue-600', Forecast: 'bg-orange-500', Signed: 'bg-green-600' };
const SOURCE = { own: "this rep's last 12 months", team: "team's last 12 months", default: 'starting estimate', override: 'set by Sales Manager' };

const cfg = await fetch('/api/config').then(r => r.json());
const sb = createClient(cfg.supabaseUrl, cfg.supabaseKey);
let session = (await sb.auth.getSession()).data.session;
let me = null;
const state = { view: 'me', rep: null, month: new Date().toISOString().slice(0, 7) };

async function api(path, opts = {}) {
  const res = await fetch(path, {
    ...opts,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session?.access_token || ''}`, ...(opts.headers || {}) },
  });
  const body = await res.json().catch(() => ({}));
  if (res.status === 401) { showSignin(); throw new Error(body.error || 'Please sign in'); }
  if (!res.ok) throw new Error(body.error || 'Something went wrong');
  return body;
}

function showError(msg) { $('error').textContent = msg; $('error').hidden = !msg; }

// ---------- sign in
function showSignin() { $('app').hidden = true; $('signin').hidden = false; }
$('signin-form').addEventListener('submit', async e => {
  e.preventDefault();
  const email = $('signin-email').value.trim().toLowerCase();
  $('signin-msg').textContent = 'Signing in…';
  const { error } = await sb.auth.signInWithPassword({ email, password: $('signin-password').value });
  $('signin-msg').textContent = error ? 'Email or password is wrong.' : '';
});
$('signout').addEventListener('click', async () => { await sb.auth.signOut(); location.reload(); });
$('change-pw').addEventListener('click', async () => {
  const pw = prompt('New password (at least 8 characters)');
  if (!pw) return;
  if (pw.length < 8) return alert('Password must be at least 8 characters.');
  const { error } = await sb.auth.updateUser({ password: pw });
  alert(error ? error.message : 'Password changed.');
});
sb.auth.onAuthStateChange((_e, s) => { const had = !!session; session = s; if (s && !had) start(); });

// ---------- layout
function renderTabs() {
  const tabs = [];
  if (me.crmUserId) tabs.push(['me', 'My figures']);
  if (me.canSeeTeam) tabs.push(['team', 'Team'], ['rep', 'One rep']);
  if (me.isManager) tabs.push(['targets', 'Targets']);
  $('tabs').innerHTML = tabs.map(([k, label]) =>
    `<button data-tab="${k}" class="px-3 py-1.5 rounded-md ${state.view === k ? 'bg-white shadow text-plum font-semibold' : 'text-slate-600'}">${label}</button>`).join('');
  $('tabs').querySelectorAll('button').forEach(b => b.onclick = () => { state.view = b.dataset.tab; refresh(); });
  $('rep-pick').hidden = state.view !== 'rep';
  $('month').hidden = state.view === 'targets';
}

function scope() { return state.view === 'team' ? 'team' : state.view === 'rep' ? (state.rep || me.reps[0]?.id) : 'me'; }

async function refresh() {
  showError('');
  renderTabs();
  $('view-kpis').hidden = state.view === 'targets';
  $('view-targets').hidden = state.view !== 'targets';
  try {
    if (state.view === 'targets') return await renderTargets();
    const k = await api(`/api/kpis?scope=${encodeURIComponent(scope())}&month=${state.month}`);
    renderKpis(k);
  } catch (e) { showError(e.message); }
}

// ---------- KPI view
function card({ title, big, sub, target, good, metric, help }) {
  const tone = good == null ? 'text-slate-900' : good ? 'text-green-700' : 'text-orange-600';
  const clickable = metric ? `data-metric="${metric}" data-title="${esc(title)}" role="button" tabindex="0"` : '';
  return `<div ${clickable} class="bg-white rounded-xl border border-slate-200 p-4 ${metric ? 'cursor-pointer hover:border-plum hover:shadow-sm' : ''}">
    <div class="text-sm text-slate-500 flex justify-between gap-2"><span>${esc(title)}</span>${metric ? '<span class="text-plum text-xs">View deals ›</span>' : ''}</div>
    <div class="text-3xl font-bold num mt-1 ${tone}">${big}</div>
    ${target ? `<div class="text-sm text-slate-600 mt-1 num">${target}</div>` : ''}
    ${sub ? `<div class="text-xs text-slate-500 mt-1">${sub}</div>` : ''}
    ${help ? `<div class="text-xs text-slate-400 mt-2">${esc(help)}</div>` : ''}
  </div>`;
}

function renderKpis(k) {
  const m = k.measures;
  const label = state.view === 'team' ? 'Team' : state.view === 'rep' ? (me.reps.find(r => r.id === scope())?.name || 'Rep') : 'My figures';
  $('scope-title').textContent = label;
  const monthName = new Date(`${k.month}-01T00:00:00Z`).toLocaleString('en-ZA', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  $('period-note').textContent = `${monthName} · coverage measured for ${k.quarter}`;

  $('measures').innerHTML = [
    card({ title: 'Pipeline coverage', big: m.coverage.value == null ? '–' : num(m.coverage.value, 1) + '×', good: m.coverage.value == null ? null : m.coverage.value >= 3,
      target: 'Target 3× the budget still to reach this quarter', sub: `${rand(m.coverage.forecast_value_zar)} quoted (steps 6–7) vs ${rand(m.coverage.remaining_budget_quarter_zar)} still to reach`, metric: 'forecast' }),
    card({ title: 'Decision-maker meetings', big: num(m.meetings.value), good: m.meetings.target ? m.meetings.value >= m.meetings.target : null,
      target: m.meetings.target ? `Need ${num(Math.ceil(m.meetings.target))} this month` : 'No budget set for this month', sub: 'Deals reaching step 3, Qualification', metric: 'meetings' }),
    card({ title: 'Quotes issued', big: num(m.quotes.value), good: m.quotes.target ? m.quotes.value >= m.quotes.target : null,
      target: m.quotes.target ? `Need ${num(Math.ceil(m.quotes.target))} this month` : 'No budget set for this month', sub: `${rand(m.quotes.value_zar)} quoted · deals reaching step 6`, metric: 'quotes' }),
    card({ title: 'Meetings that become quotes', big: pct(m.meeting_to_quote.value), good: m.meeting_to_quote.value == null ? null : m.meeting_to_quote.value >= 0.5,
      target: 'Benchmark 50%', sub: `Based on ${SOURCE[m.meeting_to_quote.source]}` }),
    card({ title: 'Win rate', big: pct(m.win_rate.value), sub: `Quotes that became signed deals · ${SOURCE[m.win_rate.source]}` }),
    card({ title: 'Average deal size', big: rand(m.avg_deal.value), sub: `Signed deals · ${SOURCE[m.avg_deal.source]}` }),
    card({ title: 'Invoiced this month', big: rand(m.invoiced.value), good: m.invoiced.target ? m.invoiced.value >= m.invoiced.target : null,
      target: `Budget ${rand(m.invoiced.target)}`, sub: `Year to date ${rand(m.invoiced.ytd)} of ${rand(m.invoiced.ytd_target)}` }),
    card({ title: 'Signed this month', big: num(k.activity.won_count), sub: `${rand(k.activity.won_value_zar)} · step 8, Close`, metric: 'won' }),
  ].join('');

  $('activity').innerHTML = [
    card({ title: 'New opportunities', big: num(k.activity.new_opportunities), sub: 'Added to the pipeline this month', metric: 'new' }),
    card({ title: 'Signed deals needed', big: num(Math.ceil(k.activity.deals_needed || 0)), sub: 'Monthly budget ÷ average deal size' }),
    card({ title: 'No next step or overdue', big: num(k.warnings.stale), good: k.warnings.stale === 0, sub: 'Open deals to update today', metric: 'stale' }),
    card({ title: 'Discovery over 30 days', big: num(k.warnings.discovery_over_30_days), good: k.warnings.discovery_over_30_days === 0, sub: 'Book the meeting or close as Lost', metric: 'discovery_old' }),
  ].join('');

  const max = Math.max(1, ...k.funnel.map(f => f.count));
  const names = { 1: 'Discovery', 2: 'Prequalification', 3: 'Qualification', 4: 'Solution Design', 5: 'Evaluation', 6: 'Decision', 7: 'Negotiation', 8: 'Close' };
  $('funnel').innerHTML = k.funnel.map(f => `
    <div data-metric="stage:${f.step}" data-title="Step ${f.step}: ${names[f.step]}" role="button" tabindex="0" class="flex items-center gap-3 text-sm cursor-pointer hover:bg-slate-50 rounded px-1">
      <div class="w-44 shrink-0"><span class="text-slate-400 num">${f.step}.</span> ${names[f.step]} <span class="text-xs text-slate-400">${pct(f.pct_complete)}</span></div>
      <div class="flex-1 bg-slate-100 rounded h-5 relative"><div class="${STATUS_COLOUR[f.status]} h-5 rounded" style="width:${(f.count / max) * 100}%"></div></div>
      <div class="w-10 text-right num">${f.count}</div>
      <div class="w-32 text-right num text-slate-600">${f.step >= 6 ? rand(f.value_zar) : ''}</div>
      <div class="w-24 text-xs text-slate-500">${f.status}</div>
    </div>`).join('');

  $('team-wrap').hidden = !k.byRep;
  if (k.byRep) {
    $('team-rows').innerHTML = k.byRep.map(r => `
      <tr class="border-b last:border-0">
        <td class="py-2 pr-3"><button data-rep="${esc(r.id)}" class="text-plum hover:underline">${esc(r.name)}</button></td>
        <td class="pr-3 text-right">${rand(r.measures.invoiced.value)}</td>
        <td class="pr-3 text-right">${rand(r.measures.invoiced.target)}</td>
        <td class="pr-3 text-right">${r.measures.coverage.value == null ? '–' : num(r.measures.coverage.value, 1) + '×'}</td>
        <td class="pr-3 text-right">${num(r.measures.meetings.value)} / ${num(Math.ceil(r.measures.meetings.target || 0))}</td>
        <td class="pr-3 text-right">${num(r.measures.quotes.value)} / ${num(Math.ceil(r.measures.quotes.target || 0))}</td>
        <td class="pr-3 text-right">${pct(r.measures.win_rate.value)}</td>
        <td class="pr-3 text-right">${num(r.warnings.stale)}</td>
      </tr>`).join('');
    $('team-rows').querySelectorAll('[data-rep]').forEach(b => b.onclick = () => { state.view = 'rep'; state.rep = b.dataset.rep; $('rep-pick').value = state.rep; refresh(); });
  }

  document.querySelectorAll('[data-metric]').forEach(el => {
    const go = () => openDrill(el.dataset.metric, el.dataset.title);
    el.onclick = go; el.onkeydown = e => { if (e.key === 'Enter') go(); };
  });
}

// ---------- drill-down
async function openDrill(metric, title) {
  $('drill-title').textContent = title;
  $('drill-rows').innerHTML = '<tr><td class="py-4 text-slate-500" colspan="8">Loading…</td></tr>';
  $('drill-empty').hidden = true;
  $('drill').hidden = false;
  try {
    const rows = await api(`/api/drill?scope=${encodeURIComponent(scope())}&month=${state.month}&metric=${encodeURIComponent(metric)}`);
    $('drill-empty').hidden = rows.length > 0;
    $('drill-rows').innerHTML = rows.map(r => `
      <tr class="border-b last:border-0 align-top">
        <td class="py-2 pr-3 font-medium">${esc(r.name)}</td>
        <td class="pr-3">${esc(r.client || '')}</td>
        <td class="pr-3">${esc(r.rep)}</td>
        <td class="pr-3 whitespace-nowrap">${r.step ? `${r.step}. ${esc(r.stage || '')}` : ''}${r.status !== 'open' ? ` <span class="text-xs text-slate-500">(${esc(r.status)})</span>` : ''}</td>
        <td class="pr-3 text-right">${r.step >= 6 || r.status === 'won' ? rand(r.value_zar) : 'R0'}</td>
        <td class="pr-3">${esc(r.next_action || '') || '<span class="text-orange-600">None</span>'}</td>
        <td class="pr-3 whitespace-nowrap">${esc(r.next_action_due || '')}</td>
        <td><a href="${esc(r.url)}" target="_blank" rel="noopener" class="text-plum hover:underline whitespace-nowrap">Open in CRM ›</a></td>
      </tr>`).join('');
  } catch (e) { $('drill-rows').innerHTML = `<tr><td class="py-4 text-red-700" colspan="8">${esc(e.message)}</td></tr>`; }
}
$('drill-close').onclick = () => { $('drill').hidden = true; };
$('drill').onclick = e => { if (e.target.id === 'drill') $('drill').hidden = true; };
document.addEventListener('keydown', e => { if (e.key === 'Escape') $('drill').hidden = true; });

// ---------- targets (Sales Manager)
async function renderTargets() {
  const year = $('target-year').value || String(new Date().getUTCFullYear() + 1);
  $('target-year').value = year;
  const t = await api(`/api/targets?year=${year}`);
  const months = Array.from({ length: 12 }, (_, i) => `${year}-${String(i + 1).padStart(2, '0')}`);
  const short = m => new Date(`${m}-01T00:00:00Z`).toLocaleString('en-ZA', { month: 'short', timeZone: 'UTC' });
  // Months run down the page, reps across, so each box has room for a full rand amount.
  const long = m => new Date(`${m}-01T00:00:00Z`).toLocaleString('en-ZA', { month: 'long', timeZone: 'UTC' });
  const parse = s => Number(String(s).replace(/[^\d.]/g, '')) || 0;
  const fmt = v => v ? Math.round(v).toLocaleString('en-ZA') : '';
  const store = {};
  t.targets.forEach(x => { store[`${x.crm_user_id}|${String(x.month).slice(0, 7)}`] = Number(x.budget_zar) || 0; });
  const get = (rep, m) => store[`${rep}|${m}`] || 0;

  $('targets-head').innerHTML = `<tr class="text-left text-slate-500 border-b">
    <th class="pr-4 py-2">Month</th>${t.reps.map(r => `<th class="px-2 py-2 text-right whitespace-nowrap">${esc(r.name)}</th>`).join('')}
    <th class="px-2 py-2 text-right">Team</th></tr>`;
  $('targets-body').innerHTML = months.map(m => `
    <tr class="border-b border-slate-100">
      <td class="pr-4 py-1.5 whitespace-nowrap">${long(m)}</td>
      ${t.reps.map(r => `<td class="px-2 py-1.5"><div class="flex items-center gap-1"><span class="text-slate-400">R</span>
        <input data-rep="${esc(r.id)}" data-month="${m}" value="${fmt(get(r.id, m))}" inputmode="numeric" placeholder="0"
          class="w-36 border border-slate-300 rounded px-2 py-1.5 text-right focus:outline-none focus:ring-2 focus:ring-plum" /></div></td>`).join('')}
      <td class="px-2 py-1.5 text-right font-semibold" data-total-month="${m}"></td></tr>`).join('') + `
    <tr class="bg-slate-50 font-semibold"><td class="pr-4 py-2">Year ${year}</td>
      ${t.reps.map(r => `<td class="px-2 py-2 text-right" data-total-rep="${esc(r.id)}"></td>`).join('')}
      <td class="px-2 py-2 text-right" data-total-all></td></tr>`;

  const totals = () => {
    months.forEach(m => { $('targets-body').querySelector(`[data-total-month="${m}"]`).textContent = rand(t.reps.reduce((a, r) => a + get(r.id, m), 0)); });
    t.reps.forEach(r => { $('targets-body').querySelector(`[data-total-rep="${CSS.escape(r.id)}"]`).textContent = rand(months.reduce((a, m) => a + get(r.id, m), 0)); });
    $('targets-body').querySelector('[data-total-all]').textContent = rand(t.reps.reduce((a, r) => a + months.reduce((b, m) => b + get(r.id, m), 0), 0));
  };
  totals();

  $('targets-body').querySelectorAll('input').forEach(inp => {
    const key = `${inp.dataset.rep}|${inp.dataset.month}`;
    inp.oninput = () => { store[key] = parse(inp.value); totals(); };       // totals update as you type
    inp.onchange = async () => {                                             // saves when you leave the box
      store[key] = parse(inp.value); inp.value = fmt(store[key]); totals();
      try {
        await api('/api/targets', { method: 'PUT', body: JSON.stringify({ crm_user_id: inp.dataset.rep, month: inp.dataset.month, budget_zar: store[key] }) });
        inp.classList.add('bg-green-50', 'border-green-500'); setTimeout(() => inp.classList.remove('bg-green-50', 'border-green-500'), 900);
      } catch (e) { inp.classList.add('border-red-500'); showError(e.message); }
    };
    inp.onkeydown = e => { if (e.key === 'Enter') inp.blur(); };
  });

  const ov = (rep, ratio) => t.overrides.find(o => o.crm_user_id === rep && o.ratio === ratio)?.value ?? '';
  $('overrides-body').innerHTML = t.reps.map(r => `
    <tr><td class="pr-4 py-1">${esc(r.name)}</td>
      <td class="pr-4"><input data-rep="${esc(r.id)}" data-ratio="avg_deal_zar" value="${ov(r.id, 'avg_deal_zar')}" class="w-32 border border-slate-300 rounded px-1.5 py-1 text-right" /></td>
      <td class="pr-4"><input data-rep="${esc(r.id)}" data-ratio="win_rate" value="${ov(r.id, 'win_rate') === '' ? '' : Math.round(ov(r.id, 'win_rate') * 100)}" class="w-20 border border-slate-300 rounded px-1.5 py-1 text-right" /></td>
      <td class="pr-4"><input data-rep="${esc(r.id)}" data-ratio="meetings_per_quote" value="${ov(r.id, 'meetings_per_quote')}" class="w-20 border border-slate-300 rounded px-1.5 py-1 text-right" /></td></tr>`).join('');
  $('overrides-body').querySelectorAll('input').forEach(inp => inp.onchange = async () => {
    const raw = inp.value.trim();
    const value = raw === '' ? null : inp.dataset.ratio === 'win_rate' ? Number(raw) / 100 : Number(raw);
    try { await api('/api/overrides', { method: 'PUT', body: JSON.stringify({ crm_user_id: inp.dataset.rep, ratio: inp.dataset.ratio, value }) }); }
    catch (e) { showError(e.message); }
  });
  await renderAccess();
}

async function renderAccess() {
  const people = await api('/api/access');
  $('access-body').innerHTML = people.map(p => `
    <tr class="border-b last:border-0">
      <td class="py-2 pr-3">${esc(p.name)}</td>
      <td class="pr-3">${esc(p.email)}</td>
      <td class="pr-3">${esc(p.role)}${p.kind === 'Added' ? '' : ' <span class="text-xs text-slate-400">(CRM user)</span>'}</td>
      <td class="pr-3 text-slate-500">${p.lastSignIn ? new Date(p.lastSignIn).toLocaleString('en-ZA') : 'Never'}</td>
      <td class="whitespace-nowrap text-right">
        <button data-pw="${esc(p.email)}" class="text-plum hover:underline">${p.hasAccount ? 'Reset password' : 'Set password'}</button>
        ${p.removable ? `<button data-rm="${esc(p.email)}" class="text-slate-400 hover:text-red-700 ml-3">Remove</button>` : ''}
      </td></tr>`).join('');
  $('access-body').querySelectorAll('[data-pw]').forEach(b => b.onclick = async () => {
    const pw = prompt(`New password for ${b.dataset.pw} (at least 8 characters)`);
    if (!pw) return;
    try { await api('/api/access/password', { method: 'POST', body: JSON.stringify({ email: b.dataset.pw, password: pw }) }); alert('Password set. Tell them their password yourself.'); renderAccess(); }
    catch (e) { showError(e.message); }
  });
  $('access-body').querySelectorAll('[data-rm]').forEach(b => b.onclick = async () => {
    if (!confirm(`Remove access for ${b.dataset.rm}?`)) return;
    try { await api(`/api/access/${encodeURIComponent(b.dataset.rm)}`, { method: 'DELETE' }); renderAccess(); }
    catch (e) { showError(e.message); }
  });
}
$('access-form').addEventListener('submit', async e => {
  e.preventDefault();
  try {
    await api('/api/access', { method: 'PUT', body: JSON.stringify({ name: $('access-name').value, email: $('access-email').value, role: $('access-role').value }) });
    $('access-form').reset(); renderAccess();
  } catch (err) { showError(err.message); }
});
$('target-year').onchange = () => refresh();
$('sync-now').onclick = async () => {
  $('sync-msg').textContent = 'Refreshing…';
  try { const r = await api('/api/sync', { method: 'POST' }); $('sync-msg').textContent = `Done: ${r.deals} deals.`; }
  catch (e) { $('sync-msg').textContent = e.message; }
};

// ---------- start
$('month').value = state.month;
$('month').onchange = () => { state.month = $('month').value || state.month; refresh(); };
$('rep-pick').onchange = () => { state.rep = $('rep-pick').value; refresh(); };

async function start() {
  try {
    me = await api('/api/me');
  } catch (e) { $('signin-msg').textContent = e.message; showSignin(); return; }
  $('signin').hidden = true; $('app').hidden = false;
  if (!me.crmUserId) state.view = 'team';
  $('rep-pick').innerHTML = me.reps.map(r => `<option value="${esc(r.id)}">${esc(r.name)}</option>`).join('');
  state.rep = me.reps[0]?.id || null;
  $('sync-note').textContent = me.lastSync?.at ? `Deals last refreshed ${new Date(me.lastSync.at).toLocaleString('en-ZA')}` : 'Deals not refreshed yet';
  refresh();
}

if (session) start(); else showSignin();
