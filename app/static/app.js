let S = null;          // latest /api/status
let pendingTarget = null, targetTimer = null;
const $ = (id) => document.getElementById(id);

async function api(path, body) {
  const opts = body === undefined ? {} : {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(body)};
  const r = await fetch(path, opts);
  if (r.status === 401) { location.href = '/login'; throw new Error('login'); }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { toast(j.detail || 'Something went wrong'); throw new Error(j.detail); }
  return j;
}

function toast(msg) {
  const t = $('toast'); t.textContent = msg; t.style.display = 'block';
  clearTimeout(t._h); t._h = setTimeout(() => t.style.display = 'none', 3500);
}

const ago = (ts) => {
  const m = Math.round((Date.now() / 1000 - ts) / 60);
  return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`;
};
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;'}[c]));

// ---------- tabs ----------
const TAB_TITLES = {home: 'Home', plan: 'Plan', insights: 'Insights', energy: 'Energy', devices: 'Devices', setup: 'Settings'};
function showTab(tab) {
  document.querySelectorAll('nav button').forEach((x) => x.classList.toggle('active', x.dataset.tab === tab));
  document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t.id === 'tab-' + tab));
  $('title').textContent = TAB_TITLES[tab] || tab;
  window.scrollTo(0, 0);
  onTab(tab);
}
document.querySelectorAll('nav button').forEach((b) => b.onclick = () => showTab(b.dataset.tab));
function onTab(tab) {
  if (tab === 'plan') loadPlan();
  if (tab === 'insights') {
    loadWeekCheck(); loadLearning(); loadPlan(); loadComfort(); loadThermal(); loadRoutine();
    loadSmartReport(); loadSummary(); loadHistory(24); loadEvents();
  }
  if (tab === 'energy') { loadEnergy(30); loadReport(); loadTariffs(); loadReports(); }
  if (tab === 'devices') { loadAppliances(false); loadOverview(); }
  if (tab === 'setup') {
    if ($('share-btns')) $('share-btns').innerHTML = Object.keys(S.presence || {}).filter((p) => { try { return p !== localStorage.getItem('me'); } catch (_) { return true; } })
      .map((p) => `<button class="small primary" onclick="shareWith('${esc(p)}')">Share with ${esc(p)}</button>`).join('');
    fillFix(); loadSetup(); loadVersion(); loadTariffForm(); loadRouter(); loadBoiler(); loadPush(); loadThermal();
    setTimeout(settingStatuses, 1500);
    api('/api/setup/octopus').then(showOctopus).catch(() => {});
  }
}
// Settings: a one-word status next to each connection so it reads like a proper settings list
async function octopusImport() {
  const api_key = $('oct-key').value.trim(), account = $('oct-acc').value.trim();
  if (!api_key || !account) { $('oct-status').textContent = '⚠️ Paste in both the API key and the account number first.'; return; }
  if (!/^sk_/.test(api_key)) { $('oct-status').textContent = '⚠️ That doesn\'t look like an API key – it should start with sk_live_'; return; }
  if (!/^A-/i.test(account)) { $('oct-status').textContent = '⚠️ The account number should start with A- (e.g. A-1B2C3D4E)'; return; }
  $('oct-status').textContent = 'Checking with Octopus…';
  try { await api('/api/setup/octopus', {api_key, account}); } catch (e) { $('oct-status').textContent = '⚠️ ' + (e.message || 'Failed'); return; }
  $('oct-key').value = '';
  $('oct-status').textContent = 'Importing – this takes a minute…';
  const poll = setInterval(async () => {
    const s = await api('/api/setup/octopus');
    if (s.state === 'running') return;
    clearInterval(poll); showOctopus(s);
  }, 4000);
}
function showOctopus(s) {
  if (!$('oct-status')) return;
  if (s.state === 'done') $('oct-status').innerHTML = `<span class="ok">✓ Imported</span> ${s.added.electricity} electricity and ${s.added.gas} gas half-hours (${esc(s.from || '')} – ${esc(s.to || '')}). Energy and costs now include them.`;
  else if (s.state === 'error') $('oct-status').textContent = '⚠️ ' + s.error;
  const st = $('st-octopus');
  if (st) { st.textContent = s.state === 'done' ? 'Imported' : s.state === 'error' ? 'Failed' : 'Optional'; st.className = 'status' + (s.state === 'done' ? ' ok' : ''); }
}
async function loadBoiler(b) {
  try {
    b = b || await api('/api/boiler');
    $('boiler-model').textContent = b.model;
    $('boiler-flow').value = b.flow; $('boiler-dhw').value = b.dhw;
    const st = $('st-boiler'); if (st) { st.textContent = `${b.flow}° · ${b.dhw}°`; st.className = 'status ' + (b.tips.length ? 'off' : 'ok'); }
    $('boiler-tips').innerHTML = b.tips.map((t) => `<div class="banner" style="margin-top:8px"><b>💡 ${esc(t.title)}</b><div style="font-size:13px;margin-top:4px">${esc(t.body)}</div></div>`).join('') +
      (b.flow_changed_at ? `<p class="muted" style="font-size:12px">Radiator temperature last changed ${new Date(b.flow_changed_at * 1000).toLocaleDateString([], {day: 'numeric', month: 'short'})} – warm-up speed learnt from then.</p>` : '');
  } catch (_) {}
}
async function saveBoiler() {
  try { loadBoiler(await api('/api/boiler', {flow: +$('boiler-flow').value, dhw: +$('boiler-dhw').value})); toast('Saved'); }
  catch (e) { toast(e.message || 'Could not save'); }
}
function settingStatuses() {
  const vis = (id) => $(id) && $(id).style.display !== 'none';
  const set = (k, ok, text) => { const el = $('st-' + k); if (el) { el.textContent = text || (ok ? 'Connected' : 'Not set up'); el.className = 'status ' + (ok ? 'ok' : 'off'); } };
  set('hive', vis('hive-done')); set('tuya', vis('tuya-done')); set('bright', vis('bright-done')); set('cl', vis('cl-done'));
  set('tariff', true, 'From your meter');
  const rs = ($('router-status') || {}).textContent || '';
  set('router', /report|seen|ago|now/i.test(rs), /report|seen|ago|now/i.test(rs) ? 'Reporting' : 'Not set up');
  set('own', false, 'Optional'); set('hooks', false, 'Optional');
  const pushOn = 'Notification' in window && Notification.permission === 'granted';
  set('push', pushOn, pushOn ? 'On' : 'Off');
  set('features', true, '');
  set('share', true, ''); set('fix', true, ''); set('diag', true, ''); set('inst', true, '');
  set('upd', true, (($('version') || {}).textContent || '').replace('Version ', ''));
}

// ---------- home ----------
async function load() {
  applySimple();
  if (isSimple()) loadSimple();
  S = await api('/api/status');
  // The server decides simple vs full: only a browser that came in through a shared link is simple.
  try {
    if (S.shared_as) { localStorage.setItem('me', S.shared_as); if (sessionStorage.getItem('full') !== '1') localStorage.setItem('simple', '1'); }
    else if (localStorage.getItem('simple') === '1' && !window._keepSimple) {
      localStorage.removeItem('simple');
      if (localStorage.getItem('me') && localStorage.getItem('me') !== Object.keys(S.presence || {})[0]) localStorage.removeItem('me');
    }
  } catch (_) {}
  applySimple();
  if (isSimple()) loadSimple();
  render();
  loadComfort();
  loadThermal();
  loadCosts();
  loadToday();
  if (!window._feelChecked) {
    window._feelChecked = true;
    if (location.search.includes('feel=1')) { feelOverlay(); history.replaceState(null, '', '/'); }
    if (location.search.includes('check=week')) { showTab('insights'); history.replaceState(null, '', '/'); }
    claimPhone();
  }
}
async function loadToday() {
  // Home "Today": the things worth knowing at a glance
  let d;
  try { d = await api('/api/simple'); } catch (_) { return; }
  const rows = [], alerts = [];
  (d.schedule || []).filter((b) => b.now).forEach((b) => rows.push(['🔥', `Heating period now until ${b.to} (${b.temp}°)`]));
  if (d.next) rows.push(['⏭️', d.next]);
  if (d.kids_up) rows.push(['🧒', `Kids usually up by ${d.kids_up}`]);
  (d.appliances || []).filter((a) => a.running).forEach((a) => rows.push(['🧺', `${a.name}: ${a.text}`]));
  (d.dehumidifiers || []).forEach((x) => (x.alert ? alerts : rows).push(['💧', `${x.name}: ${x.text}`]));
  if ((d.lights_on || []).length) rows.push(['💡', `On: ${d.lights_on.join(', ')}`]);
  if (d.learning && !d.learning.done) rows.push(['📚', `Learning day ${Math.min(d.learning.day, d.learning.of)} of ${d.learning.of} – smart heating starts after`]);
  $('today-card').style.display = rows.length ? 'block' : 'none';
  $('today').innerHTML = rows.map(([i, t]) => `<div class="line"><span>${i}</span><span>${esc(t)}</span></div>`).join('');
  $('attention').innerHTML = alerts.map(([i, t]) => `<div class="banner">${i} ${esc(t)}</div>`).join('');
}
async function loadCosts() {
  let c;
  try { c = await api('/api/costs'); } catch (_) { return; }
  if (!c.ready) return;
  $('costs-card').style.display = 'block';
  const sv = c.saved;
  const savedLine = sv.amount > 0.05
    ? `💷 Saved <b>£${sv.amount.toFixed(2)}</b> since ${esc(c.since)}${sv.measured ? ` <span class="muted">(meter-measured, weather-adjusted${sv.per_month ? ` · ~£${sv.per_month.toFixed(0)}/month` : ''})</span>` : ' <span class="muted">(estimate from the smart features – checked against the meter once its data catches up)</span>'}`
    : `💷 Savings since ${esc(c.since)}: <span class="muted">${sv.measured ? 'none measured yet' : 'nothing yet – most savings start after the learning phase'}</span>`;
  $('costs').innerHTML = `<div style="display:flex;gap:10px;text-align:center">
      <div style="flex:1"><div class="muted" style="font-size:12px">🔥 Gas</div><div style="font-size:22px;font-weight:700">£${c.gas_day.toFixed(2)}</div><div class="muted" style="font-size:12px">a day</div></div>
      <div style="flex:1"><div class="muted" style="font-size:12px">⚡ Electric</div><div style="font-size:22px;font-weight:700">£${c.elec_day.toFixed(2)}</div><div class="muted" style="font-size:12px">a day</div></div>
      <div style="flex:1"><div class="muted" style="font-size:12px">${esc(c.month_label)} bill</div><div style="font-size:22px;font-weight:700">~£${c.month}</div><div class="muted" style="font-size:12px">both</div></div></div>
    <div style="margin-top:10px;font-size:14px">${savedLine}</div>
    <div class="muted" style="font-size:12px;margin-top:6px">Includes standing charges · ${esc(c.how)}${c.stale ? ` · ⚠️ meter data only up to ${esc(c.data_to)}` : ''}</div>`;
}

async function loadSummary() {
  try {
    const items = await api('/api/insights');
    const icon = {todo: '⚠️', tip: '💡', good: '✅'};
    const head = {todo: 'To do', tip: 'You could', good: 'Going well'};
    let html = '', last = null;
    for (const i of items) {
      if (i.level !== last) { html += `<div class="muted" style="margin:${last ? 12 : 0}px 0 4px;font-size:13px;text-transform:uppercase;letter-spacing:.05em">${head[i.level]}</div>`; last = i.level; }
      html += `<div style="padding:6px 0"><div>${icon[i.level]} <b>${esc(i.title)}</b></div>${i.detail ? `<div class="muted">${esc(i.detail)}</div>` : ''}</div>`;
    }
    $('summary').innerHTML = html;
    if (!items.length) $('summary').textContent = 'Nothing to report yet.';
    const todo = items.filter((i) => i.level === 'todo').length, tips = items.filter((i) => i.level === 'tip').length;
    setFold('found', todo ? `${todo} to do` : tips ? `${tips} tip${tips > 1 ? 's' : ''}` : 'all good');
  } catch (_) {}
}

function render() {
  const h = S.heating || {};
  $('updated').textContent = h.updated ? 'Updated ' + ago(h.updated) : '';
  $('heat-none').style.display = h.connected ? 'none' : 'block';
  $('heat-ok').style.display = h.connected ? 'block' : 'none';
  if (h.connected) {
    $('indoor').textContent = h.indoor_temp != null ? h.indoor_temp.toFixed(1) + '°' : '–';
    // Hive's "off" between heating periods is a frost setting (usually 7°) – say Off rather than a confusing 7°
    if (pendingTarget === null) $('target').innerHTML = h.target_temp == null ? '–' : h.target_temp <= 12 ? `Off <span class="muted" style="font-size:13px">(${h.target_temp.toFixed(0)}°)</span>` : h.target_temp.toFixed(1) + '°';
    $('boiler').textContent = h.boiler_on ? '🔥 Heating' : 'Idle';
    $('boiler').className = 'pill' + (h.boiler_on ? ' on' : '');
    const modes = {SCHEDULE: 'On schedule', MANUAL: 'Manual', OFF: 'Off', BOOST: `Boost · ${h.boost_minutes} min left`};
    $('mode').textContent = modes[h.mode] || h.mode || '';
    $('boost-off').style.display = h.mode === 'BOOST' ? 'inline-block' : 'none';
    // Highlight only what's actually active
    const boosting = h.mode === 'BOOST', long = (h.boost_minutes || 0) > 30;
    $('boost30').classList.toggle('primary', boosting && !long);
    $('boost60').classList.toggle('primary', boosting && long);
    ['SCHEDULE', 'MANUAL', 'OFF'].forEach((m) => { const b = $('mode-' + m); if (b) b.classList.toggle('primary', h.mode === m); });
  }
  if (S.weather) {
    const w = S.weather;
    $('outdoor').innerHTML = `Outside ${w.temp.toFixed(1)}°` + (w.feels_like != null ? ` (feels ${Math.round(w.feels_like)}°)` : '') +
      (w.wind != null ? `<br>Wind ${Math.round(w.wind)} mph ${w.wind_dir || ''}${w.gusts > w.wind + 10 ? `, gusts ${Math.round(w.gusts)}` : ''}` : '') +
      (w.solar > 50 ? ` · ☀️ sun` : '');
  }

  // Home only shows problems that affect it right now (heating / lights). Others appear on Insights.
  const errs = Object.entries(S.errors || {}).filter(([k]) => k === 'hive' || k === 'tuya');
  $('errors').innerHTML = errs.length ? `<div class="card err">${errs.map(([k, v]) => `<b>${esc(k)}</b>: ${esc(v)}`).join('<br>')}</div>` : '';

  $('people').innerHTML = Object.entries(S.presence).map(([name, p]) =>
    `<button class="pill ${p.home ? 'home' : 'away'}" onclick="togglePerson('${esc(name)}', ${!p.home})">${esc(name)} · ${p.home ? 'home' : 'out'} <span class="muted">${ago(p.since)}</span>${whereabouts(name, p)}</button>`).join('');
  $('hold').textContent = S.hold ? 'On' : 'Off';
  $('hold').className = S.hold ? 'primary' : '';
  if (S.hold) $('people').innerHTML += '<span class="pill home">Guests staying</span>';

  const ls = S.lights_signal || {};
  const anyPhone = Object.values(S.presence).some((p) => p.home);
  $('lights-signal').innerHTML = !S.tuya_configured || anyPhone ? ''
    : ls.someone_in ? `💡 Someone's in – ${esc(ls.why)}`
    : ls.ignored && ls.ignored.length ? `Flat empty · ${esc(ls.ignored.join(', '))} left on (ignored – not touched since you left)`
    : 'Flat empty';
  $('devices').innerHTML = S.tuya_configured ? devicesHtml() : "Smart Life isn't connected yet – open ⚙️ Settings.";
}

