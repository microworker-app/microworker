#!/usr/bin/env node
/**
 * The Microworker status page. Checks the public services from GitHub (outside our own servers), keeps a short history and
 * writes the page that GitHub Pages serves (https://status.microworker.app/). .github/workflows/status.yml asks for a run every
 * 5 minutes; GitHub starts one about every 30 to 60 minutes, so a short outage can fall between two runs:
 *
 *   node status/check.mjs <out-dir> [<published base url, or a local dir to test with>]
 *
 * That is why the outages Microworker's own monitor saw are shown too. It asks for the website every minute, from the outside.
 * They come from status/outages.json (written by hand) and OUTAGES_URL (written by the monitor), and stay in history.json.
 *
 * Nothing is committed: the history is the history.json the previous run published, read back from the page itself. If it
 * cannot be read (anything but "not published yet"), the run stops before writing, so a network hiccup never wipes it.
 * Writes index.html (the page), status.json (now, for programs) and history.json (7 days of checks, 90 daily counts and the
 * outages of the last 90 days).
 */
import fs from 'node:fs';
import path from 'node:path';

const OUT = process.argv[2];
const BASE = (process.argv[3] || '').replace(/\/+$/, '');
if (!OUT) {
  console.error('usage: node status/check.mjs <out-dir> [<published base url or local dir>]');
  process.exit(2);
}

const UA = 'microworker-status/1.0 (+https://github.com/microworker-app/microworker)';
const TIMEOUT_MS = 15000;
const KEEP_RUNS_MS = 7 * 24 * 3600e3;
const KEEP_DAYS = 90;
const OUTAGES_URL = process.env.OUTAGES_URL || 'https://microworker.app/status-outages.json';
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const CHECKS = [
  { id: 'website', name: 'Website', url: 'https://microworker.app/', ok: (r) => r.status === 200 },
  { id: 'api', name: 'API', url: 'https://microworker.app/api/health', ok: (r, body) => r.status === 200 && body.includes('"ok":true') },
  {
    id: 'openapi', name: 'API description (OpenAPI)', url: 'https://microworker.app/api/v1/openapi.json',
    ok: (r, body) => r.status === 200 && body.includes('"openapi"')
  },
  {
    id: 'mcp', name: 'AI-assistant server (MCP)', url: 'https://microworker.app/api/mcp', method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({
      jsonrpc: '2.0', id: 1, method: 'initialize',
      params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'microworker-status', version: '1.0' } }
    }),
    ok: (r, body) => r.status === 200 && body.includes('serverInfo')
  },
  { id: 'docs', name: 'API docs', url: 'https://microworker.app/api-docs/', ok: (r) => r.status === 200 }
];

async function once(c) {
  const t0 = performance.now();
  try {
    const r = await fetch(c.url, {
      method: c.method || 'GET', headers: { 'user-agent': UA, ...c.headers }, body: c.body, redirect: 'follow',
      signal: AbortSignal.timeout(TIMEOUT_MS)
    });
    const body = await r.text();
    return { ok: Boolean(c.ok(r, body)), code: r.status, ms: Math.round(performance.now() - t0) };
  } catch {
    return { ok: false, code: 0, ms: Math.round(performance.now() - t0) };
  }
}

/** One more try after 5 seconds: a single dropped connection is not an outage. */
async function check(c) {
  const first = await once(c);
  if (first.ok) return first;
  await sleep(5000);
  return once(c);
}

async function loadHistory() {
  if (!BASE) return null;
  if (BASE.startsWith('/')) {
    const f = path.join(BASE, 'history.json');
    return fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : null;
  }
  let last;
  for (let i = 0; i < 3; i++) {
    try {
      const r = await fetch(`${BASE}/history.json?t=${Date.now()}`, {
        headers: { 'user-agent': UA, 'cache-control': 'no-cache' }, signal: AbortSignal.timeout(TIMEOUT_MS)
      });
      if (r.status === 404) return null;
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const j = await r.json();
      if (j?.version !== 1 || !Array.isArray(j.runs) || typeof j.days !== 'object') throw new Error('not a history file');
      return j;
    } catch (e) {
      last = e;
      await sleep(3000);
    }
  }
  console.error(`Cannot read the published history (${last?.message}): stopping, so it is not overwritten.`);
  process.exit(1);
}

