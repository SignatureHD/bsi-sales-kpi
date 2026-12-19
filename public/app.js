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
const params = new URLSearchParams(location.search);
const viewAsId = params.get('viewas') || '';
const state = { goalsYear: new Date().getUTCFullYear() + (new Date().getUTCMonth() >= 9 ? 1 : 0), goalsVersion: null, db: { who: 'team', period: 'month' }, fc: { who: 'team', period: 'next3', year: new Date().getUTCFullYear() }, view: 'me', rep: '', month: new Date().toISOString().slice(0, 7), section: 'targets', actMode: 'week' };

async function api(path, opts = {}) {
  const res = await fetch(path, {
    ...opts,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session?.access_token || ''}`, ...(viewAsId ? { 'X-View-As': viewAsId } : {}), ...(opts.headers || {}) },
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
$('user-btn').addEventListener('click', e => { e.stopPropagation(); $('user-menu').hidden = !$('user-menu').hidden; });
document.addEventListener('click', () => { $('user-menu').hidden = true; });
$('change-pw').addEventListener('click', async () => {
  const pw = prompt('New password (at least 8 characters)');
  if (!pw) return;
  if (pw.length < 8) return alert('Password must be at least 8 characters.');
  const { error } = await sb.auth.updateUser({ password: pw });
  alert(error ? error.message : 'Password changed.');
});
$('settings-btn').addEventListener('click', () => { state.view = 'settings'; refresh(); });
sb.auth.onAuthStateChange((_e, s) => { const had = !!session; session = s; if (s && !had) start(); });

// ---------- layout
// Top bar grouped by when you use it: Today (daily), This week (Monday and Friday), The year.
// Performance is public, so everyone sees Dashboard, Forecast and Team. Plan and Review are private (own only for reps).
function tabGroups() {
  const rep = !!me.crmUserId, mgr = me.canSeeTeam;
  return [
    ['Today', [...(rep || mgr ? [['worklist', 'Work list']] : []), ...(rep ? [['me', 'My figures']] : [])]],
    ['This week', [['dashboard', 'Dashboard'], ['forecast', 'Forecast'], ['radar', 'Radar'], ['team', 'Team']]],
    ['The year', [...(mgr ? [['goals', 'Goals']] : []), ...(rep || mgr ? [['plan', mgr ? 'Plan' : 'My plan'], ['review', mgr ? 'Review' : 'My review']] : [])]],
    ['Help', [['guide', 'How to use']]],
  ].filter(([, t]) => t.length);
}
function renderTabs() {
  $('tabs').innerHTML = tabGroups().map(([g, tabs], i) =>
    `${i ? '<span class="hidden sm:block w-px h-6 bg-slate-200 mx-1"></span>' : ''}<div class="flex items-center gap-1"><span class="text-[10px] uppercase tracking-wide text-slate-400 px-1">${g}</span><div class="flex gap-1 bg-slate-100 rounded-lg p-1">${
      tabs.map(([k, label]) => `<button data-tab="${k}" class="px-3 py-1.5 rounded-md ${state.view === k ? 'bg-white shadow text-plum font-semibold' : 'text-slate-600'}">${label}</button>`).join('')}</div></div>`).join('');
  $('tabs').querySelectorAll('button').forEach(b => b.onclick = () => { state.view = b.dataset.tab; refresh(); });
  $('rep-pick').hidden = state.view !== 'team';
  $('settings-btn').hidden = !me.isManager;
  $('settings-btn').classList.toggle('text-plum', state.view === 'settings');
  renderStartHere();
}

// ---------- Start here: what to do today, by day of the week (South African time)
function saToday() {
  const d = new Date(new Date().toLocaleString('en-US', { timeZone: 'Africa/Johannesburg' }));
  const force = { mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6, sun: 0 }[params.get('day')];
  if (force != null) d.setDate(d.getDate() + ((force - d.getDay() + 7) % 7));
  return d;
}
function dayPlan() {
  const d = saToday(), wd = d.getDay(), last = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
  const has = k => tabGroups().some(([, t]) => t.some(([x]) => x === k));
  const step = (k, label, what) => has(k) ? [{ k, label, what }] : [];
  let title, steps;
  if (wd === 1) { title = 'Monday: start the week'; steps = [...step('dashboard', 'Dashboard', 'clear the deals needing action'), ...step('worklist', 'Work list', "plan this week's calls and meetings")]; }
  else if (wd === 5) { title = 'Friday: forecast call'; steps = [...step('forecast', 'Forecast', 'what changed this week'), ...step('team', 'Team', 'how everyone is tracking'), ...step('worklist', 'Work list', 'set up Monday')]; }
  else if (wd === 0 || wd === 6) { title = 'Weekend: quick check'; steps = [...step('me', 'My figures', 'where you stand this month'), ...step('team', 'Team', 'how everyone is tracking')]; }
  else { title = 'Today: work your list'; steps = [...step('worklist', 'Work list', 'calls, emails and meetings'), ...step('me', 'My figures', 'is your activity on track?')]; }
  if (d.getDate() >= last - 5) steps.push(...step('review', me.canSeeTeam ? 'Review' : 'My review', 'month-end: complete the review'));
  const open = wd === 1 ? 'dashboard' : wd === 5 ? 'forecast' : (wd === 0 || wd === 6) ? (me.crmUserId ? 'me' : 'team') : (has('worklist') ? 'worklist' : 'dashboard');
  return { title, steps, open: has(open) ? open : steps[0]?.k || 'dashboard' };
}
function renderStartHere() {
  const el = $('start-here');
  if (state.view === 'settings') { el.hidden = true; return; }
  const p = dayPlan();
  el.hidden = !p.steps.length;
  el.innerHTML = `<span class="font-semibold text-plum">Start here · ${esc(p.title)}</span>` + p.steps.map((s, i) =>
    `<button data-go="${s.k}" class="flex items-center gap-1.5 rounded-full px-3 py-1 ${state.view === s.k ? 'bg-plum text-white' : 'bg-plum-light text-plum-dark hover:bg-plum/20'}"><b>${i + 1}</b> ${esc(s.label)}<span class="${state.view === s.k ? 'text-white/80' : 'text-slate-500'}">· ${esc(s.what)}</span></button>`).join('<span class="text-slate-300">›</span>');
  el.querySelectorAll('[data-go]').forEach(b => b.onclick = () => { state.view = b.dataset.go; if (state.view === 'team') state.rep = ''; refresh(); });
}

// ---------- How to use: buttons open the page a step talks about; hide those this person can't open.
function renderGuide() {
  const has = k => tabGroups().some(([, t]) => t.some(([x]) => x === k));
  document.querySelectorAll('#view-guide [data-go]').forEach(b => {
    b.hidden = !has(b.dataset.go);
    b.onclick = () => { state.view = b.dataset.go; if (state.view === 'team') state.rep = ''; window.scrollTo(0, 0); refresh(); };
  });
  document.querySelectorAll('#view-guide a[href^="#g-"]').forEach(a => a.onclick = e => { e.preventDefault(); document.querySelector(a.getAttribute('href'))?.scrollIntoView({ behavior: 'smooth' }); });
}

function scope() { return state.view === 'team' ? (state.rep || 'team') : 'me'; }

async function refresh() {
  showError('');
  renderTabs();
  $('view-kpis').hidden = ['settings', 'plan', 'review', 'worklist', 'forecast', 'dashboard', 'goals', 'radar', 'guide'].includes(state.view);
  $('view-radar').hidden = state.view !== 'radar';
  $('view-goals').hidden = state.view !== 'goals';
  $('view-forecast').hidden = state.view !== 'forecast';
  $('view-dashboard').hidden = state.view !== 'dashboard';
  $('view-worklist').hidden = state.view !== 'worklist';
  $('view-review').hidden = state.view !== 'review';
  $('view-settings').hidden = state.view !== 'settings';
  $('view-plan').hidden = state.view !== 'plan';
  $('view-guide').hidden = state.view !== 'guide';
  try {
    if (state.view === 'settings') return await renderSettings();
    if (state.view === 'plan') return await renderPlan();
    if (state.view === 'review') return await renderReview();
    if (state.view === 'worklist') return await renderWorkList();
    if (state.view === 'forecast') return await renderForecast();
    if (state.view === 'dashboard') return await renderDashboard();
    if (state.view === 'radar') return await renderRadar();
    if (state.view === 'goals') return await renderGoals();
    if (state.view === 'guide') return renderGuide();
    const [k, t, x] = await Promise.all([
      api(`/api/kpis?scope=${encodeURIComponent(scope())}&month=${state.month}`),
      api(`/api/trend?scope=${encodeURIComponent(scope())}&month=${state.month}`),
      api(`/api/expected?scope=${encodeURIComponent(scope())}&month=${state.month}`),
    ]);
    renderKpis(k);
    renderTrend(t);
    renderExpected(x);
  } catch (e) { showError(e.message); }
}

// ---------- shared visuals: target ring, progress bar, tile
const shareTone = p => p == null ? '#CBD5E1' : p >= 1 ? '#15803D' : p >= 0.6 ? '#83488E' : '#EA580C';
function ring(id, share, colour) {
  const s = share == null ? 0 : Math.max(0, Math.min(1, share));
  return dbChart(id, { type: 'doughnut', data: { datasets: [{ data: [s, 1 - s], backgroundColor: [colour || shareTone(share), '#EEF1F7'], borderWidth: 0 }] },
    options: { cutout: '78%', animation: { duration: 300 }, plugins: { legend: { display: false }, tooltip: { enabled: false } } } });
}
function ringBox(id, big, small, size = 'h-36 w-36') {
  const tiny = /h-(1\d|20|2[0-4])\b/.test(size);
  return `<div class="relative ${size} shrink-0"><canvas id="${id}"></canvas><div class="absolute inset-0 flex flex-col items-center justify-center pointer-events-none"><div class="${tiny ? 'text-sm' : 'text-2xl'} font-bold num">${big}</div>${tiny ? '' : `<div class="text-xs text-slate-500">${small}</div>`}</div></div>`;
}
function pbar(label, value, target, attrs = '', note = '') {
  const t = Math.ceil(target || 0), p = t ? value / t : null;
  const col = p == null ? 'bg-slate-300' : p >= 1 ? 'bg-green-600' : p >= 0.6 ? 'bg-plum' : 'bg-orange-500';
  return `<div ${attrs} class="py-1.5 -mx-2 px-2 rounded ${attrs ? 'cursor-pointer hover:bg-slate-50' : ''}">
    <div class="flex justify-between text-sm gap-2"><span>${label}${note}</span><span class="num whitespace-nowrap"><b class="${p == null ? '' : p >= 1 ? 'text-green-700' : 'text-slate-900'}">${num(value)}</b> <span class="text-slate-500">${t ? `of ${num(t)} needed` : ''}</span></span></div>
    <div class="h-2 bg-slate-100 rounded-full mt-1 overflow-hidden"><div class="h-2 ${col}" style="width:${p == null ? 0 : Math.min(100, p * 100)}%"></div></div></div>`;
}
function tile(label, value, sub = '', attrs = '') {
  return `<div ${attrs} class="rounded-lg bg-slate-50 p-3 ${attrs ? 'cursor-pointer hover:bg-plum-light/60' : ''}"><div class="text-xs text-slate-500">${label}</div><div class="text-lg font-bold num">${value}</div>${sub ? `<div class="text-xs text-slate-500">${sub}</div>` : ''}</div>`;
}


// Which figures the "needed" numbers come from (shown on every activity card; can't be switched off).
function basisLine(b) {
  if (!b) return '';
  const find = b.plan ? `Finding new clients: from the ${b.plan.year} prospecting goals (${esc(b.plan.label)}).` : 'Finding new clients: Nonstop Sales Boom ratios on the monthly target.';
  const rest = b.source === 'default' ? `Meetings and quotes: BSI starting figures (only ${b.decided} closed quote${b.decided === 1 ? '' : 's'} in the CRM so far; measured figures take over at 10).` : `Meetings and quotes: measured from ${b.decided} closed quotes.`;
  return `<p class="text-xs text-slate-500 mt-2">Based on: ${find} ${rest}</p>`;
}
const basisOf = k => ({ plan: k.needs_from_plan, source: k.ratios.win_rate.source, decided: k.ratios.team_decided_quotes_12m ?? k.ratios.decided_quotes_12m });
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

function renderMonthStrip(k) {
  const v = k.month_view;
  const name = new Date(`${k.month}-01T00:00:00Z`).toLocaleString('en-ZA', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  const p = v.target ? v.total / v.target : null;
  const m = (metric, title) => `data-metric="${metric}" data-title="${esc(title)}" role="button" tabindex="0"`;
  $('month-strip').innerHTML = `
    <div class="flex flex-col md:flex-row gap-6 md:items-center">
      ${ringBox('ms-ring', p == null ? '–' : pct(p), 'of target', 'h-40 w-40 mx-auto md:mx-0')}
      <div class="flex-1">
        <div class="text-sm text-slate-500">${esc(name)}</div>
        <div class="text-3xl font-bold num">${rand(v.total)} <span class="text-lg text-slate-500 font-semibold">of ${v.target ? rand(v.target) + ' target' : 'no target set'}</span></div>
        ${v.stretch ? `<div class="text-sm text-slate-500 num">Stretch ${rand(v.stretch)} · ${pct(v.total / v.stretch)} of the way there</div>` : ''}
        <div class="grid gap-3 grid-cols-2 lg:grid-cols-5 mt-4">
          ${tile('Invoiced so far', rand(v.invoiced), '', m('invoiced', 'Invoices this month'))}
          ${tile('Due from closed won', rand(v.due_not_invoiced), 'Not yet invoiced')}
          ${tile('Still to find', rand(v.still_to_find), v.still_to_find > 0 ? 'Target minus the above' : 'Covered')}
          ${tile('Pipeline this month', rand(v.quoted_could_close), 'Quotes that could invoice', m('forecast', 'Quoted deals (steps 6–7)'))}
          ${tile('Won this month', `${v.new_signed_count} · ${rand(v.new_signed_value)}`, 'New business', m('won', 'Won this month'))}
        </div>
        ${v.office_sales > 1 ? `<div class="text-xs text-slate-500 mt-2">Plus ${rand(v.office_sales)} office sales (no target).</div>` : ''}
      </div>
    </div>`;
  ring('ms-ring', p);
}

// Pipeline verdict in rands. Rule of thumb: about 1 in 3 quotes signs, so for every R1 still
// needed this quarter we want R3 in quotes that would invoice this quarter.
function pipelineVerdict(k) {
  const c = k.measures.coverage;
  const stillNeed = c.remaining_budget_quarter_zar, have = c.forecast_quarter_zar || 0, want = stillNeed * c.target;
  if (!c.budget_quarter_zar) return { status: 'none', stillNeed, have, want, short: 0 };
  if (stillNeed <= 0) return { status: 'met', stillNeed: 0, have, want: 0, short: 0 };
  const ratio = have / stillNeed;
  return { status: ratio >= c.target ? 'good' : ratio >= 2 ? 'close' : 'behind', stillNeed, have, want, short: Math.max(0, want - have) };
}
const VERDICT = {
  good: ['ON TRACK', 'border-green-500 bg-green-50', 'text-green-700', 'Keep it up.'],
  met: ['QUARTER BUDGET MET', 'border-green-500 bg-green-50', 'text-green-700', 'Build next quarter\'s quotes now.'],
  close: ['CLOSE', 'border-orange-400 bg-orange-50', 'text-orange-600', 'A little more needed.'],
  behind: ['BEHIND', 'border-red-500 bg-red-50', 'text-red-700', 'Click to see what is needed.'],
  none: ['NO BUDGET SET', 'border-slate-200 bg-white', 'text-slate-500', 'Set a budget under Settings.'],
};

function renderPipelineBlock(k) {
  const v = pipelineVerdict(k), [label, box, tone, hint] = VERDICT[v.status];
  const el = $('pipeline-block');
  el.className = `rounded-xl border-2 p-5 cursor-pointer ${box}`;
  el.innerHTML = `
    <div class="flex items-baseline justify-between"><div class="text-sm text-slate-600">Pipeline: ${esc(k.quarter)}</div>
      <div class="text-sm font-bold ${tone}">${label}</div></div>
    ${v.status === 'met' || v.status === 'none' ? `<div class="text-2xl font-bold mt-2 ${tone}">${label === 'QUARTER BUDGET MET' ? 'Quarter budget met' : 'No budget set'}</div>` : `
    <div class="flex items-center gap-5 mt-2">
      ${ringBox('pl-ring', v.stillNeed > 0 ? times(v.have / v.stillNeed) : '–', 'aim for 3x', 'h-28 w-28')}
      <div class="flex-1">
        <div class="text-2xl font-bold num ${tone}">${v.short > 0 ? `Short ${rand(v.short)} in quotes` : `${rand(v.have - v.want)} ahead`}</div>
        <div class="grid grid-cols-3 gap-3 mt-2 text-sm num">
          <div><div class="text-xs text-slate-500">Still to invoice</div><div class="font-semibold">${rand(v.stillNeed)}</div></div>
          <div><div class="text-xs text-slate-500">Pipeline wanted</div><div class="font-semibold">${rand(v.want)}</div></div>
          <div><div class="text-xs text-slate-500">Pipeline you have</div><div class="font-semibold">${rand(v.have)}</div></div>
        </div>
      </div>
    </div>`}
    <div class="text-xs text-slate-500 mt-3">Quotes on the table: ${rand(k.pipeline_view.forecast_value)} (${k.pipeline_view.forecast_count}) · ${hint}</div>
    ${(() => { const n = k.pipeline_view.next_quarter; if (!n || !n.budget) return '';
      const c = n.coverage == null ? 'text-green-700' : n.coverage >= 3 ? 'text-green-700' : n.coverage >= 2 ? 'text-orange-600' : 'text-red-700';
      return `<div class="text-sm mt-2 pt-2 border-t border-slate-200/70">Next quarter (${esc(n.label)}): <b class="num ${c}">${rand(n.quotes)}</b> in quotes against <b class="num">${rand(n.wanted)}</b> wanted${n.signed ? ` <span class="text-xs text-slate-500">(${rand(n.signed)} already signed)</span>` : ''}</div>`; })()}`;
  if (v.status !== 'met' && v.status !== 'none') ring('pl-ring', v.want ? v.have / v.want : null, v.have >= v.want ? '#15803D' : v.have >= v.want * 2 / 3 ? '#F59E0B' : '#DC2626');
  el.onclick = () => openDetail('gap');
  el.onkeydown = e => { if (e.key === 'Enter') openDetail('gap'); };
}

function renderActivityBlock(k) {
  const m = k.measures, w = k.week_view, week = state.actMode === 'week';
  // Every row opens its list: this month, or exactly this week (Monday to Sunday).
  const wkFrom = new Date(w.start), wkTo = new Date(wkFrom.getTime() + 7 * 864e5);
  const wkLabel = `week from ${wkFrom.toLocaleDateString('en-ZA', { day: 'numeric', month: 'short' })}`;
  const click = (metric, title) => metric ? `data-metric="${metric}" data-title="${esc(title + (week ? ` (${wkLabel})` : ' this month'))}"${week ? ` data-from="${wkFrom.toISOString()}" data-to="${wkTo.toISOString()}"` : ''} role="button" tabindex="0"` : '';
  const row = (label, value, target, metric, title, last) =>
    pbar(label, value, target, click(metric, title || label), last != null ? ` <span class="text-xs text-slate-400">last week ${num(last)}</span>` : '');
  const f = k.finding;
  const plain = (label, value, metric, title, last) => `<div ${click(metric, title || label)} class="flex items-center justify-between py-2 border-b -mx-2 px-2 rounded ${metric ? 'cursor-pointer hover:bg-slate-50' : ''}">
      <span>${label}${last != null ? ` <span class="text-xs text-slate-400">last week ${num(last)}</span>` : ''}</span><span class="font-bold num">${num(value)}</span></div>`;
  const stale = k.warnings.stale;
  const tab = (mode, label) => `<button data-act="${mode}" class="px-2.5 py-1 rounded-md text-xs ${state.actMode === mode ? 'bg-white shadow text-plum font-semibold' : 'text-slate-600'}">${label}</button>`;
  const from = new Date(w.start).toLocaleDateString('en-ZA', { day: 'numeric', month: 'short' });
  $('activity-block').innerHTML = `
    <div class="flex items-center justify-between mb-2"><div class="text-sm text-slate-600">Doing the work: ${week ? `week from ${from}` : 'this month'}</div>
      <div class="flex gap-1 bg-slate-100 rounded-lg p-0.5">${tab('week', 'This week')}${tab('month', 'This month')}</div></div>
    <div class="text-xs font-semibold uppercase tracking-wide text-slate-400 mt-1">Finding new clients</div>
    ${week ? row('Calls and emails (attempts)', w.this.attempts, w.need.attempts, 'attempts', 'Calls and emails', w.last.attempts)
           + row('New prospects', w.this.prospects, w.need.prospects, 'prospects', 'New prospects', w.last.prospects)
           + row('New leads', w.this.leads, w.need.leads, 'leads', 'New leads', w.last.leads)
           + row('Prequalified', w.this.prequalified, w.need.prequalified, 'prequalified', 'Prequalified', w.last.prequalified)
      : row('Calls and emails (attempts)', f.attempts, f.need.attempts, 'attempts', 'Calls and emails')
      + row('New prospects', f.prospects, f.need.prospects, 'prospects', 'New prospects')
      + row('New leads', f.leads, f.need.leads, 'leads', 'New leads')
      + row('Prequalified', f.prequalified, f.need.prequalified, 'prequalified', 'Prequalified')}
    <div class="text-xs font-semibold uppercase tracking-wide text-slate-400 mt-4">Meetings and quotes</div>
    ${week ? row('New-client meetings', w.this.meetings, w.need.meetings, 'meetings', 'New-client meetings', w.last.meetings)
           + plain('Client meetings', w.this.client_meetings, 'client_meetings', 'Client meetings', w.last.client_meetings)
           + row('Proposals sent (R100k+)', w.this.proposals, w.need.proposals, 'proposals', 'Proposals sent (R100k+)', w.last.proposals)
           + row('Small quotes sent', w.this.small_quotes, w.need.small_quotes, 'small_quotes', 'Small quotes sent', w.last.small_quotes)
      : row('New-client meetings', m.meetings.value, m.meetings.target, 'meetings', 'New-client meetings')
      + plain('Client meetings', m.meetings.client, 'client_meetings', 'Client meetings')
      + row('Proposals sent (R100k+)', m.proposals.value, m.proposals.target, 'proposals', 'Proposals sent (R100k+)')
      + row('Small quotes sent', m.small_quotes.value, m.small_quotes.target, 'small_quotes', 'Small quotes sent')}
    ${!m.meetings.calendar_ready ? '<div class="text-xs text-orange-600 mt-1">Meetings count once the "New meeting" and "Client meeting" calendars exist in the CRM.</div>' : ''}
    <div id="wl-summary" role="button" tabindex="0" class="flex items-center justify-between py-2 border-b cursor-pointer hover:bg-slate-50 -mx-2 px-2 rounded text-sm"></div>
    <div data-metric="cold" data-title="Gone cold: no call, email or note in 14 days" role="button" tabindex="0" class="flex items-center justify-between py-2 border-b cursor-pointer hover:bg-slate-50 -mx-2 px-2 rounded">
      <span>Gone cold (no touch in 14 days)</span><span class="font-bold num ${f.gone_cold ? 'text-orange-600' : 'text-green-700'}">${num(f.gone_cold)}</span></div>
    <div data-metric="stale" data-title="Deals with no next step" role="button" tabindex="0" class="flex items-center justify-between py-2 cursor-pointer hover:bg-slate-50 -mx-2 px-2 rounded">
      <span>Deals with no next step</span><span class="font-bold num ${stale ? 'text-red-700' : 'text-green-700'}">${num(stale)}${stale ? ' <span class="font-normal">fix today</span>' : ''}</span></div>
    ${basisLine(basisOf(k))}`;
  $('activity-block').querySelectorAll('[data-act]').forEach(b => b.onclick = () => { state.actMode = b.dataset.act; renderActivityBlock(k); bindMetrics(); renderWorkListSummary(); });
}

function renderGap(k) {
  const v = pipelineVerdict(k), r = k.ratios;
  const avg = r.avg_deal_zar.value, mpq = r.meetings_per_quote.value;
  const proposals = v.short > 0 ? Math.ceil(v.short / avg) : 0, meetings = Math.ceil(proposals * mpq);
  $('gap').innerHTML = `
    <h3 class="font-semibold mb-2">How to close the gap: ${esc(k.quarter)}</h3>
    ${v.short > 0 ? `
      <p class="text-sm">You are short <b>${rand(v.short)}</b> in quotes that would invoice this quarter.</p>
      <p class="text-sm mt-1">That is about <b>${proposals} more proposal${proposals === 1 ? '' : 's'}</b> (average deal ${rand(avg)}),
        from about <b>${meetings} decision-maker meeting${meetings === 1 ? '' : 's'}</b> (about ${num(mpq, 1)} meetings per proposal).</p>
      <p class="text-sm mt-3 font-semibold">Deals that could become quotes (steps 3–5):</p>
      <div id="gap-deals" class="text-sm mt-1 text-slate-500">Loading…</div>`
    : `<p class="text-sm">${v.status === 'none' ? 'No budget set for this quarter.' : 'Nothing short this quarter. Keep building quotes for next quarter.'}</p>`}`;
  if (v.short > 0) api(`/api/drill?scope=${encodeURIComponent(scope())}&month=${state.month}&metric=band:pipeline`).then(rows => {
    $('gap-deals').innerHTML = rows.length ? rows.map(d => `<div class="py-1 border-b last:border-0 flex justify-between gap-3"><span>${esc(d.name)} <span class="text-slate-400">· step ${d.step} · ${esc(d.rep)}</span></span><a class="text-plum hover:underline whitespace-nowrap" target="_blank" rel="noopener" href="${esc(d.url)}">Open in CRM ›</a></div>`).join('')
      : 'None yet. Find new opportunities: existing clients, referrals and calls.';
  }).catch(e => { $('gap-deals').textContent = e.message; });
}

function openDetail(anchor) {
  $('detail').hidden = false; $('detail-toggle').textContent = 'Less detail ▴';
  if (anchor) $(anchor).scrollIntoView({ behavior: 'smooth', block: 'start' });
}
$('detail-toggle').onclick = () => {
  const open = $('detail').hidden; $('detail').hidden = !open;
  $('detail-toggle').textContent = open ? 'Less detail ▴' : 'More detail ▾';
};

// Work list page: who is being worked, coldest first.
state.wlStage = state.wlStage || 'All';
state.wlSort = state.wlSort || null;
let wlRows = [];
async function renderWorkList() {
  // Who: managers pick a rep or everyone; reps see their own.
  const pick = $('wl-rep');
  if (me.canSeeTeam) {
    if (state.wlRep === undefined) state.wlRep = me.crmUserId || 'team';
    pick.hidden = false;
    pick.innerHTML = `<option value="team">Everyone</option>` + (me.reps || []).map(r => `<option value="${esc(r.id)}">${esc(r.name)}</option>`).join('');
    pick.value = state.wlRep;
    pick.onchange = () => { state.wlRep = pick.value; renderWorkList(); };
  } else { pick.hidden = true; state.wlRep = 'me'; }
  const sc = state.wlRep === me.crmUserId && !me.canSeeTeam ? 'me' : state.wlRep;
  try { wlRows = await api(`/api/worklist?scope=${encodeURIComponent(sc || 'me')}`); } catch (e) { $('wl-body').textContent = e.message; return; }
  $('wl-search').oninput = drawWorkList;
  drawWorkList();
}
function drawWorkList() {
  const el = $('wl-body');
  const q = ($('wl-search').value || '').trim().toLowerCase();
  const rows = wlRows.filter(r => !q || `${r.name} ${r.company || ''}`.toLowerCase().includes(q));
  const team = state.wlRep === 'team';
  const count = s => s === 'All' ? rows.length : rows.filter(r => r.stage === s).length;
  let shown = state.wlStage === 'All' ? rows : rows.filter(r => r.stage === state.wlStage);
  if (state.wlSort) {
    const { key, dir } = state.wlSort;
    shown = [...shown].sort((a, b) => {
      const x = a[key] ?? '', y = b[key] ?? '';
      return (typeof x === 'number' ? x - y : String(x).localeCompare(String(y))) * dir;
    });
  }
  const ago = d => { if (!d) return 'Never'; const n = Math.floor((Date.now() - new Date(d)) / 864e5); return n <= 0 ? 'Today' : n === 1 ? 'Yesterday' : `${n} days ago`; };
  const chip = s => `<button data-wl="${s}" class="px-3 py-1 rounded-md text-sm ${state.wlStage === s ? 'bg-white shadow text-plum font-semibold' : 'text-slate-600'}">${s} <span class="text-xs text-slate-400">${count(s)}</span></button>`;
  const cold = rows.filter(r => r.cold).length;
  const th = (key, label, cls = '') => `<th class="py-2 pr-3 ${cls}"><button data-sort="${key}" class="hover:text-plum">${label}${state.wlSort?.key === key ? (state.wlSort.dir > 0 ? ' ▴' : ' ▾') : ''}</button></th>`;
  el.innerHTML = `
    <div class="flex flex-wrap items-center justify-between gap-3 mb-3">
      <div class="text-sm text-slate-600">${rows.length} ${rows.length === 1 ? 'person' : 'people'}${cold ? ` · <span class="text-orange-700 font-semibold">${cold} gone cold</span>` : ''}</div>
      <div class="flex bg-slate-100 rounded-lg p-1">${['All', 'Prospect', 'Lead', 'Prequalified'].map(chip).join('')}</div>
    </div>
    ${shown.length ? `<div class="overflow-x-auto"><table class="w-full text-sm">
      <thead class="text-left text-slate-500 border-b"><tr>${th('name', 'Contact')}${th('company', 'Company')}${team ? th('rep', 'Rep') : ''}${th('stage', 'Stage')}${th('calls', 'Calls', 'text-right')}${th('last_touch', 'Last touch')}<th class="pr-3">Last outcome</th><th></th></tr></thead>
      <tbody>${shown.map(r => `<tr class="border-b last:border-0 align-top ${r.cold ? 'bg-orange-50' : ''}">
        <td class="py-2 pr-3 font-medium">${esc(r.name || '')}${r.inbound ? ' <span class="text-xs text-slate-400">inbound</span>' : ''}</td>
        <td class="pr-3">${r.company ? esc(r.company) : '<span class="text-xs text-slate-400">Business Name missing</span>'}</td>${team ? `<td class="pr-3">${esc(r.rep)}</td>` : ''}
        <td class="pr-3">${esc(r.stage)}</td><td class="pr-3 text-right num">${r.calls}</td>
        <td class="pr-3 whitespace-nowrap ${r.cold || !r.last_touch ? 'text-orange-700 font-semibold' : ''}">${ago(r.last_touch)}</td>
        <td class="pr-3 text-slate-600">${esc(r.last_outcome || '')}</td>
        <td><a href="${esc(r.url)}" target="_blank" rel="noopener" class="text-plum hover:underline whitespace-nowrap">Open in CRM ›</a></td></tr>`).join('')}</tbody></table></div>
      <div class="text-xs text-slate-500 mt-2">Add a "Call:" note on the contact after every Linkus call, and an "Email:" note after every email sent from Outlook. Click a column heading to sort.</div>`
    : `<div class="text-sm text-slate-500">${q ? 'Nobody matches that search.' : 'Nobody here yet. Tag contacts prospect, lead or prequalified in the CRM and they appear here within 10 minutes.'}</div>`}`;
  el.querySelectorAll('[data-wl]').forEach(b => b.onclick = () => { state.wlStage = b.dataset.wl; drawWorkList(); });
  el.querySelectorAll('[data-sort]').forEach(b => b.onclick = () => {
    const key = b.dataset.sort;
    state.wlSort = state.wlSort?.key === key ? { key, dir: -state.wlSort.dir } : { key, dir: 1 };
    drawWorkList();
  });
}

// One line on the main screen that opens the Work list page.
async function renderWorkListSummary() {
  const el = $('wl-summary');
  if (!el) return;
  try {
    const rows = await api(`/api/worklist?scope=${encodeURIComponent(scope())}`);
    const cold = rows.filter(r => r.cold).length;
    el.innerHTML = `<span>Work list: <b class="num">${rows.length}</b> ${rows.length === 1 ? 'person' : 'people'}${cold ? ` · <span class="text-orange-700 font-semibold">${cold} gone cold</span>` : ''}</span><span class="text-plum font-semibold">Open ›</span>`;
    el.onclick = () => { state.wlRep = state.view === 'team' ? (state.rep || 'team') : (me.crmUserId || 'team'); state.view = 'worklist'; refresh(); };
  } catch (e) { el.textContent = ''; }
}

function renderKpis(k) {
  renderMonthStrip(k);
  renderPipelineBlock(k);
  renderActivityBlock(k);
  renderWorkListSummary();
  renderGap(k);
  const m = k.measures;
  const label = state.view === 'team' ? (state.rep ? (me.reps.find(r => r.id === state.rep)?.name || 'Rep') : 'Team') : 'My figures';
  $('scope-title').textContent = label;
  const monthName = new Date(`${k.month}-01T00:00:00Z`).toLocaleString('en-ZA', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  $('period-note').textContent = `${monthName} · coverage measured for ${k.quarter}`;

  $('measures').innerHTML = [
    card({ title: 'Pipeline coverage', big: m.coverage.value == null ? '–' : num(m.coverage.value, 1) + '×', good: m.coverage.value == null ? null : m.coverage.value >= 3,
      target: 'Target 3× the budget still to reach this quarter', sub: `${rand(m.coverage.forecast_quarter_zar)} of quotes (steps 6–7) invoicing this quarter vs ${rand(m.coverage.remaining_budget_quarter_zar)} still to reach`, metric: 'forecast' }),
    card({ title: 'New-client meetings', big: num(m.meetings.value), good: m.meetings.target ? m.meetings.value >= m.meetings.target : null,
      target: m.meetings.target ? `Need ${num(Math.ceil(m.meetings.target))} this month` : 'No budget set for this month',
      sub: `Held, from the "New meeting" calendar · plus ${num(m.meetings.client)} client meetings${m.meetings.booked_ahead ? ` · ${num(m.meetings.booked_ahead)} booked ahead` : ''}`, metric: 'meetings' }),
    card({ title: 'Quotes issued', big: num(m.quotes.value), good: m.quotes.target ? m.quotes.value >= m.quotes.target : null,
      target: m.quotes.target ? `Need ${num(Math.ceil(m.quotes.target))} this month` : 'No budget set for this month', sub: `${rand(m.quotes.value_zar)} quoted · deals reaching step 6`, metric: 'quotes' }),
    card({ title: 'Meetings that become quotes', big: pct(m.meeting_to_quote.value), good: m.meeting_to_quote.value == null ? null : m.meeting_to_quote.value >= 0.5,
      target: 'Benchmark 50%', sub: `Based on ${SOURCE[m.meeting_to_quote.source]}` }),
    card({ title: 'Win rate', big: pct(m.win_rate.value), sub: `Quotes that became signed deals · ${SOURCE[m.win_rate.source]}` }),
    card({ title: 'Average deal size', big: rand(m.avg_deal.value), sub: `Signed deals · ${SOURCE[m.avg_deal.source]}` }),
    card({ title: 'Invoiced this month', metric: 'invoiced', big: rand(m.invoiced.value), good: m.invoiced.target ? m.invoiced.budgeted_value >= m.invoiced.target : null,
      target: m.invoiced.budgeted_value !== m.invoiced.value
        ? `Budgeted reps ${rand(m.invoiced.budgeted_value)} of ${rand(m.invoiced.target)} budget`
        : `Budget ${rand(m.invoiced.target)}`,
      sub: `Year to date ${rand(m.invoiced.budgeted_ytd)} of ${rand(m.invoiced.ytd_target)}` + (m.invoiced.budgeted_ytd !== m.invoiced.ytd ? ` · plus ${rand(m.invoiced.ytd - m.invoiced.budgeted_ytd)} office sales (no budget)` : '') }),
    card({ title: 'Signed this month', big: num(k.activity.won_count), sub: `${rand(k.activity.won_value_zar)} · step 8, Close`, metric: 'won' }),
  ].join('');

  $('activity').innerHTML = [
    card({ title: 'Added to pipeline this month', big: num(k.activity.new_opportunities), sub: 'New deals entered (old signed deals loaded now are left out)', metric: 'new' }),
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

  renderTeamCards(k);
  $('team-wrap').hidden = !k.byRep;
  if (k.byRep) {
    $('team-rows').innerHTML = k.byRep.map(r => `
      <tr class="border-b last:border-0">
        <td class="py-2 pr-3"><button data-rep="${esc(r.id)}" class="text-plum hover:underline">${esc(r.name)}</button></td>
        <td class="pr-3 text-right">${rand(r.measures.invoiced.value)}</td>
        <td class="pr-3 text-right">${rand(r.measures.invoiced.target)}</td>
        <td class="pr-3">${(() => { const v = pipelineVerdict(r); const c = { good: 'bg-green-600', met: 'bg-green-600', close: 'bg-orange-400', behind: 'bg-red-600', none: 'bg-slate-300' }[v.status]; return `<span class="inline-block w-2.5 h-2.5 rounded-full ${c} mr-1"></span>${v.short > 0 ? 'Short ' + rand(v.short) : VERDICT[v.status][0].toLowerCase()}`; })()}</td>
        <td class="pr-3 text-right">${num(r.measures.meetings.value)} / ${num(Math.ceil(r.measures.meetings.target || 0))}</td>
        <td class="pr-3 text-right">${num(r.measures.quotes.value)} / ${num(Math.ceil(r.measures.quotes.target || 0))}</td>
        <td class="pr-3 text-right">${pct(r.measures.win_rate.value)}</td>
        <td class="pr-3 text-right">${num(r.warnings.stale)}</td>
      </tr>`).join('');
    $('team-rows').querySelectorAll('[data-rep]').forEach(b => b.onclick = () => { state.view = 'team'; state.rep = b.dataset.rep; $('rep-pick').value = state.rep; refresh(); });
  }

  bindMetrics();
}


// Team at a glance: one card per person (target ring, activity bars) and a closed-won-against-target chart.
// Fair comparison (Dec 2026): each person against their OWN target and their OWN activity plan, so
// someone carrying 5% of the target isn't ranked against someone carrying 47.5% in rands.
function activityScore(r) {
  const parts = [[r.finding.attempts, r.finding.need.attempts], [r.measures.meetings.value, r.measures.meetings.target], [r.measures.quotes.value, r.measures.quotes.target]]
    .filter(([, t]) => Math.ceil(t || 0) > 0).map(([v, t]) => Math.min(1, v / Math.ceil(t)));
  return parts.length ? parts.reduce((a, x) => a + x, 0) / parts.length : null;
}
function renderTeamCards(k) {
  const people = (k.byRep || []).filter(r => r.month_view.target || r.month_view.total || r.pipeline_view.forecast_value)
    .map(r => ({ ...r, pT: r.month_view.target ? r.month_view.total / r.month_view.target : null, pA: activityScore(r) }))
    .sort((a, b) => (b.pT ?? -1) - (a.pT ?? -1) || (b.pA ?? -1) - (a.pA ?? -1));
  $('team-cards-wrap').hidden = !people.length;
  if (!people.length) return;
  $('team-cards').innerHTML = people.map((r, i) => {
    const v = r.month_view, pv = pipelineVerdict(r);
    const pill = { good: 'bg-green-100 text-green-800', met: 'bg-green-100 text-green-800', close: 'bg-amber-100 text-amber-800', behind: 'bg-red-100 text-red-800', none: 'bg-slate-100 text-slate-600' }[pv.status];
    return `<div data-rep-card="${esc(r.id)}" role="button" tabindex="0" class="rounded-xl border ${r.id === me.crmUserId ? 'border-plum' : 'border-slate-200'} p-4 cursor-pointer hover:border-plum hover:shadow-sm">
      <div class="flex items-center gap-3">
        ${ringBox(`tc-ring-${i}`, r.pT == null ? '–' : pct(r.pT), 'of target', 'h-20 w-20')}
        <div class="min-w-0"><div class="font-semibold truncate">${esc(r.name)}${r.id === me.crmUserId ? ' <span class="text-xs text-plum">(you)</span>' : ''}</div>
          <div class="text-sm"><b class="num">${r.pT == null ? '–' : pct(r.pT)}</b> of own target</div>
          <div class="text-sm"><b class="num ${r.pA == null ? '' : r.pA >= 1 ? 'text-green-700' : r.pA < 0.6 ? 'text-orange-600' : ''}">${r.pA == null ? '–' : pct(r.pA)}</b> of activity plan</div>
          <span class="inline-block text-xs rounded-full px-2 py-0.5 mt-1 ${pill}">${pv.short > 0 ? 'Short ' + rand(pv.short) + ' in quotes' : VERDICT[pv.status][0].toLowerCase()}</span></div>
      </div>
      <div class="text-xs text-slate-500 num mt-2">${rand(v.total)} of ${v.target ? rand(v.target) : '–'}${v.stretch ? ` · stretch ${rand(v.stretch)}` : ''}</div>
      <div class="mt-2">
        ${pbar('Calls and emails', r.finding.attempts, r.finding.need.attempts)}
        ${pbar('New-client meetings', r.measures.meetings.value, r.measures.meetings.target)}
        ${pbar('Quotes sent', r.measures.quotes.value, r.measures.quotes.target)}
      </div>
      ${r.warnings.stale ? `<div class="text-xs text-red-700 mt-2">${r.warnings.stale} deal${r.warnings.stale > 1 ? 's' : ''} with no next step</div>` : ''}
    </div>`;
  }).join('');
  people.forEach((r, i) => ring(`tc-ring-${i}`, r.pT));
  $('team-cards').querySelectorAll('[data-rep-card]').forEach(c => c.onclick = () => { state.view = 'team'; state.rep = c.dataset.repCard; $('rep-pick').value = state.rep; refresh(); });
  const capPct = x => x == null ? null : Math.round(Math.min(x, 1.5) * 100);
  dbChart('team-bar-chart', { type: 'bar', data: { labels: people.map(r => r.name), datasets: [
    { label: '% of own target (closed won)', data: people.map(r => capPct(r.pT)), backgroundColor: '#83488E', borderRadius: 4 },
    { label: '% of own activity plan', data: people.map(r => capPct(r.pA)), backgroundColor: '#92B5B5', borderRadius: 4 },
  ] }, options: { indexAxis: 'y', maintainAspectRatio: false, plugins: { legend: { position: 'bottom', labels: { boxWidth: 12 } }, tooltip: { callbacks: { label: c => `${c.dataset.label}: ${c.parsed.x}%` } } },
    scales: { x: { min: 0, suggestedMax: 100, ticks: { callback: v => v + '%' }, grid: { color: c => c.tick?.value === 100 ? '#5E2F67' : '#EEF1F7', lineWidth: c => c.tick?.value === 100 ? 2 : 1 } }, y: { grid: { display: false } } },
    onClick: (_e, els) => { if (els.length) { state.rep = people[els[0].index].id; $('rep-pick').value = state.rep; refresh(); } } } });
}

// ---------- sales trend
let trendChart = null;
function stat(label, value, sub, good) {
  const tone = good == null ? 'text-slate-900' : good ? 'text-green-700' : 'text-orange-600';
  return `<div class="rounded-lg bg-slate-50 p-3"><div class="text-xs text-slate-500">${label}</div><div class="text-xl font-bold num ${tone}">${value}</div><div class="text-xs text-slate-500 num">${sub || ''}</div></div>`;
}
function renderTrend(t) {
  const upto = new Date(`${t.upto}-01T00:00:00Z`).toLocaleString('en-ZA', { month: 'short', timeZone: 'UTC' });
  $('trend-year').textContent = `${t.year}, January to ${upto}`;
  const vsBudget = t.ytd.budget ? t.ytd.budgeted / t.ytd.budget : null;
  const other = t.ytd.invoiced - t.ytd.budgeted;
  const vsLast = t.hasLastYear && t.ytd.last_year ? t.ytd.invoiced / t.ytd.last_year - 1 : null;
  $('trend-ytd').innerHTML = [
    stat('Invoiced year to date', rand(t.ytd.invoiced), other > 1 ? `Reps ${rand(t.ytd.budgeted)} · office ${rand(other)}` : `${t.clients.count} clients`),
    stat('Against budget to date', t.ytd.budget ? pct(vsBudget) : '–', t.ytd.budget ? `${rand(t.ytd.budgeted)} of ${rand(t.ytd.budget)}` : `No ${t.year} budget entered`, vsBudget == null ? null : vsBudget >= 1),
    stat('Against last year to date', vsLast == null ? '–' : (vsLast >= 0 ? '+' : '') + pct(vsLast), t.hasLastYear ? `Last year ${rand(t.ytd.last_year)}` : `${t.year - 1} invoices not loaded`, vsLast == null ? null : vsLast >= 0),
    stat('Full year budget', rand(t.full_year_budget), t.full_year_budget ? `Still to go ${rand(Math.max(0, t.full_year_budget - t.ytd.budgeted))}` : ''),
  ].join('');

  const labels = t.months.map(m => new Date(`${m.month}-01T00:00:00Z`).toLocaleString('en-ZA', { month: 'short', timeZone: 'UTC' }));
  const datasets = [
    { type: 'bar', label: 'Invoiced by reps', stack: 'inv', data: t.months.map(m => m.budgeted), backgroundColor: t.months.map(m => m.budget && m.budgeted != null && m.budgeted < m.budget ? '#C9A6CF' : '#83488E'), borderRadius: 4, order: 2 },
    ...(t.ytd.invoiced - t.ytd.budgeted > 1 ? [{ type: 'bar', label: 'Office sales (no budget)', stack: 'inv', data: t.months.map(m => m.invoiced == null ? null : m.invoiced - m.budgeted), backgroundColor: '#C8DADA', borderRadius: 4, order: 2 }] : []),
    { type: 'line', label: 'Budget', stack: 'b', data: t.months.map(m => m.budget || null), borderColor: '#5E2F67', backgroundColor: '#5E2F67', borderWidth: 2, pointRadius: 2, stepped: 'middle', order: 1 },
  ];
  if (t.hasLastYear) datasets.push({ type: 'line', label: 'Last year', stack: 'ly', data: t.months.map(m => m.last_year), borderColor: '#92B5B5', borderDash: [5, 4], borderWidth: 2, pointRadius: 0, tension: 0.3, order: 1 });
  if (trendChart) trendChart.destroy();
  trendChart = new Chart($('trend-chart'), {
    data: { labels, datasets },
    options: {
      maintainAspectRatio: false, interaction: { mode: 'index', intersect: false },
      plugins: { legend: { position: 'bottom', labels: { boxWidth: 12 } }, tooltip: { callbacks: { label: c => `${c.dataset.label}: ${rand(c.parsed.y)}` } } },
      scales: { y: { stacked: true, ticks: { callback: v => 'R' + (v >= 1e6 ? (v / 1e6).toFixed(1) + 'm' : Math.round(v / 1e3) + 'k') }, grid: { color: '#EEF1F7' } }, x: { stacked: true, grid: { display: false } } },
      onClick: (_e, els) => { if (els.length) { openDrill('invoiced', `Invoices in ${labels[els[0].index]} ${t.year}`, t.months[els[0].index].month); } },
    },
  });

  $('trend-clients').innerHTML = t.clients.top.map(c => `
    <tr class="border-b last:border-0"><td class="py-1.5 pr-3">${esc(c.client)}</td><td class="pr-3 text-right">${rand(c.value)}</td>
      <td class="pr-3 text-right">${pct(c.share)}</td><td class="pr-3 text-xs">${t.hasLastYear ? (c.repeat ? 'Repeat' : '<span class="text-plum font-semibold">New</span>') : '–'}</td></tr>`).join('')
    || '<tr><td class="py-3 text-slate-500" colspan="4">No invoices yet this year.</td></tr>';

  const c = t.clients;
  $('trend-mix').innerHTML = `
    <div class="rounded-lg bg-slate-50 p-3"><div class="text-xs text-slate-500">Top 5 clients' share of sales</div>
      <div class="text-xl font-bold num ${c.top5_share > 0.6 ? 'text-orange-600' : 'text-slate-900'}">${pct(c.top5_share)}</div>
      <div class="text-xs text-slate-500">${c.top5_share > 0.6 ? 'High dependence on a few clients' : 'Spread across clients'}</div></div>
    <div class="rounded-lg bg-slate-50 p-3"><div class="text-xs text-slate-500">New against repeat clients</div>
      ${t.hasLastYear
        ? `<div class="text-xl font-bold num">${rand(c.new_value)} <span class="text-sm font-normal text-slate-500">new</span></div><div class="text-sm num">${rand(c.repeat_value)} <span class="text-slate-500">repeat (${c.repeat_count} clients also bought last year)</span></div>`
        : `<div class="text-sm text-slate-600 mt-1">Shows once ${t.year - 1} invoices are loaded (Settings → Data). From January, 2026 counts as last year.</div>`}
    </div>`;
}

// ---------- expected invoicing
let expChart = null;
function renderExpected(x) {
  $('exp-year').textContent = String(x.year);
  const t = x.totals;
  $('exp-stats').innerHTML = [
    stat(`Signed, to invoice in ${x.year}`, rand(t.signed), t.budget ? `${pct(t.signed / t.budget)} of the ${rand(t.budget)} budget` : 'No budget entered', t.budget ? t.signed >= t.budget : null),
    stat(`Quoted, would invoice in ${x.year}`, rand(t.quoted), 'Steps 6–7, not yet signed'),
    stat(`Gap to ${x.year} budget`, rand(Math.max(0, t.budget - t.signed)), t.budget ? `Quotes cover ${t.budget > t.signed ? pct(t.quoted / (t.budget - t.signed)) : '–'} of the gap` : ''),
    stat(`Carries into ${x.year + 1}+`, rand(t.next_signed + t.next_quoted), `Signed ${rand(t.next_signed)} · quoted ${rand(t.next_quoted)}`),
  ].join('');
  const labels = x.months.map(m => new Date(`${m.month}-01T00:00:00Z`).toLocaleString('en-ZA', { month: 'short', timeZone: 'UTC' }));
  if (expChart) expChart.destroy();
  expChart = new Chart($('exp-chart'), {
    data: { labels, datasets: [
      { type: 'bar', label: 'Signed', stack: 'e', data: x.months.map(m => m.signed), backgroundColor: '#83488E', borderRadius: 4, order: 2 },
      { type: 'bar', label: 'Quoted (not signed)', stack: 'e', data: x.months.map(m => m.quoted), backgroundColor: '#F2C48D', borderRadius: 4, order: 2 },
      { type: 'line', label: 'Budget', stack: 'b', data: x.months.map(m => m.budget || null), borderColor: '#5E2F67', borderWidth: 2, pointRadius: 2, stepped: 'middle', order: 1 },
      { type: 'line', label: 'Invoiced (actual)', stack: 'i', data: x.months.map(m => m.invoiced), borderColor: '#92B5B5', borderWidth: 2, pointRadius: 3, order: 1 },
    ] },
    options: {
      maintainAspectRatio: false, interaction: { mode: 'index', intersect: false },
      plugins: { legend: { position: 'bottom', labels: { boxWidth: 12 } }, tooltip: { callbacks: { label: c => `${c.dataset.label}: ${rand(c.parsed.y)}` } } },
      scales: { y: { stacked: true, ticks: { callback: v => 'R' + (v >= 1e6 ? (v / 1e6).toFixed(1) + 'm' : Math.round(v / 1e3) + 'k') }, grid: { color: '#EEF1F7' } }, x: { stacked: true, grid: { display: false } } },
    },
  });
  const short = m => m ? new Date(`${m}-01T00:00:00Z`).toLocaleString('en-ZA', { month: 'short', year: 'numeric', timeZone: 'UTC' }) : '';
  $('exp-agreements-wrap').hidden = !x.agreements.length;
  $('exp-agreements').innerHTML = x.agreements.map(a => `
    <tr class="border-b last:border-0"><td class="py-1.5 pr-3">${esc(a.name)}</td><td class="pr-3">${esc(a.rep)}</td>
      <td class="pr-3">${a.status === 'Signed' ? '<span class="text-green-700">Signed</span>' : '<span class="text-orange-600">Quoted</span>'}</td>
      <td class="pr-3 text-right">${rand(a.value)}</td><td class="pr-3 text-right">${a.deposit_pct}%</td>
      <td class="pr-3 text-right">${rand(a.first)}</td><td class="pr-3 text-right">${rand(a.monthly)}</td>
      <td class="pr-3 whitespace-nowrap">${short(a.start)} – ${short(a.end)}</td>
      <td class="pr-3 text-right">${rand(a.this_year)}</td><td class="pr-3 text-right">${rand(a.later)}</td></tr>`).join('');
}

// ---------- Forecast: Target, Closed won, Pipeline, Coverage (aim for 3x what's still missing)
const monthName = (m, opts = { month: 'short', year: 'numeric' }) => new Date(`${m}-01T00:00:00Z`).toLocaleString('en-ZA', { ...opts, timeZone: 'UTC' });
const times = v => v == null ? '–' : v.toFixed(1) + 'x';
const FC_STATUS = {
  met: ['Covered', 'bg-green-100 text-green-800'], good: ['On track', 'bg-green-100 text-green-800'],
  close: ['Close', 'bg-amber-100 text-amber-800'], behind: ['Need quotes', 'bg-red-100 text-red-800'],
  missed: ['Missed', 'bg-red-100 text-red-800'], none: ['No target', 'bg-slate-100 text-slate-600'],
};
const coverTone = (gap, cov) => gap <= 0 ? 'text-green-700' : cov >= 3 ? 'text-green-700' : cov >= 2 ? 'text-amber-700' : 'text-red-700';
let fcData = null, fcOpen = null;

async function renderForecast() {
  const f = state.fc;
  const periods = [['month', 'This month'], ['next3', 'Next 3 months'], ['year', 'Full year'], ['past', 'Past years']];
  $('fc-period').innerHTML = periods.map(([k, l]) => `<button data-p="${k}" class="px-3 py-1 rounded-md ${f.period === k ? 'bg-white shadow text-plum font-semibold' : 'text-slate-600 hover:text-plum'}">${l}</button>`).join('');
  $('fc-period').querySelectorAll('button').forEach(b => b.onclick = () => { f.period = b.dataset.p; fcOpen = null; renderForecast(); });
  $('fc-year-step').hidden = f.period !== 'year';
  $('fc-year').textContent = f.year;
  $('fc-year-prev').onclick = () => { f.year--; renderForecast(); };
  $('fc-year-next').onclick = () => { f.year++; renderForecast(); };
  try {
    fcData = await api(`/api/forecast?scope=${encodeURIComponent(f.who)}&month=${f.year}-01`);
  } catch (e) { showError(e.message); return; }
  const d = fcData;
  $('fc-who').innerHTML = `<option value="team">Whole team</option>` + d.people.map(p => `<option value="${esc(p.id)}">${esc(p.name)}${p.id === d.me ? ' (me)' : ''}</option>`).join('');
  $('fc-who').value = f.who;
  $('fc-who').onchange = () => { f.who = $('fc-who').value; fcOpen = null; renderForecast(); };
  $('fc-note').textContent = '';
  if (f.period === 'past') return drawPast(d);
  $('fc-table-title').textContent = 'Month by month';
  const rows = f.period === 'month' ? d.next3.months.slice(0, 1) : f.period === 'next3' ? d.next3.months : d.year_view.months;
  const t = f.period === 'month' ? d.next3.months[0] : f.period === 'next3' ? d.next3.totals : d.year_view.full;
  if (f.period === 'month' && fcOpen === null) fcOpen = rows[0].month;
  const label = f.period === 'year' ? String(d.year) : rows.length === 1 ? monthName(rows[0].month, { month: 'long', year: 'numeric' }) : `${monthName(rows[0].month)} to ${monthName(rows[rows.length - 1].month)}`;
  drawVerdict(t, label, d);
  const share = t.budget ? t.expected / t.budget : null;
  const box = inner => `<div class="bg-white rounded-xl border border-slate-200 p-4">${inner}</div>`;
  $('fc-summary').innerHTML = [
    box(`<div class="text-sm text-slate-500">Target</div><div class="text-2xl font-bold num mt-1">${rand(t.budget)}</div><div class="text-xs text-slate-500 mt-1">${esc(label)}${t.stretch > t.budget + 1 ? ` · stretch ${rand(t.stretch)}` : ''}</div>`),
    box(`<div class="text-sm text-slate-500">Closed won</div><div class="text-2xl font-bold num mt-1">${rand(t.expected)}</div>
      <div class="h-2 bg-slate-100 rounded-full mt-2 overflow-hidden"><div class="h-2" style="width:${share == null ? 0 : Math.min(100, share * 100)}%;background:${shareTone(share)}"></div></div><div class="text-xs text-slate-500 mt-1">${share == null ? '' : pct(share) + ' of target'}</div>`),
    box(`<div class="text-sm text-slate-500">Pipeline</div><div class="text-2xl font-bold num mt-1">${rand(t.quoted)}</div><div class="text-xs text-slate-500 mt-1">Quotes out, not yet won</div>`),
    box(`<div class="flex items-center gap-3"><div class="relative h-20 w-20 shrink-0"><canvas id="fc-cov-ring"></canvas><div class="absolute inset-0 flex items-center justify-center text-base font-bold num pointer-events-none">${t.budget && t.gap > 0 ? times(t.coverage) : t.budget ? '✓' : '–'}</div></div>
      <div><div class="text-sm text-slate-500">Coverage</div><div class="text-xs text-slate-500 mt-1">${t.gap > 0 ? 'Pipeline ÷ still missing. Aim for 3x.' : t.budget ? 'Target covered' : ''}</div></div></div>`),
  ].join('');
  const cov = t.gap > 0 ? t.coverage / 3 : t.budget ? 1 : null;
  ring('fc-cov-ring', cov, cov == null ? null : cov >= 1 ? '#15803D' : cov >= 2 / 3 ? '#F59E0B' : '#DC2626');
  drawMonths(rows, d);
  drawPeople(d, f.period);
  drawChanges(d.changes);
}

function drawVerdict(t, label, d) {
  const want = t.gap * 3, short = Math.max(0, want - t.quoted);
  const grow = t.quoted_grow || 0;
  let tone, head, body;
  if (!t.budget) { tone = 'border-slate-200 bg-white'; head = 'No target entered for this period'; body = 'The Sales Manager sets targets under Settings.'; }
  else if (t.gap <= 0) { tone = 'border-green-300 bg-green-50'; head = 'Target covered'; body = `Closed won deals already cover the target for ${label}.`; }
  else if (t.coverage >= 3) { tone = 'border-green-300 bg-green-50'; head = 'On track'; body = `${label}: ${rand(t.gap)} still missing. Pipeline is ${rand(t.quoted)}, that is ${times(t.coverage)}. Keep closing.`; }
  else {
    tone = t.coverage >= 2 ? 'border-amber-300 bg-amber-50' : 'border-red-300 bg-red-50';
    head = `Need ${rand(short)} more in quotes`;
    body = `${label}: ${rand(t.gap)} still missing. Aim for 3x = ${rand(want)} in quotes. We have ${rand(t.quoted)}.`;
  }
  const newLine = t.quoted > 0 ? `<div class="text-sm text-slate-600 mt-1">${grow > 0 ? `Of the pipeline, ${rand(grow)} is with new clients.` : 'None of the pipeline is with new clients.'}</div>` : '';
  const nd = d.no_date.count ? `<div class="text-sm text-orange-700 mt-2">${d.no_date.count} quote${d.no_date.count > 1 ? 's' : ''} (${rand(d.no_date.value)}) ${d.no_date.count > 1 ? 'have' : 'has'} no close date, so ${d.no_date.count > 1 ? 'they count' : 'it counts'} in this month. Add a close date in the CRM.</div>` : '';
  $('fc-verdict').className = `rounded-xl border-2 p-5 ${tone}`;
  $('fc-verdict').innerHTML = `<div class="text-lg font-bold">${head}</div><div class="text-sm text-slate-700 mt-1">${body}</div>${newLine}${nd}`;
}

function drawMonths(rows, d) {
  const th = (l, r = true) => `<th class="py-2 pr-3 font-medium ${r ? 'text-right' : ''}">${l}</th>`;
  const head = `<thead class="text-left text-slate-500 border-b"><tr>${th('Month', false)}${th('Target')}${th('Closed won')}${th('Pipeline')}${th('Status')}</tr></thead>`;
  const body = rows.map(r => {
    const [label, cls] = FC_STATUS[r.status];
    const open = fcOpen === r.month;
    const line = `<tr data-m="${r.month}" class="border-b cursor-pointer hover:bg-plum-light/50 ${r.current ? 'font-semibold' : ''} ${r.past ? 'text-slate-500' : ''}">
      <td class="py-2 pr-3 whitespace-nowrap">${open ? '▾' : '▸'} ${monthName(r.month)}${r.current ? ' <span class="text-xs text-plum">now</span>' : ''}</td>
      <td class="pr-3 text-right">${rand(r.budget)}</td><td class="pr-3 text-right">${rand(r.expected)}</td>
      <td class="pr-3 text-right">${r.past ? '' : rand(r.quoted)}</td>
      <td class="pr-3 text-right"><span class="text-xs px-2 py-0.5 rounded-full whitespace-nowrap ${cls}">${label}</span></td></tr>`;
    return line + (open ? `<tr><td colspan="5" class="bg-slate-50 p-3">${dealsIn(r.month, d)}</td></tr>` : '');
  }).join('');
  const k = x => rows.reduce((a, r) => a + (r[x] || 0), 0);
  const foot = rows.length > 1 ? `<tr class="font-semibold border-t-2"><td class="py-2 pr-3">Total</td><td class="pr-3 text-right">${rand(k('budget'))}</td><td class="pr-3 text-right">${rand(k('expected'))}</td><td class="pr-3 text-right">${rand(k('quoted'))}</td><td></td></tr>` : '';
  $('fc-table').innerHTML = head + '<tbody>' + body + foot + '</tbody>';
  $('fc-month-chart-wrap').hidden = rows.length < 2;
  if (rows.length > 1) dbChart('fc-month-chart', { data: { labels: rows.map(r => monthName(r.month)), datasets: [
    { type: 'bar', label: 'Closed won', stack: 'f', data: rows.map(r => r.expected), backgroundColor: '#83488E', borderRadius: 4, order: 2 },
    { type: 'bar', label: 'Pipeline', stack: 'f', data: rows.map(r => r.past ? 0 : r.quoted), backgroundColor: '#F2C48D', borderRadius: 4, order: 2 },
    { type: 'line', label: 'Target', stack: 't', data: rows.map(r => r.budget || null), borderColor: '#5E2F67', borderWidth: 2, pointRadius: 2, stepped: 'middle', order: 1 },
    ...(rows.some(r => r.stretch > r.budget + 1) ? [{ type: 'line', label: 'Stretch', stack: 's', data: rows.map(r => r.stretch || null), borderColor: '#5E2F67', borderWidth: 2, borderDash: [6, 4], pointRadius: 0, stepped: 'middle', order: 0 }] : []),
  ] }, options: { maintainAspectRatio: false, interaction: { mode: 'index', intersect: false },
    plugins: { legend: { position: 'bottom', labels: { boxWidth: 12 } }, tooltip: { callbacks: { label: c => `${c.dataset.label}: ${rand(c.parsed.y)}` } } },
    scales: { y: { stacked: true, ticks: { callback: kR }, grid: { color: '#EEF1F7' } }, x: { stacked: true, grid: { display: false } } },
    onClick: (_e, els) => { if (els.length) { fcOpen = rows[els[0].index].month; drawMonths(rows, d); } } } });
  $('fc-table').querySelectorAll('[data-m]').forEach(tr => tr.onclick = () => { fcOpen = fcOpen === tr.dataset.m ? '' : tr.dataset.m; drawMonths(rows, d); });
}

function dealsIn(m, d) {
  const list = d.deals.map(x => ({ ...x, amount: x.schedule.filter(s => s.month === m).reduce((a, s) => a + s.amount, 0) })).filter(x => x.amount > 0).sort((a, b) => b.amount - a.amount);
  if (!list.length) return '<div class="text-sm text-slate-500">No closed won or quoted deals invoice in this month.</div>';
  return `<table class="w-full text-sm"><thead class="text-left text-slate-500"><tr><th class="pr-3 py-1">Deal</th><th class="pr-3">Client</th><th class="pr-3">Person</th><th class="pr-3">Status</th><th class="pr-3 text-right">This month</th><th class="pr-3 text-right">Deal value</th><th></th></tr></thead><tbody>` +
    list.map(x => `<tr class="border-t"><td class="pr-3 py-1">${esc(x.name)}${x.no_date ? ' <span class="text-xs text-orange-700">no close date</span>' : ''}</td><td class="pr-3">${esc(x.company)}</td><td class="pr-3">${esc(x.rep)}</td>
      <td class="pr-3">${x.status === 'Closed won' ? '<span class="text-green-700">Closed won</span>' : '<span class="text-orange-600">Quoted</span>'}</td>
      <td class="pr-3 text-right">${rand(x.amount)}</td><td class="pr-3 text-right">${rand(x.value)}</td>
      <td><a href="${esc(x.url)}" target="_blank" rel="noopener" class="text-plum text-xs whitespace-nowrap">Open in CRM ›</a></td></tr>`).join('') + '</tbody></table>';
}

function drawPeople(d, period) {
  $('fc-people-wrap').hidden = !d.by_person;
  if (!d.by_person) return;
  const pick = p => period === 'month' ? p.this_month : period === 'next3' ? p.next3 : p.year;
  const th = (l, r = true) => `<th class="py-2 pr-3 font-medium ${r ? 'text-right' : ''}">${l}</th>`;
  $('fc-people').innerHTML = `<thead class="text-left text-slate-500 border-b"><tr>${th('Person', false)}${th('Target')}<th class="py-2 pr-3 font-medium text-right w-1/4">Closed won</th>${th('Pipeline')}${th('Coverage')}</tr></thead><tbody>` +
    d.by_person.filter(p => { const n = pick(p); return n.budget || n.expected || n.quoted; }).map(p => {
      const n = pick(p), cov = n.gap > 0 ? n.quoted / n.gap : null, share = n.budget ? n.expected / n.budget : null;
      const bar = share == null ? '' : `<div class="h-1.5 bg-slate-100 rounded-full mt-1 overflow-hidden"><div class="h-1.5 ${share >= 1 ? 'bg-green-600' : share >= 0.6 ? 'bg-plum' : 'bg-orange-500'}" style="width:${Math.min(100, share * 100)}%"></div></div>`;
      return `<tr data-who="${esc(p.id)}" class="border-b cursor-pointer hover:bg-plum-light/50"><td class="py-2 pr-3 font-medium">${esc(p.name)}</td>
        <td class="pr-3 text-right">${rand(n.budget)}</td>
        <td class="pr-3 text-right">${rand(n.expected)} <span class="text-xs text-slate-500">${share == null ? '' : pct(share)}</span>${bar}</td>
        <td class="pr-3 text-right">${rand(n.quoted)}</td>
        <td class="pr-3 text-right font-semibold ${coverTone(n.gap, cov)}">${!n.budget ? '–' : n.gap > 0 ? times(cov) : 'Covered'}</td></tr>`;
    }).join('') + '</tbody>';
  $('fc-people').querySelectorAll('[data-who]').forEach(tr => tr.onclick = () => { state.fc.who = tr.dataset.who; fcOpen = null; renderForecast(); });
}

function drawChanges(c) {
  if (!c) { $('fc-changes').innerHTML = '<h3 class="font-semibold">What changed this week</h3><p class="text-sm text-slate-500 mt-1">The first snapshot was taken this week. From Friday you will see what moved since then.</p>'; return; }
  const groups = [
    ['added', 'Added to pipeline', 'text-green-700'], ['won', 'Closed won', 'text-green-700'], ['lost', 'Lost or dropped out', 'text-red-700'],
    ['later', 'Pushed to a later month', 'text-orange-700'], ['earlier', 'Pulled into an earlier month', 'text-green-700'],
    ['value_up', 'Value went up', 'text-green-700'], ['value_down', 'Value went down', 'text-orange-700'],
  ];
  const any = groups.some(([k]) => c.items[k].length);
  const extra = (k, r) => k === 'later' || k === 'earlier' ? ` · ${monthName(r.from)} → ${monthName(r.to)}` : k.startsWith('value') ? ` · was ${rand(r.was)}, now ${rand(r.value)}` : k === 'lost' && r.now ? ` · ${esc(r.now)}` : '';
  const since = new Date(`${c.since}T00:00:00Z`).toLocaleString('en-ZA', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
  $('fc-changes').innerHTML = `<h3 class="font-semibold">What changed this week <span class="text-sm font-normal text-slate-500">since ${esc(since)}</span></h3>` +
    (!any ? '<p class="text-sm text-slate-500 mt-1">Nothing moved since the last snapshot.</p>' :
    `<div class="grid gap-4 md:grid-cols-2 mt-3">` + groups.filter(([k]) => c.items[k].length).map(([k, l, tone]) => {
      const total = k.startsWith('value') ? c.items[k].reduce((a, r) => a + r.change, 0) : c.items[k].reduce((a, r) => a + r.value, 0);
      return `<div><div class="text-sm font-semibold ${tone}">${l}: ${rand(total)}</div><ul class="text-sm mt-1 space-y-0.5">` +
        c.items[k].map(r => `<li><a href="${esc(r.url)}" target="_blank" rel="noopener" class="hover:text-plum">${esc(r.name)}</a> <span class="text-slate-500">${esc(r.rep)} · ${rand(r.value)}${extra(k, r)}</span></li>`).join('') + '</ul></div>';
    }).join('') + '</div>');
}

function drawPast(d) {
  $('fc-summary').innerHTML = ''; $('fc-people-wrap').hidden = true;
  $('fc-verdict').className = 'rounded-xl border-2 p-5 border-slate-200 bg-white';
  const earliest = d.past.length ? d.past[d.past.length - 1].year : null;
  $('fc-verdict').innerHTML = `<div class="text-lg font-bold">Past financial years (January to December)</div><div class="text-sm text-slate-700 mt-1">Invoiced against target, from the invoice file. ${earliest ? `Invoices are loaded from ${earliest}. To add earlier years, load their invoice files under Settings › Data.` : 'No invoices loaded yet.'}</div>`;
  $('fc-table-title').textContent = 'Year by year';
  $('fc-month-chart-wrap').hidden = true;
  const th = (l, r = true) => `<th class="py-2 pr-3 font-medium ${r ? 'text-right' : ''}">${l}</th>`;
  $('fc-table').innerHTML = `<thead class="text-left text-slate-500 border-b"><tr>${th('Year', false)}${th('Target')}${th('Invoiced')}${th('% of target')}${th('Clients')}${th('Repeat clients')}</tr></thead><tbody>` +
    d.past.map(y => `<tr class="border-b"><td class="py-2 pr-3 font-medium">${y.year}${y.complete ? '' : ' <span class="text-xs text-plum">to date</span>'}</td>
      <td class="pr-3 text-right">${y.budget ? rand(y.budget) : '–'}</td><td class="pr-3 text-right">${rand(y.invoiced)}</td><td class="pr-3 text-right">${y.budget ? pct(y.invoiced / y.budget) : '–'}</td>
      <td class="pr-3 text-right">${y.clients}</td><td class="pr-3 text-right">${y.has_earlier_year ? y.repeat_clients : '–'}</td></tr>`).join('') + '</tbody>';
  $('fc-changes').innerHTML = '';
}

// ---------- Dashboard: the CRM-style overview plus the KPI and sales tracker
const C = { plum: '#83488E', dark: '#5E2F67', water: '#92B5B5', mint: '#A8D5BA', grey: '#CBD5E1', light: '#F3EAF5' };
const STATUS_C = { open: C.water, won: C.plum, lost: C.grey };
const STATUS_L = { open: 'Open', won: 'Won', lost: 'Lost or abandoned' };
const STEP_C = ['#E9DDEC', '#D5BDDA', '#BF9CC6', '#A97BB2', '#83488E', '#6E3C78', '#5E2F67', '#92B5B5', '#6F9C9C'];
let dbData = null; const dbCharts = {};
const kR = v => 'R' + (Math.abs(v) >= 1e6 ? (v / 1e6).toFixed(2) + 'm' : Math.round(v / 1e3) + 'k');
function dbChart(id, cfg) { if (dbCharts[id]) dbCharts[id].destroy(); dbCharts[id] = new Chart($(id), cfg); return dbCharts[id]; }

async function renderDashboard() {
  const f = state.db;
  const periods = [['month', 'This month'], ['quarter', 'Last 3 months'], ['year', 'This year'], ['last12', 'Last 12 months']];
  $('db-period').innerHTML = periods.map(([k, l]) => `<button data-p="${k}" class="px-3 py-1 rounded-md ${f.period === k ? 'bg-white shadow text-plum font-semibold' : 'text-slate-600 hover:text-plum'}">${l}</button>`).join('');
  $('db-period').querySelectorAll('button').forEach(b => b.onclick = () => { f.period = b.dataset.p; renderDashboard(); });
  try { dbData = await api(`/api/dashboard?scope=${encodeURIComponent(f.who)}&period=${f.period}`); } catch (e) { showError(e.message); return; }
  const d = dbData;
  $('db-who').innerHTML = `<option value="team">Whole team</option>` + d.people.map(p => `<option value="${esc(p.id)}">${esc(p.name)}${p.id === d.me ? ' (me)' : ''}</option>`).join('');
  $('db-who').value = f.who;
  $('db-who').onchange = () => { f.who = $('db-who').value; renderDashboard(); };
  $('db-note').textContent = d.label;

  // Deal status donut
  $('db-status-mid').textContent = d.created_count;
  dbChart('db-status-chart', { type: 'doughnut', data: { labels: d.status.map(s => STATUS_L[s.status]), datasets: [{ data: d.status.map(s => s.count), backgroundColor: d.status.map(s => STATUS_C[s.status]), borderWidth: 0 }] },
    options: { cutout: '68%', plugins: { legend: { display: false } }, onClick: (e, els) => els[0] && showDeals(`${STATUS_L[d.status[els[0].index].status]} deals`, d.status[els[0].index].ids) } });
  $('db-status-legend').innerHTML = d.status.map(s => `<div class="flex items-center gap-2 cursor-pointer hover:text-plum" data-ids="${s.ids.join(',')}" data-t="${STATUS_L[s.status]} deals"><span class="w-3 h-3 rounded-sm inline-block" style="background:${STATUS_C[s.status]}"></span>${STATUS_L[s.status]}: <b>${s.count}</b></div>`).join('');

  // Deal value bars
  dbChart('db-value-chart', { type: 'bar', data: { labels: d.status.map(s => STATUS_L[s.status]), datasets: [{ data: d.status.map(s => s.value), backgroundColor: d.status.map(s => STATUS_C[s.status]), borderRadius: 4 }] },
    options: { indexAxis: 'y', maintainAspectRatio: false, plugins: { legend: { display: false }, tooltip: { callbacks: { label: c => rand(c.parsed.x) } } },
      scales: { x: { ticks: { callback: kR }, grid: { color: '#EEF1F7' } }, y: { grid: { display: false } } },
      onClick: (e, els) => els[0] && showDeals(`${STATUS_L[d.status[els[0].index].status]} deals`, d.status[els[0].index].ids) } });
  $('db-value-total').innerHTML = `Total value <b class="num">${rand(d.created_value)}</b>`;

  // Win rate ring
  const w = d.win_rate;
  $('db-win-mid').textContent = w.value == null ? '–' : pct(w.value);
  dbChart('db-win-chart', { type: 'doughnut', data: { datasets: [{ data: w.value == null ? [0, 1] : [w.value, 1 - w.value], backgroundColor: [C.plum, '#EEF1F7'], borderWidth: 0 }] },
    options: { cutout: '78%', plugins: { legend: { display: false }, tooltip: { enabled: false } } } });
  $('db-win-sub').innerHTML = w.closed ? `${w.won} won of ${w.closed} decided · won value <b class="num">${rand(w.won_value)}</b>` : 'No deals won or lost in this period';
  $('db-win-wrap').onclick = () => showDeals('Deals won or lost', w.ids);

  // Funnel
  const maxN = Math.max(1, ...d.funnel.map(r => r.count));
  $('db-funnel').innerHTML = `<table class="w-full text-sm num"><thead class="text-xs text-slate-500"><tr><th></th><th class="text-right font-medium pr-2">Of all</th><th class="text-right font-medium">From step before</th></tr></thead><tbody>` +
    d.funnel.map((r, i) => `<tr data-ids="${r.ids.join(',')}" data-t="${esc(r.name)}: deals that reached it" class="cursor-pointer hover:opacity-80">
      <td class="py-1 pr-3 w-full"><div class="rounded text-xs text-white px-2 py-1 whitespace-nowrap overflow-visible" style="width:${Math.max(18, r.count / maxN * 100)}%;background:${STEP_C[i % STEP_C.length]};color:${i < 3 ? '#5E2F67' : '#fff'}">${esc(r.name)} · ${r.count} · ${kR(r.value)}</div></td>
      <td class="text-right pr-2">${r.cumulative == null ? '–' : pct(r.cumulative)}</td><td class="text-right">${r.next_step == null ? '–' : pct(r.next_step)}</td></tr>`).join('') + '</tbody></table>';

  // Open deals by step
  const st = d.stages.filter(s => s.count);
  $('db-stage-mid').textContent = st.reduce((a, s) => a + s.count, 0);
  dbChart('db-stage-chart', { type: 'doughnut', data: { labels: st.map(s => s.name), datasets: [{ data: st.map(s => s.count), backgroundColor: st.map(s => STEP_C[(s.step - 1) % STEP_C.length]), borderWidth: 0 }] },
    options: { cutout: '68%', plugins: { legend: { display: false } }, onClick: (e, els) => els[0] && showDeals(`Open deals at ${st[els[0].index].name}`, st[els[0].index].ids) } });
  $('db-stage-legend').innerHTML = d.stages.map(s => `<div class="flex items-center gap-2 ${s.count ? 'cursor-pointer hover:text-plum' : 'text-slate-400'}" ${s.count ? `data-ids="${s.ids.join(',')}" data-t="Open deals at ${esc(s.name)}"` : ''}><span class="w-3 h-3 rounded-sm inline-block shrink-0" style="background:${STEP_C[(s.step - 1) % STEP_C.length]}"></span>${esc(s.name)}: <b>${s.count}</b> · ${kR(s.value)}</div>`).join('');

  // Sources
  const th = (l, r = true) => `<th class="py-2 pr-3 font-medium ${r ? 'text-right' : ''}">${l}</th>`;
  const cell = (n, v) => `<td class="pr-3 text-right">${n}<div class="text-xs text-slate-500">${rand(v)}</div></td>`;
  $('db-sources').innerHTML = `<thead class="text-left text-slate-500 border-b"><tr>${th('Source', false)}${th('Deals')}${th('Open')}${th('Won')}${th('Lost')}${th('Win rate')}</tr></thead><tbody>` +
    (d.sources.length ? d.sources.map(s => `<tr class="border-b cursor-pointer hover:bg-plum-light/50" data-ids="${s.ids.join(',')}" data-t="Source: ${esc(s.source)}"><td class="py-2 pr-3">${esc(s.source)}</td>${cell(s.total, s.total_value)}${cell(s.open, s.open_value)}${cell(s.won, s.won_value)}${cell(s.lost, s.lost_value)}<td class="pr-3 text-right">${s.win_rate == null ? '–' : pct(s.win_rate)}</td></tr>`).join('')
      : '<tr><td colspan="6" class="py-3 text-slate-500">No deals added in this period.</td></tr>') + '</tbody>';

  // Deals needing action
  const byId = Object.fromEntries(d.deals.map(x => [x.id, x]));
  $('db-action').innerHTML = d.action.length ? `<ul class="divide-y">` + d.action.map(a => { const x = byId[a.id]; return `<li class="py-2 flex justify-between gap-3"><div><a href="${esc(x.url)}" target="_blank" rel="noopener" class="font-medium hover:text-plum">${esc(x.name)}</a>${delBtn(x.id, x.name)}<div class="text-xs text-slate-500">${esc(x.rep)} · ${esc(x.stage_name || '')} · ${rand(x.value)}</div></div><div class="text-right">${a.why.map(w => `<span class="inline-block text-xs bg-orange-100 text-orange-800 rounded-full px-2 py-0.5 ml-1 mb-1">${esc(w)}</span>`).join('')}</div></li>`; }).join('') + '</ul>'
    : '<p class="text-slate-500">Every open deal has a next action and date.</p>';

  // Sales speed
  const e = d.efficiency;
  const tile = (big, lbl, ids) => `<div ${ids ? `data-ids="${ids.join(',')}" data-t="Deals won" class="cursor-pointer hover:text-plum"` : ''}><div class="text-2xl font-bold num">${big}</div><div class="text-xs text-slate-500">${lbl}</div></div>`;
  $('db-speed').innerHTML = tile(e.avg_days == null ? '–' : `${Math.round(e.avg_days)} days`, 'Average time to close') + tile(rand(e.won_value), 'Won value', e.won_ids) + tile(e.velocity == null ? '–' : `${kR(e.velocity)}/month`, 'Sales speed (open deals × win rate × average deal ÷ days to close)');

  // Invoiced against target
  const lbl = d.invoiced.map(m => new Date(`${m.month}-01T00:00:00Z`).toLocaleString('en-ZA', { month: 'short', timeZone: 'UTC' }));
  $('db-inv-sub').textContent = `${monthName(d.invoiced[0].month)} to ${monthName(d.invoiced[11].month)}`;
  dbChart('db-inv-chart', { data: { labels: lbl, datasets: [
    { type: 'bar', label: 'Invoiced', data: d.invoiced.map(m => m.invoiced), backgroundColor: C.plum, borderRadius: 4, order: 2 },
    { type: 'line', label: 'Target', data: d.invoiced.map(m => m.target || null), borderColor: C.water, borderWidth: 2, pointRadius: 2, stepped: 'middle', order: 1 },
    ...(d.invoiced.some(m => m.stretch > m.target + 1) ? [{ type: 'line', label: 'Stretch', data: d.invoiced.map(m => m.stretch || null), borderColor: C.dark, borderWidth: 2, borderDash: [6, 4], pointRadius: 0, stepped: 'middle', order: 0 }] : []),
  ] }, options: { maintainAspectRatio: false, interaction: { mode: 'index', intersect: false },
    plugins: { legend: { position: 'bottom', labels: { boxWidth: 12 } }, tooltip: { callbacks: { label: c => `${c.dataset.label}: ${rand(c.parsed.y)}` } } },
    scales: { y: { ticks: { callback: kR }, grid: { color: '#EEF1F7' } }, x: { grid: { display: false } } } } });

  // Activity against what's needed
  $('db-activity').innerHTML = basisLine(d.basis) + (d.activity_from && d.activity_from > d.from.slice(0, 7) ? `<p class="text-xs text-slate-500">Counted from ${monthName(d.activity_from, { month: 'long', year: 'numeric' })}, when activity tracking started.</p>` : '') + d.activity.map(a => {
    const p = a.target ? a.value / a.target : null;
    const col = p == null ? 'bg-slate-300' : p >= 1 ? 'bg-green-600' : p >= 0.6 ? 'bg-plum' : 'bg-orange-500';
    return `<div><div class="flex justify-between text-sm"><span>${esc(a.label)}</span><span class="num"><b>${num(a.value)}</b> <span class="text-slate-500">of ${a.target ? num(a.target) : '–'} needed</span></span></div>
      <div class="h-2 bg-slate-100 rounded-full mt-1 overflow-hidden"><div class="h-2 ${col}" style="width:${p == null ? 0 : Math.min(100, p * 100)}%"></div></div></div>`;
  }).join('');

  $('view-dashboard').querySelectorAll('[data-ids]').forEach(el => el.onclick = () => showDeals(el.dataset.t, el.dataset.ids ? el.dataset.ids.split(',') : []));
}

function showDeals(title, ids) {
  const set = new Set(ids), rows = (dbData?.deals || []).filter(x => set.has(x.id)).sort((a, b) => b.value - a.value);
  const S = { open: 'Open', won: '<span class="text-green-700">Won</span>', lost: '<span class="text-red-700">Lost</span>', abandoned: '<span class="text-slate-500">Abandoned</span>' };
  $('drill-title').textContent = title;
  $('drill-head').innerHTML = '<tr><th class="py-2 pr-3">Deal</th><th class="pr-3">Client</th><th class="pr-3">Person</th><th class="pr-3">Step</th><th class="pr-3">Status</th><th class="pr-3">Source</th><th class="pr-3 text-right">Value</th><th></th></tr>';
  $('drill-rows').innerHTML = rows.map(x => `<tr class="border-b last:border-0"><td class="py-2 pr-3 font-medium">${esc(x.name)}</td><td class="pr-3">${esc(x.company)}</td><td class="pr-3">${esc(x.rep)}</td><td class="pr-3">${esc(x.stage_name || '')}</td><td class="pr-3">${S[x.status] || esc(x.status)}</td><td class="pr-3">${esc(x.source)}</td><td class="pr-3 text-right">${rand(x.value)}</td><td class="whitespace-nowrap"><a href="${esc(x.url)}" target="_blank" rel="noopener" class="text-plum text-xs whitespace-nowrap">Open in CRM ›</a>${delBtn(x.id, x.name)}</td></tr>`).join('');
  $('drill-empty').hidden = rows.length > 0;
  $('drill').hidden = false;
}

// ---------- Sales Radar (Nonstop Sales Boom ch. 2)
let rdData = null, rdSel = null;
const RD_STATE_COLOUR = { A: '#CBD5E1', P: '#475569', G: '#0F766E', L: '#B45309' };
const RD_TINT = { A: '#F1F5F9', P: '#EEF2FF', G: '#ECFDF5', L: '#FFF7ED' };
const RD_QUAD = { A: [180, 270], P: [270, 360], G: [0, 90], L: [90, 180] };
const RD_RING = { 1: [8, 80], 2: [80, 160], 3: [160, 240], 4: [240, 315] };
const RD_PALETTE = ['#2563EB', '#EA580C', '#7C3AED', '#0D9488', '#DB2777', '#65A30D', '#0891B2'];
const rdShort = n => { let s = String(n || ''); const ta = s.split(/\bt\/a\b/i); if (ta.length > 1) s = ta[1]; s = s.replace(/\(pty\)|\bpty\b|\bltd\.?|\blimited\b|\bcc\b|\. a division of.*$/ig, '').replace(/\s+/g, ' ').trim(); return s.length > 26 ? s.slice(0, 25) + '…' : s; };
const rdMoney = v => !v ? '' : v >= 1e6 ? `R${(v / 1e6).toFixed(2)}m` : v >= 1e3 ? `R${Math.round(v / 1e3)}k` : rand(v);

async function renderRadar() {
  const who = state.rdWho || 'team';
  try { rdData = await api(`/api/radar?scope=${encodeURIComponent(who)}`); } catch (e) { showError(e.message); return; }
  const d = rdData;
  const colour = Object.fromEntries(d.people_all.map((p, i) => [p.id, RD_PALETTE[i % RD_PALETTE.length]]));
  d.colour = id => colour[id] || '#64748B';
  $('rd-who').innerHTML = `<option value="team">Whole team</option>` + d.people_all.map(p => `<option value="${esc(p.id)}">${esc(p.name)}${p.id === d.me ? ' (me)' : ''}</option>`).join('');
  $('rd-who').value = who;
  $('rd-who').onchange = () => { state.rdWho = $('rd-who').value; rdSel = null; renderRadar(); };
  $('rd-note').textContent = `Invoices from ${monthName(d.invoices_from)} to now, plus the CRM deals and tags (refreshed every 10 minutes).`;
  const g = d.benchmarks.growth;
  const tile = (label, big, sub, tone = '') => `<div class="bg-white rounded-xl border border-slate-200 p-4"><div class="text-sm text-slate-500">${label}</div><div class="text-2xl font-bold num mt-1 ${tone}">${big}</div><div class="text-xs text-slate-500 mt-1">${sub}</div></div>`;
  $('rd-tiles').innerHTML = [
    tile('Invoiced, last 12 months', rdMoney(g.all_total) || 'R0', `${g.accounts + g.small.count} clients`),
    tile('Main accounts', g.all_total ? pct(g.total / g.all_total) : '–', `${g.accounts} clients over ${rdMoney(d.account_min)}${g.top3_share != null ? ` · top 3: ${pct(g.top3_share)}` : ''}`),
    tile('Average per account', rdMoney(g.avg_value) || '–', g.programmes_avg != null ? `${num(g.programmes_avg, 1)} programmes bought each` : ''),
    tile('Accounts with a deal open', `${g.with_deal} of ${g.accounts}`, 'Open deal, or won in the last 4 months', g.accounts && g.with_deal / g.accounts < 0.5 ? 'text-orange-700' : ''),
  ].join('');
  const owners = [...new Set(d.dots.map(x => x.owner).filter(Boolean))];
  $('rd-legend').innerHTML = owners.map(id => `<span class="flex items-center gap-1.5"><span class="h-3 w-3 rounded-full" style="background:${d.colour(id)}"></span>${esc(d.people_all.find(p => p.id === id)?.name || 'Unassigned')}</span>`).join('')
    + `<span class="flex items-center gap-1.5"><span class="h-3 w-3 rounded-full border-2 border-dashed border-slate-500"></span>No call or email in 14 days</span>`;
  drawRadar();
  drawRadarPeople();
  drawRadarBench();
  drawRadarTop();
  drawRadarLeverage();
}

function drawRadar() {
  const d = rdData, C = 320, R = 315;
  const maxV = Math.max(1, ...d.dots.map(x => x.value || 0));
  const radius = v => v > 0 ? 5 + 13 * Math.sqrt(v / maxV) : 5.5;
  const pt = (deg, r) => [C + r * Math.cos(deg * Math.PI / 180), C + r * Math.sin(deg * Math.PI / 180)];
  // Lay out each state's ring: biggest first, spread along the arc, in up to 3 bands when crowded.
  const placed = [];
  const groups = {};
  d.dots.forEach(x => { (groups[`${x.state}|${x.ring}`] ||= []).push(x); });
  for (const [k, list] of Object.entries(groups)) {
    const [s, ring] = k.split('|');
    const [a0, a1] = RD_QUAD[s], [r0, r1] = RD_RING[ring];
    const mid = (r0 + r1) / 2, n = list.length;
    const cap = Math.max(1, Math.floor(mid * (Math.PI / 2) * 0.86 / 26));
    const bands = Math.min(3, Math.ceil(n / cap));
    const offs = bands === 1 ? [0] : bands === 2 ? [-0.22, 0.22] : [-0.3, 0, 0.3];
    list.sort((a, b) => (b.value || 0) - (a.value || 0)).forEach((x, i) => {
      const band = i % bands, j = Math.floor(i / bands), m = Math.ceil((n - band) / bands);
      const f = Math.min(0.94, 0.07 + 0.86 * (j + 0.5 + (bands > 1 ? band * 0.35 : 0)) / m);
      const r = Math.max(r0 + 10, Math.min(r1 - 8, mid + offs[band] * (r1 - r0)));
      const [cx, cy] = pt(a0 + (a1 - a0) * f, r);
      placed.push({ x, cx, cy, rd: radius(x.value) });
    });
  }
  const id = x => `${x.state}|${x.key}`;
  const wedge = `M${C} ${C} L${C + R} ${C} A${R} ${R} 0 0 0 ${pt(-35, R).join(' ')} Z`;
  const quads = Object.entries(RD_QUAD).map(([s, [a0, a1]]) => `<path d="M${C} ${C} L${pt(a0, R).join(' ')} A${R} ${R} 0 0 1 ${pt(a1, R).join(' ')} Z" fill="${RD_TINT[s]}"/>`).join('');
  const rings = [315, 240, 160, 80].map((r, i) => `<circle cx="${C}" cy="${C}" r="${r}" fill="none" stroke="${i ? '#CBD5E1' : '#94A3B8'}" stroke-width="${i ? 1 : 1.5}"/>`).join('');
  const title = (t, x, y, anchor) => `<text x="${x}" y="${y}" text-anchor="${anchor}" font-size="14" font-weight="700" letter-spacing="1" fill="#334155">${t}</text>`;
  const sel = placed.find(p => id(p.x) === rdSel);
  // Labels for the biggest dots (and the one picked), skipped where they would collide.
  const boxes = [];
  const labels = [...placed].filter(p => p.x.value > 0 && p.x.state !== 'L').sort((a, b) => b.x.value - a.x.value).slice(0, 10);
  if (sel && !labels.includes(sel)) labels.push(sel);
  const labelSvg = labels.map(p => {
    const left = p.x.state === 'A' || p.x.state === 'L';
    const t = rdShort(p.x.name), w = t.length * 5.9, x = left ? p.cx - p.rd - 4 : p.cx + p.rd + 4, y = p.cy + 4;
    const b = { x0: left ? x - w : x, x1: left ? x : x + w, y0: y - 11, y1: y + 3 };
    if (p !== sel && boxes.some(o => b.x0 < o.x1 && b.x1 > o.x0 && b.y0 < o.y1 && b.y1 > o.y0)) return '';
    boxes.push(b);
    return `<text x="${x}" y="${y}" text-anchor="${left ? 'end' : 'start'}" font-size="11" font-weight="600" fill="#1E293B" paint-order="stroke" stroke="#FFFFFF" stroke-width="3" pointer-events="none">${esc(t)}</text>`;
  }).join('');
  const dotsSvg = [...placed].sort((a, b) => b.rd - a.rd).map(p => {
    const c = d.colour(p.x.owner), on = id(p.x) === rdSel;
    const look = p.x.cold ? `fill="#FFFFFF" stroke="${c}" stroke-width="2" stroke-dasharray="3 2"` : `fill="${c}" stroke="#FFFFFF" stroke-width="1.5"`;
    const label = `${p.x.name}, ${p.x.state_name}, ${p.x.ring_name}, ${p.x.rep}${p.x.value ? ', ' + rand(p.x.value) : ''}`;
    return `${on ? `<circle cx="${p.cx}" cy="${p.cy}" r="${p.rd + 4}" fill="none" stroke="#0F172A" stroke-width="2"/>` : ''}<circle data-dot="${esc(id(p.x))}" cx="${p.cx}" cy="${p.cy}" r="${p.rd}" ${look} tabindex="0" role="button" aria-label="${esc(label)}" class="cursor-pointer focus:outline-none"><title>${esc(label)}</title></circle>`;
  }).join('');
  const empty = s => d.dots.some(x => x.state === s) ? '' : (() => { const [a0, a1] = RD_QUAD[s]; const [x, y] = pt((a0 + a1) / 2, 170); return `<text x="${x}" y="${y}" text-anchor="middle" font-size="12" fill="#64748B">Nothing here yet</text>`; })();
  $('rd-svg').innerHTML = `<defs><linearGradient id="rd-sweep" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#83488E" stop-opacity="0"/><stop offset="1" stop-color="#83488E" stop-opacity="0.12"/></linearGradient></defs>
    ${quads}<path d="${wedge}" fill="url(#rd-sweep)" class="rd-sweep" style="transform-origin:${C}px ${C}px"/>${rings}
    <line x1="${C - R}" y1="${C}" x2="${C + R}" y2="${C}" stroke="#94A3B8" stroke-width="1.5"/><line x1="${C}" y1="${C - R}" x2="${C}" y2="${C + R}" stroke="#94A3B8" stroke-width="1.5"/>
    ${title('ATTRACTION', -56, -22, 'start')}${title('PARTICIPATION', 696, -22, 'end')}${title('GROWTH', 696, 676, 'end')}${title('LEVERAGE', -56, 676, 'start')}
    ${['A', 'P', 'G', 'L'].map(empty).join('')}${dotsSvg}${labelSvg}`;
  $('rd-svg').querySelectorAll('[data-dot]').forEach(el => {
    const pick = () => { rdSel = el.dataset.dot; drawRadar(); };
    el.onclick = pick;
    el.onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(); } };
  });
  drawRadarDetail(placed.find(p => id(p.x) === rdSel)?.x || null);
}

function drawRadarDetail(x) {
  const el = $('rd-detail');
  const rings = 'Rings, from the outside in. Attraction: Prospect, Lead, Prequalified. Participation and Growth: No deal open (Growth only), Qualifying, Solution and evaluation, Quote out or won. Leverage (every client): Not asked yet, Asked, Gave a referral, testimonial or reference, Case study or speaks for us.';
  if (!x) { el.innerHTML = `<div class="text-slate-600">${rings}</div>`; return; }
  const links = (x.deals || []).filter(dl => dl.url).map(dl => `<a href="${esc(dl.url)}" target="_blank" rel="noopener" class="text-plum hover:underline whitespace-nowrap">Open deal in CRM ›</a>`);
  if (x.url) links.push(`<a href="${esc(x.url)}" target="_blank" rel="noopener" class="text-plum hover:underline whitespace-nowrap">Open contact in CRM ›</a>`);
  el.innerHTML = `<div class="flex flex-wrap items-baseline gap-x-4 gap-y-1"><span class="text-base font-bold">${esc(x.name)}</span>
    <span class="text-slate-600">${esc(x.state_name)} · ${esc(x.ring_name)} · ${esc(x.rep)}${x.value ? ' · ' + rand(x.value) : ''}${x.cold ? ' · <span class="text-orange-700 font-semibold">no call or email in 14 days</span>' : ''}</span></div>
    <ul class="mt-2 space-y-0.5 text-slate-700">${(x.notes || []).slice(0, 5).map(n => `<li>${esc(n)}</li>`).join('')}</ul>
    ${rdNextStep(x)}
    ${links.length ? `<div class="mt-2 flex flex-wrap gap-4">${[...new Set(links)].slice(0, 4).join('')}</div>` : ''}
    <div class="mt-3 text-xs text-slate-500">${rings}</div>`;
}

function drawRadarPeople() {
  const d = rdData;
  const seg = (s, n, total) => n ? `<div class="flex items-center justify-center text-[11px] font-bold ${s === 'A' ? 'text-slate-800' : 'text-white'}" style="width:${n / total * 100}%;background:${RD_STATE_COLOUR[s]}">${n / total >= 0.12 ? `${s} ${n}` : ''}</div>` : '';
  $('rd-people').innerHTML = d.people.length ? d.people.map(p => `<div>
      <div class="flex justify-between text-sm"><span class="font-semibold flex items-center gap-2"><span class="h-2.5 w-2.5 rounded-full" style="background:${d.colour(p.id)}"></span>${esc(p.name)}</span><span class="text-xs text-slate-500">${p.total} on the radar</span></div>
      <div class="flex h-6 rounded-md overflow-hidden mt-1.5 bg-slate-100">${['A', 'P', 'G', 'L'].map(s => seg(s, p.counts[s], p.total)).join('')}</div>
      ${p.flags.length ? p.flags.map(f => `<p class="text-xs text-orange-800 mt-1.5"><b>${esc(f.title)}.</b> ${esc(f.text)}</p>`).join('') : '<p class="text-xs text-green-700 mt-1.5"><b>Balanced.</b> Clients and prospects in every state.</p>'}
    </div>`).join('') + `<div class="flex flex-wrap gap-3 text-[11px] text-slate-600">${Object.entries(d.states).map(([s, n]) => `<span class="flex items-center gap-1"><span class="h-2.5 w-2.5" style="background:${RD_STATE_COLOUR[s]}"></span>${n}</span>`).join('')}</div>`
    : '<p class="text-sm text-slate-500">Nobody on the radar yet.</p>';
}

function drawRadarBench() {
  const b = rdData.benchmarks;
  const row = (l, v, tone = '') => `<div class="flex justify-between gap-3"><span class="text-slate-600">${l}</span><b class="num ${tone}">${v}</b></div>`;
  const card = (s, rows) => `<div class="bg-white rounded-xl border border-slate-200 border-t-4 p-4 text-sm" style="border-top-color:${RD_STATE_COLOUR[s]}"><h3 class="font-semibold mb-2">${rdData.states[s]}</h3><div class="space-y-1.5">${rows.join('')}</div></div>`;
  const a = b.attraction, p = b.participation, g = b.growth, l = b.leverage;
  $('rd-bench').innerHTML = [
    card('A', [row('Prospects', a.prospects), row('Leads', a.leads), row('Prequalified', a.prequalified), row('Gone cold (14 days)', a.cold, a.cold ? 'text-orange-700' : ''), row('Dropped at steps 1-2, 12 months', a.dropped_early), row('New clients won, 12 months', a.new_won_12m)]),
    card('P', [row('Open deals, Qualification onwards', p.open_qualified), row('With a quote value', `${p.with_quote} of ${p.open_qualified}`, p.open_qualified && p.with_quote / p.open_qualified < 0.5 ? 'text-orange-700' : ''), row('Open quote value', rand(p.quote_value)), row('Won, last 90 days', `${rand(p.won_90d)} (${p.won_90d_count})`), row('Lost with a reason, 12 months', `${p.lost_with_reason} of ${p.lost_12m}`, p.lost_12m && p.lost_with_reason < p.lost_12m ? 'text-orange-700' : '')]),
    card('G', [row(`Accounts over ${rdMoney(rdData.account_min)}`, g.accounts), row('Average 12-month value', rand(g.avg_value)), row('Programmes per account', num(g.programmes_avg, 1)), row('Accounts with a deal open', `${g.with_deal} of ${g.accounts}`, g.accounts && g.with_deal / g.accounts < 0.5 ? 'text-orange-700' : ''), row('Smaller clients (not plotted)', `${g.small.count} · ${rand(g.small.total)}`)]),
    card('L', [row('Clients asked', `${l.asked} of ${l.clients}`, l.clients && l.asked / l.clients < 0.25 ? 'text-orange-700' : ''), row('Clients who gave something', `${l.gave} of ${l.clients}`),
      row('Referrals from clients', `${l.referrals}${l.referral_value ? ` (${rdMoney(l.referral_value)})` : ''}`), row('Testimonials', l.testimonials), row('References', l.references), row('Case studies', l.case_studies),
      row('Return on client relationship', rdMoney(l.rocr) || 'R0'),
      ...(l.partners.length ? [`<div class="pt-2 mt-1 border-t text-xs text-slate-600"><b>Referral partners</b> (not clients): ${l.partners.map(p => `${esc(p.name)} (${p.deals} deal${p.deals === 1 ? '' : 's'}, ${rand(p.value)})`).join('; ')}</div>`] : [])]),
  ].join('');
}

const RD_QUADS = {
  'Dynamic': { tone: '#0F766E', what: 'Stays and refers. Your best referral sources: reward them.', axis: 'High retention, high referral' },
  'Missed opportunity': { tone: '#B45309', what: 'Loyal but not referring, usually because nobody asked. Ask for a referral or a case study.', axis: 'High retention, low referral' },
  'Flash in the pan': { tone: '#7C3AED', what: 'Refers but doesn’t come back. Find out why and win the next programme.', axis: 'Low retention, high referral' },
  'Transient': { tone: '#64748B', what: 'Bought once, no referral yet. New clients start here: earn the right, then ask. Is this the right type of client?', axis: 'Low retention, low referral' },
};
function rdNextStep(x) {
  if (x.state !== 'L') return '';
  const step = {
    'Not asked yet': 'Next: once they have results, do the 30-day check-in, then ask for a testimonial ("Finish this sentence in 25 words or less: I really like BSI because…"). Tag the contact Leverage asked.',
    'Asked': 'Next: no answer is not a no. Ask again (up to 3 times in 6 months), or offer to draft the testimonial for their approval.',
    'Gave a referral, testimonial or reference': 'Next: thank them by phone or card, then ask for a specific introduction: a named person inside their company or one they know outside it. Ask whether they would do a case study.',
    'Case study or speaks for us': 'Next: invite them to speak at the quarterly client event, and look after them every quarter.',
  }[x.ring_name] || '';
  return `<div class="mt-2 rounded-md bg-white border border-plum/30 px-3 py-2 text-slate-800"><b class="text-plum">${esc(x.quadrant || '')}${x.brand ? ' ★' : ''}</b> ${esc(step)}</div>`;
}

function drawRadarLeverage() {
  const l = rdData.benchmarks.leverage;
  const kpi = (label, big, sub, warn) => `<div class="rounded-lg border border-slate-200 p-3"><div class="text-xs text-slate-500">${label}</div><div class="text-xl font-bold num mt-0.5 ${warn ? 'text-orange-700' : ''}">${big}</div><div class="text-xs text-slate-500 mt-0.5">${sub}</div></div>`;
  const of = (a, b) => b ? `${a} of ${b}` : '–';
  $('rd-lev-kpis').innerHTML = [
    kpi('Leverage asks this month', l.asks_month, `${l.given_month} testimonials, referrals or references came in`, !l.asks_month),
    kpi('30-day check-ins done', of(l.checkins_done, l.checkins_due), 'Clients won 30 days to 6 months ago with a Survey: note', l.checkins_due && l.checkins_done < l.checkins_due),
    kpi('Clients contacted, last 30 days', of(l.contacted_30d, l.clients), 'A call, email or note with the client (aim: all)', l.clients && l.contacted_30d / l.clients < 0.5),
    kpi('Advocates looked after this quarter', of(l.advocates_looked_after, l.advocates), 'Clients who gave something, contacted this quarter', l.advocates && l.advocates_looked_after < l.advocates),
    kpi('Client events this quarter', l.events_quarter, `Target 1 · ${l.deals_from_events} deal${l.deals_from_events === 1 ? '' : 's'} from events in 12 months`, !l.events_quarter),
    kpi('Referral close rate', l.referral_close_rate == null ? '–' : pct(l.referral_close_rate), `Other sources: ${pct(l.other_close_rate)} (book: about 50% against 25-30%)`),
    kpi('New deals from referrals or events', l.referral_share == null ? '–' : pct(l.referral_share), 'Of deals added in the last 12 months'),
    kpi('Clients in Dynamic', of(l.quadrants[0].count, l.clients), 'Stay and refer: the goal for every main client', !l.quadrants[0].count),
  ].join('');
  $('rd-lev-overdue').innerHTML = l.checkins_overdue.length ? `<span class="text-orange-700 font-semibold">Check-in due:</span> ${l.checkins_overdue.map(o => `${o.url ? `<a href="${esc(o.url)}" target="_blank" rel="noopener" class="text-plum hover:underline">${esc(rdShort(o.name))}</a>` : esc(rdShort(o.name))} (${esc(o.rep)}, won ${esc(o.won)})`).join(' · ')}` : '';
  const chip = m => `<span class="inline-flex items-center gap-1 rounded-full bg-white border border-slate-200 px-2.5 py-1 text-xs" title="${esc(`${m.name}: bought ${rand(m.bought)}, referred ${rand(m.referred)}; ${m.programmes} programmes; ${m.ring}`)}">${m.brand ? '<span class="text-amber-500">★</span>' : ''}<b>${esc(rdShort(m.name))}</b><span class="text-slate-500">${rdMoney(m.rocr)}</span></span>`;
  const box = q => { const list = l.matrix.filter(m => m.quadrant === q), d = RD_QUADS[q];
    return `<div class="rounded-lg border-2 p-3 min-h-[9rem]" style="border-color:${d.tone}33;background:${d.tone}0D"><div class="flex justify-between items-baseline gap-2"><b style="color:${d.tone}">${q}</b><span class="text-xs text-slate-500">${d.axis} · ${list.length}</span></div>
      <p class="text-xs text-slate-600 mt-1">${esc(d.what)}</p><div class="flex flex-wrap gap-1.5 mt-2">${list.map(chip).join('') || '<span class="text-xs text-slate-400">None yet</span>'}</div></div>`; };
  $('rd-matrix').innerHTML = `<div class="flex gap-2"><div class="hidden sm:flex items-center"><span class="text-[11px] uppercase tracking-wide text-slate-500 [writing-mode:vertical-rl] rotate-180">Referral ↑</span></div>
    <div class="flex-1"><div class="grid gap-3 sm:grid-cols-2">${box('Flash in the pan')}${box('Dynamic')}${box('Transient')}${box('Missed opportunity')}</div>
    <div class="text-[11px] uppercase tracking-wide text-slate-500 text-right mt-1">Retention →</div>
    <p class="text-xs text-slate-500 mt-1">Retention: bought in two or more years, bought two or more programmes, won a repeat deal, or billed over six months or more. With only 2026 invoices loaded, one-off buyers show as Transient until older invoices are added (Settings > Data).</p></div></div>`;
}

function drawRadarTop() {
  const top = rdData.benchmarks.growth.top;
  const day = s => s ? new Date(s).toLocaleDateString('en-ZA', { day: 'numeric', month: 'short', year: 'numeric' }) : '';
  $('rd-top').innerHTML = top.length ? `<thead class="text-left text-slate-500 border-b"><tr><th class="py-2 pr-3">Client</th><th class="pr-3">Rep</th><th class="pr-3 text-right">Invoiced, 12 months</th><th class="pr-3 text-right">Programmes</th><th class="pr-3">Last invoice</th><th class="pr-3">Deal open</th><th class="pr-3">Leverage</th></tr></thead>
    <tbody>${top.map(t => `<tr class="border-b last:border-0"><td class="py-2 pr-3 font-medium">${esc(rdShort(t.name))}</td><td class="pr-3">${esc(t.rep)}</td><td class="pr-3 text-right">${rand(t.total)}</td><td class="pr-3 text-right">${t.programmes}</td><td class="pr-3">${day(t.last)}</td>
      <td class="pr-3">${t.deal ? `<span class="text-green-700 font-semibold">${esc(t.deal.note.split(':')[0])}</span>${t.deal.url ? ` <a href="${esc(t.deal.url)}" target="_blank" rel="noopener" class="text-plum text-xs whitespace-nowrap">Open ›</a>` : ''}` : '<span class="text-orange-700 font-semibold">None open</span>'}</td>
      <td class="pr-3"><span class="${t.leverage === 'Not asked yet' ? 'text-orange-700' : 'text-green-700'} font-semibold">${esc(t.leverage)}</span>${t.quadrant ? `<div class="text-xs text-slate-500">${t.brand ? '★ ' : ''}${esc(t.quadrant)}</div>` : ''}</td></tr>`).join('')}</tbody>`
    : '<tbody><tr><td class="py-2 text-slate-500">No invoices for this person in the last 12 months.</td></tr></tbody>';
}

// ---------- Prospecting goals (Nonstop Sales Boom pp50-54)
let goalsData = null, goalsDraft = null;
const pctIn = v => v == null ? '' : Math.round(v * 1000) / 10;
function goalsCalc(p, wonSince) {
  const secured = Number(p.secured_start || 0) + (wonSince || 0);
  const still = Math.max(0, Number(p.goal || 0) - secured), netNew = still * p.new_share;
  const f = nc => { const pq = nc / p.prequal_to_sale, l = pq / p.lead_to_prequal; return { new_clients: nc, prequalified: pq, leads: l, contacts: l / p.contact_to_lead, attempts_per_day: nc }; };
  const team = { secured, still, net_new: netNew, existing: still - netNew, ...f(netNew / p.avg_first_sale) };
  const floor = p.floor ? (() => { const s = Math.max(0, Number(p.floor) - secured); return { still: s, ...f(s * p.new_share / p.avg_first_sale) }; })() : null;
  const people = Object.entries(p.shares || {}).map(([id, s]) => ({ id, share: Number(s) || 0, goal: Number(p.goal || 0) * (Number(s) || 0), net_new: netNew * (Number(s) || 0), ...f(netNew * (Number(s) || 0) / p.avg_first_sale) }));
  return { team, floor, people };
}

async function renderGoals() {
  const y = state.goalsYear;
  $('goals-year').textContent = y;
  $('goals-year-prev').onclick = () => { state.goalsYear--; state.goalsVersion = null; renderGoals(); };
  $('goals-year-next').onclick = () => { state.goalsYear++; state.goalsVersion = null; renderGoals(); };
  try { goalsData = await api(`/api/goals?year=${y}${state.goalsVersion ? `&version=${state.goalsVersion}` : ''}`); } catch (e) { showError(e.message); return; }
  const d = goalsData;
  goalsDraft = JSON.parse(JSON.stringify(d.plan));
  if (!d.exists && !Object.keys(goalsDraft.shares || {}).length) goalsDraft.shares = Object.fromEntries(d.people.map(p => [p.id, 0]));
  for (const p of d.people) if (!(p.id in goalsDraft.shares)) goalsDraft.shares[p.id] = 0;
  $('goals-version').innerHTML = d.versions.length ? d.versions.map(v => `<option value="${v.version}">${esc(v.label)}${v.locked_at ? ' (locked)' : ' (draft)'}</option>`).join('') : '<option>New plan</option>';
  $('goals-version').value = String(d.plan.version || '');
  $('goals-version').onchange = () => { state.goalsVersion = Number($('goals-version').value); renderGoals(); };
  drawGoals();
}

function goalsEditable() { const d = goalsData; return d.can.edit && (!d.exists || (d.is_latest && !d.plan.locked_at)); }

function drawGoals() {
  const d = goalsData, p = goalsDraft, ed = goalsEditable();
  const n = goalsCalc(p, d.exists ? d.numbers.team.won_since : 0), a = d.actuals;
  const inp = (key, val, kind = 'r') => ed
    ? `<input data-g="${key}" data-kind="${kind}" type="number" step="${kind === '%' ? '0.1' : '1000'}" value="${kind === '%' ? pctIn(val) : (val ?? '')}" class="w-36 border border-slate-300 rounded-lg px-2 py-1 text-right num">${kind === '%' ? ' %' : ''}`
    : `<b class="num">${kind === '%' ? pct(val) : val == null ? '–' : rand(val)}</b>`;
  const line = (label, value, strong) => `<div class="flex justify-between items-center gap-3 ${strong ? 'pt-2 border-t font-semibold' : ''}"><span>${label}</span><span class="num">${value}</span></div>`;

  // Status and buttons
  const st = !d.exists ? '<span class="text-xs rounded-full px-2 py-0.5 bg-slate-100 text-slate-600">Not saved yet</span>'
    : d.plan.locked_at ? `<span class="text-xs rounded-full px-2 py-0.5 bg-green-100 text-green-800">Locked ${new Date(d.plan.locked_at).toLocaleDateString('en-ZA')}</span>`
    : '<span class="text-xs rounded-full px-2 py-0.5 bg-amber-100 text-amber-800">Draft: not locked</span>';
  const btn = (id, label, primary) => `<button id="${id}" class="text-sm rounded-lg px-3 py-1.5 ${primary ? 'bg-plum text-white hover:opacity-90' : 'border border-slate-300 hover:bg-slate-50'}">${label}</button>`;
  const shareTotal = Object.values(p.shares || {}).reduce((s, x) => s + (Number(x) || 0), 0);
  $('goals-status').innerHTML = st + (d.can.edit ? (
    ed ? btn('goals-save', 'Save', true) + (d.exists ? btn('goals-lock', 'Lock the plan') : '')
       : d.is_latest && d.plan.locked_at ? (new Date().getFullYear() < d.year ? btn('goals-unlock', 'Unlock') : '') + btn('goals-review', 'Start quarterly review') + btn('goals-targets', `Set ${d.year} targets from the budget`) : '') : '')
    + (ed && Math.abs(shareTotal - 1) > 0.001 ? `<span class="text-xs text-orange-700">Shares add up to ${pct(shareTotal)}, not 100%.</span>` : '');
  if ($('goals-save')) $('goals-save').onclick = saveGoals;
  if ($('goals-lock')) $('goals-lock').onclick = async () => { if (!confirm('Lock this plan? Changes after this need a quarterly review.')) return; try { await api('/api/goals/lock', { method: 'POST', body: JSON.stringify({ year: d.year }) }); renderGoals(); } catch (e) { showError(e.message); } };
  if ($('goals-unlock')) $('goals-unlock').onclick = async () => { if (!confirm(`Unlock the ${d.year} plan so it can be changed? This is only possible before ${d.year} starts.`)) return; try { await api('/api/goals/unlock', { method: 'POST', body: JSON.stringify({ year: d.year }) }); renderGoals(); } catch (e) { showError(e.message); } };
  if ($('goals-review')) $('goals-review').onclick = async () => { const label = prompt('Name this review', `Q${Math.min(4, Math.floor(new Date().getUTCMonth() / 3) + 1)} review`); if (!label) return; try { await api('/api/goals/review', { method: 'POST', body: JSON.stringify({ year: d.year, label }) }); state.goalsVersion = null; renderGoals(); } catch (e) { showError(e.message); } };
  if ($('goals-targets')) $('goals-targets').onclick = async () => { const base = d.plan.floor || d.plan.goal; if (!confirm(`Replace every person's ${d.year} monthly targets with the budget (${rand(base)}) x their share ÷ 12? The stretch goal (${rand(d.plan.goal)}) stays as the plan for prospecting.`)) return; try { const r = await api('/api/goals/targets', { method: 'POST', body: JSON.stringify({ year: d.year }) }); alert(`Targets set for ${r.people} people.`); } catch (e) { showError(e.message); } };

  // The flag that can't be hidden
  const dr = d.drift;
  $('goals-flag').innerHTML = dr ? `<div class="rounded-xl border-2 ${dr.below ? 'border-red-300 bg-red-50' : 'border-green-300 bg-green-50'} p-4">
      <div class="font-bold">${dr.below ? 'First sales are smaller than planned' : 'First sales are bigger than planned'}</div>
      <div class="text-sm mt-1">Actual average first sale <b class="num">${rand(dr.actual)}</b> against <b class="num">${rand(dr.planned)}</b> planned (${a.new_clients} new clients so far).
      At this rate you need <b class="num">${Math.ceil(dr.new_clients_at_actual)}</b> new clients, not ${Math.ceil(dr.new_clients_planned)}. Adopt the actual figure at the next quarterly review.</div></div>` : '';

  // Step 1
  $('goals-step1').innerHTML = line('Stretch goal', inp('goal', p.goal)) + line('Budget (what the business needs)', inp('floor', p.floor))
    + line('Already secured when the plan was set', inp('secured_start', p.secured_start))
    + (d.exists ? line('Won since then', rand(d.numbers.team.won_since)) : '')
    + line('Still to find', rand(n.team.still), true)
    + line('Share from new clients', inp('new_share', p.new_share, '%'))
    + `<div class="rounded-lg bg-plum-light/60 p-3 mt-2"><div class="text-xs text-slate-600">Net new revenue goal</div><div class="text-2xl font-bold num text-plum">${rand(n.team.net_new)}</div><div class="text-xs text-slate-500">From existing clients: ${rand(n.team.existing)}</div></div>`;
  // Step 2
  $('goals-step2').innerHTML = line('Average first sale per new client', inp('avg_first_sale', p.avg_first_sale))
    + line('Actual so far this year', a.avg_first_sale ? `${rand(a.avg_first_sale)} <span class="text-xs text-slate-500">(${a.new_clients} new)</span>` : '<span class="text-slate-400">No new clients won yet</span>')
    + `<div class="rounded-lg bg-plum-light/60 p-3 mt-2"><div class="text-xs text-slate-600">New clients needed</div><div class="text-2xl font-bold num text-plum">${Math.ceil(n.team.new_clients)}</div><div class="text-xs text-slate-500">Net new revenue ÷ average first sale${n.floor ? ` · at the budget: ${Math.ceil(n.floor.new_clients)}` : ''}</div></div>`;
  // Step 3
  $('goals-step3').innerHTML = line('Prequalified who buy', inp('prequal_to_sale', p.prequal_to_sale, '%')) + line('Leads who prequalify', inp('lead_to_prequal', p.lead_to_prequal, '%')) + line('Contacts who become leads', inp('contact_to_lead', p.contact_to_lead, '%'))
    + `<div class="grid grid-cols-3 gap-2 mt-2">${[['Prequalified', n.team.prequalified], ['Leads', n.team.leads], ['Contacts', n.team.contacts]].map(([l, v]) => `<div class="rounded-lg bg-plum-light/60 p-2 text-center"><div class="text-xs text-slate-600">${l}</div><div class="text-xl font-bold num text-plum">${Math.ceil(v)}</div><div class="text-xs text-slate-500">a year</div></div>`).join('')}</div>
      <div class="text-xs text-slate-500">That is about <b>${Math.ceil(n.team.contacts / 12)}</b> contacts a month or <b>${Math.ceil(n.team.contacts / 52)}</b> a week, and ${Math.ceil(n.team.attempts_per_day)} calls or messages a day (one a day per new client needed).</div>`;

  // People
  const name = id => d.people.find(x => x.id === id)?.name || id;
  const th = (l, r = true) => `<th class="py-2 pr-3 font-medium ${r ? 'text-right' : ''}">${l}</th>`;
  const rows = n.people.filter(x => ed || x.share > 0);
  $('goals-people').innerHTML = `<thead class="text-left text-slate-500 border-b"><tr>${th('Person', false)}${th('Share')}${th('Revenue goal')}${th('Net new revenue')}${th('New clients')}${th('Prequalified')}${th('Leads')}${th('Contacts a year')}${th('A month')}${th('A week')}${th('Calls a day')}</tr></thead><tbody>` +
    rows.map(x => `<tr class="border-b"><td class="py-2 pr-3 font-medium">${esc(name(x.id))}</td>
      <td class="pr-3 text-right">${ed ? `<input data-share="${esc(x.id)}" type="number" step="0.5" value="${pctIn(x.share)}" class="w-20 border border-slate-300 rounded-lg px-2 py-1 text-right num"> %` : pct(x.share)}</td>
      <td class="pr-3 text-right">${rand(x.goal)}</td><td class="pr-3 text-right">${rand(x.net_new)}</td><td class="pr-3 text-right font-semibold">${num(x.new_clients, 1)}</td>
      <td class="pr-3 text-right">${Math.ceil(x.prequalified)}</td><td class="pr-3 text-right">${Math.ceil(x.leads)}</td><td class="pr-3 text-right font-semibold">${Math.ceil(x.contacts)}</td>
      <td class="pr-3 text-right">${Math.ceil(x.contacts / 12)}</td><td class="pr-3 text-right">${Math.ceil(x.contacts / 52)}</td><td class="pr-3 text-right">${num(x.attempts_per_day, 1)}</td></tr>`).join('')
    + `<tr class="font-semibold border-t-2"><td class="py-2 pr-3">Team</td><td class="pr-3 text-right">${pct(shareTotal)}</td><td class="pr-3 text-right">${rand(Number(p.goal || 0))}</td><td class="pr-3 text-right">${rand(n.team.net_new)}</td><td class="pr-3 text-right">${num(n.team.new_clients, 1)}</td><td class="pr-3 text-right">${Math.ceil(n.team.prequalified)}</td><td class="pr-3 text-right">${Math.ceil(n.team.leads)}</td><td class="pr-3 text-right">${Math.ceil(n.team.contacts)}</td><td class="pr-3 text-right">${Math.ceil(n.team.contacts / 12)}</td><td class="pr-3 text-right">${Math.ceil(n.team.contacts / 52)}</td><td class="pr-3 text-right">${num(n.team.attempts_per_day, 1)}</td></tr></tbody>`;

  // Plan against actual so far (pro rata for the months started)
  const k = a.elapsed_months / 12;
  $('goals-actual-sub').textContent = a.elapsed_months ? `${a.elapsed_months} month${a.elapsed_months > 1 ? 's' : ''} of ${d.year} so far. "Needed" is the plan for the months so far.` : `${d.year} hasn't started yet. Tracking starts in January.`;
  const block = (title, act, plan) => `<div><div class="font-semibold mb-1">${esc(title)}</div>
    ${pbar('New clients won', act.new_clients || 0, plan.new_clients * k)}${pbar('Prequalified', act.prequalified || 0, plan.prequalified * k)}${pbar('Leads', act.leads || 0, plan.leads * k)}${pbar('Contacts (new prospects)', act.contacts || 0, plan.contacts * k)}</div>`;
  $('goals-actual').innerHTML = a.elapsed_months ? block('Team', { ...a.team, new_clients: a.new_clients }, n.team)
    + n.people.filter(x => x.share > 0).map(x => block(name(x.id), a.people.find(y => y.id === x.id) || {}, x)).join('') : '';
  $('goals-wins').innerHTML = a.new_wins.length ? `<table class="w-full text-sm num"><tbody>${a.new_wins.map(w => `<tr class="border-b last:border-0"><td class="py-1.5 pr-3">${esc(w.company || w.name)}</td><td class="pr-3">${esc(w.rep)}</td><td class="pr-3 text-right">${rand(w.value)}</td></tr>`).join('')}</tbody></table>`
    : '<p class="text-slate-500">None yet. A won deal counts as a new client when the contact has no Client tag and the company was never invoiced before.</p>';

  // Live recalculation while typing
  $('view-goals').querySelectorAll('[data-g]').forEach(el => el.oninput = () => {
    const v = el.value === '' ? null : Number(el.value);
    goalsDraft[el.dataset.g] = el.dataset.kind === '%' ? (v == null ? null : v / 100) : v;
    const pos = el.selectionStart, key = el.dataset.g; drawGoals();
    const again = $('view-goals').querySelector(`[data-g="${key}"]`); if (again) { again.focus(); try { again.setSelectionRange(pos, pos); } catch (_) { /* number inputs */ } }
  });
  $('view-goals').querySelectorAll('[data-share]').forEach(el => el.oninput = () => {
    goalsDraft.shares[el.dataset.share] = el.value === '' ? 0 : Number(el.value) / 100;
    const key = el.dataset.share; drawGoals(); const again = $('view-goals').querySelector(`[data-share="${key}"]`); if (again) again.focus();
  });
}

async function saveGoals() {
  const p = goalsDraft;
  const body = { year: goalsData.year, shares: p.shares };
  for (const k of ['goal', 'floor', 'secured_start', 'new_share', 'avg_first_sale', 'contact_to_lead', 'lead_to_prequal', 'prequal_to_sale']) body[k] = p[k];
  try { await api('/api/goals', { method: 'PUT', body: JSON.stringify(body) }); state.goalsVersion = null; await renderGoals(); } catch (e) { showError(e.message); }
}

// ---------- yearly KPI plan
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
function needsFor(budget, r) {
  const share = Math.min(1, Math.max(0, r.large_share));
  const dealsL = budget * share / r.avg_deal_zar, dealsS = budget * (1 - share) / r.small_avg_deal_zar;
  const proposals = dealsL / r.win_rate, small = dealsS / r.small_win_rate;
  const newSales = dealsL * (r.new_share ?? 0.7);
  const prequal = newSales / (r.prequal_to_sale ?? 0.29), leads = prequal / (r.lead_to_prequal ?? 0.39), prospects = leads / (r.contact_to_lead ?? 0.38);
  return { proposals, small, meetings: proposals * r.meetings_per_quote, deals: dealsL + dealsS, prospects, leads };
}
let plan = null;
async function renderPlan() {
  if (!$('plan-rep').options.length) {
    const reps = me.canSeeTeam ? me.reps : [{ id: me.crmUserId, name: me.name }];
    $('plan-rep').innerHTML = reps.map(r => `<option value="${esc(r.id)}">${esc(r.name)}</option>`).join('');
    $('plan-rep').value = me.crmUserId && reps.some(r => r.id === me.crmUserId) ? me.crmUserId : reps[0]?.id;
    $('plan-rep').hidden = reps.length < 2;
    $('plan-year').value = new Date().getUTCFullYear() + (new Date().getUTCMonth() >= 9 ? 1 : 0);
  }
  plan = await api(`/api/plan?rep=${encodeURIComponent($('plan-rep').value)}&year=${$('plan-year').value}`);
  drawPlan();
}
function drawPlan() {
  const p = plan, locked = !!(p.signed.rep && p.signed.manager), canEdit = p.can.edit && !locked;
  $('plan-title').textContent = `KPI plan ${p.year}: ${p.rep.name}`;
  const inp = (attrs, value, editable, w = 'w-28') => editable
    ? `<input ${attrs} value="${esc(value)}" class="${w} border border-slate-300 rounded px-2 py-1 text-right" />`
    : `<span>${esc(value)}</span>`;
  $('plan-head').innerHTML = `<tr class="text-left text-slate-500 border-b"><th class="py-2 pr-3">Month</th><th class="pr-3 text-right">Business needs (R)</th><th class="pr-3 text-right">Stretch (R)</th><th class="pr-3 text-right">I commit to (R)</th><th class="pr-3">Note</th><th class="pr-3 text-right">Prospects</th><th class="pr-3 text-right">Leads</th><th class="pr-3 text-right">Meetings</th><th class="pr-3 text-right">Proposals</th><th class="pr-3 text-right">Small quotes</th></tr>`;
  const r = p.ratios, g = p.goals, factor = g ? g.factor : 1;
  // Activity is planned on the stretch; prospects and leads come from the Goals sheet when there is one.
  const act = amount => { const n = needsFor(amount, r); return g && g.prospects_month != null ? { ...n, prospects: g.prospects_month, leads: g.leads_month } : n; };
  const rows = [];
  for (let q = 0; q < 4; q++) {
    for (let k = q * 3; k < q * 3 + 3; k++) {
      const m = p.months[k], stretch = m.business_zar * factor, n = act(stretch);
      rows.push(`<tr class="border-b border-slate-100"><td class="py-1.5 pr-3">${MONTHS[k]}</td>
        <td class="pr-3 text-right">${inp(`data-k="${k}" data-f="business_zar"`, fmtRand(m.business_zar), canEdit && p.can.business)}</td>
        <td class="pr-3 text-right text-slate-500">${fmtRand(stretch)}</td>
        <td class="pr-3 text-right">${inp(`data-k="${k}" data-f="committed_zar"`, fmtRand(m.committed_zar), canEdit)}</td>
        <td class="pr-3">${canEdit ? `<input data-k="${k}" data-f="note" value="${esc(m.note)}" placeholder="e.g. WSP/ATR season" class="w-full min-w-[12rem] border border-slate-300 rounded px-2 py-1" />` : esc(m.note)}</td>
        <td class="pr-3 text-right">${Math.ceil(n.prospects)}</td><td class="pr-3 text-right">${Math.ceil(n.leads)}</td><td class="pr-3 text-right">${Math.ceil(n.meetings)}</td><td class="pr-3 text-right">${Math.ceil(n.proposals)}</td><td class="pr-3 text-right">${Math.ceil(n.small)}</td></tr>`);
    }
    const qm = p.months.slice(q * 3, q * 3 + 3), qb = qm.reduce((a, m) => a + m.business_zar, 0), qc = qm.reduce((a, m) => a + m.committed_zar, 0);
    const qn = qm.map(m => act(m.business_zar * factor)).reduce((a, n) => ({ prospects: a.prospects + n.prospects, leads: a.leads + n.leads, meetings: a.meetings + n.meetings, proposals: a.proposals + n.proposals, small: a.small + n.small }), { prospects: 0, leads: 0, meetings: 0, proposals: 0, small: 0 });
    rows.push(`<tr class="bg-slate-50 font-semibold border-b"><td class="py-2 pr-3">Q${q + 1}</td><td class="pr-3 text-right">${rand(qb)}</td><td class="pr-3 text-right text-slate-500">${rand(qb * factor)}</td><td class="pr-3 text-right">${rand(qc)}</td>
      <td class="pr-3 font-normal">${canEdit ? `<input data-q="${q}" value="${esc(p.quarter_focus[q] || '')}" placeholder="Quarter focus, e.g. build pipeline" class="w-full min-w-[12rem] border border-slate-300 rounded px-2 py-1" />` : `<i>${esc(p.quarter_focus[q] || '')}</i>`}</td>
      <td class="pr-3 text-right">${Math.ceil(qn.prospects)}</td><td class="pr-3 text-right">${Math.ceil(qn.leads)}</td><td class="pr-3 text-right">${Math.ceil(qn.meetings)}</td><td class="pr-3 text-right">${Math.ceil(qn.proposals)}</td><td class="pr-3 text-right">${Math.ceil(qn.small)}</td></tr>`);
  }
  $('plan-body').innerHTML = rows.join('');
  const tb = p.months.reduce((a, m) => a + m.business_zar, 0), tc = p.months.reduce((a, m) => a + m.committed_zar, 0);
  const tn = p.months.map(m => act(m.business_zar * factor)).reduce((a, n) => ({ meetings: a.meetings + n.meetings, proposals: a.proposals + n.proposals, small: a.small + n.small, prospects: a.prospects + n.prospects }), { meetings: 0, proposals: 0, small: 0, prospects: 0 });
  const off = g && g.budget_share > 0 && Math.abs(tb - g.budget_share) > 12;
  $('plan-summary').innerHTML = [
    stat('Business needs (budget)', rand(tb), g ? (off ? `Should be ${rand(g.budget_share)} (${Math.round(g.share * 1000) / 10}% of the budget)` : `${Math.round(g.share * 1000) / 10}% of the ${p.year} budget`) : `${p.year}`, off ? false : null),
    stat('Stretch', rand(tb * factor), g ? 'What the activity is planned on' : 'No stretch set on the Goals tab'),
    stat('I commit to', rand(tc), tb ? pct(tc / tb) + ' of what the business needs' : ''),
    stat('Gap for the team to solve', rand(Math.max(0, tb - tc)), tb > tc ? 'Discuss: product, support, new clients' : 'No gap', tb <= tc),
    stat('Activity for the year (stretch)', `${Math.ceil(tn.meetings)} meetings`, `${Math.ceil(tn.prospects)} prospects · ${Math.ceil(tn.proposals)} proposals · ${Math.ceil(tn.small)} small quotes`),
  ].join('');
  const RF = [['avg_deal_zar', 'Average proposal (R)', 1], ['win_rate', 'Proposals I win (%)', 100], ['meetings_per_quote', 'Meetings per proposal', 1],
    ['small_avg_deal_zar', 'Average small quote (R)', 1], ['small_win_rate', 'Small quotes I win (%)', 100], ['large_share', 'Share from proposals (%)', 100],
    ['new_share', 'Proposal sales from new clients (%)', 100], ['contact_to_lead', 'Prospects that become leads (%)', 100],
    ['lead_to_prequal', 'Leads that prequalify (%)', 100], ['prequal_to_sale', 'Prequalified that buy (%)', 100]];
  $('plan-ratios').innerHTML = RF.map(([k, label, mul]) => `<label class="block"><span class="text-xs text-slate-500">${label}</span>
    ${canEdit ? `<input data-r="${k}" data-mul="${mul}" value="${Math.round(r[k] * mul * 100) / 100}" class="block w-full border border-slate-300 rounded px-2 py-1 text-right" />` : `<div class="font-semibold num">${Math.round(r[k] * mul * 100) / 100}</div>`}</label>`).join('');

  const st = locked ? ['Agreed and locked', 'bg-green-50 border-green-500 text-green-800'] : (p.signed.rep || p.signed.manager) ? ['Waiting for the second sign-off', 'bg-orange-50 border-orange-400 text-orange-800'] : [p.exists ? 'Draft: not signed' : 'New plan: not saved yet', 'bg-slate-50 border-slate-300 text-slate-700'];
  const t = p.team, tOff = t && Math.abs(t.business - t.budget) > 50;
  $('plan-status').innerHTML = `<div class="rounded-lg border-l-4 px-4 py-2 text-sm ${st[1]}">${st[0]}${p.updated ? ` · last changed ${new Date(p.updated.at).toLocaleString('en-ZA')} by ${esc(p.updated.by)}` : ''}</div>`
    + (t && p.can.business ? `<div class="rounded-lg border-l-4 px-4 py-2 text-sm mt-2 ${tOff ? 'bg-red-50 border-red-400 text-red-800' : 'bg-green-50 border-green-500 text-green-800'}">
      <b>Team ${p.year}:</b> budget ${rand(t.budget)} · stretch ${rand(t.stretch)} · business needs set ${rand(t.business)}${tOff ? ` (short ${rand(t.budget - t.business)})` : ''} · commitments ${rand(t.committed)}
      <div class="text-xs mt-1">${t.people.map(x => `${esc(x.name)}: ${rand(x.business)}${Math.abs(x.business - x.budget_share) > 12 ? ` <b>(should be ${rand(x.budget_share)})</b>` : ''}`).join(' · ')}</div></div>` : '');
  $('plan-save').hidden = !canEdit;
  const sig = (who, s, can, as) => `<div class="flex-1 min-w-[14rem] rounded-lg border p-3">
    <div class="text-xs text-slate-500">${who}</div>
    ${s ? `<div class="font-semibold text-green-700">Signed by ${esc(s.by)}</div><div class="text-xs text-slate-500">${new Date(s.at).toLocaleString('en-ZA')}</div>`
      : can && p.exists ? `<button data-sign="${as}" class="mt-1 bg-plum hover:bg-plum-dark text-white text-sm font-semibold rounded-lg px-3 py-1.5 print:hidden">I agree to this plan</button>` : '<div class="text-slate-400">Not signed</div>'}</div>`;
  $('plan-sign').innerHTML = `<h3 class="font-semibold mb-2">Sign-off</h3>
    <p class="text-sm text-slate-600 mb-3">When both sign, the plan is locked. "Business needs" is the monthly target you are measured on (it must add up to your share of the budget). The activity is planned on the stretch, using these ratios. Any change after a signature needs both to sign again.</p>
    <div class="flex flex-wrap gap-3">${sig('Sales rep', p.signed.rep, p.can.sign_rep, 'rep')}${sig('Sales Manager', p.signed.manager, p.can.sign_manager, 'manager')}</div>
    ${locked && p.can.sign_manager ? '<button id="plan-reopen" class="mt-3 text-sm text-slate-500 hover:text-red-700 print:hidden">Reopen plan for changes</button>' : ''}`;

  // live editing
  document.querySelectorAll('#plan-body input[data-k]').forEach(i => {
    i.oninput = () => { const m = p.months[+i.dataset.k]; m[i.dataset.f] = i.dataset.f === 'note' ? i.value : parseRand(i.value); };
    if (i.dataset.f !== 'note') { i.onchange = () => drawPlan(); i.onkeydown = e => { if (e.key === 'Enter') i.blur(); }; }
  });
  document.querySelectorAll('#plan-body input[data-q]').forEach(i => i.oninput = () => { p.quarter_focus[+i.dataset.q] = i.value; });
  document.querySelectorAll('#plan-ratios input').forEach(i => i.onchange = () => { const v = Number(i.value.replace(/[^\d.]/g, '')); if (v > 0) { p.ratios[i.dataset.r] = v / Number(i.dataset.mul); drawPlan(); } });
  document.querySelectorAll('[data-sign]').forEach(b => b.onclick = async () => {
    if (!confirm('Sign this plan? You confirm you have discussed and agree to it.')) return;
    try { await api('/api/plan/sign', { method: 'POST', body: JSON.stringify({ rep: p.rep.id, year: p.year, as: b.dataset.sign }) }); await renderPlan(); }
    catch (e) { showError(e.message); }
  });
  if ($('plan-reopen')) $('plan-reopen').onclick = async () => {
    if (!confirm('Reopen the plan? Both signatures will be cleared.')) return;
    await api('/api/plan/reopen', { method: 'POST', body: JSON.stringify({ rep: p.rep.id, year: p.year }) }); await renderPlan();
  };
}
$('plan-save').onclick = async () => {
  $('plan-msg').textContent = 'Saving…';
  try {
    await api('/api/plan', { method: 'PUT', body: JSON.stringify({ rep: plan.rep.id, year: plan.year, months: plan.months, ratios: plan.ratios, quarter_focus: plan.quarter_focus }) });
    $('plan-msg').textContent = 'Saved. Any earlier signatures were cleared.'; await renderPlan();
  } catch (e) { $('plan-msg').textContent = e.message; }
};
$('plan-rep').onchange = () => renderPlan();
$('plan-year').onchange = () => renderPlan();
$('plan-print').onclick = () => window.print();

// ---------- monthly review
const KPI_ROWS = [['invoiced', 'Invoiced (R)', true], ['signed', 'New business signed (R)', true], ['attempts', 'Calls and emails'], ['leads', 'New leads'], ['prequalified', 'Prequalified'], ['meetings', 'New-client meetings'], ['client_meetings', 'Client meetings'], ['proposals', 'Proposals sent (R100k+)'], ['small_quotes', 'Small quotes sent'], ['added', 'Deals added to pipeline']];
const REASONS = ['Not enough new prospects', 'Meetings not turning into quotes', 'Quotes not closing', 'Client delays or budget timing', 'Time on delivery or admin', 'Leave or public holidays', 'CRM not updated', 'Other'];
let rv = null;
async function renderReview() {
  if (!$('rv-rep').options.length) {
    const reps = me.canSeeTeam ? me.reps : [{ id: me.crmUserId, name: me.name }];
    $('rv-rep').innerHTML = reps.map(r => `<option value="${esc(r.id)}">${esc(r.name)}</option>`).join('');
    $('rv-rep').value = me.crmUserId && reps.some(r => r.id === me.crmUserId) ? me.crmUserId : reps[0]?.id;
    $('rv-rep').hidden = reps.length < 2;
    const d = new Date(); if (d.getDate() <= 10) d.setMonth(d.getMonth() - 1);   // early in the month: review last month
    $('rv-month').value = d.toISOString().slice(0, 7);
  }
  rv = await api(`/api/review?rep=${encodeURIComponent($('rv-rep').value)}&month=${$('rv-month').value}`);
  if (!rv.items.length && !rv.review) rv.items = suggestedRows(rv);
  drawReview();
}
function cell(pair, money) {
  const [v, t] = pair, f = money ? rand : (x => num(Math.round(x)));
  if (t == null) return `<span>${f(v)}</span>`;
  const T = money ? t : Math.ceil(t), r = T ? v / T : 1;
  const tone = !T ? 'text-slate-700' : r >= 1 ? 'text-green-700' : r >= 0.7 ? 'text-orange-600' : 'text-red-700';
  return `<span class="font-semibold ${tone}">${f(v)}</span> <span class="text-slate-400">/ ${f(T)}</span>`;
}
function suggestedRows(x) {
  return KPI_ROWS.filter(([k]) => { const [v, t] = x.score.month[k]; return t != null && t > 0 && v < Math.ceil(t) * (k === 'invoiced' ? 1 : 1); })
    .map(([k, label]) => ({ kpi: label, reason: '', note: '', action: '', owner: 'rep', due: '', status: 'open' }));
}
function drawReview() {
  const x = rv, locked = !!(x.signed.rep && x.signed.manager), canEdit = x.can.edit && !locked;
  const mName = new Date(`${x.month}-01T00:00:00Z`).toLocaleString('en-ZA', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  $('rv-title').textContent = `Monthly review: ${x.rep.name}, ${mName}`;
  $('rv-h-month').textContent = mName; $('rv-h-q').textContent = `${x.quarter} to date`;
  $('rv-score').innerHTML = KPI_ROWS.map(([k, label, money]) => `<tr class="border-b last:border-0"><td class="py-1.5 pr-3">${label}</td>
    <td class="pr-3 text-right">${cell(x.score.month[k], money)}</td><td class="pr-3 text-right">${cell(x.score.quarter[k], money)}</td><td class="pr-3 text-right">${cell(x.score.year[k], money)}</td></tr>`).join('');
  const v = pipelineVerdict({ measures: { coverage: x.coverage } }), [label, , tone] = VERDICT[v.status];
  $('rv-health').innerHTML = `<b>Pipeline now:</b> <span class="${tone} font-semibold">${label}</span>${v.short > 0 ? ` · short ${rand(v.short)} in quotes for the quarter` : ''}
    · <b>Deals with no next step:</b> <span class="${x.stale ? 'text-red-700 font-semibold' : 'text-green-700'}">${x.stale}</span>
    · <b>Stuck in Discovery over 30 days:</b> ${x.discovery_old}`;

  $('rv-prev-wrap').hidden = !x.prev_items.length;
  const ST = [['open', 'Not checked'], ['done', 'Done'], ['not_done', 'Not done'], ['carried', 'Carry over']];
  $('rv-prev').innerHTML = x.prev_items.map((p, i) => `<tr class="border-b last:border-0"><td class="py-1.5 pr-3">${esc(p.action || p.kpi || '')}</td><td class="pr-3 text-slate-500">${esc({ rep: 'Rep', manager: 'Sales Manager', team: 'Team' }[p.owner] || '')}</td><td class="pr-3 text-slate-500">${esc(p.due || '')}</td>
    <td>${canEdit ? `<select data-prev="${i}" class="border border-slate-300 rounded px-2 py-1">${ST.map(([s, l]) => `<option value="${s}" ${p.status === s ? 'selected' : ''}>${l}</option>`).join('')}</select>` : esc((ST.find(s => s[0] === p.status) || ST[0])[1])}</td></tr>`).join('');

  const sel = (i, f, opts, val) => `<select data-i="${i}" data-f="${f}" class="border border-slate-300 rounded px-1.5 py-1 max-w-[11rem]">${opts.map(([v2, l]) => `<option value="${esc(v2)}" ${val === v2 ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>`;
  const txt = (i, f, val, w, ph = '') => `<input data-i="${i}" data-f="${f}" value="${esc(val || '')}" placeholder="${ph}" class="${w} border border-slate-300 rounded px-2 py-1" />`;
  const kpiOpts = [['', 'Choose'], ...KPI_ROWS.map(([, l]) => [l, l]), ['Other', 'Other']];
  $('rv-items').innerHTML = x.items.map((it, i) => canEdit ? `<tr class="border-b last:border-0 align-top"><td class="py-1.5 pr-2">${sel(i, 'kpi', kpiOpts, it.kpi || '')}</td>
      <td class="pr-2">${sel(i, 'reason', [['', 'Choose'], ...REASONS.map(r => [r, r])], it.reason || '')}</td>
      <td class="pr-2">${txt(i, 'note', it.note, 'w-48', 'What happened')}</td><td class="pr-2">${txt(i, 'action', it.action, 'w-64', 'e.g. Book 4 meetings with existing clients')}</td>
      <td class="pr-2">${sel(i, 'owner', [['rep', 'Rep'], ['manager', 'Sales Manager'], ['team', 'Team']], it.owner || 'rep')}</td>
      <td class="pr-2"><input type="date" data-i="${i}" data-f="due" value="${esc(it.due || '')}" class="border border-slate-300 rounded px-1.5 py-1" /></td>
      <td><button data-del="${i}" class="text-slate-400 hover:text-red-700 print:hidden">✕</button></td></tr>`
    : `<tr class="border-b last:border-0"><td class="py-1.5 pr-2">${esc(it.kpi || '')}</td><td class="pr-2">${esc(it.reason || '')}</td><td class="pr-2">${esc(it.note || '')}</td><td class="pr-2">${esc(it.action || '')}</td><td class="pr-2">${esc({ rep: 'Rep', manager: 'Sales Manager', team: 'Team' }[it.owner] || '')}</td><td class="pr-2">${esc(it.due || '')}</td><td></td></tr>`).join('')
    || '<tr><td class="py-3 text-slate-500" colspan="7">Nothing behind plan this month.</td></tr>';
  $('rv-add').hidden = !canEdit;
  $('rv-rep-comment').value = x.review?.rep_comment || ''; $('rv-rep-comment').disabled = !canEdit;
  $('rv-mgr-comment').value = x.review?.manager_comment || ''; $('rv-mgr-comment').disabled = !(canEdit && x.can.manager);
  $('rv-save').hidden = !canEdit;

  const st = locked ? ['Signed by both and locked', 'bg-green-50 border-green-500 text-green-800'] : (x.signed.rep || x.signed.manager) ? ['Waiting for the second sign-off', 'bg-orange-50 border-orange-400 text-orange-800'] : [x.review ? 'Draft: not signed' : 'Not started: the rep fills in "Why" and actions first', 'bg-slate-50 border-slate-300 text-slate-700'];
  $('rv-status').innerHTML = `<div class="rounded-lg border-l-4 px-4 py-2 text-sm ${st[1]}">${st[0]}${x.review?.updated ? ` · last changed ${new Date(x.review.updated.at).toLocaleString('en-ZA')} by ${esc(x.review.updated.by)}` : ''}</div>`;
  const sig = (who, sgn, can, as) => `<div class="flex-1 min-w-[14rem] rounded-lg border p-3"><div class="text-xs text-slate-500">${who}</div>
    ${sgn ? `<div class="font-semibold text-green-700">Signed by ${esc(sgn.by)}</div><div class="text-xs text-slate-500">${new Date(sgn.at).toLocaleString('en-ZA')}</div>`
      : can && x.review ? `<button data-rsign="${as}" class="mt-1 bg-plum hover:bg-plum-dark text-white text-sm font-semibold rounded-lg px-3 py-1.5 print:hidden">I agree to these actions</button>` : '<div class="text-slate-400">Not signed</div>'}</div>`;
  $('rv-sign').innerHTML = `<h3 class="font-semibold mb-2">Sign-off</h3><div class="flex flex-wrap gap-3">${sig('Sales rep', x.signed.rep, x.can.sign_rep, 'rep')}${sig('Sales Manager', x.signed.manager, x.can.sign_manager, 'manager')}</div>
    ${locked && x.can.manager ? '<button id="rv-reopen" class="mt-3 text-sm text-slate-500 hover:text-red-700 print:hidden">Reopen review</button>' : ''}`;

  document.querySelectorAll('#rv-items [data-i]').forEach(el => el.onchange = el.oninput = () => { x.items[+el.dataset.i][el.dataset.f] = el.value; });
  document.querySelectorAll('#rv-items [data-del]').forEach(b => b.onclick = () => { x.items.splice(+b.dataset.del, 1); drawReview(); });
  document.querySelectorAll('#rv-prev [data-prev]').forEach(el => el.onchange = () => {
    const p = x.prev_items[+el.dataset.prev]; p.status = el.value;
    if (el.value === 'carried' && !x.items.some(it => it.from_item_id === p.id)) { x.items.push({ kpi: p.kpi, reason: p.reason, note: 'Carried over', action: p.action, owner: p.owner, due: '', status: 'open', from_item_id: p.id }); drawReview(); }
  });
  document.querySelectorAll('[data-rsign]').forEach(b => b.onclick = async () => {
    if (!confirm('Sign this review? You confirm the actions were discussed and agreed.')) return;
    try { await api('/api/review/sign', { method: 'POST', body: JSON.stringify({ rep: x.rep.id, month: x.month, as: b.dataset.rsign }) }); await renderReview(); } catch (e) { showError(e.message); }
  });
  if ($('rv-reopen')) $('rv-reopen').onclick = async () => { if (!confirm('Reopen? Both signatures will be cleared.')) return; await api('/api/review/reopen', { method: 'POST', body: JSON.stringify({ rep: x.rep.id, month: x.month }) }); await renderReview(); };
}
$('rv-add').onclick = () => { rv.items.push({ kpi: '', reason: '', note: '', action: '', owner: 'rep', due: '', status: 'open' }); drawReview(); };
$('rv-save').onclick = async () => {
  $('rv-msg').textContent = 'Saving…';
  try {
    await api('/api/review', { method: 'PUT', body: JSON.stringify({ rep: rv.rep.id, month: rv.month, rep_comment: $('rv-rep-comment').value, manager_comment: $('rv-mgr-comment').value,
      items: rv.items, prev_items: rv.prev_items.map(p => ({ id: p.id, status: p.status })) }) });
    $('rv-msg').textContent = 'Saved. Any earlier signatures were cleared.'; await renderReview();
  } catch (e) { $('rv-msg').textContent = e.message; }
};
$('rv-rep').onchange = () => renderReview();
$('rv-month').onchange = () => renderReview();
$('rv-print').onclick = () => window.print();

function bindMetrics() {
  document.querySelectorAll('[data-metric]').forEach(el => {
    const go = () => openDrill(el.dataset.metric, el.dataset.title, state.month, el.dataset.from ? { from: el.dataset.from, to: el.dataset.to } : null);
    el.onclick = go; el.onkeydown = e => { if (e.key === 'Enter') go(); };
  });
}


// Delete a deal (Sales Manager only): permanent, in the CRM and here.
const delBtn = (id, name) => me?.isManager && id ? ` <button data-del-deal="${esc(id)}" data-del-name="${esc(name || '')}" class="text-xs text-slate-400 hover:text-red-700 whitespace-nowrap ml-2">Delete</button>` : '';
document.addEventListener('click', async e => {
  const b = e.target.closest('[data-del-deal]');
  if (!b) return;
  e.preventDefault(); e.stopPropagation();
  const name = b.dataset.delName;
  if (!confirm(`Permanently delete "${name}" from the CRM and this app?\n\nThis can't be undone. Use it for test or duplicate deals; for real deals that didn't happen, mark them Lost in the CRM instead.`)) return;
  b.disabled = true; b.textContent = 'Deleting…';
  try {
    await api(`/api/deals/${encodeURIComponent(b.dataset.delDeal)}/delete`, { method: 'POST' });
    const row = b.closest('tr, li'); if (row) row.remove();
    await refresh();
  } catch (err) { b.disabled = false; b.textContent = 'Delete'; showError(err.message); }
});
// ---------- drill-down
async function openDrill(metric, title, month = state.month, range = null) {
  $('drill-title').textContent = title;
  $('drill-rows').innerHTML = '<tr><td class="py-4 text-slate-500" colspan="8">Loading…</td></tr>';
  $('drill-empty').hidden = true;
  $('drill').hidden = false;
  try {
    const rows = await api(`/api/drill?scope=${encodeURIComponent(scope())}&month=${month}&metric=${encodeURIComponent(metric)}${range ? `&from=${encodeURIComponent(range.from)}&to=${encodeURIComponent(range.to)}` : ''}`);
    $('drill-empty').hidden = rows.length > 0;
    if (metric === 'invoiced') {
      $('drill-head').innerHTML = '<tr><th class="py-2 pr-3">Invoice</th><th class="pr-3">Date</th><th class="pr-3">Client</th><th class="pr-3">Programme / reference</th><th class="pr-3">Sales person</th><th class="pr-3">Status</th><th class="pr-3 text-right">Excl VAT</th></tr>';
      $('drill-rows').innerHTML = rows.map(r => `
        <tr class="border-b last:border-0">
          <td class="py-2 pr-3 font-medium whitespace-nowrap">${esc(r.invoice_number)}</td>
          <td class="pr-3 whitespace-nowrap">${esc(r.invoice_date)}</td>
          <td class="pr-3">${esc(r.client || '')}</td>
          <td class="pr-3">${esc(r.programme || '')}</td>
          <td class="pr-3">${esc(r.rep || '')}</td>
          <td class="pr-3">${esc(r.status || '')}</td>
          <td class="pr-3 text-right whitespace-nowrap ${r.amount < 0 ? 'text-red-700' : ''}">${rand(r.amount)}</td>
        </tr>`).join('') + (rows.length ? `<tr class="font-semibold"><td class="py-2" colspan="6">Total</td><td class="pr-3 text-right">${rand(rows.reduce((a, r) => a + r.amount, 0))}</td></tr>` : '');
      return;
    }
    if (rows[0]?.kind === 'person' || ['meetings', 'client_meetings', 'attempts', 'prospects', 'leads', 'prequalified', 'cold'].includes(metric)) {
      const day = d => d ? new Date(d).toLocaleDateString('en-ZA', { day: 'numeric', month: 'short', year: 'numeric' }) : '';
      $('drill-head').innerHTML = `<tr><th class="py-2 pr-3">${metric.includes('meetings') ? 'Meeting' : 'Contact'}</th><th class="pr-3">Company</th><th class="pr-3">Rep</th><th class="pr-3">${metric === 'cold' ? 'Last touch' : 'Date'}</th><th class="pr-3">${metric === 'attempts' ? 'Outcome' : metric.includes('meetings') ? 'Status' : 'Where'}</th><th></th></tr>`;
      $('drill-rows').innerHTML = rows.map(r => `
        <tr class="border-b last:border-0 align-top">
          <td class="py-2 pr-3 font-medium">${esc(r.name || '')}</td>
          <td class="pr-3">${esc(r.company || '')}</td>
          <td class="pr-3">${esc(r.rep)}</td>
          <td class="pr-3 whitespace-nowrap">${metric === 'cold' ? (r.last_touch ? day(r.last_touch) : '<span class="text-orange-600">Never</span>') : day(r.when)}</td>
          <td class="pr-3">${esc(r.detail || '')}</td>
          <td>${r.url ? `<a href="${esc(r.url)}" target="_blank" rel="noopener" class="text-plum hover:underline whitespace-nowrap">Open in CRM ›</a>` : ''}</td>
        </tr>`).join('');
      return;
    }
    $('drill-head').innerHTML = '<tr><th class="py-2 pr-3">Deal</th><th class="pr-3">Client</th><th class="pr-3">Rep</th><th class="pr-3">Step</th><th class="pr-3 text-right">Value</th><th class="pr-3">Next action</th><th class="pr-3">Due</th><th></th></tr>';
    $('drill-rows').innerHTML = rows.map(r => `
      <tr class="border-b last:border-0 align-top">
        <td class="py-2 pr-3 font-medium">${esc(r.name)}${r.quote_number ? `<div class="text-xs text-slate-500 font-normal">${r.quote_file ? `<a href="${esc(r.quote_file)}" target="_blank" rel="noopener" class="text-plum hover:underline">${esc(r.quote_number)} (PDF)</a>` : esc(r.quote_number)}</div>` : ''}</td>
        <td class="pr-3">${esc(r.client || '')}</td>
        <td class="pr-3">${esc(r.rep)}</td>
        <td class="pr-3 whitespace-nowrap">${r.step ? `${r.step}. ${esc(r.stage || '')}` : ''}${r.status !== 'open' ? ` <span class="text-xs text-slate-500">(${esc(r.status)})</span>` : ''}</td>
        <td class="pr-3 text-right">${r.step >= 6 || r.status === 'won' ? rand(r.value_zar) : 'R0'}</td>
        <td class="pr-3">${esc(r.next_action || '') || '<span class="text-orange-600">None</span>'}</td>
        <td class="pr-3 whitespace-nowrap">${esc(r.next_action_due || '')}</td>
        <td class="whitespace-nowrap"><a href="${esc(r.url)}" target="_blank" rel="noopener" class="text-plum hover:underline whitespace-nowrap">Open in CRM ›</a>${delBtn(r.id, r.name)}</td>
      </tr>`).join('');
  } catch (e) { $('drill-rows').innerHTML = `<tr><td class="py-4 text-red-700" colspan="8">${esc(e.message)}</td></tr>`; }
}
$('drill-close').onclick = () => { $('drill').hidden = true; };
$('drill').onclick = e => { if (e.target.id === 'drill') $('drill').hidden = true; };
document.addEventListener('keydown', e => { if (e.key === 'Escape') $('drill').hidden = true; });

// ---------- settings (Sales Manager)
const SECTIONS = [['targets', 'Targets'], ['ratios', 'Ratio overrides'], ['people', 'Who can sign in'], ['data', 'Data']];
async function renderSettings() {
  $('settings-nav').innerHTML = SECTIONS.map(([k, label]) =>
    `<button data-s="${k}" class="text-left px-3 py-2 rounded-lg ${state.section === k ? 'bg-white shadow-sm text-plum font-semibold' : 'text-slate-600 hover:bg-white/60'}">${label}</button>`).join('');
  $('settings-nav').querySelectorAll('button').forEach(b => b.onclick = () => { state.section = b.dataset.s; renderSettings(); });
  document.querySelectorAll('#view-settings [data-section]').forEach(el => { el.hidden = el.dataset.section !== state.section; });
  try {
    if (state.section === 'targets') await renderTargets();
    if (state.section === 'ratios') await renderRatios();
    if (state.section === 'people') await renderAccess();
    if (state.section === 'data') await renderData();
  } catch (e) { showError(e.message); }
}

const parseRand = s => Number(String(s).replace(/[^\d.]/g, '')) || 0;
const fmtRand = v => v ? Math.round(v).toLocaleString('en-ZA') : '';
const targetYear = () => $('target-year').value || String(new Date().getUTCFullYear() + 1);

async function renderTargets() {
  const year = targetYear();
  $('target-year').value = year;
  const t = await api(`/api/targets?year=${year}`);
  const months = Array.from({ length: 12 }, (_, i) => `${year}-${String(i + 1).padStart(2, '0')}`);
  const long = m => new Date(`${m}-01T00:00:00Z`).toLocaleString('en-ZA', { month: 'long', timeZone: 'UTC' });
  const store = {};
  t.targets.forEach(x => { store[`${x.crm_user_id}|${String(x.month).slice(0, 7)}`] = Number(x.budget_zar) || 0; });
  const get = (rep, m) => store[`${rep}|${m}`] || 0;
  const sumRep = (rep, ms) => ms.reduce((a, m) => a + get(rep, m), 0);
  const sumAll = ms => t.reps.reduce((a, r) => a + sumRep(r.id, ms), 0);
  const quarters = [0, 1, 2, 3].map(q => months.slice(q * 3, q * 3 + 3));

  $('fill-rep').innerHTML = t.reps.map(r => `<option value="${esc(r.id)}">${esc(r.name)}</option>`).join('');

  $('targets-head').innerHTML = `<tr class="text-left text-slate-500 border-b">
    <th class="pr-4 py-2 w-40">Month</th>${t.reps.map(r => `<th class="px-2 py-2 text-right whitespace-nowrap">${esc(r.name)}</th>`).join('')}
    <th class="px-3 py-2 text-right bg-plum-light text-plum">Team</th></tr>`;
  $('targets-body').innerHTML = quarters.map((qm, qi) => qm.map(m => `
      <tr class="border-b border-slate-100">
        <td class="pr-4 py-1.5 whitespace-nowrap">${long(m)}</td>
        ${t.reps.map(r => `<td class="px-2 py-1.5"><div class="flex items-center justify-end gap-1"><span class="text-slate-400">R</span>
          <input data-rep="${esc(r.id)}" data-month="${m}" value="${fmtRand(get(r.id, m))}" inputmode="numeric" placeholder="0"
            class="w-full max-w-[10rem] border border-slate-300 rounded px-2 py-1.5 text-right focus:outline-none focus:ring-2 focus:ring-plum" /></div></td>`).join('')}
        <td class="px-3 py-1.5 text-right font-semibold whitespace-nowrap bg-plum-light/60" data-total-month="${m}"></td></tr>`).join('') + `
      <tr class="bg-slate-50 text-slate-700 font-semibold border-b border-slate-200">
        <td class="pr-4 py-2">Q${qi + 1} total</td>
        ${t.reps.map(r => `<td class="px-2 py-2 text-right whitespace-nowrap" data-total-q="${qi}" data-rep="${esc(r.id)}"></td>`).join('')}
        <td class="px-3 py-2 text-right whitespace-nowrap bg-plum-light" data-total-q-all="${qi}"></td></tr>`).join('') + `
    <tr class="font-bold text-plum"><td class="pr-4 py-3">Year ${year}</td>
      ${t.reps.map(r => `<td class="px-2 py-3 text-right whitespace-nowrap" data-total-rep="${esc(r.id)}"></td>`).join('')}
      <td class="px-3 py-3 text-right whitespace-nowrap bg-plum-light" data-total-all></td></tr>`;

  const body = $('targets-body');
  const totals = () => {
    months.forEach(m => { body.querySelector(`[data-total-month="${m}"]`).textContent = rand(sumAll([m])); });
    quarters.forEach((qm, qi) => {
      t.reps.forEach(r => { body.querySelector(`[data-total-q="${qi}"][data-rep="${CSS.escape(r.id)}"]`).textContent = rand(sumRep(r.id, qm)); });
      body.querySelector(`[data-total-q-all="${qi}"]`).textContent = rand(sumAll(qm));
    });
    t.reps.forEach(r => { body.querySelector(`[data-total-rep="${CSS.escape(r.id)}"]`).textContent = rand(sumRep(r.id, months)); });
    body.querySelector('[data-total-all]').textContent = rand(sumAll(months));
  };
  totals();

  body.querySelectorAll('input').forEach(inp => {
    const key = `${inp.dataset.rep}|${inp.dataset.month}`;
    inp.oninput = () => { store[key] = parseRand(inp.value); totals(); };
    inp.onchange = async () => {
      store[key] = parseRand(inp.value); inp.value = fmtRand(store[key]); totals();
      try {
        await api('/api/targets', { method: 'PUT', body: JSON.stringify({ crm_user_id: inp.dataset.rep, month: inp.dataset.month, budget_zar: store[key] }) });
        inp.classList.add('bg-green-50', 'border-green-500'); setTimeout(() => inp.classList.remove('bg-green-50', 'border-green-500'), 900);
      } catch (e) { inp.classList.add('border-red-500'); showError(e.message); }
    };
    inp.onkeydown = e => { if (e.key === 'Enter') inp.blur(); };
  });
}
$('fill-form').addEventListener('submit', async e => {
  e.preventDefault();
  const amount = parseRand($('fill-amount').value);
  const perMonth = $('fill-mode').value === 'year' ? Math.round(amount / 12) : amount;
  const rep = $('fill-rep').value, name = $('fill-rep').selectedOptions[0]?.textContent;
  if (!confirm(`Set ${name}'s budget to R ${fmtRand(perMonth)} for every month of ${targetYear()}? This replaces what is there.`)) return;
  $('fill-msg').textContent = 'Saving…';
  try {
    await api('/api/targets/bulk', { method: 'PUT', body: JSON.stringify({ crm_user_id: rep, year: targetYear(), budget_zar: perMonth }) });
    $('fill-msg').textContent = 'Saved.'; $('fill-amount').value = '';
    await renderTargets();
  } catch (err) { $('fill-msg').textContent = err.message; }
});
$('target-year').onchange = () => renderSettings();

async function renderRatios() {
  const t = await api(`/api/targets?year=${targetYear()}`);
  const ov = (rep, ratio) => t.overrides.find(o => o.crm_user_id === rep && o.ratio === ratio)?.value ?? '';
  const PCT = ['win_rate', 'small_win_rate', 'large_share', 'new_share', 'contact_to_lead', 'lead_to_prequal', 'prequal_to_sale'];
  const cols = [['avg_deal_zar', 'w-32'], ['win_rate', 'w-20'], ['meetings_per_quote', 'w-20'], ['small_avg_deal_zar', 'w-28'], ['small_win_rate', 'w-20'], ['large_share', 'w-20'],
    ['new_share', 'w-20'], ['contact_to_lead', 'w-20'], ['lead_to_prequal', 'w-20'], ['prequal_to_sale', 'w-20']];
  const shown = (rep, ratio) => { const v = ov(rep, ratio); return v === '' ? '' : PCT.includes(ratio) ? Math.round(v * 100) : Math.round(v * 100) / 100; };
  $('overrides-body').innerHTML = t.reps.map(r => `
    <tr><td class="pr-4 py-1.5 whitespace-nowrap">${esc(r.name)}</td>
      ${cols.map(([ratio, w]) => `<td class="pr-4"><input data-rep="${esc(r.id)}" data-ratio="${ratio}" value="${shown(r.id, ratio)}" class="${w} border border-slate-300 rounded px-2 py-1.5 text-right" /></td>`).join('')}</tr>`).join('');
  $('overrides-body').querySelectorAll('input').forEach(inp => inp.onchange = async () => {
    const raw = inp.value.trim();
    const value = raw === '' ? null : PCT.includes(inp.dataset.ratio) ? Number(raw) / 100 : Number(raw.replace(/[^\d.]/g, ''));
    try {
      await api('/api/overrides', { method: 'PUT', body: JSON.stringify({ crm_user_id: inp.dataset.rep, ratio: inp.dataset.ratio, value }) });
      inp.classList.add('bg-green-50'); setTimeout(() => inp.classList.remove('bg-green-50'), 900);
    } catch (e) { showError(e.message); }
  });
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

async function renderData() {
  const d = await api('/api/data-status');
  $('existing-rep').innerHTML = '<option value="">All reps</option>' + (me.reps || []).map(r => `<option value="${esc(r.id)}">${esc(r.name)}</option>`).join('');
  $('mark-existing').onclick = async () => {
    const who = $('existing-rep').selectedOptions[0].textContent;
    if (!confirm(`Mark the tags already on ${who}'s contacts as existing? They stay on the work list but stop counting as new this month.`)) return;
    try { await api('/api/prospects/mark-existing', { method: 'POST', body: JSON.stringify({ owner: $('existing-rep').value || null }) }); $('existing-msg').textContent = 'Done.'; }
    catch (e) { $('existing-msg').textContent = e.message; }
  };
  $('data-crm').textContent = d.lastSync?.finished_at
    ? `${d.deals} deals in the BSI Sales FY27 pipeline. Last refreshed ${new Date(d.lastSync.finished_at).toLocaleString('en-ZA')}${d.lastSync.error ? ' (with an error: ' + d.lastSync.error + ')' : ''}. Refreshes every 10 minutes.`
    : 'Not refreshed yet.';
  const part = (label, x, okText) => !x ? `${label}: not checked yet` : x.ok ? `${label}: ${okText}` : `${label}: cannot read yet (${/scope/i.test(x.error) ? 'scope missing on the CRM key' : x.error})`;
  const c = d.crm || {};
  $('data-crm').innerHTML = esc($('data-crm').textContent) + '<br>' + [
    part('Calendars', c.calendars, (c.calendars_found || []).length ? `${(c.calendars_found || []).join(', ')} (${d.funnel.meetings} bookings)` : 'no "New meeting" or "Client meeting" calendar yet'),
    part('Tags (Prospect, Lead, Prequalified, Not a fit, Client)', c.tags, `${d.funnel.contacts} contacts`),
    part('Calls and emails', c.attempts, `${d.funnel.attempts} logged`),
  ].map(esc).join('<br>');
  $('data-inv').textContent = d.invoices.count
    ? `${d.invoices.count} invoice lines, ${d.invoices.from} to ${d.invoices.to}, total ${rand(d.invoices.total)} excl VAT. Last loaded ${new Date(d.invoices.loaded_at).toLocaleString('en-ZA')} from ${d.invoices.source_file}.`
    : 'No invoices loaded yet.';
  $('codes-body').innerHTML = d.sellers.map(s => `
    <tr><td class="pr-6 py-1.5 whitespace-nowrap">${esc(s.name)}${s.kind === 'seller' ? ' <span class="text-xs text-slate-400">(not a CRM user)</span>' : ''}</td>
      <td class="pr-6"><input data-id="${esc(s.id)}" value="${esc(s.code || '')}" class="w-20 border border-slate-300 rounded px-2 py-1 uppercase" /></td>
      <td class="pr-6 text-right num">${rand(s.ytd)}</td></tr>`).join('');
  $('codes-body').querySelectorAll('input').forEach(inp => inp.onchange = async () => {
    try { await api(`/api/reps/${encodeURIComponent(inp.dataset.id)}/code`, { method: 'PUT', body: JSON.stringify({ code: inp.value }) }); renderData(); }
    catch (e) { showError(e.message); }
  });
}
$('sync-now').onclick = async () => {
  $('sync-msg').textContent = 'Refreshing…';
  try { const r = await api('/api/sync', { method: 'POST' }); $('sync-msg').textContent = `Done: ${r.deals ?? r.opportunities_seen ?? 0} deals.`; renderData(); }
  catch (e) { $('sync-msg').textContent = e.message; }
};
$('seller-form').addEventListener('submit', async e => {
  e.preventDefault();
  try {
    await api('/api/sellers', { method: 'POST', body: JSON.stringify({ name: $('seller-name').value, code: $('seller-code').value }) });
    $('seller-form').reset(); renderData();
  } catch (err) { showError(err.message); }
});

// Reads the accounts "Receivable Invoice Summary" export: a code row (e.g. "GD") starts each
// sales person's block, then invoice rows, then a "Total GD" row.
function parseInvoiceFile(buf) {
  const wb = XLSX.read(buf, { type: 'array', cellDates: true });
  const rows = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, raw: true, defval: null });
  const hi = rows.findIndex(r => r && String(r[0] || '').trim() === 'Invoice Number');
  if (hi < 0) throw new Error('This does not look like the Receivable Invoice Summary (no "Invoice Number" column).');
  const head = rows[hi].map(h => String(h || '').trim());
  const col = name => head.indexOf(name);
  const c = { num: col('Invoice Number'), client: col('Contact'), date: col('Invoice Date'), ref: col('Reference'), net: col('Net'), status: col('Status'), source: col('Source') };
  if (c.net < 0 || c.date < 0) throw new Error('Could not find the Net and Invoice Date columns.');
  let code = null; const out = [];
  for (const r of rows.slice(hi + 1)) {
    if (!r || r[0] == null) continue;
    const first = String(r[0]).trim();
    if (r.slice(1).every(v => v == null || v === '')) { code = first; continue; }
    if (first.startsWith('Total')) continue;
    let d = r[c.date];
    if (!(d instanceof Date)) d = typeof d === 'number' ? new Date(Math.round((d - 25569) * 864e5)) : new Date(d);
    if (isNaN(d)) continue;
    const date = new Date(d.getTime() - d.getTimezoneOffset() * 6e4).toISOString().slice(0, 10);
    out.push({ invoice_number: first, client: r[c.client], invoice_date: date, programme: r[c.ref] == null ? null : String(r[c.ref]),
      amount_excl_vat: Math.round(Number(r[c.net]) * 100) / 100,
      is_credit_note: first.startsWith('CRN') || String(r[c.source] || '').includes('Credit Note'),
      seller_code: code, status: r[c.status] });
  }
  return out;
}
$('inv-file').addEventListener('change', async e => {
  const f = e.target.files[0]; if (!f) return;
  $('inv-msg').textContent = 'Reading…';
  try {
    const rows = parseInvoiceFile(await f.arrayBuffer());
    if (!rows.length) throw new Error('No invoice lines found in this file.');
    const total = rows.reduce((a, r) => a + r.amount_excl_vat, 0);
    if (!confirm(`Load ${rows.length} invoice lines totalling ${rand(total)} excl VAT from ${f.name}?`)) { $('inv-msg').textContent = ''; return; }
    const r = await api('/api/invoices/import', { method: 'POST', body: JSON.stringify({ file: f.name, rows }) });
    $('inv-msg').textContent = `Loaded ${r.loaded} lines.` + (r.unknownCodes.length ? ` Unknown sales person codes: ${r.unknownCodes.join(', ')}. Add them below, then upload again.` : '');
    renderData();
  } catch (err) { $('inv-msg').textContent = err.message; }
  e.target.value = '';
});

// ---------- start
function showMonth() {
  $('month-label').textContent = new Date(`${state.month}-01T00:00:00Z`).toLocaleString('en-ZA', { month: 'long', year: 'numeric', timeZone: 'UTC' });
}
function stepMonth(n) {
  const [y, m] = state.month.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + n, 1));
  state.month = d.toISOString().slice(0, 7); showMonth(); refresh();
}
showMonth();
$('month-prev').onclick = () => stepMonth(-1);
$('month-next').onclick = () => stepMonth(1);
$('rep-pick').onchange = () => { state.rep = $('rep-pick').value; refresh(); };