let showHidden = false;
function devicesHtml() {
  if (!S.devices.length) return 'No devices found in your Smart Life account.';
  const visible = S.devices.filter((d) => !d.hidden), hidden = S.devices.filter((d) => d.hidden);
  const homes = [...new Set(S.devices.map((d) => d.home))];
  let html = '';
  for (const home of homes) {
    const ds = visible.filter((d) => d.home === home);
    if (!ds.length) continue;
    html += `<div class="row" style="margin-top:6px"><b>${esc(home || 'Devices')}</b>` +
      (homes.length > 1 ? `<button class="small" onclick="hideHome('${esc(home)}', true)">Hide this home</button>` : '') + `</div>`;
    html += ds.map((d) => deviceRow(d, true)).join('');
  }
  if (!visible.length) html += '<p class="muted">All devices are hidden.</p>';
  if (hidden.length) {
    html += `<div style="margin-top:14px"><button class="small" onclick="showHidden=!showHidden;render()">${showHidden ? 'Hide' : 'Show'} hidden devices (${hidden.length})</button></div>`;
    if (showHidden) html += hidden.map((d) => `<div class="device row"><span class="muted">${esc(d.name)}${d.home ? ' · ' + esc(d.home) : ''}</span>
      <button class="small" onclick="hideDev('${d.id}', false)">Unhide</button></div>`).join('');
  }
  return html;
}
async function hideDev(id, hidden) { S.devices = await api(`/api/devices/${id}/hidden`, {hidden}); render(); }
async function hideHome(home, hidden) { S.devices = await api('/api/homes/hidden', {home, hidden}); render(); toast(`Hid all devices in ${home}`); }

function deviceRow(d, full) {
  const btns = d.kind === 'light'
    ? `<button class="small" onclick="dev('${d.id}','on')">On</button>
       <button class="small" onclick="dev('${d.id}','off')">Off</button>
       <button class="small red" onclick="dev('${d.id}','red')">Night red</button>
       <button class="small" onclick="dev('${d.id}','white')">White</button>`
    : `<button class="small" onclick="dev('${d.id}','on')">On</button>
       <button class="small" onclick="dev('${d.id}','off')">Off</button>`;
  const kidsToggle = full
    ? `<div class="row" style="margin-top:6px"><span></span><button class="small" onclick="hideDev('${d.id}', true)">Hide</button></div>` : '';
  let state = !d.online ? 'offline' : d.on ? (d.mode === 'colour' ? 'on · colour' : 'on') : 'off';
  if (d.kind === 'sensor') {
    return `<div class="device"><div class="row"><b>🌡️ ${esc(d.name)}</b><span class="pill">${d.temp != null ? d.temp + '°' : '–'}${d.humidity != null ? ' · ' + d.humidity + '%' : ''}</span></div>
      ${d.battery != null ? `<div class="muted" style="font-size:12px">Battery ${d.battery}%</div>` : ''}</div>`;
  }
  if (d.kind === 'dehumidifier') {
    state += d.humidity != null ? ` · ${d.humidity}%` : '';
    if (d.tank_full) state += ' · TANK FULL';
    const extra = `<div class="muted" style="font-size:13px;margin-top:4px">Humidity ${d.humidity ?? '–'}% (set ${d.set_humidity ?? '–'}%) · ${d.temp ?? '–'}° by the unit${d.dmode ? ' · ' + esc(String(d.dmode)) : ''}${d.fan ? ' · fan ' + esc(String(d.fan)) : ''}${d.faults && d.faults.length ? ' · ⚠️ ' + esc(d.faults.join(', ')) : ''}</div>` +
      (d.learned ? `<div class="muted" style="font-size:13px">👕 ${d.learned.loads >= 2 ? `Loads take about ${d.learned.dry_hours} h (learned from ${d.learned.loads})` : `Learning how long loads take (assuming ${d.learned.dry_hours} h for now)`} · dry by ${d.learned.ready_by_text} <span style="font-size:11px">(${esc(d.learned.why)})</span></div>` : '') +
      (full ? `<details style="margin-top:4px"><summary class="muted" style="font-size:12px">Everything it reports</summary><pre style="font-size:11px;white-space:pre-wrap">${esc(JSON.stringify(d.raw, null, 1))}</pre></details>` : '');
    return `<div class="device"><div class="row"><b>💧 ${esc(d.name)}</b><span class="pill ${d.on ? 'on' : ''}">${state}</span></div>${extra}
      <div class="wrap" style="margin-top:8px">${btns}</div>${kidsToggle}</div>`;
  }
  return `<div class="device"><div class="row"><b>${esc(d.name)}</b><span class="pill ${d.on ? 'on' : ''}">${state}${d.power_w != null ? ' · ' + d.power_w + ' W' : ''}</span></div>
    <div class="wrap" style="margin-top:8px">${btns}</div>${kidsToggle}</div>`;
}

async function dev(id, action) { S.devices = await api('/api/devices/' + id, {action}); render(); }
async function markKids(id, kids) { S.devices = await api(`/api/devices/${id}/kids`, {kids}); render(); }
async function togglePerson(person, home) { S.presence = await api('/api/presence', {person, home}); render(); }
async function toggleHold() { const r = await api('/api/hold', {on: !S.hold}); S.hold = r.hold; render(); }

function nudge(delta) {
  const base = pendingTarget ?? S.heating.target_temp ?? 19;
  pendingTarget = Math.max(5, Math.min(25, Math.round((base + delta) * 2) / 2));
  $('target').textContent = pendingTarget.toFixed(1) + '°';
  clearTimeout(targetTimer);
  targetTimer = setTimeout(async () => {
    const t = pendingTarget;
    try { S.heating = await api('/api/heating/target', {temp: t}); toast(`Target set to ${t}°`); }
    finally { pendingTarget = null; render(); }
  }, 1200);
}
// ---------- simple mode (Katie's version) + "how does it feel?" from a notification ----------
function isSimple() { try { return localStorage.getItem('simple') === '1'; } catch (_) { return false; } }
function applySimple() {
  document.body.classList.toggle('simple', isSimple());
  const t = document.querySelector('header h1, h1');
  if (isSimple() && t) t.textContent = 'Home';
}
async function loadSimple() {
  let d;
  try { d = await api('/api/simple'); } catch (_) { return; }
  const h = d.heating || {};
  $('s-indoor').textContent = h.indoor != null ? h.indoor.toFixed(1) + '°' : '–';
  $('s-target').textContent = h.mode === 'BOOST' ? `boosting to ${h.target}° · ${h.boost_minutes} min left` : h.target != null && h.target > 16 ? `heating to ${h.target}°` : 'heating off for now';
  $('s-state').textContent = h.on ? '🔥 Heating' : 'Idle';
  $('s-state').className = 'pill' + (h.on ? ' on' : '');
  $('s-boost').classList.toggle('primary', h.mode === 'BOOST');
  $('s-boost-off').style.display = h.mode === 'BOOST' ? 'inline-block' : 'none';
  const w = d.weather;
  $('s-weather').textContent = w ? `Outside ${Math.round(w.temp)}°` + (w.feels != null ? ` (feels ${Math.round(w.feels)}°)` : '') + (w.low != null ? ` · tonight ${Math.round(w.low)}°` : '') + (w.rain ? ' · rain' : '') : '';
  $('s-comfort').textContent = d.comfort ? `Learned comfortable temperature right now: ${d.comfort.temp}°` : '';
  $('s-schedule').innerHTML = (d.schedule || []).length ? d.schedule.map((b) =>
    `<div class="row" style="padding:6px 0;border-top:1px solid var(--line)"><span>${b.now ? '▶ ' : ''}<b>${b.from}–${b.to}</b></span><span>${b.temp}°${b.now ? ' <span class="pill on" style="font-size:11px">now</span>' : ''}</span></div>`).join('')
    : '<p class="muted">No heating planned for the rest of today.</p>';
  $('s-next').textContent = d.next || '';
  const items = (d.appliances || []).map((a) => `<div style="padding:6px 0;border-top:1px solid var(--line)"><b>🧺 ${esc(a.name)}</b><div class="muted">${esc(a.text)}</div></div>`)
    .concat((d.dehumidifiers || []).map((x) => `<div style="padding:6px 0;border-top:1px solid var(--line)"><b>💧 ${esc(x.name)}</b>${x.humidity != null ? ` <span class="muted">${x.humidity}% humidity</span>` : ''}<div style="${x.alert ? 'color:#ff7a2f;font-weight:600' : ''}" class="${x.alert ? '' : 'muted'}">${esc(x.text)}</div></div>`));
  $('s-appl-card').style.display = items.length ? 'block' : 'none';
  $('s-appl').innerHTML = items.join('') + (d.appliances && d.appliances.length ? '<p class="muted" style="font-size:12px">The washing machine is controlled on the machine itself – this just shows what it\'s doing.</p>' : '');
  $('s-who').innerHTML = Object.entries(d.who || {}).map(([p, h]) => `<span class="pill ${h ? 'home' : 'away'}">${esc(p)} · ${h ? 'home' : 'out'}</span>`).join('');
  if ($('simple-push')) $('simple-push').style.display = ('Notification' in window && Notification.permission === 'granted') ? 'none' : 'block';
}
function fullApp() { try { localStorage.removeItem('simple'); sessionStorage.setItem('full', '1'); } catch (_) {} applySimple(); showTab('home'); toast('Showing the full app'); }
function feelOverlay() {
  if (document.getElementById('feel-overlay')) return;
  const o = document.createElement('div');
  o.id = 'feel-overlay';
  o.style.cssText = 'position:fixed;inset:0;background:rgba(10,12,16,.96);z-index:99;display:flex;flex-direction:column;justify-content:center;padding:24px;gap:14px';
  const t = S && S.heating && S.heating.indoor_temp != null ? ` (${S.heating.indoor_temp.toFixed(1)}° now)` : '';
  o.innerHTML = `<h2 style="text-align:center;margin:0 0 10px">How does it feel${t}?</h2>` +
    [['cold', '🥶 Too cold'], ['ok', '👍 Just right'], ['warm', '🥵 Too warm']].map(([f, l]) =>
      `<button style="font-size:22px;padding:22px;border-radius:16px" onclick="feel('${f}').then(() => document.getElementById('feel-overlay').remove())">${l}</button>`).join('') +
    `<button class="small" style="margin-top:10px" onclick="document.getElementById('feel-overlay').remove()">Not now</button>`;
  document.body.appendChild(o);
}
if (navigator.serviceWorker) navigator.serviceWorker.addEventListener('message', (e) => {
  const u = String((e.data && e.data.open) || '');
  if (u.includes('feel=1')) feelOverlay();
  if (u.includes('check=week')) showTab('insights');
});
async function claimPhone() {
  // Tag this phone's notification subscription with whose phone it is (and simple mode)
  try {
    if (!('Notification' in window) || Notification.permission !== 'granted' || !navigator.serviceWorker) return;
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.getSubscription();
    let who = null; try { who = localStorage.getItem('me'); } catch (_) {}
    if (sub && who) await api('/api/push/subscribe', {...sub.toJSON(), person: who, simple: isSimple()});
  } catch (_) {}
}
async function shareWith(person) {
  const r = await api('/api/share', {person});
  $('share-out').innerHTML = `<div class="url">${esc(r.url)}</div><button class="small" onclick="navigator.clipboard.writeText('${r.url}').then(() => toast('Link copied – send it to ${esc(person)}'))">Copy link</button>
    <p class="muted" style="font-size:13px">Send this to ${esc(person)} (WhatsApp/Messages). Opened in <b>Safari</b> it logs straight in to a simple version – heating, how it feels, who's home – and shows how to add it to the home screen. No password needed, so only send it to ${esc(person)}.</p>`;
}

