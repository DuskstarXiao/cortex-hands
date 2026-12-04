import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from '@modelcontextprotocol/ext-apps';

interface ScopeViolation {
  file: string;
  reason: string;
}

interface GateCommandResult {
  command: string;
  passed: boolean;
  exitCode: number | null;
  durationMs: number;
  summary: string;
}

interface GateReport {
  passed: boolean;
  scopePassed: boolean;
  commandsPassed: boolean;
  scopeViolations: ScopeViolation[];
  commandResults: GateCommandResult[];
  changedFiles: Array<{ path: string; kind: string; additions: number; deletions: number }>;
  diffStat: string;
  diffExcerpt: string;
  diffTruncated: boolean;
  totalDiffLines: number;
  rawOutputChars: number;
  compressedPacketChars: number;
}

interface ReviewPacket {
  taskId: string;
  title: string;
  status: string;
  worker: string;
  currentRound: number;
  maxRounds: number;
  sessionId?: string;
  branch: string;
  acceptanceCriteria: string[];
  circuitBreakerTriggered: boolean;
  circuitBreakerReason?: string;
  latestAssistantSummary: string;
  latestErrors: string[];
  gateReport?: GateReport;
  recommendation: string;
}

interface TelemetrySummary {
  range: string;
  totalTasks: number;
  completedTasks: number;
  activeTasks: number;
  abortedTasks: number;
  failedTasks: number;
  firstPassApprovalRate: number;
  averageRoundsPerCompletedTask: number;
  contextCompressionPercent: number;
  totalWorkerRawChars: number;
  totalReviewPacketChars: number;
  totalWorkerUncachedInputTokens: number;
  totalWorkerCacheReadTokens: number;
  totalWorkerOutputTokens: number;
  totalWorkerCostUsd: number;
  estimatedPlannerTokensSaved: number;
  scopeViolationsCaught: number;
  gateFailuresCaught: number;
  circuitBreakersTriggered: number;
}

interface OverviewPayload {
  kind: 'overview';
  telemetry: TelemetrySummary;
  workers: Array<{ name: string; available: boolean; version?: string; details: string }>;
  tasks: Array<{
    taskId: string;
    title: string;
    status: string;
    worker: string;
    round: string;
    updatedAt: string;
  }>;
}

interface ReviewPayload {
  kind: 'review';
  packet: ReviewPacket;
}

type AppPayload = OverviewPayload | ReviewPayload;

const root = document.getElementById('app')!;
const app = new App({ name: 'CortexHands', version: '0.3.0' }, {});

let currentPayload: AppPayload | null = null;
let currentRange: 'all' | '7d' | 'today' = 'all';
let busyMessage: string | null = null;
let toastMessage: string | null = null;
let reworkOpen = false;

function esc(value: unknown): string {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => {
    const map: Record<string, string> = {
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;',
    };
    return map[ch] ?? ch;
  });
}

function statusClass(status: string): string {
  if (status === 'COMPLETED') return 'pill-ok';
  if (status === 'AWAITING_REVIEW') return 'pill-warn';
  if (status === 'ABORTED' || status === 'FAILED') return 'pill-bad';
  return 'pill-info';
}

function renderDiffHtml(diffText: string): string {
  return String(diffText || '(empty diff)')
    .split(/\r?\n/)
    .map((line) => {
      const safe = esc(line);
      if (line.startsWith('+') && !line.startsWith('+++')) {
        return `<span class="diff-add">${safe}</span>`;
      }
      if (line.startsWith('-') && !line.startsWith('---')) {
        return `<span class="diff-del">${safe}</span>`;
      }
      if (line.startsWith('@@') || line.startsWith('diff --git')) {
        return `<span class="diff-hunk">${safe}</span>`;
      }
      return safe;
    })
    .join('\n');
}

function extractStructured(result: unknown): AppPayload | null {
  const r = result as { structuredContent?: Record<string, unknown> } | undefined;
  const sc = r?.structuredContent;
  if (!sc || typeof sc !== 'object') return null;
  if (sc.kind === 'review' && sc.packet) return sc as unknown as ReviewPayload;
  if (sc.kind === 'overview' && sc.telemetry) return sc as unknown as OverviewPayload;
  return null;
}

async function fetchOverview(range = currentRange): Promise<void> {
  currentRange = range;
  busyMessage = 'Loading Control Plane...';
  render();
  try {
    const res = await app.callServerTool({
      name: 'app_get_overview',
      arguments: { range },
    });
    const parsed = extractStructured(res);
    if (parsed) {
      currentPayload = parsed;
    }
  } catch (err) {
    toastMessage = `Failed to load overview: ${err instanceof Error ? err.message : String(err)}`;
  } finally {
    busyMessage = null;
    render();
  }
}

