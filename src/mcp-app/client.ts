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
type Lang = 'zh' | 'en';

const I18N = {
  zh: {
    brandTitle: 'CortexHands 编排控制面板',
    brandSub: '顶配大脑规划审核 · 便宜手脚在 Git Worktree 沙箱执行',
    rangeAll: '全部时间',
    range7d: '最近 7 天',
    rangeToday: '今天',
    refresh: '刷新',
    controlPlane: '返回控制面板',
    kpiCompression: '上下文压缩率',
    kpiSaved: '估算省下主脑 Token',
    kpiSavedSub: '已扣除缓存命中与续接重复值',
    kpiWorkerTokens: 'Worker 新增 / 缓存 Token',
    kpiCachePrefix: '缓存命中',
    kpiCostPrefix: '花费',
    kpiSafety: '安全护栏拦截',
    kpiScope: '越界',
    kpiGate: '门禁',
    kpiBreaker: '熔断',
    dispatchedTasks: '已派发任务',
    clickInspect: '点击任务查看 Diff 与门禁结果',
    noTasks: '暂无任务记录。让 Antigravity 派发任务，或运行 cortex-hands demo --persist 体验。',
    roundLabel: '轮次',
    workerLabel: '执行器',
    branchLabel: '隔离分支',
    gateLabel: '总门禁',
    scopeLabel: '越界守卫',
    testsLabel: '测试门禁',
    pass: '通过',
    fail: '未通过',
    violation: '越界',
    filesChanged: '个文件变更',
    diffLines: '行 Diff',
    scopeViolationsTitle: '检测到越界修改（需修复）',
    errorsTitle: '执行错误',
    approveBtn: '审核通过并 Squash 合并',
    approveDisabledTitle: '自动化门禁需先通过才能合并',
    reworkBtn: '打回原会话返工 (--resume)',
    abortBtn: '放弃并清理 Worktree',
    reworkPlaceholder: '输入精准的审核修改意见，Worker 将在同一会话与工作树中定向返工...',
    sendRework: '发送返工指令',
    cancel: '取消',
    workerSummary: 'Worker 执行摘要',
    autoGateCmds: '自动化质量门禁命令',
    unifiedDiff: '代码变更 Diff',
    truncated: '已截断',
    waiting: '等待 CortexHands 工具返回结果...',
    loadingOverview: '正在加载控制面板...',
    loadingReview: '正在读取审核包',
    merging: '正在 Squash 合并至主分支并清理 Worktree...',
    aborting: '正在终止任务并清理临时 Worktree...',
    reworking: '正在复用原会话向 Worker 派发返工指令 (--resume)...',
    reworkDone: '返工轮次已完成，请审核下方最新 Diff。',
    mergedToast: '已安全合入主分支并清理临时 Git Worktree。',
    abortedToast: '已终止任务并删除临时 Worktree。',
    statusMap: {
      COMPLETED: '已完成',
      AWAITING_REVIEW: '待审核',
      RUNNING: '执行中',
      GATING: '门禁检查中',
      ISOLATING: '建沙箱中',
      REWORK: '返工中',
      MERGING: '合并中',
      ABORTED: '已中止',
      FAILED: '失败',
      QUEUED: '排队中',
    } as Record<string, string>,
  },
  en: {
    brandTitle: 'CortexHands Control Plane',
    brandSub: 'Frontier Brain Plans & Reviews · Cheap Hands Execute in Git Worktrees',
    rangeAll: 'All Time',
    range7d: 'Last 7 Days',
    rangeToday: 'Today',
    refresh: 'Refresh',
    controlPlane: 'Control Plane',
    kpiCompression: 'Context Compression',
    kpiSaved: 'Est. Planner Tokens Saved',
    kpiSavedSub: 'Cache-deduped & resume-deduped',
    kpiWorkerTokens: 'Worker New / Cache Tokens',
    kpiCachePrefix: 'Cache hits',
    kpiCostPrefix: 'Cost',
    kpiSafety: 'Safety Interceptions',
    kpiScope: 'Scope',
    kpiGate: 'Gate',
    kpiBreaker: 'Breakers',
    dispatchedTasks: 'Dispatched Tasks',
    clickInspect: 'Click any task to inspect diff & gates',
    noTasks: 'No tasks yet. Dispatch a task via Antigravity or run cortex-hands demo --persist.',
    roundLabel: 'Round',
    workerLabel: 'Worker',
    branchLabel: 'Branch',
    gateLabel: 'Gate',
    scopeLabel: 'Scope',
    testsLabel: 'Tests',
    pass: 'PASS',
    fail: 'FAIL',
    violation: 'VIOLATION',
    filesChanged: 'file(s) changed',
    diffLines: 'diff lines',
    scopeViolationsTitle: 'Scope Violations',
    errorsTitle: 'Errors',
    approveBtn: 'Approve & Squash Merge',
    approveDisabledTitle: 'Gate checks must pass first',
    reworkBtn: 'Request Rework (--resume)',
    abortBtn: 'Abort & Clean Worktree',
    reworkPlaceholder: 'Enter targeted review comments for the worker...',
    sendRework: 'Send Rework',
    cancel: 'Cancel',
    workerSummary: 'Worker Summary',
    autoGateCmds: 'Automated Gate Commands',
    unifiedDiff: 'Unified Diff',
    truncated: 'truncated',
    waiting: 'Waiting for CortexHands tool result...',
    loadingOverview: 'Loading Control Plane...',
    loadingReview: 'Loading Review Packet',
    merging: 'Squash-merging approved worktree into main branch...',
    aborting: 'Aborting task and cleaning up isolated worktree...',
    reworking: 'Dispatching targeted rework to worker (--resume)...',
    reworkDone: 'Rework round completed. Inspect updated diff below.',
    mergedToast: 'Merged cleanly and cleaned up Git worktree.',
    abortedToast: 'Aborted task and removed temporary worktree.',
    statusMap: {
      COMPLETED: 'COMPLETED',
      AWAITING_REVIEW: 'AWAITING REVIEW',
      RUNNING: 'RUNNING',
      GATING: 'GATING',
      ISOLATING: 'ISOLATING',
      REWORK: 'REWORK',
      MERGING: 'MERGING',
      ABORTED: 'ABORTED',
      FAILED: 'FAILED',
      QUEUED: 'QUEUED',
    } as Record<string, string>,
  },
};