// Whose phone is this? Asked once, remembered on this phone - so comfort answers count for the right person.
function me() {
  let who = null;
  try { who = localStorage.getItem('me'); } catch (_) {}
  const people = Object.keys(S.presence || {});
  if (!who || !people.includes(who)) {
    who = people.length ? prompt(`Whose phone is this? (${people.join(' or ')})`, people[0]) : null;
    if (who) who = people.find((p) => p.toLowerCase() === who.trim().toLowerCase()) || null;
    try { if (who) localStorage.setItem('me', who); } catch (_) {}
  }
  return who;
}
async function boost(minutes) {
  S.heating = await api('/api/heating/boost', {minutes, person: me()}); render();
  toast(`Boosting to ${S.heating.target_temp}° for ${minutes} min – stops at your comfortable temperature`);
  loadComfort();
  if (isSimple()) loadSimple();
}
async function feel(feeling) {
  const person = me();
  if (!person) return;
  await api('/api/comfort', {person, feeling});
  toast({cold: 'Noted – you find this too cold', ok: 'Noted – this feels right', warm: 'Noted – you find this too warm'}[feeling]);
  loadComfort();
}
// ---------- Nest-style smarts ----------
async function loadThermal() {
  let t;
  try { t = await api('/api/thermal'); } catch (_) { return; }
  const line = [];
  if (t.window_pause) line.push('🪟 Window open? Heating paused for 20 min');
  if (t.sun_skew) line.push('☀️ Sun is warming the thermostat');
  if (t.eta_min) line.push(`Warm in about ${t.eta_min} min`);
  const dh = (S.devices || []).find((d) => d.kind === 'dehumidifier' && !d.hidden);
  if (dh && dh.humidity != null) line.push(`💧 ${dh.humidity}% humidity${dh.humidity >= 65 ? ' – damp' : ''}${dh.tank_full ? ' · tank full' : ''}`);
  if ($('thermal-line')) $('thermal-line').textContent = line.join(' · ');
  if (!$('thermal')) return;
  const m = t.model, ex = t.examples, left = Math.max(0, Math.ceil(t.learning_target - t.learning_days));
  let html = m.k ? (ex ? `<div style="padding:3px 0">🔥 At ${ex.outdoor}° outside, warming from 17° to 20° takes ${ex.heat_17_to_20 ?? '…'} min</div>
      <div style="padding:3px 0">🧱 With the heating off it stays within ½° of 20° for about ${ex.hold_half_degree_from_20 ?? '…'} min</div>
      <div style="padding:3px 0">📉 Loses about ${ex.loss_per_hour_at_20}° an hour at 20° when the heating's off</div>` : '') +
      (m.wind_factor >= 1.1 ? `<div style="padding:3px 0">💨 Loses heat ${Math.round((m.wind_factor - 1) * 100)}% faster on windy days</div>` : '') +
      (m.e ? `<div style="padding:3px 0">🍳 Every 1 kW of electricity in use (oven, dehumidifier, TV) adds about ${m.e.toFixed(2)}°/hour – so it doesn't heat when you're cooking</div>` : '') +
      (m.g ? `<div style="padding:3px 0">☀️ Sunshine adds up to ${(m.g * 5).toFixed(1)}°/hour of free heat on a bright day</div>` : '') +
      `<p class="muted" style="font-size:12px">Learned from ${m.cool_runs} cool-down and ${m.heat_runs} warm-up periods${m.confident ? '' : ' – needs 5 of each before it acts on it'}.</p>`
    : '<p>Still measuring how fast the flat warms up and cools down – needs a few heating cycles.</p>';
  const kw = t.kids_wake;
  html += `<div style="padding:6px 0">🧒 Kids usually up: ${kw.weekday || kw.weekend ? `weekdays ${kw.weekday || 'learning'} · weekends ${kw.weekend || 'learning'}` : `learning (${kw.mornings} morning${kw.mornings === 1 ? '' : 's'} so far – from the Fire Sticks, tablets and their lights)`}</div>`;
  if ($('features')) $('features').innerHTML = Object.entries(t.labels).map(([k, label]) => {
    const locked = t.phase3.includes(k) && left > 0;
    return `<label class="row" style="padding:8px 0;border-top:1px solid var(--line)"><span>${esc(label)}${locked ? `<br><span class="muted" style="font-size:12px">Ready – switches on after the learning phase (${left} day${left === 1 ? '' : 's'} to go)</span>` : ''}</span>
      <input type="checkbox" class="switch" ${t.wanted[k] ? 'checked' : ''} onchange="api('/api/thermal/feature',{key:'${k}',on:this.checked}).then(loadThermal)"></label>`;
  }).join('');
  if (t.savings_offset) html += `<p style="margin-top:6px">💷 Savings nudge: aiming ${Math.abs(t.savings_offset)}° below your usual comfort. Tap 🥶 if it's too much and it goes back up.</p>`;
  if (t.suggestions.length) {
    html += '<h3 style="margin:12px 0 4px;font-size:15px">Suggestions</h3>' + t.suggestions.map((s) =>
      `<div style="padding:6px 0;border-top:1px solid var(--line)"><b>Heating down ${esc(s.label)}</b> <span class="muted">· ~£${s.per_year}/yr</span>
       <div class="muted" style="font-size:13px">${esc(s.why)} Only when the flat's actually empty.</div>
       <button class="small" style="margin-top:4px" onclick="api('/api/thermal/suggestion',{days:'${s.days}',start:${s.from},end:${s.to},on:${!s.accepted}}).then(loadThermal)">${s.accepted ? '✓ Accepted – undo' : 'Accept'}</button></div>`).join('');
  }
  $('thermal').innerHTML = html;
  setFold('thermal', t.examples && t.examples.heat_17_to_20 ? `17→20° in ${t.examples.heat_17_to_20} min` : (t.model.confident ? 'learned' : 'learning'));
}
async function loadSmartReport() {
  let r;
  try { r = await api('/api/thermal/report?days=' + ($('sr-days')?.value || 30)); } catch (_) { return; }
  const c = r.counts, sv = r.saved;
  const line = (icon, label, value, note) => `<div class="row" style="padding:5px 0"><span>${icon} ${label}</span><span><b>${value}</b>${note ? ` <span class="muted" style="font-size:12px">${note}</span>` : ''}</span></div>`;
  const gbp = (v) => v ? `~£${v.toFixed(2)}` : '';
  let html = `<div style="font-size:26px;font-weight:700">${r.saved_total ? '~£' + r.saved_total.toFixed(2) : '£0'}</div>
    <div class="muted" style="font-size:13px;margin-bottom:8px">estimated saved by the smart features in the last ${r.days === 365 ? 'year' : r.days + ' days'}</div>` +
    line('🧱', 'Coasting', `${c.coasting}×`, [c.coasting_min ? c.coasting_min + ' min off early' : '', gbp(sv.coasting)].filter(Boolean).join(' · ')) +
    line('✂️', 'Boosts trimmed', `${c.trimmed}×`, gbp(sv.trimmed)) +
    line('🪟', 'Window pauses', `${c.window}×`, gbp(sv.window)) +
    line('📅', 'Empty-flat turn-downs', `${c.setbacks}×`, gbp(sv.suggestions)) +
    line('💷', 'Savings nudge', r.savings_offset ? `${r.savings_offset}°` : 'off', gbp(sv.nudge)) +
    (c.dehum_cheap_h || c.dehum_deferred ? line('👕', 'Clothes dried on cheap rate', `${(c.dehum_cheap_h || 0).toFixed(1)} h`, gbp(sv.dehumidifier)) : '') +
    line('⏰', 'Early-On (comfort)', `${c.early_on}×`, c.early_on_min ? `warm ${c.early_on_min} min sooner in total` : '') +
    line('☀️', 'Sun on thermostat', `${c.sunblock}×`, 'kept out of learning') +
    line('🥶', 'Comfort taps', `${c.comfort_taps}`, 'what it learns from');
  if (r.learning_left) html += `<p class="muted" style="font-size:13px">Early-On, coasting, nudges and turn-downs switch on in ${r.learning_left} day${r.learning_left === 1 ? '' : 's'} – until then, this mostly shows window pauses, trimmed boosts and learning.</p>`;
  html += r.timeline.length ? '<h3 style="margin:12px 0 4px;font-size:15px">What it did</h3>' + r.timeline.map((t) =>
      `<div style="padding:4px 0;border-top:1px solid var(--line)">${t.icon} ${esc(t.text)} <span class="muted" style="font-size:12px">· ${ago(t.ts)}</span></div>`).join('')
    : '<p class="muted">Nothing yet – actions will appear here as it takes them.</p>';
  html += '<p class="muted" style="font-size:11px;margin-top:6px">£ figures are estimates from your measured boiler use and gas price.</p>';
  $('smart-report').innerHTML = html;
  setFold('smart', r.saved_total ? `~£${r.saved_total.toFixed(2)} saved` : 'starts after learning');
}
// ---------- Plan tab ----------
let PLAN = null, planDay = 0;
function planBar(blocks, hive, h) {
  // hive=true: draw Hive schedule blocks (on = orange, set-back = grey)
  const col = (b) => hive ? (b.target > PLAN.low + 0.5 ? '#ff7a2f' : '#2a2f3a')
    : b.state === 'nodata' ? 'repeating-linear-gradient(45deg,#1b1f27 0 4px,#232833 4px 8px)'
    : b.warm ? (b.target >= 20.5 ? '#ff7a2f' : '#f0a04b') : '#2a2f3a';
  const seg = (b) => `<div style="position:absolute;left:${b.start / 14.4}%;width:${(b.end - b.start) / 14.4}%;top:0;bottom:0;background:${col(b)}"></div>`;
  return `<div style="position:relative;height:${h}px;border-radius:5px;overflow:hidden;background:#1b1f27">${blocks.map(seg).join('')}</div>`;
}
function wakeMark(w, h) {
  if (!w) return '';
  return `<div title="Kids usually up ${w.time || ''}" style="position:absolute;left:${w.minutes / 14.4}%;top:-2px;height:${h + 4}px;width:2px;background:${w.learned ? '#7cc4ff' : '#7cc4ff66'};border-radius:1px"></div>`;
}
function planRow(label, bar, sub) {
  return `<div style="display:flex;align-items:center;gap:6px;margin:2px 0"><div style="width:48px;font-size:11px" class="muted">${label}</div><div style="flex:1">${bar}</div>${sub !== undefined ? `<div style="width:30px;text-align:right;font-size:11px">${sub}</div>` : ''}</div>`;
}
function hiveText(blocks) {
  return blocks.map((b) => `${b.from}–${b.to === '23:59' ? '24:00' : b.to} ${b.target > PLAN.low + 0.5 ? '<b>on ' + b.target + '°</b>' : 'off (' + b.target + '°)'}`).join(' · ');
}
async function loadPlan() {
  try { PLAN = await api('/api/plan'); } catch (e) { $('plan-status').textContent = 'Could not load the plan'; return; }
  const left = Math.max(0, Math.ceil(PLAN.learning_target - PLAN.learning_days));
  $('plan-status').innerHTML = (PLAN.active ? '' : `<b>Draft – still learning</b> (day ${Math.floor(PLAN.learning_days)} of ${PLAN.learning_target}, runs for real in ${left} day${left === 1 ? '' : 's'}). `) +
    'Each day only uses what it has seen on that same day of the week.';
  const ticks = '<div class="wk" style="padding:0"><div class="wk-l"></div><div class="wk-b row muted" style="font-size:11px"><span>00</span><span>06</span><span>12</span><span>18</span><span>24</span></div><div class="wk-n"></div></div>';
  $('plan-week').innerHTML = ticks + PLAN.days.map((d, i) =>
    `<div class="wk" onclick="planDay=${i};renderPlanDay();$('plan-day').scrollIntoView({behavior:'smooth'})">
      <div class="wk-l">${esc(d.label)}</div>
      <div class="wk-b"><div style="position:relative">${planBar(d.blocks, false, 14)}${wakeMark(d.wake, 14)}</div><div style="margin-top:3px">${planBar(d.hive, true, 5)}</div></div>
      <div class="wk-n">${calibDot(d.seen >= 3 ? 'ok' : d.seen ? 'learning' : 'none')}${d.seen}</div></div>`).join('') +
    `<div class="key">
      <div><i style="background:#ff7a2f"></i>Heating on, 20.5° or warmer</div>
      <div><i style="background:#f0a04b"></i>Heating on, below 20.5°</div>
      <div><i style="background:#2a2f3a"></i>Off – kept at 16°</div>
      <div><i style="background:repeating-linear-gradient(45deg,#1b1f27 0 3px,#3a4050 3px 6px)"></i>No data yet</div>
      <div><i style="background:#7cc4ff;width:3px"></i>Kids usually up (faint = still learning, 06:30 assumed)</div>
      <div class="muted">Thick bar = the app's plan · thin bar = your Hive schedule now · number = days of data for that weekday. Tap a day for details.</div>
    </div>`;
  renderCompare();
  renderPlanDay();
  renderRecent();
  renderCalib();
}
function calibDot(st) {
  return `<span style="color:${st === 'ok' ? '#5ad19a' : st === 'learning' ? '#f0c04b' : '#6b7280'}">●</span> `;
}
function renderCalib() {
  // Compact: one line per group, a dot per item; tap a line for the counts
  const groups = {};
  PLAN.calibration.forEach((c) => (groups[c.group] = groups[c.group] || []).push(c));
  const short = (n) => ({Mondays: 'Mo', Tuesdays: 'Tu', Wednesdays: 'We', Thursdays: 'Th', Fridays: 'Fr', Saturdays: 'Sa', Sundays: 'Su',
    weekdays: 'weekdays', weekends: 'weekends', weeknights: 'weeknights', 'Fri/Sat nights': 'Fri/Sat'}[n] || n);
  const all = PLAN.calibration.length, ok = PLAN.calibration.filter((c) => c.status === 'ok').length;
  $('plan-calib').innerHTML = `<div class="row" style="margin-bottom:4px"><b style="font-size:14px">What it has learned</b><span class="muted" style="font-size:13px">${ok} of ${all} ready</span></div>` +
    Object.entries(groups).map(([g, items]) => `<details class="calib"><summary><span class="muted">${esc(g)}</span><span>${items.map((c) => `${calibDot(c.status)}<span style="font-size:12px;margin-right:6px">${esc(short(c.name))}</span>`).join('')}</span></summary>` +
      items.map((c) => `<div class="row" style="font-size:12px;padding:2px 0"><span>${calibDot(c.status)}${esc(c.name)}</span><span class="muted">${esc(c.detail)}</span></div>`).join('') + '</details>').join('') +
    `<div class="muted" style="font-size:11px;margin-top:4px">${calibDot('ok')}ready ${calibDot('learning')}learning ${calibDot('none')}no data yet · tap a line for details</div>`;
  const ex = PLAN.recent.filter((r) => r.excluded).length;
  setFold('untyp', ex ? `${ex} left out` : 'none left out');
}
function setFold(k, text) { const el = $('fs-' + k); if (el) el.textContent = text || ''; }
function renderRecent() {
  const row = (r) => {
    const next = r.excluded ? 'include' : 'exclude';
    return `<div class="row" style="padding:6px 0;border-top:1px solid var(--line)">
      <div style="min-width:0"><b style="${r.excluded ? 'text-decoration:line-through;opacity:.6' : ''}">${esc(r.label)}</b>
        <div class="muted" style="font-size:12px">${r.excluded ? '🚫 Left out – ' + esc(r.why) : r.override === 'include' ? '✓ Counted (you chose)' : '✓ Used for learning'}</div></div>
      <button class="small" onclick="dayOverride('${r.date}', '${r.override ? '' : next}')">${r.override ? 'Automatic' : r.excluded ? 'Count it' : 'Leave out'}</button></div>`;
  };
  const out = PLAN.recent.filter((r) => r.excluded || r.override), rest = PLAN.recent.filter((r) => !r.excluded && !r.override);
  $('plan-recent').innerHTML = (out.length ? out.map(row).join('') : '<p class="muted">No days left out so far.</p>') +
    `<details style="margin-top:8px"><summary class="muted">Other recent days (${rest.length}) – tap to leave one out</summary>${rest.map(row).join('')}</details>`;
}
async function dayOverride(date, value) {
  PLAN = await api('/api/days', {date, value: value || null});
  toast(value === 'exclude' ? 'Left out of the learning' : value === 'include' ? 'Counted in the learning' : 'Back to automatic');
  loadPlan();
}
const CHIP_HELP = {
  person: (p) => `${p}'s phone was on the home Wi-Fi (or ${p} was marked home) for this share of the time, on the days seen. Phones count as out 10 minutes after leaving the Wi-Fi (30 at night).`,
  kids: 'Signs the kids are up and about: a Fire Stick streaming, a kids\' tablet or console in use, or one of their lights switched on or changed from night red in the last 30 minutes. Only counts when at least one of you is home – the kids are never in on their own, so anything on while you\'re both out is just left on.',
  both: 'Both adults\' phones at home at the same time.',
  empty: 'Nobody\'s phone at home, no lights or TV in use, and the Guests switch off. This is what decides "low" – the heating stays down when the flat is usually empty.',
};
function chipHelp(id, text) {
  const el = $(id);
  if (el.dataset.open === text) { el.style.display = 'none'; el.dataset.open = ''; return; }
  el.innerHTML = text; el.style.display = 'block'; el.dataset.open = text;
}
function whoLine(b, i) {
  const id = `chiphelp-${i}`;
  const kidsWhy = (b.kids_why || []).length ? '<br><b>What it saw here:</b> ' + b.kids_why.map(([w, pc]) => `${esc(w)} (${pc}%)`).join(' · ') : '';
  const chip = (label, v, good, help) => v == null ? '' : `<span onclick="chipHelp('${id}', this.dataset.h)" data-h="${esc(help)}" style="display:inline-block;margin:2px 6px 2px 0;padding:2px 8px;border-radius:10px;background:#232833;font-size:12px;cursor:pointer">${label} <b style="color:${v >= 50 ? (good ? '#5ad19a' : '#ff7a2f') : 'var(--muted)'}">${v}%</b> <span class="muted">ⓘ</span></span>`;
  return Object.entries(b.who).map(([p, v]) => chip(`${esc(p)} in`, v, true, CHIP_HELP.person(p))).join('') +
    chip('Kids active', b.kids, true, CHIP_HELP.kids + kidsWhy) +
    chip('Both of you in', b.all_in, true, CHIP_HELP.both) + chip('Flat empty', b.empty, false, CHIP_HELP.empty) +
    `<div id="${id}" class="muted" style="display:none;font-size:13px;background:#1b1f27;border-radius:8px;padding:8px;margin-top:4px"></div>`;
}
function renderCompare() {
  const c = PLAN.compare, card = $('plan-cmp-card');
  card.hidden = false;
  if (!c || c.error) { $('plan-cmp').innerHTML = `<p class="muted">${esc((c && c.error) || 'Not available yet')}</p>`; return; }
  const gp = (v) => '£' + Number(v).toFixed(2);
  const sv = (v) => v > 0.004 ? `<span style="color:#5fd38d">saves ${gp(v)}</span>` : v < -0.004 ? `<span style="color:#ff8a3d">costs ${gp(-v)} more</span>` : 'same';
  let h = '';
  if (!c.n_full) {
    h = '<p class="muted">Needs a full day of data for at least one weekday before it can compare – check back in a few days.</p>';
  } else {
    h = `<div class="row" style="align-items:baseline"><span style="font-size:26px;font-weight:700">${c.saved_week_gbp >= 0 ? gp(c.saved_week_gbp) : '–' + gp(-c.saved_week_gbp)}</span>
         <span class="muted">${c.saved_week_gbp >= 0 ? 'a week saved' : 'a week more'} (${c.saved_pct >= 0 ? c.saved_pct : -c.saved_pct}% of heating gas)</span></div>
      <table style="width:100%;font-size:14px;margin:8px 0;border-collapse:collapse">
        <tr class="muted" style="font-size:12px"><td></td><td>Boiler on</td><td>Gas</td><td>Cold while in</td></tr>
        <tr><td><b>App's plan</b></td><td>${c.plan_h} h</td><td>${gp(c.plan_gbp)}</td><td>${c.plan_cold_h} h</td></tr>
        <tr><td><b>Your Hive</b></td><td>${c.hive_h} h</td><td>${gp(c.hive_gbp)}</td><td>${c.hive_cold_h} h</td></tr>
      </table>
      <div class="muted" style="font-size:12px">Over the ${c.n_full} day${c.n_full === 1 ? '' : 's'} this week with full data, scaled to 7 days.</div>`;
  }
  h += `<details style="margin-top:8px"><summary class="muted" style="font-size:13px">Each day</summary><div style="font-size:13px">` +
    c.days.map((d) => `<div class="row" style="padding:4px 0;border-top:1px solid var(--line)"><span>${esc(d.label)}</span><span>${d.plan_h} h vs ${d.hive_h} h · ${d.full ? sv(d.saved_gbp) : '<span class="muted">part data</span>'}</span></div>`).join('') +
    `</div></details>
    <details style="margin-top:4px"><summary class="muted" style="font-size:13px">How this is worked out</summary><ul class="muted" style="font-size:12px;margin:4px 0 0 18px;padding:0">
      <li>Both schedules are run through the learned model of your flat (how fast it warms and loses heat) with the Met Office forecast for each hour.</li>
      <li>Gas: ${c.kwh_per_hour} kWh per hour the boiler is called for${c.rate_fitted ? ` – measured from ${c.rate_days} days of your meter` : ` – a typical figure until it has 7 full days of meter + boiler data (${c.rate_days} so far)`}, at ${c.gas_rate}p/kWh. Standing charge and hot water are the same either way, so they're left out.</li>
      <li>"Cold while in" = time the flat would be more than half a degree under the comfort temperature while someone's usually home.</li>
      <li>Times with no data yet copy your Hive schedule, so they count as no change.${c.model_confident ? '' : ' The flat model is still learning, so treat this as rough.'}</li>
    </ul></details>`;
  $('plan-cmp').innerHTML = h;
}
function renderPlanDay() {
  const d = PLAN.days[planDay];
  $('plan-days').innerHTML = PLAN.days.map((x, i) => `<button class="small ${i === planDay ? 'primary' : ''}" onclick="planDay=${i};renderPlanDay()">${esc(x.label.split(' ')[0])}</button>`).join('');
  let html = `<div class="row"><b>${esc(d.label)}</b><span class="muted" style="font-size:13px">${d.outdoor_min != null ? `${Math.round(d.outdoor_min)}° to ${Math.round(d.outdoor_max)}° outside` : ''}</span></div>
    <div style="margin:8px 0">${planRow('Plan', `<div style="position:relative">${planBar(d.blocks, false, 20)}${wakeMark(d.wake, 20)}</div>`)}${planRow('Hive', planBar(d.hive, true, 20))}</div>
    <div style="font-size:14px;margin:6px 0;padding:8px;border-radius:8px;background:#16263a">🧒 ${d.wake.learned
      ? `Kids usually up by <b>${d.wake.time}</b> on ${d.wake.group} (from ${d.wake.samples} mornings) – the plan has the flat warm by then`
      : `Kids' wake-up time: <b>still learning</b> (${d.wake.samples} of 3 ${d.wake.group} mornings seen) – assuming 06:30 until then`}
      <div style="margin-top:4px">🛏️ ${d.sleep.bed_learned ? `Flat usually goes quiet by <b>${d.sleep.bed}</b> (from ${d.sleep.bed_nights} nights)` : `Bedtime: <b>assuming ${d.sleep.bed}</b> until it has seen 3 nights of the flat going quiet (${d.sleep.bed_nights} so far)`}${d.sleep.up ? ` · first one up by <b>${d.sleep.up}</b>` : ''}</div>
      ${PLAN.mornings.length ? `<details style="margin-top:4px"><summary class="muted" style="font-size:12px">Recent mornings</summary><div class="muted" style="font-size:12px">${PLAN.mornings.map((m) => `${esc(m.date.slice(5))} ${m.time} – ${esc(m.why)}${m.left_out ? ' (left out)' : ''}`).join('<br>')}</div></details>` : ''}</div>
    <div style="font-size:13px;margin-bottom:6px"><b>Your Hive schedule now:</b> ${d.hive.length ? hiveText(d.hive) : 'not available'}</div>`;
  if (d.special) html += `<p style="margin:4px 0">🎉 ${esc(d.special)}</p>`;
  if (!d.days_seen) {
    html += `<p class="muted">No data for ${esc(d.plural)} yet – this fills in after the first one. Until then your Hive schedule runs as normal.</p>`;
  } else {
    html += `<div class="muted" style="font-size:13px">Based on ${d.days_seen} ${esc(d.days_seen === 1 ? d.plural.slice(0, -1) : d.plural)} · covers ${d.known_hours} of 24 h so far` +
      (d.known_hours >= 23 ? ` · warm for <b>${d.warm_hours} h</b> vs ${d.hive_hours} h on your Hive schedule` : '') + '</div>';
    if (d.compare && d.compare.plan_gbp != null) {
      const c = d.compare, diff = c.saved_gbp;
      html += `<div style="font-size:14px;margin-top:6px;padding:8px;border-radius:8px;background:var(--card2,#1b1f27)">🔥 Boiler on about <b>${c.plan_h} h</b> (£${c.plan_gbp.toFixed(2)}) with the plan vs <b>${c.hive_h} h</b> (£${c.hive_gbp.toFixed(2)}) on your Hive schedule` +
        (c.full ? ` – ${diff >= 0 ? `<b style="color:#5fd38d">saves £${diff.toFixed(2)}</b>` : `<b style="color:#ff8a3d">£${(-diff).toFixed(2)} more</b>`}` : ' <span class="muted">(part data – gaps copy Hive)</span>') +
        (c.hive_cold_min - c.plan_cold_min >= 15 ? `<div class="muted" style="font-size:12px;margin-top:2px">Also warmer when you're in: ${Math.round((c.hive_cold_min - c.plan_cold_min) / 6) / 10} h less time too cold</div>` : '') + '</div>';
    }
    html += d.blocks.map((b, bi) => `<div style="padding:8px 0;border-top:1px solid var(--line);margin-top:8px">
        <div class="row"><b>${b.from}–${b.to === '00:00' ? '24:00' : b.to}</b><span class="pill ${b.warm ? 'on' : ''}">${b.state === 'nodata' ? 'no data' : b.warm ? b.target + '°' : 'low ' + b.target + '°'}</span></div>
        ${b.state === 'warm' || b.state === 'low' ? `<div style="margin-top:4px">${whoLine(b, bi)}</div>` : ''}
        ${b.warm && (b.preheat_min || b.coast_min) ? `<div style="font-size:13px;margin-top:2px">🔥 Heating on ${b.heat_from}–${b.heat_to}</div>` : ''}
        <ul class="muted" style="font-size:13px;margin:4px 0 0 18px;padding:0">${b.why.map((w) => `<li>${esc(w)}</li>`).join('')}</ul></div>`).join('');
  }
  $('plan-day').innerHTML = html;
}
function fillFix() {
  if (!$('fix-person') || $('fix-person').options.length) return;
  $('fix-person').innerHTML = Object.keys(S.presence || {}).map((p) => `<option>${esc(p)}</option>`).join('');
  const days = [];
  for (let i = 0; i < 7; i++) { const d = new Date(Date.now() - i * 864e5); days.push([d.toISOString().slice(0, 10), i === 0 ? 'today' : i === 1 ? 'yesterday' : d.toLocaleDateString([], {weekday: 'short', day: 'numeric'})]); }
  $('fix-day').innerHTML = days.map(([v, l]) => `<option value="${v}">${l}</option>`).join('');
}
async function fixPresence() {
  const person = $('fix-person').value, home = $('fix-home').value === '1', t = $('fix-time').value, day = $('fix-day').value;
  if (!t) return toast('Pick a time');
  try {
    const r = await api('/api/presence/correct', {person, home, at: `${day} ${t}`});
    toast(`Corrected – ${person} ${home ? 'arrived' : 'left'} at ${t} (${r.minutes} min fixed)`);
    if (typeof loadRoutine === 'function') loadRoutine();
  } catch (e) { toast(e.message || 'Could not save'); }
}
async function loadWeekCheck(data) {
  let w = data;
  if (!w) { try { w = await api('/api/week/check'); } catch (_) { return; } }
  const people = Object.keys(w.days[0].people);
  setFold('week', w.confirmed ? 'Confirmed' : 'To check');
  $('week-check').innerHTML = `<p class="muted" style="font-size:13px">When each of you came and went this week. Right? One tap keeps the learning clean. Wrong? Use ⚙️ → Fix a mistake.</p>
    <table style="width:100%;font-size:13px;border-collapse:collapse"><tr><td></td>${people.map((p) => `<td class="muted">${esc(p)}</td>`).join('')}</tr>` +
    w.days.map((d) => `<tr style="border-top:1px solid var(--line)"><td style="padding:5px 0;white-space:nowrap"><b>${esc(d.label)}</b></td>${people.map((p) =>
      `<td style="padding:5px 4px">${d.people[p].length ? d.people[p].map(esc).join('<br>') : '<span class="muted">–</span>'}</td>`).join('')}</tr>`).join('') + '</table>' +
    (w.confirmed ? '<p class="ok" style="margin-top:8px">✓ Confirmed this week – thanks</p>'
      : `<button class="primary" style="margin-top:10px;width:100%" onclick="api('/api/week/confirm',{}).then((r)=>{loadWeekCheck(r);toast('Thanks – week confirmed')})">✓ All correct</button>`);
}
// ---------- PDF reports ----------
function renderReports(list) {
  setFold('reports', list.length ? `${list.length} report${list.length > 1 ? 's' : ''}` : 'first one on Monday');
  $('reports').innerHTML = list.length ? list.map((r) => `<a class="line" href="${r.url}" style="text-decoration:none;color:inherit"><span>📄</span><span style="flex:1">${r.kind === 'weekly' ? 'Week of' : 'Month of'} ${new Date(r.date).toLocaleDateString([], r.kind === 'weekly' ? {day: 'numeric', month: 'short', year: 'numeric'} : {month: 'long', year: 'numeric'})}</span><span class="muted">Open ›</span></a>`).join('')
    : '<p class="muted">No reports yet.</p>';
}
async function loadReports() { try { renderReports(await api('/api/reports')); } catch (_) {} }
async function makeReport(kind) {
  toast('Making the report…');
  try { const r = await api('/api/reports', {kind}); renderReports(r.reports); location.href = r.url; }
  catch (e) { toast(e.message || 'Could not make the report'); }
}