async function openTaskReview(taskId: string): Promise<void> {
  busyMessage = `Loading Review Packet for ${taskId}...`;
  render();
  try {
    const res = await app.callServerTool({
      name: 'get_review_packet',
      arguments: { taskId },
    });
    const parsed = extractStructured(res);
    if (parsed) {
      currentPayload = parsed;
      reworkOpen = false;
    }
  } catch (err) {
    toastMessage = `Failed to inspect task: ${err instanceof Error ? err.message : String(err)}`;
  } finally {
    busyMessage = null;
    render();
  }
}

async function handleApprove(taskId: string): Promise<void> {
  busyMessage = 'Squash-merging approved worktree into main branch...';
  toastMessage = null;
  render();
  try {
    const res = await app.callServerTool({
      name: 'approve_and_merge',
      arguments: { taskId, mergeStrategy: 'squash', autoStash: true },
    });
    if ((res as { isError?: boolean }).isError) {
      const text = (res.content as Array<{ text?: string }>)?.[0]?.text ?? 'Merge failed';
      toastMessage = text;
    } else {
      toastMessage = `Merged ${taskId} cleanly and cleaned up Git worktree.`;
      await fetchOverview();
    }
  } catch (err) {
    toastMessage = `Approve failed: ${err instanceof Error ? err.message : String(err)}`;
  } finally {
    busyMessage = null;
    render();
  }
}

async function handleAbort(taskId: string): Promise<void> {
  busyMessage = 'Aborting task and cleaning up isolated worktree...';
  toastMessage = null;
  render();
  try {
    await app.callServerTool({
      name: 'abort_task',
      arguments: { taskId, reason: 'Aborted from CortexHands MCP App' },
    });
    toastMessage = `Aborted ${taskId} and removed temporary worktree.`;
    await fetchOverview();
  } catch (err) {
    toastMessage = `Abort failed: ${err instanceof Error ? err.message : String(err)}`;
  } finally {
    busyMessage = null;
    render();
  }
}

async function handleReworkSubmit(taskId: string, comments: string): Promise<void> {
  if (!comments.trim()) return;
  busyMessage = 'Dispatching targeted rework to worker (--resume)...';
  toastMessage = null;
  render();
  try {
    const res = await app.callServerTool({
      name: 'request_rework',
      arguments: { taskId, reviewComments: comments.trim() },
    });
    const parsed = extractStructured(res);
    if (parsed) {
      currentPayload = parsed;
      reworkOpen = false;
      toastMessage = 'Rework round completed. Inspect updated diff below.';
    } else if ((res as { isError?: boolean }).isError) {
      toastMessage = (res.content as Array<{ text?: string }>)?.[0]?.text ?? 'Rework failed';
    }
  } catch (err) {
    toastMessage = `Rework failed: ${err instanceof Error ? err.message : String(err)}`;
  } finally {
    busyMessage = null;
    render();
  }
}