function detectDefaultLang(locale?: string): Lang {
  const raw = (locale || navigator.language || 'zh-CN').toLowerCase();
  return raw.startsWith('en') ? 'en' : 'zh';
}

const root = document.getElementById('app')!;
const app = new App({ name: 'CortexHands', version: '0.3.1' }, {});

let lang: Lang = detectDefaultLang();
let userPickedLang = false;
let currentPayload: AppPayload | null = null;
let currentRange: 'all' | '7d' | 'today' = 'all';
let busyMessage: string | null = null;
let toastMessage: string | null = null;
let reworkOpen = false;

function t() {
  return I18N[lang];
}

function formatStatus(status: string): string {
  return t().statusMap[status] ?? status;
}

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
  busyMessage = t().loadingOverview;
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
    toastMessage = `${err instanceof Error ? err.message : String(err)}`;
  } finally {
    busyMessage = null;
    render();
  }
}

async function openTaskReview(taskId: string): Promise<void> {
  busyMessage = `${t().loadingReview} (${taskId})...`;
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
    toastMessage = `${err instanceof Error ? err.message : String(err)}`;
  } finally {
    busyMessage = null;
    render();
  }
}

async function handleApprove(taskId: string): Promise<void> {
  busyMessage = t().merging;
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
      toastMessage = `${taskId}: ${t().mergedToast}`;
      await fetchOverview();
    }
  } catch (err) {
    toastMessage = `${err instanceof Error ? err.message : String(err)}`;
  } finally {
    busyMessage = null;
    render();
  }
}

async function handleAbort(taskId: string): Promise<void> {
  busyMessage = t().aborting;
  toastMessage = null;
  render();
  try {
    await app.callServerTool({
      name: 'abort_task',
      arguments: { taskId, reason: 'Aborted from CortexHands MCP App' },
    });
    toastMessage = `${taskId}: ${t().abortedToast}`;
    await fetchOverview();
  } catch (err) {
    toastMessage = `${err instanceof Error ? err.message : String(err)}`;
  } finally {
    busyMessage = null;
    render();
  }
}

async function handleReworkSubmit(taskId: string, comments: string): Promise<void> {
  if (!comments.trim()) return;
  busyMessage = t().reworking;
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
      toastMessage = t().reworkDone;
    } else if ((res as { isError?: boolean }).isError) {
      toastMessage = (res.content as Array<{ text?: string }>)?.[0]?.text ?? 'Rework failed';
    }
  } catch (err) {
    toastMessage = `${err instanceof Error ? err.message : String(err)}`;
  } finally {
    busyMessage = null;
    render();
  }
}

function renderLangToggle(): string {
  return `<button id="langToggleBtn" class="lang-btn" title="Switch Chinese / English">${lang === 'zh' ? '中文 / EN' : 'EN / 中文'}</button>`;
}