// ---------- tariff comparison ----------
async function loadTariffs() {
  let r;
  try { r = await api('/api/tariffs/compare'); } catch (_) { return; }
  $('peaksave').checked = !!r.peaksave;
  const st = r.state || {};
  if (st.state === 'running') { $('tf-msg').textContent = 'Checking every deal against your usage – takes a minute or two…'; setTimeout(loadTariffs, 5000); }
  else if (st.state === 'error') $('tf-msg').textContent = '⚠️ ' + (st.error || 'The check failed');
  else $('tf-msg').textContent = r.scan ? `Checked ${new Date(r.scan.made * 1000).toLocaleDateString([], {day: 'numeric', month: 'short'})} · based on ${r.scan.days} days of your use (${r.scan.from.slice(5)} to ${r.scan.to.slice(5)}), scaled to a year` : '';
  if (r.scan) renderTariffs(r.scan);
}
async function tariffHide(code, hide) {
  const r = await api('/api/tariffs/hide', {code, hide});
  if (r.scan) renderTariffs(r.scan);
}
async function tariffScan() { await api('/api/tariffs/compare', {}); loadTariffs(); }
function renderTariffs(s) {
  const c = s.current, cur = (c.elec || 0) + (c.gas || 0);
  const gbp = (v) => '£' + Math.round(v).toLocaleString();
  const diff = (v, base) => { const d = base - v; return d > 5 ? `<span class="ok">save ${gbp(d)}</span>` : d < -5 ? `<span class="muted">${gbp(-d)} more</span>` : '<span class="muted">about the same</span>'; };
  const ok = (l) => l.filter((x) => !x.blocked);
  const row = (x, base) => `<div class="line" style="display:block"><div class="row"><b style="font-size:14px">${esc(x.supplier)} · ${esc(x.name)}</b><span>${gbp(x.year)}</span></div>
    <div class="row muted" style="font-size:12px"><span>${esc(x.kind)}${x.rate ? ' · ' + (typeof x.rate === 'number' ? x.rate.toFixed(1) + 'p' : esc(x.rate)) : ''} · standing ${x.standing.toFixed(1)}p/day${x.fixed ? ' · fixed' + (x.term ? ` ${x.term} months` : '') : ' · variable'}${x.exit ? ` · exit fee £${x.exit.toFixed(0)}` : ''}</span><span>${diff(x.year, base)}</span></div>
    <button class="small" style="margin-top:4px;font-size:12px;padding:3px 8px" onclick="tariffHide('${esc(x.code)}', true)">✕ Can't get this one</button></div>`;
  const e = ok(s.elec), g = ok(s.gas);
  // best one-supplier dual fuel
  const dual = {};
  e.forEach((x) => { const d = dual[x.supplier] = dual[x.supplier] || {}; if (!d.e || x.year < d.e.year) d.e = x; });
  g.forEach((x) => { const d = dual[x.supplier] = dual[x.supplier] || {}; if (!d.g || x.year < d.g.year) d.g = x; });
  const duals = Object.entries(dual).filter(([, d]) => d.e && d.g).map(([sup, d]) => ({sup, total: d.e.year + d.g.year, d})).sort((a, b) => a.total - b.total);
  const best = duals[0];
  setFold('tariffs', best && cur - best.total > 20 ? `could save ~${gbp(cur - best.total)}/yr` : 'you\'re on a good deal');
  $('tf-out').innerHTML = `<div class="card" style="margin:10px 0"><div class="row"><b>Your British Gas deal</b><b>${gbp(cur)}/yr</b></div>
      <div class="muted" style="font-size:13px">Electricity ${gbp(c.elec)} · Gas ${c.gas ? gbp(c.gas) : '–'}${c.peaksave ? ' · includes PeakSave Sundays' : ''}</div></div>` +
    (duals.length ? '<h3 style="font-size:15px;margin:12px 0 4px">Best switch, one supplier for both</h3>' + duals.slice(0, 3).map((x) =>
      `<div class="line" style="display:block"><div class="row"><b>${esc(x.sup)}</b><span>${gbp(x.total)}/yr</span></div><div class="row muted" style="font-size:12px"><span>${esc(x.d.e.name)} + ${esc(x.d.g.name)}</span><span>${diff(x.total, cur)}</span></div></div>`).join('') : '') +
    '<h3 style="font-size:15px;margin:14px 0 4px">Electricity</h3>' + e.slice(0, 8).map((x) => row(x, c.elec)).join('') +
    (g.length ? '<h3 style="font-size:15px;margin:14px 0 4px">Gas</h3>' + g.slice(0, 6).map((x) => row(x, c.gas || 0)).join('') : '') +
    `<details style="margin-top:10px"><summary class="muted" style="font-size:13px">Not open to you (${s.elec.length - e.length + s.gas.length - g.length})</summary>` +
    s.elec.concat(s.gas).filter((x) => x.blocked).filter((x, i, a) => a.findIndex((y) => y.code === x.code) === i).map((x) => `<div class="muted" style="font-size:12px;padding:3px 0">${esc(x.supplier)} · ${esc(x.name)} – ${esc(x.blocked)}${x.hidden ? ` <a href="#" onclick="tariffHide('${esc(x.code)}', false);return false">show again</a>` : ''}</div>`).join('') + '</details>' +
    `<p class="muted" style="font-size:12px;margin-top:8px">Only deals anyone can sign up to directly are shown. If one still isn't open to you, tap <b>✕ Can't get this one</b> and it stays hidden. Half-hourly deals (like Agile) need your smart meter switched to half-hourly – the new supplier does that. Your British Gas fix may have an exit fee. A year is scaled up from the last 30 days, so winter months make it read high – compare the deals against each other rather than the exact £.</p>`;
}
async function loadComfort() {
  try {
    const c = await api('/api/comfort');
    const per = Object.entries(c.now.per_person).map(([p, e]) => `${esc(p)} ${e.temp}°${e.confident ? '' : ' (learning)'}`).join(' · ');
    setFold('comfort', Object.entries(c.now.per_person).map(([p, e]) => `${p} ${e.temp}°`).join(' · '));
    $('comfort-line').innerHTML = `Comfortable this ${esc(c.now.period)}: ${per}` + (c.now.who.length > 1 ? ` · together ${c.now.temp}°` : '');
    if ($('comfort-table')) {
      const periods = ['morning', 'day', 'evening', 'night'];
      $('comfort-table').innerHTML = `<table style="width:100%;font-size:14px;border-collapse:collapse"><tr><td></td>${periods.map((x) => `<td class="muted">${x}</td>`).join('')}</tr>` +
        Object.entries(c.now.per_person).map(([p, e]) => `<tr><td><b>${esc(p)}</b></td>${periods.map((x) => `<td>${e.by_period[x].temp}°<span class="muted" style="font-size:11px">${e.by_period[x].samples ? ' ·' + e.by_period[x].samples : ''}</span></td>`).join('')}</tr>`).join('') +
        '</table><p class="muted" style="font-size:12px">Small numbers = how many times it has learned from you in that part of the day. Tap 🥶/👍/🥵 on Home whenever it feels off (or right).</p>';
    }
  } catch (_) {}
}
async function setMode(mode) { S.heating = await api('/api/heating/mode', {mode}); render(); }