function renderOverview(data: OverviewPayload): string {
  const s = data.telemetry;
  const workersHtml = data.workers
    .map(
      (w) =>
        `<span class="worker-chip"><span class="${w.available ? 'dot-on' : 'dot-off'}">&#9679;</span> <b>${esc(w.name)}</b>${w.version ? ` <span class="muted">${esc(w.version)}</span>` : ''}</span>`,
    )
    .join('');

  const tasksHtml =
    data.tasks.length === 0
      ? `<div class="empty">No tasks yet. Dispatch a task via Antigravity or run <code>cortex-hands demo --persist</code>.</div>`
      : data.tasks
          .map(
            (t) => `
          <div class="task-row" data-open-task="${esc(t.taskId)}">
            <div>
              <div class="task-title">${esc(t.title)}</div>
              <div class="muted small">${esc(t.taskId)} · ${esc(t.worker)} · Round ${esc(t.round)}</div>
            </div>
            <span class="pill ${statusClass(t.status)}">${esc(t.status)}</span>
          </div>`,
          )
          .join('');

  return `
    <div class="topbar">
      <div>
        <div class="title">CortexHands Control Plane</div>
        <div class="muted small">Frontier Brain Plans &amp; Reviews · Cheap Hands Execute in Git Worktrees</div>
      </div>
      <div class="actions">
        <select id="rangeSel">
          <option value="all" ${currentRange === 'all' ? 'selected' : ''}>All Time</option>
          <option value="7d" ${currentRange === '7d' ? 'selected' : ''}>Last 7 Days</option>
          <option value="today" ${currentRange === 'today' ? 'selected' : ''}>Today</option>
        </select>
        <button id="refreshBtn">Refresh</button>
      </div>
    </div>

    <div class="workers-bar">${workersHtml}</div>

    <div class="kpi-grid">
      <div class="kpi">
        <div class="kpi-label">Context Compression</div>
        <div class="kpi-value">${s.contextCompressionPercent}%</div>
        <div class="muted small">${s.totalWorkerRawChars.toLocaleString()} -> ${s.totalReviewPacketChars.toLocaleString()} chars</div>
      </div>
      <div class="kpi">
        <div class="kpi-label">Est. Planner Tokens Saved</div>
        <div class="kpi-value">~${s.estimatedPlannerTokensSaved.toLocaleString()}</div>
        <div class="muted small">Cache-deduped &amp; resume-deduped</div>
      </div>
      <div class="kpi">
        <div class="kpi-label">Worker New / Cache Tokens</div>
        <div class="kpi-value">${(s.totalWorkerUncachedInputTokens + s.totalWorkerOutputTokens).toLocaleString()}</div>
        <div class="muted small">Cache hits: ${s.totalWorkerCacheReadTokens.toLocaleString()} · Cost $${s.totalWorkerCostUsd.toFixed(4)}</div>
      </div>
      <div class="kpi">
        <div class="kpi-label">Safety Interceptions</div>
        <div class="kpi-value">${s.scopeViolationsCaught + s.gateFailuresCaught}</div>
        <div class="muted small">Scope ${s.scopeViolationsCaught} · Gate ${s.gateFailuresCaught} · Breakers ${s.circuitBreakersTriggered}</div>
      </div>
    </div>

    <div class="card">
      <div class="card-hd">
        <span>Dispatched Tasks (${data.tasks.length})</span>
        <span class="muted small">Click any task to inspect diff &amp; gates</span>
      </div>
      <div class="task-list">${tasksHtml}</div>
    </div>
  `;
}

function renderReview(data: ReviewPayload): string {
  const p = data.packet;
  const g = p.gateReport;
  const canAct = p.status === 'AWAITING_REVIEW' || p.status === 'FAILED';

  const violationsHtml =
    g && g.scopeViolations.length > 0
      ? `<div class="alert-bad"><b>Scope Violations (${g.scopeViolations.length}):</b><ul>${g.scopeViolations
          .map((v) => `<li><code>${esc(v.file)}</code> — ${esc(v.reason)}</li>`)
          .join('')}</ul></div>`
      : '';

  const cmdsHtml =
    g && g.commandResults.length > 0
      ? `<div class="section">
          <div class="sec-title">Automated Gate Commands</div>
          ${g.commandResults
            .map(
              (c) => `<div class="gate-cmd">
                <span class="pill ${c.passed ? 'pill-ok' : 'pill-bad'}">${c.passed ? 'PASS' : 'FAIL'}</span>
                <code>${esc(c.command)}</code>
                <span class="muted small">(${c.durationMs}ms, exit=${c.exitCode})</span>
                ${!c.passed ? `<pre class="code-box">${esc(c.summary)}</pre>` : ''}
              </div>`,
            )
            .join('')}
        </div>`
      : '';

  return `
    <div class="topbar">
      <div>
        <div class="title">${esc(p.title)}</div>
        <div class="muted small">
          <code>${esc(p.taskId)}</code> · Worker: <b>${esc(p.worker)}</b> · Round ${p.currentRound}/${p.maxRounds} · Branch <code>${esc(p.branch)}</code>
        </div>
      </div>
      <div class="actions">
        <span class="pill ${statusClass(p.status)}">${esc(p.status)}</span>
        <button id="overviewBtn">Control Plane</button>
      </div>
    </div>

    ${
      g
        ? `<div class="gate-strip">
            <span class="pill ${g.passed ? 'pill-ok' : 'pill-bad'}">Gate: ${g.passed ? 'PASS' : 'FAIL'}</span>
            <span class="pill ${g.scopePassed ? 'pill-ok' : 'pill-bad'}">Scope: ${g.scopePassed ? 'PASS' : 'VIOLATION'}</span>
            <span class="pill ${g.commandsPassed ? 'pill-ok' : 'pill-bad'}">Tests: ${g.commandsPassed ? 'PASS' : 'FAIL'}</span>
            <span class="muted small">${g.changedFiles.length} file(s) changed · ${g.totalDiffLines} diff lines</span>
          </div>`
        : ''
    }

    <div class="rec-banner">${esc(p.recommendation)}</div>
    ${violationsHtml}

    ${
      p.latestErrors.length > 0
        ? `<div class="alert-bad"><b>Errors:</b><ul>${p.latestErrors.map((e) => `<li>${esc(e)}</li>`).join('')}</ul></div>`
        : ''
    }

    ${
      canAct
        ? `<div class="action-bar">
            <button class="btn-ok" id="approveBtn" ${g && !g.passed ? 'disabled title="Gate checks must pass first"' : ''}>Approve &amp; Squash Merge</button>
            <button class="btn-warn" id="toggleReworkBtn" ${p.circuitBreakerTriggered ? 'disabled' : ''}>Request Rework (--resume)</button>
            <button class="btn-bad" id="abortBtn">Abort &amp; Clean Worktree</button>
          </div>
          ${
            reworkOpen
              ? `<div class="rework-box">
                  <textarea id="reworkInput" rows="3" placeholder="Enter targeted review comments for the worker..."></textarea>
                  <div class="actions" style="margin-top:8px;">
                    <button class="btn-warn" id="sendReworkBtn">Send Rework</button>
                    <button id="cancelReworkBtn">Cancel</button>
                  </div>
                </div>`
              : ''
          }`
        : ''
    }

    ${
      p.latestAssistantSummary
        ? `<div class="section"><div class="sec-title">Worker Summary</div><div class="summary-box">${esc(p.latestAssistantSummary)}</div></div>`
        : ''
    }

    ${cmdsHtml}

    ${
      g
        ? `<div class="section">
            <div class="sec-title">Unified Diff (${g.totalDiffLines} lines${g.diffTruncated ? ', truncated' : ''})</div>
            <pre class="code-box diff-box">${renderDiffHtml(g.diffExcerpt)}</pre>
          </div>`
        : ''
    }
  `;
}

