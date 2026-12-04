import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { AdapterRegistry } from '../adapters/registry.js';
import { TaskStore } from '../core/store.js';
import { SERVER_VERSION } from '../mcp/server.js';
import { TelemetryReporter, type TelemetryRange } from '../telemetry/reporter.js';

export interface DashboardHandle {
  url: string;
  port: number;
  close: () => Promise<void>;
}

const DASHBOARD_HTML = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>CortexHands — Observability Dashboard</title>
<style>
  :root {
    --bg: #0b1120;
    --panel: #111827;
    --panel-2: #1e293b;
    --border: #263244;
    --text: #e2e8f0;
    --muted: #94a3b8;
    --accent: #38bdf8;
    --green: #22c55e;
    --amber: #f59e0b;
    --red: #ef4444;
    --purple: #a78bfa;
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
    background: var(--bg);
    color: var(--text);
    line-height: 1.5;
  }
  header {
    display: flex;
    justify-content: space-between;
    align-items: center;
    padding: 16px 24px;
    border-bottom: 1px solid var(--border);
    background: rgba(17, 24, 39, 0.9);
    backdrop-filter: blur(8px);
    position: sticky;
    top: 0;
    z-index: 10;
  }
  .brand { display: flex; align-items: center; gap: 12px; }
  .brand h1 { margin: 0; font-size: 18px; letter-spacing: 0.2px; }
  .brand span { color: var(--muted); font-size: 13px; }
  .controls { display: flex; gap: 8px; align-items: center; }
  select, button {
    background: var(--panel-2);
    color: var(--text);
    border: 1px solid var(--border);
    border-radius: 8px;
    padding: 6px 12px;
    font-size: 13px;
    cursor: pointer;
  }
  button:hover, select:hover { border-color: var(--accent); }
  main { padding: 20px 24px; max-width: 1440px; margin: 0 auto; }
  .kpis {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(210px, 1fr));
    gap: 14px;
    margin-bottom: 20px;
  }
  .kpi {
    background: var(--panel);
    border: 1px solid var(--border);
    border-radius: 12px;
    padding: 16px;
  }
  .kpi-label { font-size: 12px; color: var(--muted); text-transform: uppercase; letter-spacing: 0.6px; }
  .kpi-val { font-size: 26px; font-weight: 700; margin-top: 6px; color: #f8fafc; }
  .kpi-sub { font-size: 12px; color: var(--muted); margin-top: 4px; }
  .grid {
    display: grid;
    grid-template-columns: 360px 1fr;
    gap: 16px;
    align-items: start;
  }
  @media (max-width: 960px) { .grid { grid-template-columns: 1fr; } }
  .card {
    background: var(--panel);
    border: 1px solid var(--border);
    border-radius: 12px;
    overflow: hidden;
  }
  .card-hd {
    padding: 12px 16px;
    border-bottom: 1px solid var(--border);
    font-weight: 600;
    font-size: 14px;
    display: flex;
    justify-content: space-between;
    align-items: center;
  }
  .task-list { max-height: 68vh; overflow-y: auto; }
  .task-item {
    padding: 12px 16px;
    border-bottom: 1px solid var(--border);
    cursor: pointer;
    transition: background 0.15s;
  }
  .task-item:hover { background: rgba(56, 189, 248, 0.06); }
  .task-item.active { background: rgba(56, 189, 248, 0.12); border-left: 3px solid var(--accent); }
  .task-title { font-weight: 600; font-size: 14px; margin-bottom: 4px; }
  .task-meta { display: flex; gap: 8px; flex-wrap: wrap; font-size: 12px; color: var(--muted); align-items: center; }
  .badge {
    display: inline-block;
    padding: 2px 8px;
    border-radius: 999px;
    font-size: 11px;
    font-weight: 600;
  }
  .st-COMPLETED { background: rgba(34,197,94,0.18); color: #4ade80; }
  .st-AWAITING_REVIEW { background: rgba(245,158,11,0.18); color: #fbbf24; }
  .st-RUNNING, .st-GATING, .st-ISOLATING, .st-REWORK, .st-MERGING { background: rgba(56,189,248,0.18); color: #38bdf8; }
  .st-ABORTED, .st-FAILED { background: rgba(239,68,68,0.18); color: #f87171; }
  .detail-body { padding: 18px; }
  .empty { padding: 36px; text-align: center; color: var(--muted); }
  .section { margin-bottom: 18px; }
  .section h3 { margin: 0 0 8px; font-size: 13px; text-transform: uppercase; letter-spacing: 0.5px; color: var(--accent); }
  .round-box {
    background: var(--panel-2);
    border: 1px solid var(--border);
    border-radius: 10px;
    padding: 14px;
    margin-bottom: 12px;
  }
  .violation {
    background: rgba(239,68,68,0.12);
    border: 1px solid rgba(239,68,68,0.35);
    color: #fca5a5;
    padding: 8px 10px;
    border-radius: 8px;
    font-size: 13px;
    margin-top: 6px;
  }
  pre.diff {
    background: #070b14;
    border: 1px solid var(--border);
    border-radius: 8px;
    padding: 12px;
    overflow-x: auto;
    font-size: 12px;
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    max-height: 360px;
    margin: 8px 0 0;
  }
  .diff-add { color: #4ade80; }
  .diff-del { color: #f87171; }
  .diff-hunk { color: #38bdf8; }
  .workers-bar { display: flex; gap: 10px; flex-wrap: wrap; margin-bottom: 16px; }
  .worker-pill {
    background: var(--panel);
    border: 1px solid var(--border);
    border-radius: 8px;
    padding: 6px 12px;
    font-size: 12px;
  }
  .dot-ok { color: var(--green); }
  .dot-off { color: var(--muted); }
</style>
</head>
<body>
<header>
  <div class="brand">
    <div>
      <h1>CortexHands Control Plane</h1>
      <span>Heterogeneous Multi-Agent Orchestrator &amp; Quality Gate</span>
    </div>
  </div>
  <div class="controls">
    <select id="rangeSelect">
      <option value="all">All Time</option>
      <option value="7d">Last 7 Days</option>
      <option value="today">Today</option>
    </select>
    <button id="refreshBtn">Refresh</button>
    <button id="autoBtn">Auto: ON</button>
  </div>
</header>
<main>
  <div class="workers-bar" id="workersBar"></div>
  <div class="kpis" id="kpis"></div>
  <div class="grid">
    <div class="card">
      <div class="card-hd"><span>Dispatched Tasks</span><span id="taskCount" style="color:var(--muted)">0</span></div>
      <div class="task-list" id="taskList"><div class="empty">Loading...</div></div>
    </div>
    <div class="card">
      <div class="card-hd"><span id="detailTitle">Task Inspector</span><span id="detailBadge"></span></div>
      <div class="detail-body" id="detailBody"><div class="empty">Select a task to inspect rounds, Scope Guard alerts, gate logs, and diff.</div></div>
    </div>
  </div>
</main>
<script>
let selectedTaskId = null;
let autoRefresh = true;

function esc(str) {
  return String(str ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
}

function renderDiff(diffText) {
  const lines = String(diffText || '(empty diff)').split(/\\r?\\n/);
  return lines.map(line => {
    const safe = esc(line);
    if (line.startsWith('+') && !line.startsWith('+++')) return '<span class="diff-add">' + safe + '</span>';
    if (line.startsWith('-') && !line.startsWith('---')) return '<span class="diff-del">' + safe + '</span>';
    if (line.startsWith('@@') || line.startsWith('diff --git')) return '<span class="diff-hunk">' + safe + '</span>';
    return safe;
  }).join('\\n');
}

async function loadOverview() {
  const range = document.getElementById('rangeSelect').value;
  const res = await fetch('/api/overview?range=' + encodeURIComponent(range));
  const data = await res.json();
  const s = data.telemetry;

  document.getElementById('workersBar').innerHTML = data.workers.map(w =>
    '<div class="worker-pill"><span class="' + (w.available ? 'dot-ok' : 'dot-off') + '">&#9679;</span> <b>' + esc(w.name) + '</b> ' +
    (w.version ? '(' + esc(w.version) + ')' : '') + ' — <span style="color:var(--muted)">' + esc(w.available ? 'Ready' : 'Inactive') + '</span></div>'
  ).join('');

  document.getElementById('kpis').innerHTML = [
    ['Context Compression', s.contextCompressionPercent + '%', s.totalWorkerRawChars.toLocaleString() + ' -> ' + s.totalReviewPacketChars.toLocaleString() + ' chars'],
    ['Est. Planner Tokens Saved', '~' + Number(s.estimatedPlannerTokensSaved).toLocaleString(), 'Cache-deduped & resume-deduped'],
    ['Worker New / Cache Tokens', Number((s.totalWorkerUncachedInputTokens || 0) + (s.totalWorkerOutputTokens || 0)).toLocaleString(), 'Cache hits: ' + Number(s.totalWorkerCacheReadTokens || 0).toLocaleString() + ' · Cost $' + Number(s.totalWorkerCostUsd || 0).toFixed(4)],
    ['Safety Interceptions', (s.scopeViolationsCaught + s.gateFailuresCaught), 'Scope: ' + s.scopeViolationsCaught + ' | Gate: ' + s.gateFailuresCaught + ' | Breakers: ' + s.circuitBreakersTriggered],
    ['Tasks', s.totalTasks, 'Done ' + s.completedTasks + ' · Active ' + s.activeTasks + ' · Aborted ' + s.abortedTasks]
  ].map(([label, val, sub]) =>
    '<div class="kpi"><div class="kpi-label">' + esc(label) + '</div><div class="kpi-val">' + esc(val) + '</div><div class="kpi-sub">' + esc(sub) + '</div></div>'
  ).join('');

  document.getElementById('taskCount').textContent = String(data.tasks.length);
  const listEl = document.getElementById('taskList');
  if (data.tasks.length === 0) {
    listEl.innerHTML = '<div class="empty">No tasks recorded yet.<br/>Run <code>cortex-hands demo --persist</code> or dispatch a task via MCP.</div>';
    return;
  }

  if (!selectedTaskId && data.tasks[0]) {
    selectedTaskId = data.tasks[0].id;
  }

  listEl.innerHTML = data.tasks.map(t =>
    '<div class="task-item ' + (t.id === selectedTaskId ? 'active' : '') + '" data-id="' + esc(t.id) + '">' +
      '<div class="task-title">' + esc(t.title) + '</div>' +
      '<div class="task-meta">' +
        '<span class="badge st-' + esc(t.status) + '">' + esc(t.status) + '</span>' +
        '<span>' + esc(t.worker) + '</span>' +
        '<span>R' + t.currentRound + '/' + t.maxRounds + '</span>' +
        '<span>' + esc(t.id) + '</span>' +
      '</div>' +
    '</div>'
  ).join('');

  listEl.querySelectorAll('.task-item').forEach(el => {
    el.addEventListener('click', () => {
      selectedTaskId = el.getAttribute('data-id');
      loadOverview();
      loadTaskDetail(selectedTaskId);
    });
  });

  if (selectedTaskId) {
    loadTaskDetail(selectedTaskId);
  }
}

async function loadTaskDetail(taskId) {
  const res = await fetch('/api/tasks/' + encodeURIComponent(taskId));
  if (!res.ok) return;
  const t = await res.json();

  document.getElementById('detailTitle').textContent = t.title + ' (' + t.id + ')';
  document.getElementById('detailBadge').innerHTML = '<span class="badge st-' + esc(t.status) + '">' + esc(t.status) + '</span>';

  const criteriaHtml = (t.acceptanceCriteria || []).map(c => '<li>' + esc(c) + '</li>').join('');
  const roundsHtml = (t.rounds || []).slice().reverse().map(r => {
    const g = r.gateReport;
    const violationsHtml = (g?.scopeViolations || []).map(v =>
      '<div class="violation"><b>Scope Violation:</b> <code>' + esc(v.file) + '</code> — ' + esc(v.reason) + '</div>'
    ).join('');
    const cmdsHtml = (g?.commandResults || []).map(c =>
      '<div style="margin-top:6px;font-size:12px;">' +
        '<span class="badge ' + (c.passed ? 'st-COMPLETED' : 'st-FAILED') + '">' + (c.passed ? 'PASS' : 'FAIL') + '</span> ' +
        '<code>' + esc(c.command) + '</code> (' + c.durationMs + 'ms)' +
        (!c.passed ? '<pre class="diff">' + esc(c.summary) + '</pre>' : '') +
      '</div>'
    ).join('');
    return '<div class="round-box">' +
      '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;">' +
        '<b>Round ' + r.round + '</b>' +
        '<span style="font-size:12px;color:var(--muted)">Session: ' + esc(r.sessionId || 'n/a') + ' · Raw: ' + r.rawOutputChars + ' chars</span>' +
      '</div>' +
      '<div style="font-size:13px;color:#cbd5e1;margin-bottom:6px;">' + esc(r.assistantSummary || '(no summary)') + '</div>' +
      violationsHtml + cmdsHtml +
      (g ? '<pre class="diff">' + renderDiff(g.diffExcerpt) + '</pre>' : '') +
    '</div>';
  }).join('');

  document.getElementById('detailBody').innerHTML =
    '<div class="section"><h3>Metadata</h3><div class="task-meta">' +
      '<span><b>Repo:</b> ' + esc(t.repoRoot) + '</span>' +
      '<span><b>Branch:</b> ' + esc(t.branch) + '</span>' +
      (t.mergedCommit ? '<span><b>Merged:</b> <code>' + esc(t.mergedCommit.slice(0, 8)) + '</code></span>' : '') +
      (t.allowedPaths?.length ? '<span><b>Allowed:</b> ' + esc(t.allowedPaths.join(', ')) + '</span>' : '') +
    '</div></div>' +
    (criteriaHtml ? '<div class="section"><h3>Acceptance Criteria</h3><ul style="margin:0;padding-left:18px;font-size:13px;">' + criteriaHtml + '</ul></div>' : '') +
    '<div class="section"><h3>Execution &amp; Review Rounds</h3>' + (roundsHtml || '<div class="empty">No rounds executed yet.</div>') + '</div>';
}

document.getElementById('refreshBtn').addEventListener('click', loadOverview);
document.getElementById('rangeSelect').addEventListener('change', loadOverview);
document.getElementById('autoBtn').addEventListener('click', (e) => {
  autoRefresh = !autoRefresh;
  e.target.textContent = 'Auto: ' + (autoRefresh ? 'ON' : 'OFF');
});

loadOverview();
setInterval(() => { if (autoRefresh) loadOverview(); }, 2500);
</script>
</body>
</html>`;

export async function startDashboardServer(options: {
  port?: number;
  store?: TaskStore;
  registry?: AdapterRegistry;
} = {}): Promise<DashboardHandle> {
  const store = options.store ?? new TaskStore();
  const registry = options.registry ?? new AdapterRegistry(true);
  const reporter = new TelemetryReporter(store);
  const requestedPort = options.port ?? 3847;

  const server = http.createServer(async (req, res) => {
    try {
      const parsedUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
      const pathname = parsedUrl.pathname;

      if (pathname === '/' || pathname === '/index.html') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(DASHBOARD_HTML);
        return;
      }

      if (pathname === '/api/overview') {
        const rawRange = parsedUrl.searchParams.get('range') ?? 'all';
        const range: TelemetryRange =
          rawRange === 'today' || rawRange === '7d' || rawRange === 'all' ? rawRange : 'all';
        const workers = await registry.detectAll();
        const tasks = store.list().map((t) => ({
          id: t.id,
          title: t.title,
          status: t.status,
          worker: t.worker,
          currentRound: t.currentRound,
          maxRounds: t.maxRounds,
          updatedAt: t.updatedAt,
          createdAt: t.createdAt,
        }));
        const telemetry = reporter.getSummary(range);
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ version: SERVER_VERSION, workers, telemetry, tasks }));
        return;
      }

      if (pathname.startsWith('/api/tasks/')) {
        const taskId = decodeURIComponent(pathname.slice('/api/tasks/'.length));
        const task = store.get(taskId);
        if (!task) {
          res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ error: 'Task not found' }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify(task));
        return;
      }

      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not found');
    } catch (err: unknown) {
      res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: err instanceof Error ? err.message : String(err) }));
    }
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(requestedPort, '127.0.0.1', () => resolve());
  });

  const addr = server.address() as AddressInfo;
  const port = addr.port;
  const url = `http://127.0.0.1:${port}`;

  return {
    url,
    port,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}