// ---------- history ----------
async function loadHistory(hours) {
  const rows = await api('/api/history?hours=' + hours);
  if (rows.length < 3) { $('chart').innerHTML = 'Collecting data – readings are saved every 5 minutes.'; return; }
  const W = 360, H = 200, P = 26;
  const t0 = rows[0].ts, t1 = rows[rows.length - 1].ts;
  const vals = rows.flatMap((r) => [r.indoor_temp, r.target_temp, r.outdoor_temp]).filter((v) => v != null);
  const lo = Math.floor(Math.min(...vals) - 1), hi = Math.ceil(Math.max(...vals) + 1);
  const x = (t) => P + (t - t0) / Math.max(1, t1 - t0) * (W - P - 4);
  const y = (v) => H - 18 - (v - lo) / (hi - lo) * (H - 28);
  const line = (key, color, dash) => {
    const pts = rows.filter((r) => r[key] != null).map((r) => `${x(r.ts).toFixed(1)},${y(r[key]).toFixed(1)}`);
    return pts.length ? `<polyline fill="none" stroke="${color}" stroke-width="2" ${dash ? 'stroke-dasharray="4 3"' : ''} points="${pts.join(' ')}"/>` : '';
  };
  let bars = '';
  rows.forEach((r, i) => {
    if (r.boiler_on && rows[i + 1]) bars += `<rect x="${x(r.ts)}" y="8" width="${Math.max(1, x(rows[i + 1].ts) - x(r.ts))}" height="${H - 26}" fill="rgba(255,138,61,.18)"/>`;
  });
  let grid = '';
  for (let v = lo; v <= hi; v += Math.max(1, Math.round((hi - lo) / 5))) {
    grid += `<line x1="${P}" x2="${W}" y1="${y(v)}" y2="${y(v)}" stroke="#2a2e38"/><text x="2" y="${y(v) + 4}" fill="#9aa1ad" font-size="10">${v}°</text>`;
  }
  const fmt = (ts) => new Date(ts * 1000).toLocaleString('en-GB',
    hours > 24 * 60 ? {month: 'short', year: 'numeric'} : hours > 24 ? {weekday: 'short', day: 'numeric', month: 'short'} : {hour: '2-digit', minute: '2-digit'});
  grid += `<text x="${P}" y="${H - 2}" fill="#9aa1ad" font-size="10">${fmt(t0)}</text><text x="${W - 4}" y="${H - 2}" fill="#9aa1ad" font-size="10" text-anchor="end">${fmt(t1)}</text>`;
  $('chart').innerHTML = `<svg class="chart" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">${bars}${grid}${line('target_temp', '#777', true)}${line('outdoor_temp', '#4da3ff')}${line('indoor_temp', '#ff8a3d')}</svg>`;
  let on = 0;
  rows.forEach((r, i) => { if (r.boiler_on && rows[i + 1]) on += rows[i + 1].ts - r.ts; });
  $('boiler-hours').textContent = rows.some((r) => r.boiler_on != null)
    ? `Boiler ran for about ${(on / 3600).toFixed(1)} hours (since this app started recording).` : '';
  const im = await api('/api/history/import');
  const when = (ts) => new Date(ts * 1000).toLocaleDateString('en-GB', {month: 'long', year: 'numeric'});
  $('import-status').textContent = im.error && !im.count ? `Couldn't import Hive's past history: ${im.error}`
    : im.count ? `Imported ${im.count.toLocaleString()} past readings from Hive, back to ${when(im.oldest)}${im.done ? '' : ' (still importing…)'}.`
    : 'Importing your past Hive history…';
}