function render(): void {
  const banner = busyMessage
    ? `<div class="busy-bar">${esc(busyMessage)}</div>`
    : toastMessage
      ? `<div class="toast-bar">${esc(toastMessage)}</div>`
      : '';

  let body = '<div class="empty">Waiting for CortexHands tool result...</div>';
  if (currentPayload?.kind === 'overview') {
    body = renderOverview(currentPayload);
  } else if (currentPayload?.kind === 'review') {
    body = renderReview(currentPayload);
  }

  root.innerHTML = banner + body;

  // Bind events
  document.getElementById('refreshBtn')?.addEventListener('click', () => void fetchOverview());
  document.getElementById('rangeSel')?.addEventListener('change', (e) => {
    const val = (e.target as HTMLSelectElement).value as 'all' | '7d' | 'today';
    void fetchOverview(val);
  });
  document.getElementById('overviewBtn')?.addEventListener('click', () => void fetchOverview());

  root.querySelectorAll('[data-open-task]').forEach((el) => {
    el.addEventListener('click', () => {
      const id = el.getAttribute('data-open-task');
      if (id) void openTaskReview(id);
    });
  });

  if (currentPayload?.kind === 'review') {
    const taskId = currentPayload.packet.taskId;
    document.getElementById('approveBtn')?.addEventListener('click', () => void handleApprove(taskId));
    document.getElementById('abortBtn')?.addEventListener('click', () => void handleAbort(taskId));
    document.getElementById('toggleReworkBtn')?.addEventListener('click', () => {
      reworkOpen = !reworkOpen;
      render();
    });
    document.getElementById('cancelReworkBtn')?.addEventListener('click', () => {
      reworkOpen = false;
      render();
    });
    document.getElementById('sendReworkBtn')?.addEventListener('click', () => {
      const input = document.getElementById('reworkInput') as HTMLTextAreaElement | null;
      if (input) void handleReworkSubmit(taskId, input.value);
    });
  }
}

// Register handlers BEFORE connect() per MCP Apps specification
app.ontoolinput = ({ arguments: args }) => {
  const title = typeof (args as Record<string, unknown>)?.title === 'string'
    ? (args as Record<string, unknown>).title
    : '';
  busyMessage = title ? `Executing "${title}" in isolated Git worktree...` : 'Running CortexHands tool...';
  render();
};

app.ontoolresult = (result) => {
  busyMessage = null;
  const parsed = extractStructured(result);
  if (parsed) {
    currentPayload = parsed;
    render();
  } else {
    void fetchOverview();
  }
};

app.onhostcontextchanged = (ctx) => {
  if (ctx.theme) applyDocumentTheme(ctx.theme);
  if (ctx.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
};

async function boot(): Promise<void> {
  render();
  await app.connect();
  const ctx = app.getHostContext();
  if (ctx?.theme) applyDocumentTheme(ctx.theme);
  if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);

  // If opened directly via aux_pane / global entrypoint before any result arrived
  if (!currentPayload && !busyMessage) {
    await fetchOverview();
  }
}

void boot();