function renderOverview(data: OverviewPayload): string {
  const s = data.telemetry;
  const L = t();
  const workersHtml = data.workers
    .map(
      (w) =>
        `<span class="worker-chip"><span class="${w.available ? 'dot-on' : 'dot-off'}">&#9679;</span> <b>${esc(w.name)}</b>${w.version ? ` <span class="muted">${esc(w.version)}</span>` : ''}</span>`,
    )
    .join('');

  const tasksHtml =
    data.tasks.length === 0
      ? `<div class="empty">${esc(L.noTasks)}</div>`
      : data.tasks
          .map(
            (item) => `
          <div class="task-row" data-open-task="${esc(item.taskId)}">
            <div>
              <div class="task-title">${esc(item.title)}</div>
              <div class="muted small">${esc(item.taskId)} · ${esc(item.worker)} · ${L.roundLabel} ${esc(item.round)}</div>
            </div>
            <span class="pill ${statusClass(item.status)}">${esc(formatStatus(item.status))}</span>
          </div>`,
          )
          .join('');

  return `
    <div class="topbar">
      <div>
        <div class="title">${esc(L.brandTitle)}</div>
        <div class="muted small">${esc(L.brandSub)}</div>
      </div>
      <div class="actions">
        ${renderLangToggle()}
        <select id="rangeSel">
          <option value="all" ${currentRange === 'all' ? 'selected' : ''}>${esc(L.rangeAll)}</option>
          <option value="7d" ${currentRange === '7d' ? 'selected' : ''}>${esc(L.range7d)}</option>
          <option value="today" ${currentRange === 'today' ? 'selected' : ''}>${esc(L.rangeToday)}</option>
        </select>
        <button id="refreshBtn">${esc(L.refresh)}</button>
      </div>
    </div>

    <div class="workers-bar">${workersHtml}</div>

    <div class="kpi-grid">
      <div class="kpi">
        <div class="kpi-label">${esc(L.kpiCompression)}</div>
        <div class="kpi-value">${s.contextCompressionPercent}%</div>
        <div class="muted small">${s.totalWorkerRawChars.toLocaleString()} -> ${s.totalReviewPacketChars.toLocaleString()} chars</div>
      </div>
      <div class="kpi">
        <div class="kpi-label">${esc(L.kpiSaved)}</div>
        <div class="kpi-value">~${s.estimatedPlannerTokensSaved.toLocaleString()}</div>
        <div class="muted small">${esc(L.kpiSavedSub)}</div>
      </div>
      <div class="kpi">
        <div class="kpi-label">${esc(L.kpiWorkerTokens)}</div>
        <div class="kpi-value">${(s.totalWorkerUncachedInputTokens + s.totalWorkerOutputTokens).toLocaleString()}</div>
        <div class="muted small">${esc(L.kpiCachePrefix)}: ${s.totalWorkerCacheReadTokens.toLocaleString()} · ${esc(L.kpiCostPrefix)} $${s.totalWorkerCostUsd.toFixed(4)}</div>
      </div>
      <div class="kpi">
        <div class="kpi-label">${esc(L.kpiSafety)}</div>
        <div class="kpi-value">${s.scopeViolationsCaught + s.gateFailuresCaught}</div>
        <div class="muted small">${esc(L.kpiScope)} ${s.scopeViolationsCaught} · ${esc(L.kpiGate)} ${s.gateFailuresCaught} · ${esc(L.kpiBreaker)} ${s.circuitBreakersTriggered}</div>
      </div>
    </div>

    <div class="card">
      <div class="card-hd">
        <span>${esc(L.dispatchedTasks)} (${data.tasks.length})</span>
        <span class="muted small">${esc(L.clickInspect)}</span>
      </div>
      <div class="task-list">${tasksHtml}</div>
    </div>
  `;
}