function heatmap(grid, days, color) {
  const cw = 13, ch = 13, L = 30, T = 14, W = L + 24 * cw, H = T + 7 * ch + 2;
  let cells = '';
  grid.forEach((row, d) => row.forEach((v, h) => {
    const fill = v == null ? '#1f232b' : color.replace('A', (0.12 + 0.88 * v).toFixed(2));
    cells += `<rect x="${L + h * cw}" y="${T + d * ch}" width="${cw - 1.5}" height="${ch - 1.5}" rx="2" fill="${fill}"><title>${days[d]} ${String(h).padStart(2, '0')}:00 – ${v == null ? 'no data' : Math.round(v * 100) + '%'}</title></rect>`;
  }));
  let labels = days.map((d, i) => `<text x="0" y="${T + i * ch + 10}" fill="#9aa1ad" font-size="9">${d}</text>`).join('');
  for (const h of [0, 6, 12, 18]) labels += `<text x="${L + h * cw}" y="10" fill="#9aa1ad" font-size="9">${String(h).padStart(2, '0')}</text>`;
  return `<svg viewBox="0 0 ${W} ${H}" style="width:100%;display:block;margin:6px 0 4px">${labels}${cells}</svg>`;
}

async function loadRoutine() {
  const r = await api('/api/routine');
  const c = r.collected;
  $('routine-meta').textContent = c.since
    ? `Collecting since ${new Date(c.since * 1000).toLocaleDateString('en-GB', {day: 'numeric', month: 'short'})}: ${c.readings} readings and ${c.presence_events} arrivals/departures so far.`
    : 'No data yet.';
  const block = (title, lines, grid, color) => `<div style="margin:12px 0 4px"><b>${esc(title)}</b></div>` +
    lines.map((l) => `<div class="muted">${esc(l)}</div>`).join('') + heatmap(grid, r.days, color);
  $('routine').innerHTML =
    r.people.map((p) => block(`${p.name} – at home`, p.summary, p.grid, 'rgba(62,207,142,A)')).join('') +
    block('Flat empty (no phones home, no lights on)', r.empty.summary, r.empty.grid, 'rgba(77,163,255,A)') +
    block('Heating on (boiler firing)', r.heating.summary, r.heating.grid, 'rgba(255,138,61,A)');
}

async function loadEvents() {
  const ev = await api('/api/events');
  $('events').innerHTML = ev.length ? ev.map((e) => {
    let d = e.detail; try { const j = JSON.parse(d); d = Object.entries(j).map(([k, v]) => `${k}: ${v}`).join(', '); } catch (_) {}
    return `<div style="padding:4px 0"><span class="muted">${ago(e.ts)}</span> · ${esc(e.kind)} · ${esc(d)}</div>`;
  }).join('') : 'Nothing yet.';
}

// ---------- setup ----------
function whereabouts(name, p) {
  const l = (S.locations || {})[name];
  if (p.home || !l || l.at_home || l.age_min > 120) return '';
  return l.eta_min ? ` <span class="muted">· ${l.miles} mi · home in ~${l.eta_min} min</span>` : ` <span class="muted">· ${l.miles} mi away</span>`;
}
async function loadSetup() {
  const s = await api('/api/setup');
  $('hive-done').style.display = s.hive_configured ? 'block' : 'none';
  $('bright-done').style.display = s.bright_configured ? 'block' : 'none';
  $('cl-done').style.display = s.connectlife_configured ? 'block' : 'none';

  $('cl-form').style.display = s.connectlife_configured ? 'none' : 'block';
  $('bright-form').style.display = s.bright_configured ? 'none' : 'block';
  $('hive-form').style.display = s.hive_configured ? 'none' : 'block';
  if (s.hive_configured) loadZones();
  $('tuya-done').style.display = s.tuya_configured ? 'block' : 'none';
  $('hooks').innerHTML = Object.entries(s.webhooks).map(([p, u]) =>
    `<b>${esc(p)}</b><div class="muted">Arrive</div><div class="url">${esc(u.arrive)}</div><div class="muted">Leave</div><div class="url">${esc(u.leave)}</div>`).join('');

  if ($('owntracks')) $('owntracks').innerHTML = Object.entries(s.owntracks).map(([p, u]) =>
    `<b>${esc(p)}'s iPhone</b><div class="url">${esc(u)}</div>`).join('');
}

async function loadVersion() {
  const v = await api('/api/version');
  const st = v.status && v.status.checked ? ` · last checked ${ago(v.status.checked)} (${v.status.result})` : '';
  $('version').textContent = `Version ${v.commit}${st}`;
  return v;
}

async function copyDiag() {
  const r = await fetch('/api/diagnostics', {credentials: 'same-origin'});
  const text = await r.text();
  const el = $('diag'); el.textContent = text; el.style.display = 'block';
  try { await navigator.clipboard.writeText(text); toast('Copied – paste it into your chat with Claude'); }
  catch (_) { toast('Press and hold the text to copy it'); }
}
async function checkUpdates() {
  const btn = $('update-btn'); btn.disabled = true;
  const before = (await api('/api/update', {})).commit;
  $('update-msg').textContent = 'Checking GitHub…';
  const started = Math.floor(Date.now() / 1000) - 5;
  for (let i = 0; i < 40; i++) {           // up to ~2 minutes (installing new packages can take a while)
    await new Promise((r) => setTimeout(r, 3000));
    let v;
    try { v = await (await fetch('/api/version')).json(); } catch (_) { $('update-msg').textContent = 'Restarting with the new version…'; continue; }
    if (v.commit && v.commit !== before) { $('update-msg').textContent = `Updated to ${v.commit} – reloading`; setTimeout(() => location.reload(), 1200); return; }
    if (v.status && v.status.checked >= started && v.status.result !== 'Updated') {
      $('update-msg').textContent = v.status.result; btn.disabled = false; loadVersion(); return;
    }
  }
  $('update-msg').textContent = 'No answer yet – try again in a minute.'; btn.disabled = false;
}

async function loadZones() {
  const zs = await api('/api/setup/hive/zones');
  $('hive-zones').innerHTML = zs.length ? zs.map((z) => `<div class="device row">
      <div><b>${z.chosen ? '✓ ' : ''}${esc(z.name)}${z.home ? ' · ' + esc(z.home) : ''}</b><div class="muted">${z.indoor_temp ?? '–'}° now · target ${z.target_temp ?? '–'}° · ${esc(z.mode || '')}${z.online ? '' : ' · OFFLINE'}${z.group ? ' · group' : ''}</div></div>
      ${z.chosen ? '' : `<button class="small" onclick="pickZone('${z.id}')">Use this</button>`}</div>`).join('') : 'No thermostats found.';
}
async function pickZone(id) { await api('/api/setup/hive/zone', {id}); await loadZones(); await api('/api/refresh', {}); load(); toast('Thermostat updated'); }

// ---------- energy ----------
let energyDays = 30;
const gbp = (v) => '£' + Number(v).toLocaleString('en-GB', {minimumFractionDigits: 0, maximumFractionDigits: 0});
const pct = (v) => Math.round(v * 100) + '%';

async function loadEnergy(days) {
  energyDays = days || energyDays;
  const e = await api('/api/energy?days=' + energyDays);
  $('energy-none').style.display = e.bright_configured ? 'none' : 'block';
  $('energy-ok').style.display = e.bright_configured ? 'block' : 'none';
  if (!e.bright_configured) return;
  const fmtD = (ts) => new Date(ts * 1000).toLocaleDateString('en-GB', {weekday: 'short', day: 'numeric', month: 'short'});
  const behindDays = e.latest ? Math.floor((Date.now() / 1000 - e.latest) / 86400) : null;
  $('energy-meta').innerHTML = (e.error ? 'Last fetch failed: ' + esc(e.error) + '. ' : '') +
    (!e.latest ? 'No meter data yet – Bright can take a day or two to fill in.'
      : behindDays > 2
        ? `⚠️ Bright only has your meter data up to <b>${fmtD(e.latest)}</b> (${behindDays} days ago), so this shows the ${energyDays} days up to then. ` +
          `Bright usually fills gaps in by itself within a few days – if it hasn't by the weekend, email support@glowmarkt.com and ask for a manual data pull.`
        : `Meter data up to ${fmtD(e.latest)}. Smart meter data usually runs about a day behind.`) +
    (e.first ? ` History starts ${fmtD(e.first)}.` : '');
  const el = e.electricity;
  if (el && el.total_kwh < 5) {
    $('e7-verdict').textContent = 'Not enough data yet for a reliable answer.';
    $('e7-detail').textContent = `Only ${el.total_kwh} kWh recorded in this period – check back once Bright has a couple of weeks.`;
    $('baseload').textContent = ''; $('profile-chart').textContent = '';
  } else if (el) {
    const saving = el.per_year_single - el.per_year_e7;
    $('e7-verdict').innerHTML = saving >= 0
      ? `✅ Economy 7 is cheaper for you – about <b>${gbp(saving)}/year</b>`
      : `⚠️ A single-rate tariff would be cheaper – about <b>${gbp(-saving)}/year</b>`;
    $('e7-detail').innerHTML = `${pct(el.night_share)} of your electricity is used in the cheap hours` +
      (el.breakeven_share != null ? ` (you need more than ${pct(el.breakeven_share)} for Economy 7 to pay off at these prices).` : '.') +
      (el.days_covered < 14 ? `<br><b>Only ${el.days_covered} days of data – treat this as a rough guide for now.</b>` : '') +
      `<br>${el.days_covered} days of data: ${el.total_kwh} kWh · Economy 7 ${gbp(el.cost_e7)} vs single rate ${gbp(el.cost_single)} (incl. standing charges).` +
      `<br><span style="font-size:12px">Based on the prices in Settings → Tariff – check they match your bill.</span>`;
    $('baseload').innerHTML = `<div class="big" style="font-size:36px">${el.baseload_w} W</div>
      <div class="muted">is running all the time (fridge, router, standby…). That's roughly <b>${gbp(el.baseload_cost_year)}/year</b>.
      Under 100 W is good for a flat; anything much higher is worth hunting down with a smart plug.</div>`;
    drawProfile(el.profile, e.tariff);
  } else {
    $('e7-verdict').textContent = 'Waiting for electricity data…'; $('e7-detail').textContent = ''; $('baseload').textContent = '';
    $('profile-chart').textContent = '';
  }
  drawDaily(e.daily);
  const t = e.tariff, c = e.contract || {};
  const cf = c.confirmed || {};
  const label = {fixed: cf.type ? '🔒 Fixed tariff' : '🔒 Looks like a fixed tariff', variable: cf.type ? '📈 Variable tariff' : '📈 Looks like a variable tariff (follows the price cap)', unknown: '❔ Fixed or variable: not known yet'}[c.type] || '';
  const yes = (what, value, text) => `<button class="small" onclick="confirmContract('${what}','${value || ''}')">${text}</button>`;
  const done = (when) => `<span class="ok" style="font-size:13px">✓ confirmed by you</span>`;
  $('prices').innerHTML = `Electricity: day <b>${t.day_rate}p</b> · night <b>${t.night_rate}p</b> · standing <b>${t.e7_standing}p/day</b><br>
    Gas: <b>${t.gas_rate}p</b> · standing <b>${t.gas_standing}p/day</b>
    <div class="wrap" style="margin-top:6px">${cf.prices ? done() : yes('prices', '', '✅ Prices match my bill') + `<button class="small" onclick="showTab('setup')">✏️ Not right</button>`}</div>
    <div class="muted" style="margin-top:6px">${e.tariff_checked ? 'Read from your meter, last checked ' + new Date(e.tariff_checked).toLocaleDateString('en-GB') + '.' : 'Not read from your meter yet.'}</div>
    <div style="margin-top:10px">${label}</div><div class="muted">${esc(c.why || '')}</div>
    <div class="wrap" style="margin-top:6px">${cf.type ? done() : (c.type === 'fixed' ? yes('type', 'fixed', '✅ Yes, it\'s fixed') + yes('type', 'variable', 'No, variable') : c.type === 'variable' ? yes('type', 'variable', '✅ Yes, variable') + yes('type', 'fixed', 'No, fixed') : yes('type', 'fixed', 'It\'s fixed') + yes('type', 'variable', 'It\'s variable'))}</div>` +
    (c.start ? `<div style="margin-top:8px">Started <b>${new Date(c.start).toLocaleDateString('en-GB', {day: 'numeric', month: 'short', year: 'numeric'})}</b>
      <span class="muted">(${c.start_source === 'meter' ? 'from your meter' : c.start_source === 'price change' ? 'when your prices last changed' : 'when this app first saw these prices'})</span></div>` : '') +
    (c.likely_end ? `<div>Likely ends <b>${new Date(c.likely_end).toLocaleDateString('en-GB', {month: 'long', year: 'numeric'})}</b>
      <span class="muted">${c.end_confirmed || cf.end ? '' : "(12-month fix – confirmed automatically the day British Gas changes your prices; you'll get a reminder ~7 weeks before)"}</span></div>
      <div class="wrap" style="margin-top:6px">${cf.end ? done() : yes('end', '', '✅ End date is right') +
        `<button class="small" onclick="$('end-pick').style.display='flex'">Different date</button>`}</div>
      <div id="end-pick" class="wrap" style="display:none;margin-top:6px;align-items:center">
        <input type="date" id="end-date" style="width:auto;margin:0" value="${c.likely_end}">
        <button class="small primary" onclick="saveEndDate()">Save date</button>
        <button class="small" onclick="$('end-pick').style.display='none'">Cancel</button></div>` : '') +
    (cf.prices || cf.type || cf.end ? `<div style="margin-top:8px"><button class="small" onclick="confirmContract('reset')">Undo confirmations</button></div>` : '') +
    ((e.tariff_history || []).length > 1 ? `<div class="muted" style="margin-top:8px">Price changes: ` +
      e.tariff_history.map((h) => `${new Date(h.date).toLocaleDateString('en-GB')}: day ${h.day_rate ?? '–'}p / night ${h.night_rate ?? '–'}p`).join(' · ') + '</div>' : '');
}