/** [{ from, to }] (ISO times) → [[from, to]] in ms: real, finished, at most a day long, not in the future. */
function readOutages(list, now) {
  return (Array.isArray(list) ? list : [])
    .map((o) => [Date.parse(o?.from), Date.parse(o?.to)])
    .filter(([a, b]) => a > 0 && b > a && b - a <= 86400e3 && b <= now + 60e3);
}

/** The outages our own monitor saw, with those already known; ones that touch are one. A list that cannot be read adds none. */
async function outages(known, now) {
  const all = readOutages(known, now);
  try {
    all.push(...readOutages(JSON.parse(fs.readFileSync(new URL('./outages.json', import.meta.url), 'utf8')).outages, now));
  } catch (e) {
    console.error(`status/outages.json: ${e.message}`);
  }
  try {
    const r = await fetch(OUTAGES_URL, { headers: { 'user-agent': UA, 'cache-control': 'no-cache' }, signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (r.ok) all.push(...readOutages((await r.json())?.outages, now));
  } catch (e) {
    console.error(`the monitor's list: ${e.message}`);
  }
  const out = [];
  for (const [a, b] of all.filter((x) => x[1] >= now - KEEP_DAYS * 86400e3).sort((x, y) => x[0] - y[0])) {
    const last = out.at(-1);
    if (last && a <= last[1] + 120e3) last[1] = Math.max(last[1], b);
    else out.push([a, b]);
  }
  return out.map(([a, b]) => ({ from: new Date(a).toISOString(), to: new Date(b).toISOString() }));
}

const esc = (s) => String(s).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]);
const dayOf = (ms) => new Date(ms).toISOString().slice(0, 10);
const pct = (up, total) => (total ? Math.floor((up / total) * 10000) / 100 : null);
const fmtPct = (p) => (p === null ? '–' : `${p.toFixed(p === 100 ? 0 : 2)}%`);
const fmtTime = (ms) => new Date(ms).toISOString().replace('T', ' ').slice(0, 16) + ' UTC';
const fmtDur = (min) => (min < 60 ? `${min} min` : `${Math.floor(min / 60)} h ${min % 60} min`);

/** The minutes of a day the monitor could not reach the website: every part of Microworker is behind the same address. */
function minutesOut(hist, day) {
  const start = Date.parse(day);
  let ms = 0;
  for (const o of hist.outages || []) ms += Math.max(0, Math.min(Date.parse(o.to), start + 86400e3) - Math.max(Date.parse(o.from), start));
  return ms / 60e3;
}

/** One day of one part: the lower of what GitHub's checks and the monitor's minutes say; null = no checks that day. */
function dayUptime(hist, id, day) {
  const d = hist.days[day]?.[id];
  return d ? Math.min(pct(d[0], d[1]), Math.floor((1 - minutesOut(hist, day) / 1440) * 10000) / 100) : null;
}

/** The average of the days that have checks. */
function uptime(hist, id, days, now) {
  const all = [];
  for (let i = 0; i < days; i++) all.push(dayUptime(hist, id, dayOf(now - i * 86400e3)));
  const seen = all.filter((p) => p !== null);
  return seen.length ? Math.floor((seen.reduce((a, b) => a + b, 0) / seen.length) * 100) / 100 : null;
}

/** "99.74% in 30 days", or "since 23 Dec" while the page is younger than that. */
function uptimeWords(hist, id, now) {
  const first = Object.keys(hist.days).sort()[0];
  const age = Math.round((Date.parse(dayOf(now)) - Date.parse(first)) / 86400e3) + 1;
  const since = `since ${new Date(first).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' })}`;
  if (age < 7) return `${fmtPct(uptime(hist, id, 7, now))} ${since}`;
  return `${fmtPct(uptime(hist, id, 30, now))} ${age < 30 ? since : 'in 30 days'} · ${fmtPct(uptime(hist, id, 7, now))} in 7 days`;
}

/** The monitor's outages and the stretches of failed checks in the last 7 days, newest first. */
function incidents(hist, now) {
  const own = (hist.outages || []).map((o) => ({ name: 'Website and API', from: Date.parse(o.from), to: Date.parse(o.to), open: false }))
    .filter((o) => o.to >= now - KEEP_RUNS_MS);
  const known = (t) => own.some((o) => t >= o.from - 120e3 && t <= o.to + 120e3);
  const out = [];
  for (const c of CHECKS) {
    let start = null, lastDown = null;
    for (const run of hist.runs) {
      const v = run.r[c.id];
      if (!v || (!v[0] && known(run.t * 1000))) continue; // a failed check inside an outage of the list is that outage
      if (!v[0]) { start ??= run.t; lastDown = run.t; continue; }
      if (start !== null) out.push({ name: c.name, from: start * 1000, to: run.t * 1000, open: false });
      start = null;
    }
    if (start !== null) out.push({ name: c.name, from: start * 1000, to: Math.max(lastDown * 1000, now), open: true });
  }
  return [...own, ...out].sort((a, b) => b.from - a.from).slice(0, 12);
}