function renderReview(data: ReviewPayload): string {
  const p = data.packet;
  const g = p.gateReport;
  const L = t();
  const canAct = p.status === 'AWAITING_REVIEW' || p.status === 'FAILED';

  const violationsHtml =
    g && g.scopeViolations.length > 0
      ? `<div class="alert-bad"><b>${esc(L.scopeViolationsTitle)} (${g.scopeViolations.length}):</b><ul>${g.scopeViolations
          .map((v) => `<li><code>${esc(v.file)}</code> — ${esc(v.reason)}</li>`)
          .join('')}</ul></div>`
      : '';

  const cmdsHtml =
    g && g.commandResults.length > 0
      ? `<div class="section">
          <div class="sec-title">${esc(L.autoGateCmds)}</div>
          ${g.commandResults
            .map(
              (c) => `<div class="gate-cmd">
                <span class="pill ${c.passed ? 'pill-ok' : 'pill-bad'}">${c.passed ? L.pass : L.fail}</span>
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
          <code>${esc(p.taskId)}</code> · ${esc(L.workerLabel)}: <b>${esc(p.worker)}</b> · ${esc(L.roundLabel)} ${p.currentRound}/${p.maxRounds} · ${esc(L.branchLabel)} <code>${esc(p.branch)}</code>
        </div>
      </div>
      <div class="actions">
        ${renderLangToggle()}
        <span class="pill ${statusClass(p.status)}">${esc(formatStatus(p.status))}</span>
        <button id="overviewBtn">${esc(L.controlPlane)}</button>
      </div>
    </div>

    ${
      g
        ? `<div class="gate-strip">
            <span class="pill ${g.passed ? 'pill-ok' : 'pill-bad'}">${esc(L.gateLabel)}: ${g.passed ? L.pass : L.fail}</span>
            <span class="pill ${g.scopePassed ? 'pill-ok' : 'pill-bad'}">${esc(L.scopeLabel)}: ${g.scopePassed ? L.pass : L.violation}</span>
            <span class="pill ${g.commandsPassed ? 'pill-ok' : 'pill-bad'}">${esc(L.testsLabel)}: ${g.commandsPassed ? L.pass : L.fail}</span>
            <span class="muted small">${g.changedFiles.length} ${esc(L.filesChanged)} · ${g.totalDiffLines} ${esc(L.diffLines)}</span>
          </div>`
        : ''
    }

    <div class="rec-banner">${esc(p.recommendation)}</div>
    ${violationsHtml}

    ${
      p.latestErrors.length > 0
        ? `<div class="alert-bad"><b>${esc(L.errorsTitle)}:</b><ul>${p.latestErrors.map((e) => `<li>${esc(e)}</li>`).join('')}</ul></div>`
        : ''
    }

    ${
      canAct
        ? `<div class="action-bar">
            <button class="btn-ok" id="approveBtn" ${g && !g.passed ? `disabled title="${esc(L.approveDisabledTitle)}"` : ''}>${esc(L.approveBtn)}</button>
            <button class="btn-warn" id="toggleReworkBtn" ${p.circuitBreakerTriggered ? 'disabled' : ''}>${esc(L.reworkBtn)}</button>
            <button class="btn-bad" id="abortBtn">${esc(L.abortBtn)}</button>
          </div>
          ${
            reworkOpen
              ? `<div class="rework-box">
                  <textarea id="reworkInput" rows="3" placeholder="${esc(L.reworkPlaceholder)}"></textarea>
                  <div class="actions" style="margin-top:8px;">
                    <button class="btn-warn" id="sendReworkBtn">${esc(L.sendRework)}</button>
                    <button id="cancelReworkBtn">${esc(L.cancel)}</button>
                  </div>
                </div>`
              : ''
          }`
        : ''
    }

    ${
      p.latestAssistantSummary
        ? `<div class="section"><div class="sec-title">${esc(L.workerSummary)}</div><div class="summary-box">${esc(p.latestAssistantSummary)}</div></div>`
        : ''
    }

    ${cmdsHtml}

    ${
      g
        ? `<div class="section">
            <div class="sec-title">${esc(L.unifiedDiff)} (${g.totalDiffLines} ${esc(L.diffLines)}${g.diffTruncated ? `, ${esc(L.truncated)}` : ''})</div>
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

  let body = `<div class="empty">${esc(t().waiting)}</div>`;
  if (currentPayload?.kind === 'overview') {
    body = renderOverview(currentPayload);
  } else if (currentPayload?.kind === 'review') {
    body = renderReview(currentPayload);
  }

  root.innerHTML = banner + body;

  document.getElementById('langToggleBtn')?.addEventListener('click', () => {
    userPickedLang = true;
    lang = lang === 'zh' ? 'en' : 'zh';
    render();
  });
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

app.ontoolinput = ({ arguments: args }) => {
  const title =
    typeof (args as Record<string, unknown>)?.title === 'string'
      ? (args as Record<string, unknown>).title
      : '';
  busyMessage =
    lang === 'zh'
      ? title
        ? `正在隔离 Git Worktree 中执行「${title}」...`
        : '正在执行 CortexHands 工具...'
      : title
        ? `Executing "${title}" in isolated Git worktree...`
        : 'Running CortexHands tool...';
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
  if (ctx.locale && !userPickedLang) {
    lang = detectDefaultLang(ctx.locale);
    render();
  }
};

async function boot(): Promise<void> {
  render();
  await app.connect();
  const ctx = app.getHostContext();
  if (ctx?.theme) applyDocumentTheme(ctx.theme);
  if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
  if (ctx?.locale && !userPickedLang) {
    lang = detectDefaultLang(ctx.locale);
    render();
  }

  if (!currentPayload && !busyMessage) {
    await fetchOverview();
  }
}

void boot();