function drawDaily(daily) {
  if (!daily.length) { $('daily-chart').textContent = 'No data yet.'; return; }
  const W = 360, H = 170, P = 26, n = daily.length;
  const max = Math.max(...daily.map((d) => Math.max(d.electricity, d.gas)), 1);
  const bw = (W - P) / n;
  let bars = '';
  daily.forEach((d, i) => {
    const x = P + i * bw;
    const he = d.electricity / max * (H - 30), hg = d.gas / max * (H - 30);
    bars += `<rect x="${x}" y="${H - 18 - hg}" width="${Math.max(1, bw * 0.45)}" height="${hg}" fill="#ff8a3d"><title>${d.date} gas ${d.gas} kWh</title></rect>`;
    bars += `<rect x="${x + bw * 0.45}" y="${H - 18 - he}" width="${Math.max(1, bw * 0.45)}" height="${he}" fill="#4da3ff"><title>${d.date} electricity ${d.electricity} kWh</title></rect>`;
  });
  const fmt = (s) => new Date(s).toLocaleDateString('en-GB', {day: 'numeric', month: 'short'});
  const axis = `<text x="2" y="14" fill="#9aa1ad" font-size="10">${Math.round(max)} kWh</text>
    <text x="${P}" y="${H - 2}" fill="#9aa1ad" font-size="10">${fmt(daily[0].date)}</text>
    <text x="${W - 2}" y="${H - 2}" fill="#9aa1ad" font-size="10" text-anchor="end">${fmt(daily[n - 1].date)}</text>`;
  $('daily-chart').innerHTML = `<svg class="chart" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">${axis}${bars}</svg>`;
}

function drawProfile(profile, t) {
  const W = 360, H = 150, P = 26;
  const max = Math.max(...profile, 0.05);
  const bw = (W - P) / 48;
  // Economy 7 window is in GMT; shift to local time for display.
  const off = -new Date().getTimezoneOffset() / 30;  // half-hours ahead of GMT
  const toSlot = (hm) => { const [h, m] = hm.split(':').map(Number); return ((h * 2 + Math.floor(m / 30) + off) % 48 + 48) % 48; };
  const s0 = toSlot(t.night_start), s1 = toSlot(t.night_end);
  let shade = '';
  for (let i = 0; i < 48; i++) {
    const inN = s0 < s1 ? (i >= s0 && i < s1) : (i >= s0 || i < s1);
    if (inN) shade += `<rect x="${P + i * bw}" y="6" width="${bw}" height="${H - 24}" fill="rgba(77,163,255,.12)"/>`;
  }
  const bars = profile.map((v, i) => `<rect x="${P + i * bw + 1}" y="${H - 18 - v / max * (H - 30)}" width="${bw - 2}" height="${v / max * (H - 30)}" fill="#4da3ff"/>`).join('');
  let labels = '';
  for (const h of [0, 6, 12, 18]) labels += `<text x="${P + h * 2 * bw}" y="${H - 2}" fill="#9aa1ad" font-size="10">${String(h).padStart(2, '0')}:00</text>`;
  labels += `<text x="2" y="14" fill="#9aa1ad" font-size="10">${max.toFixed(2)} kWh</text>`;
  $('profile-chart').innerHTML = `<svg class="chart" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">${shade}${bars}${labels}</svg>`;
}

async function syncEnergy() {
  toast('Fetching from Bright…');
  const r = await api('/api/energy/sync', {});
  toast(r.error ? 'Bright: ' + r.error : 'Up to date');
  loadEnergy();
}

async function loadRouter() {
  const r = await api('/api/router');
  $('router-cron').textContent = r.cron;
  $('router-status').innerHTML = r.active
    ? `✅ Router reporting – last update ${ago(r.last_report)}.` + (r.streaming.length ? ` Streaming now: ${esc(r.streaming.join(', '))}.` : '')
    : r.last_report ? `⚠️ No report from the router for ${ago(r.last_report).replace(' ago', '')} – check the scheduled task.` : 'Not set up yet.';
  $('router-setup').style.display = r.active ? 'none' : 'block';
  if (!r.devices.length) { $('router-devices').innerHTML = ''; return; }
  const opts = [['', '— not set —'], ...r.people.map((p) => ['person:' + p, p + "'s phone"]), ...r.people.map((p) => ['tablet:' + p, p + "'s iPad / tablet"]),
    ['streamer', 'Living room Fire Stick / TV'], ['kids_tv', "Kids' Fire Stick"], ['kids', "Kids' tablet / console"], ['ignore', 'Ignore']];
  const GROUPS = [['Phones', (x) => x.startsWith('person:')], ["Adults' iPads & tablets", (x) => x.startsWith('tablet:')], ['Living room TV', (x) => x === 'streamer'],
    ["Kids' Fire Sticks", (x) => x === 'kids_tv'], ["Kids' tablets & consoles", (x) => x === 'kids'], ['Not set yet', (x) => x === ''], ['Ignored', (x) => x === 'ignore']];
  const dev = (d) => `<div class="device row" style="gap:8px">
      <div style="min-width:0"><b>${esc(d.name || 'Unnamed device')}</b><div class="muted" style="font-size:12px">${d.wired ? '🔌 wired · ' : ''}${esc(d.mac)} · ${d.seen_ago < 120 ? 'online' : 'seen ' + ago(Date.now() / 1000 - d.seen_ago)}${d.kbps > 50 ? ' · ' + d.kbps + ' kbit/s' : ''}</div></div>
      <select onchange="setRouterRole('${d.mac}', this.value)" style="font:inherit;background:#11141a;color:var(--text);border:1px solid var(--line);border-radius:8px;padding:6px">
        ${opts.map(([v, l]) => `<option value="${v}" ${d.role === v ? 'selected' : ''}>${l}</option>`).join('')}</select></div>`;
  const list = r.devices.slice(0, 60);
  $('router-devices').innerHTML = `<p class="muted" style="margin-bottom:4px">Devices on your network (Wi-Fi and wired), grouped by what they're set as. Change any that are wrong – it moves to the right group next time this opens.</p>` +
    GROUPS.map(([title, test]) => { const g = list.filter((d) => test(d.role)); return g.length ? `<div class="muted" style="font-size:12px;margin:12px 0 2px;text-transform:uppercase;letter-spacing:.04em">${esc(title)} (${g.length})</div>` + g.map(dev).join('') : ''; }).join('');
}
async function setRouterRole(mac, role) { await api('/api/router/role', {mac, role}); toast('Saved'); loadRouter(); }

async function saveEndDate() {
  const v = $('end-date').value;
  if (!v) { toast('Pick a date first'); return; }
  if (new Date(v) < new Date(new Date().toDateString())) { toast('That date is in the past – pick when your fix ends'); return; }
  await confirmContract('end', v);
}

async function confirmContract(what, value) {
  await api('/api/contract/confirm', {what, value: value || ''});
  toast('Thanks – saved'); loadEnergy();
}