function render(hist, results, now) {
  const down = CHECKS.filter((c) => !results[c.id].ok);
  const state = down.length === 0 ? 'up' : down.length === CHECKS.length ? 'down' : 'partial';
  const headline = { up: 'Everything is working', partial: 'Some parts are not working', down: 'Microworker is not reachable' }[state];
  const rows = CHECKS.map((c) => {
    const r = results[c.id];
    const bars = [];
    for (let i = KEEP_DAYS - 1; i >= 0; i--) {
      const day = dayOf(now - i * 86400e3);
      const d = hist.days[day]?.[c.id];
      const p = dayUptime(hist, c.id, day);
      const cls = p === null ? 'none' : p >= 99.9 ? 'ok' : p >= 99 ? 'near' : p >= 95 ? 'warn' : 'bad';
      bars.push(`<span class="${cls}" title="${day}: ${p === null ? 'no checks' : `${fmtPct(p)}, ${d[1]} checks`}"></span>`);
    }
    return `<li>
  <div class="row"><span class="dot ${r.ok ? 'ok' : 'bad'}" aria-hidden="true"></span><span class="name">${esc(c.name)}</span>
  <span class="now">${r.ok ? `Working · ${r.ms} ms` : `Not working${r.code ? ` (HTTP ${r.code})` : ''}`}</span></div>
  <div class="bars" aria-label="Last ${KEEP_DAYS} days">${bars.join('')}</div>
  <div class="row small"><span>${KEEP_DAYS} days ago</span><span>${uptimeWords(hist, c.id, now)}</span><span>Today</span></div>
</li>`;
  }).join('\n');
  const inc = incidents(hist, now);
  const incHtml = inc.length
    ? `<ul class="inc">${inc.map((x) => `<li><b>${esc(x.name)}</b> ${x.open ? 'not working since' : 'did not work from'} <time datetime="${new Date(x.from).toISOString()}">${fmtTime(x.from)}</time>${x.open ? '' : ` for about ${fmtDur(Math.max(1, Math.round((x.to - x.from) / 60000)))}`}</li>`).join('')}</ul>`
    : '<p class="small">Nothing in the last 7 days.</p>';
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="refresh" content="300">
<title>Microworker status</title>
<meta name="description" content="Is Microworker working? The website, the API, the API description, the AI-assistant server and the API docs, checked from outside our own servers.">
<link rel="alternate" type="application/json" href="status.json">
<style>
:root{color-scheme:light dark;--bg:#f2f2f7;--card:#fff;--text:#1c1c1e;--muted:#6e6e73;--line:#e5e5ea;--ok:#34c759;--near:#a6e3b5;--warn:#ff9500;--bad:#ff3b30;--none:#d1d1d6;--link:#0071e3}
@media (prefers-color-scheme:dark){:root{--bg:#000;--card:#1c1c1e;--text:#f5f5f7;--muted:#98989d;--line:#38383a;--near:#1f6f35;--none:#3a3a3c;--link:#2997ff}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font:16px/1.45 -apple-system,BlinkMacSystemFont,"Segoe UI",Inter,Roboto,sans-serif;font-variant-numeric:tabular-nums}
main{max-width:760px;margin:0 auto;padding:28px 16px 48px}a{color:var(--link)}h1{font-size:28px;margin:0 0 4px}h2{font-size:20px;margin:32px 0 8px}
.banner{display:flex;align-items:center;gap:12px;background:var(--card);border-radius:14px;padding:18px;margin:20px 0;font-weight:700;font-size:20px}
.banner .dot{width:14px;height:14px}ul{list-style:none;margin:0;padding:0}.checks{background:var(--card);border-radius:14px}
.checks>li{padding:16px 18px;border-top:1px solid var(--line)}.checks>li:first-child{border-top:0}
.row{display:flex;align-items:center;gap:10px;justify-content:space-between}.row .name{font-weight:600;flex:1}.now{color:var(--muted);font-size:15px}
.dot{display:inline-block;width:10px;height:10px;border-radius:50%;flex:none}.dot.ok{background:var(--ok)}.dot.bad{background:var(--bad)}
.bars{display:flex;gap:2px;height:30px;margin:12px 0 6px}.bars span{flex:1;min-width:0;border-radius:2px;background:var(--none)}
.bars .ok{background:var(--ok)}.bars .near{background:var(--near)}.bars .warn{background:var(--warn)}.bars .bad{background:var(--bad)}
.small,.row.small{color:var(--muted);font-size:13px}.inc{background:var(--card);border-radius:14px;padding:6px 18px}.inc li{padding:10px 0;border-top:1px solid var(--line)}.inc li:first-child{border-top:0}
footer{margin-top:32px;color:var(--muted);font-size:14px}
@media (max-width:560px){.bars span:nth-child(-n+45){display:none}.row.small span:first-child{visibility:hidden}}
</style>
</head>
<body>
<main>
<h1>Microworker status</h1>
<div class="small">Checked from GitHub, outside our own servers, about once an hour, and by our own monitor every minute. Last check from GitHub: <time id="last" datetime="${new Date(now).toISOString()}">${fmtTime(now)}</time>.</div>
<div class="banner"><span class="dot ${state === 'up' ? 'ok' : 'bad'}" aria-hidden="true"></span>${headline}</div>
<ul class="checks">
${rows}
</ul>
<h2>Problems in the last 7 days</h2>
${incHtml}
<footer>
<p><a href="https://microworker.app/">microworker.app</a> · <a href="https://microworker.app/api-docs/">API docs</a> · <a href="status.json">status.json</a> · <a href="https://github.com/microworker-app/microworker">GitHub</a></p>
<p>A day is green at 99.9% or more. Outages under 2 minutes are not listed. Write to <a href="mailto:contact@microworker.app">contact@microworker.app</a> if something does not work for you.</p>
</footer>
</main>
<script>for(const t of document.querySelectorAll('time')){const d=new Date(t.dateTime);if(!isNaN(d))t.textContent=d.toLocaleString([], {dateStyle:'medium',timeStyle:'short'})}</script>
</body>
</html>
`;
}

const now = Date.now();
const hist = (await loadHistory()) || { version: 1, runs: [], days: {} };
const results = {};
for (const c of CHECKS) results[c.id] = await check(c);
hist.outages = await outages(hist.outages, now);

hist.updated = new Date(now).toISOString();
hist.checks = CHECKS.map(({ id, name, url }) => ({ id, name, url }));
hist.runs.push({ t: Math.floor(now / 1000), r: Object.fromEntries(CHECKS.map((c) => [c.id, [results[c.id].ok ? 1 : 0, results[c.id].code, results[c.id].ms]])) });
hist.runs = hist.runs.filter((x) => x.t * 1000 >= now - KEEP_RUNS_MS);
const today = dayOf(now);
hist.days[today] ??= {};
for (const c of CHECKS) {
  const d = (hist.days[today][c.id] ??= [0, 0]);
  d[1] += 1;
  if (results[c.id].ok) d[0] += 1;
}
const keepFrom = dayOf(now - (KEEP_DAYS - 1) * 86400e3);
for (const k of Object.keys(hist.days)) if (k < keepFrom) delete hist.days[k];

const down = CHECKS.filter((c) => !results[c.id].ok).length;
const status = {
  updated: hist.updated,
  status: down === 0 ? 'up' : down === CHECKS.length ? 'down' : 'partial',
  page: BASE && !BASE.startsWith('/') ? `${BASE}/` : null,
  checks: CHECKS.map((c) => ({
    id: c.id, name: c.name, url: c.url, status: results[c.id].ok ? 'up' : 'down', http: results[c.id].code, ms: results[c.id].ms,
    uptime_7d: uptime(hist, c.id, 7, now), uptime_30d: uptime(hist, c.id, 30, now), uptime_90d: uptime(hist, c.id, 90, now)
  }))
};

fs.mkdirSync(OUT, { recursive: true });
fs.writeFileSync(path.join(OUT, 'history.json'), JSON.stringify(hist));
fs.writeFileSync(path.join(OUT, 'status.json'), JSON.stringify(status, null, 2) + '\n');
fs.writeFileSync(path.join(OUT, 'index.html'), render(hist, results, now));
console.log(`${status.status}: ${CHECKS.map((c) => `${c.id} ${results[c.id].ok ? 'up' : 'DOWN'} ${results[c.id].code} ${results[c.id].ms}ms`).join(' · ')}`);