async function start() {
  try {
    me = await api('/api/me');
  } catch (e) { $('signin-msg').textContent = e.message; showSignin(); return; }
  $('signin').hidden = true; $('app').hidden = false;
  if (me.crmUserId && !me.canSeeTeam) state.db.who = me.crmUserId; // a rep's Dashboard opens on their own deals
  state.view = dayPlan().open; // the app opens on the right page for the day
  if (me.viewAs) {
    $('view-as-bar').hidden = false;
    $('view-as-bar').innerHTML = `<b>You are viewing the app as ${esc(me.viewAs.name)}.</b> This is exactly what they see. Nothing can be changed here. <button id="view-as-close" class="ml-auto underline font-semibold">Close this view</button>`;
    $('view-as-close').onclick = () => { if (window.opener) window.close(); else location.href = location.pathname; };
    document.title = `${me.viewAs.name}'s view · BSI Sales KPI`;
  } else if (me.isManager) {
    const others = me.reps.filter(r => r.id !== me.crmUserId);
    $('view-as-list').hidden = !others.length;
    $('view-as-list').innerHTML = '<div class="px-3 pt-1 text-xs text-slate-400">See the app as</div>' + others.map(r =>
      `<a href="?viewas=${encodeURIComponent(r.id)}" target="_blank" rel="noopener" class="block px-3 py-1.5 hover:bg-slate-50">${esc(r.name)}</a>`).join('');
  }
  $('rep-pick').innerHTML = '<option value="">Whole team</option>' + me.reps.map(r => `<option value="${esc(r.id)}">${esc(r.name)}</option>`).join('');
  $('user-name').textContent = me.name;
  $('user-initials').textContent = me.name.split(/\s+/).map(w => w[0]).slice(0, 2).join('').toUpperCase();
  $('user-email').textContent = me.email;
  $('sync-note').textContent = me.lastSync?.at ? `Deals last refreshed ${new Date(me.lastSync.at).toLocaleString('en-ZA')}` : 'Deals not refreshed yet';
  refresh();
}

if (session) start(); else showSignin();