// ---------- notifications ----------
function b64ToBytes(b64) {
  const pad = '='.repeat((4 - b64.length % 4) % 4);
  const raw = atob((b64 + pad).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from([...raw].map((c) => c.charCodeAt(0)));
}
async function loadPush() {
  const info = await api('/api/push');
  const standalone = window.navigator.standalone || matchMedia('(display-mode: standalone)').matches;
  const supported = 'serviceWorker' in navigator && 'PushManager' in window;
  let subscribed = false;
  if (supported) {
    const reg = await navigator.serviceWorker.ready;
    subscribed = !!(await reg.pushManager.getSubscription());
  }
  $('push-status').innerHTML = !supported || !standalone
    ? 'On iPhone, notifications only work from the home-screen app: in Safari tap Share → <b>Add to Home Screen</b>, open it from the new icon, then come back here.'
    : subscribed ? `✅ Notifications are on for this phone (${info.devices} phone${info.devices === 1 ? '' : 's'} in total).` : 'Tap below and allow notifications.';
  $('push-btn').style.display = supported && standalone && !subscribed ? 'inline-block' : 'none';
  $('push-settings').innerHTML = Object.entries(info.types).map(([k, label]) =>
    `<label class="row" style="padding:6px 0"><span>${esc(label)}</span><input type="checkbox" style="width:auto" ${info.settings[k] ? 'checked' : ''} onchange="api('/api/push/settings',{kind:'${k}',on:this.checked})"></label>`).join('') +
    (subscribed ? `<div class="wrap" style="margin-top:8px"><button class="small" onclick="testPush()">Send a test</button>
      <button class="small" onclick="resetPush()">Reset notifications</button></div><p class="muted" id="push-result" style="font-size:13px"></p>` : '');
  if (info.last && $('push-result')) showPushResult(info.last.results, info.last.ts);
}
function showPushResult(results, ts) {
  const el = $('push-result'); if (!el) return;
  if (!results.length) { el.textContent = 'No phones subscribed – tap Reset, then turn notifications on again.'; return; }
  el.innerHTML = results.map((r, i) => r.ok ? `Phone ${i + 1}: sent ✅ (Apple accepted it)` : `Phone ${i + 1}: failed ❌ ${r.status || ''} ${esc(r.error)}`).join('<br>') +
    (ts ? `<br><span style="font-size:11px">${ago(ts)}</span>` : '');
}
async function testPush() {
  const r = await api('/api/push/test', {});
  showPushResult(r.results);
  toast(r.results.some((x) => x.ok) ? 'Sent – it should arrive in a few seconds' : 'Not delivered – see the message below');
}
async function resetPush() {
  const reg = await navigator.serviceWorker.ready;
  const sub = await reg.pushManager.getSubscription();
  if (sub) await sub.unsubscribe();
  await api('/api/push/reset', {});
  toast('Reset – now tap Turn on notifications'); loadPush();
}
async function enablePush() {
  try {
    const perm = await Notification.requestPermission();
    if (perm !== 'granted') { toast('Notifications were not allowed'); return; }
    const info = await api('/api/push');
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.subscribe({userVisibleOnly: true, applicationServerKey: b64ToBytes(info.public_key)});
    await api('/api/push/subscribe', {...sub.toJSON(), person: me(), simple: isSimple()});
    toast('Notifications on'); loadPush();
  } catch (e) { toast('Could not turn on notifications: ' + e.message); }
}

// ---------- learning health ----------
async function loadLearning() {
  const l = await api('/api/learning');
  const pct = Math.min(100, Math.round(l.days / l.target_days * 100));
  const bad = l.checks.filter((c) => !c.ok);
  $('learning').innerHTML = `<div class="row"><b style="font-size:17px">Learning · day ${Math.min(Math.floor(l.days) + 1, l.target_days)} of ${l.target_days}</b><span class="muted">${pct}%</span></div>
    <div style="height:8px;background:var(--line);border-radius:4px;margin:8px 0 8px"><div style="height:8px;width:${pct}%;background:var(--warm);border-radius:4px"></div></div>
    <details><summary class="muted" style="font-size:13px">${bad.length ? `⚠️ ${bad.length} data source${bad.length > 1 ? 's' : ''} need attention` : `✅ Data coming in from all ${l.checks.length} sources`} – this is the data arriving, not what's learned yet</summary>` +
    l.checks.map((c) => `<div style="padding:3px 0;font-size:13px">${c.ok ? '✅' : '⚠️'} ${esc(c.name)} <span class="muted">– ${esc(c.detail)}</span></div>`).join('') + '</details>';
}

// ---------- monthly report ----------
async function loadReport() {
  const r = await api('/api/report');
  const row = (label, a, b, fmt) => `<div class="row" style="padding:4px 0"><span class="muted">${label}</span><span>${fmt(a)} <span class="muted" style="font-size:12px">(last month ${fmt(b)})</span></span></div>`;
  const gbp2 = (v) => v ? '£' + v.toFixed(2) : '–';
  const kwh = (v) => v ? v.toFixed(0) + ' kWh' : '–';
  const hrs = (v) => v ? v.toFixed(0) + ' h' : '–';
  const t = r.this, l = r.last;
  $('report').innerHTML = `<div style="margin-bottom:6px"><b>${esc(t.label)}</b> <span class="muted" style="font-size:12px">· ${t.days_of_meter_data} days of meter data</span></div>` +
    row('Electricity', t.electricity_cost, l.electricity_cost, gbp2) + row('', t.electricity_kwh, l.electricity_kwh, kwh) +
    row('Gas', t.gas_cost, l.gas_cost, gbp2) + row('', t.gas_kwh, l.gas_kwh, kwh) +
    row('Boiler ran', t.boiler_hours, l.boiler_hours, hrs) + row('…with nobody home', t.heating_empty_hours, l.heating_empty_hours, hrs) +
    '<p class="muted" style="font-size:12px;margin-top:6px">Costs include standing charges, at your current prices. A full report is sent on the 1st of each month if notifications are on.</p>';
}

async function stStart() {
  $('st-msg').textContent = '';
  try {
    const r = await api('/api/setup/smartthings', {token: $('st-pat').value});
    $('st-link').href = r.url; $('st-approve').style.display = 'block';
  } catch (e) { $('st-msg').textContent = e.message; }
}

async function clLogin() {
  $('cl-msg').textContent = 'Connecting…';
  try {
    const r = await api('/api/setup/connectlife', {username: $('cl-user').value, password: $('cl-pass').value});
    $('cl-msg').textContent = '';
    toast(`ConnectLife connected – ${r.appliances.length} appliance(s) found`);
    loadSetup();
  } catch (e) { $('cl-msg').textContent = e.message; }
}

async function loadOverview() {
  const o = await api('/api/devices/overview');
  const pill = (txt, cls) => `<span class="pill ${cls || ''}">${txt}</span>`;
  const seen = (d) => d.online ? 'connected now' : 'last seen ' + ago(Date.now() / 1000 - d.seen_ago);
  const row = (name, sub, right) => `<div class="device row"><div style="min-width:0"><b>${esc(name)}</b><div class="muted" style="font-size:13px">${sub}</div></div>${right}</div>`;

  // Phones (presence)
  $('phones-card').style.display = o.phones.length || o.people_without_phone.length ? 'block' : 'none';
  $('phones').innerHTML = o.phones.map((p) => row(`${p.person}'s phone`, `${esc(p.name || p.mac)} · ${seen(p)}`,
      p.home ? pill('home', 'home') : pill('out', 'away'))).join('') +
    o.people_without_phone.map((p) => row(`${p}'s phone`, 'Not linked yet – set it in ⚙️ → Router when they\'re home', pill('—'))).join('');

  // Heating
  const h = o.heating;
  $('heat-dev-card').style.display = h && h.connected ? 'block' : 'none';
  if (h && h.connected) $('heat-dev').innerHTML = row(`Hive thermostat${h.zone_name ? ' · ' + esc(h.zone_name) : ''}`,
    `${h.indoor_temp ?? '–'}° now · target ${h.target_temp ?? '–'}° · ${esc(h.mode || '')}${h.online === false ? ' · OFFLINE' : ''}`,
    h.boiler_on ? pill('🔥 heating', 'on') : pill('idle'));

  // Fire Sticks
  $('tv-card').style.display = o.streamers.length ? 'block' : 'none';
  $('tv-devs').innerHTML = o.streamers.map((d) => row(d.name || 'Fire Stick', `${seen(d)}${d.kbps > 50 ? ' · ' + (d.kbps / 1000).toFixed(1) + ' Mbit/s' : ''}`,
    d.streaming ? pill('▶ streaming', 'on') : d.online ? pill('idle') : pill('off', 'away'))).join('');

  // Adults' tablets (shown, but not used)
  $('tablets-card').style.display = o.tablets.length ? 'block' : 'none';
  $('tablets').innerHTML = o.tablets.map((d) => row(`${d.person}'s iPad / tablet`, `${esc(d.name || d.mac)} · ${seen(d)}`, pill('not used'))).join('');

  // Kids' devices: Fire Sticks and tablets
  const kidsAll = (o.kids_tv || []).length + o.kids.length;
  $('kids-dev-card').style.display = kidsAll ? 'block' : 'none';
  const kidRow = (d, what) => row(d.name || what, `${what} · ${seen(d)}`, d.in_use ? pill('in use', 'on') : d.online ? pill('idle') : pill('off', 'away'));
  $('kids-devs').innerHTML =
    ((o.kids_tv || []).length ? `<div class="muted" style="font-size:12px;margin:6px 0 2px">FIRE STICKS</div>` + o.kids_tv.map((d) => kidRow(d, "Kids' Fire Stick")).join('') : '') +
    (o.kids.length ? `<div class="muted" style="font-size:12px;margin:8px 0 2px">TABLETS &amp; CONSOLES</div>` + o.kids.map((d) => kidRow(d, "Kids' tablet / console")).join('') : '');

  // Everything else on the Wi-Fi
  $('other-card').style.display = o.other_wifi.length ? 'block' : 'none';
  $('other-devs').innerHTML = `<details><summary class="muted">${o.other_wifi.length} device${o.other_wifi.length === 1 ? '' : 's'}</summary>` +
    o.other_wifi.map((d) => row(d.name || 'Unnamed device', `${esc(d.mac)} · ${seen(d)}`, d.role === 'ignore' ? pill('ignored') : pill(d.online ? 'online' : 'offline'))).join('') + '</details>';
}

async function loadAppliances(refresh) {
  const r = await api('/api/appliances' + (refresh ? '?refresh=true' : ''));
  $('appl-card').style.display = r.configured ? 'block' : 'none';
  if (!r.configured) return;
  $('appliances').innerHTML = (r.error ? `<p class="err">${esc(r.error)}</p>` : '') +
    (r.appliances.length ? r.appliances.map((a) => {
      const fields = Object.entries(a.status || {});
      const changing = (a.changing || []).map((k) => `${esc(k)} = ${esc(a.status[k])}`).join('<br>');
      const w = a.wash || {};
      const pill = w.running ? `${w.drying ? 'drying' : 'washing'}${w.remaining_min != null ? ' · ' + w.remaining_min + ' min left' : ''}` : (a.offline ? 'off' : 'idle');
      const fin = w.running && w.finish_ts ? `<div style="margin-top:4px">Finishes about <b>${new Date(w.finish_ts * 1000).toLocaleTimeString([], {hour: '2-digit', minute: '2-digit'})}</b></div>` : '';
      const sm = r.summary && r.summary.runs ? `<div class="muted" style="font-size:13px;margin-top:4px">Last 30 days: ${r.summary.runs} washes (${r.summary.dried} with drying) · ${r.summary.day_runs} on the day rate</div>` : '';
      return `<div class="device"><div class="row"><b>🧺 ${esc(a.name)}</b><span class="pill ${w.running ? 'on' : ''}">${pill}</span></div>${fin}${sm}
        <div class="muted">${esc(a.type || '')} · ${fields.length} readings · updated ${ago(a.updated)}</div>
        ${changing ? `<details style="margin-top:6px"><summary class="muted">Changed recently</summary><div class="muted">${changing}</div></details>` : ''}
        <details style="margin-top:6px"><summary class="muted">Everything it reports</summary><div class="url">${fields.map(([k, v]) => `${esc(k)}: ${esc(v)}`).join('<br>')}</div></details></div>`;
    }).join('') : '<p class="muted">No appliances found on this ConnectLife account.</p>') +
    `<button class="small" style="margin-top:8px" onclick="loadAppliances(true)">↻ Refresh</button>`;
}

async function brightLogin() {
  $('bright-msg').textContent = '';
  try {
    await api('/api/setup/bright', {username: $('bright-user').value, password: $('bright-pass').value});
    toast('Bright connected – downloading your history in the background');
    loadSetup();
  } catch (e) { $('bright-msg').textContent = e.message; }
}

const TARIFF_FIELDS = [
  ['day_rate', 'Economy 7 day rate (p/kWh)'], ['night_rate', 'Economy 7 night rate (p/kWh)'],
  ['e7_standing', 'Economy 7 standing charge (p/day)'], ['night_start', 'Cheap hours start (GMT, e.g. 00:30)'],
  ['night_end', 'Cheap hours end (GMT, e.g. 07:30)'], ['single_rate', 'Single-rate tariff to compare (p/kWh)'],
  ['single_standing', 'Single-rate standing charge (p/day)'], ['gas_rate', 'Gas rate (p/kWh)'], ['gas_standing', 'Gas standing charge (p/day)'],
];
async function loadTariffForm() {
  const e = await api('/api/energy?days=1');
  $('tariff-form').innerHTML = TARIFF_FIELDS.map(([k, label]) =>
    `<label class="muted" style="font-size:13px">${label}</label><input id="t-${k}" value="${esc(e.tariff[k])}" ${k.includes('night_s') || k.includes('night_e') ? '' : 'inputmode="decimal"'}>`).join('');
}
async function tariffFromMeter() {
  $('meter-tariff-msg').textContent = 'Reading your meter’s prices from Bright…';
  try {
    const r = await api('/api/tariff/from-meter');
    const v = r.values, keys = Object.keys(v);
    if (!keys.length) {
      $('meter-tariff-msg').innerHTML = 'Your meter didn’t report any prices yet. Fill them in from your bill for now.' +
        `<details><summary>Details</summary><div class="url">${esc(JSON.stringify(r.raw).slice(0, 1500))}</div></details>`;
      return;
    }
    for (const k of keys) { const el = $('t-' + k); if (el) el.value = v[k]; }
    const e7 = v.day_rate != null;
    $('meter-tariff-msg').innerHTML = (e7
      ? `Found Economy 7 prices: day <b>${v.day_rate}p</b>, night <b>${v.night_rate}p</b>`
      : v.single_rate != null ? `Found one electricity price: <b>${v.single_rate}p</b> (your meter may not report the day/night split – check your bill)` : 'No electricity prices found')
      + (v.e7_standing != null ? `, standing charge <b>${v.e7_standing}p/day</b>` : '')
      + (v.gas_rate != null ? `. Gas <b>${v.gas_rate}p</b>` + (v.gas_standing != null ? `, standing <b>${v.gas_standing}p/day</b>` : '') : '')
      + `.<br>Check these against your bill, add your cheap-hours times and a single-rate price to compare, then tap <b>Save tariff</b>.` +
      `<details><summary>What the meter sent</summary><div class="url">${esc(JSON.stringify(r.raw).slice(0, 1500))}</div></details>`;
  } catch (e) { $('meter-tariff-msg').textContent = e.message; }
}

async function saveTariff() {
  const body = {};
  for (const [k] of TARIFF_FIELDS) body[k] = k.startsWith('night_') ? $('t-' + k).value.trim() : parseFloat($('t-' + k).value);
  await api('/api/tariff', body); toast('Tariff saved');
}

async function hiveLogin() {
  $('hive-msg').textContent = '';
  try {
    const r = await api('/api/setup/hive/login', {username: $('hive-user').value, password: $('hive-pass').value});
    if (r.status === 'sms_required') { $('hive-sms').style.display = 'block'; $('hive-code').focus(); }
  } catch (e) { $('hive-msg').textContent = e.message; }
}
async function hiveSms() {
  $('hive-msg').textContent = '';
  try {
    await api('/api/setup/hive/sms', {code: $('hive-code').value});
    toast('Hive connected 🎉'); $('hive-sms').style.display = 'none'; loadSetup(); load();
  } catch (e) { $('hive-msg').textContent = e.message; }
}

let qrPoll = null;
async function tuyaStart() {
  $('tuya-msg').textContent = '';
  try {
    const r = await api('/api/setup/tuya/start', {code: $('tuya-code').value});
    $('qr').innerHTML = r.svg; $('qr-box').style.display = 'block'; $('qr-status').textContent = 'Waiting for scan…';
    clearInterval(qrPoll);
    let tries = 0;
    qrPoll = setInterval(async () => {
      if (++tries > 60) { clearInterval(qrPoll); $('qr-status').textContent = 'Expired – tap Show QR code again.'; return; }
      const p = await api('/api/setup/tuya/poll');
      if (p.done) {
        clearInterval(qrPoll); $('qr-box').style.display = 'none';
        toast(`Smart Life connected – ${p.devices.length} devices found`); loadSetup(); load();
      }
    }, 3000);
  } catch (e) { $('tuya-msg').textContent = e.message; }
}

// ---------- start ----------
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js');
{
  const q = new URLSearchParams(location.search).get('smartthings');
  if (q) {
    history.replaceState(null, '', '/');
    setTimeout(() => toast({ok: 'SmartThings connected – your TV is on the Devices tab', failed: 'SmartThings approval failed – try the setup again', cancelled: 'SmartThings approval cancelled'}[q] || ''), 500);
  }
}
load();
setInterval(() => { if (!document.hidden && pendingTarget === null) load(); }, 60000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) load(); });


// ---------- pull down to refresh (the home-screen app has no built-in one) ----------
(function pullToRefresh() {
  let startY = null, pulled = 0, busy = false;
  const ind = document.createElement('div');
  ind.id = 'ptr';
  document.body.appendChild(ind);
  const current = () => (document.querySelector('nav button.active') || {dataset: {}}).dataset.tab ||
    ((document.querySelector('.tab.active') || {}).id || 'tab-home').replace('tab-', '');
  window.addEventListener('touchstart', (e) => {
    startY = window.scrollY <= 0 && !busy ? e.touches[0].clientY : null; pulled = 0;
  }, {passive: true});
  window.addEventListener('touchmove', (e) => {
    if (startY === null) return;
    pulled = Math.max(0, e.touches[0].clientY - startY);
    const h = Math.min(pulled * 0.5, 70);
    ind.style.height = h + 'px';
    ind.textContent = pulled > 110 ? '↻ Release to refresh' : pulled > 20 ? '↓ Pull to refresh' : '';
  }, {passive: true});
  window.addEventListener('touchend', async () => {
    if (startY === null) return;
    startY = null;
    if (pulled > 110 && !busy) {
      busy = true;
      ind.textContent = 'Refreshing…'; ind.style.height = '44px';
      try {
        S = await api('/api/refresh', {});          // fetch fresh readings from Hive, lights etc. now
        await load();
        onTab(current());
      } catch (_) {}
      busy = false;
      toast('Up to date');
    }
    ind.style.height = '0px'; ind.textContent = '';
  });
})();
