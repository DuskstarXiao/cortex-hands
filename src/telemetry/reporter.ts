import type { TaskRecord, TelemetrySummary } from '../types.js';
import type { TaskStore } from '../core/store.js';

export type TelemetryRange = 'today' | '7d' | 'all';

function isInRange(isoDate: string, range: TelemetryRange, now: Date): boolean {
  if (range === 'all') return true;
  const ts = new Date(isoDate).getTime();
  if (Number.isNaN(ts)) return false;

  if (range === 'today') {
    const startOfDay = new Date(now);
    startOfDay.setHours(0, 0, 0, 0);
    return ts >= startOfDay.getTime();
  }

  const sevenDaysMs = 7 * 24 * 60 * 60 * 1000;
  return ts >= now.getTime() - sevenDaysMs;
}

/**
 * Computes transparent, auditable cost-savings and quality-gate telemetry across tasks.
 *
 * Estimation formula (intentionally conservative & transparent):
 * - Offloaded worker token load ~= reported worker (input + output tokens), OR rawOutputChars / 4.
 * - Planner review cost ~= reviewPacketChars / 4 (the compressed diff + gate summary returned to planner).
 * - Net estimated planner tokens saved = max(0, offloadedTokens - reviewTokens).
 */
export function buildTelemetrySummary(
  tasks: TaskRecord[],
  range: TelemetryRange = 'all',
  now = new Date(),
): TelemetrySummary {
  const filtered = tasks.filter((t) => isInRange(t.createdAt, range, now));

  let completedTasks = 0;
  let abortedTasks = 0;
  let failedTasks = 0;
  let activeTasks = 0;
  let firstPassCompleted = 0;
  let totalCompletedRounds = 0;
  let totalWorkerDurationMs = 0;
  let totalWorkerRawChars = 0;
  let totalReviewPacketChars = 0;
  let estimatedOffloadedTokens = 0;
  let scopeViolationsCaught = 0;
  let gateFailuresCaught = 0;
  let circuitBreakersTriggered = 0;

  const byWorker: TelemetrySummary['byWorker'] = {};

  for (const task of filtered) {
    if (task.status === 'COMPLETED') {
      completedTasks += 1;
      totalCompletedRounds += task.rounds.length;
      if (task.rounds.length === 1) firstPassCompleted += 1;
    } else if (task.status === 'ABORTED') {
      abortedTasks += 1;
    } else if (task.status === 'FAILED') {
      failedTasks += 1;
    } else {
      activeTasks += 1;
    }

    if (task.circuitBreakerTriggered) {
      circuitBreakersTriggered += 1;
    }

    let workerEntry = byWorker[task.worker];
    if (!workerEntry) {
      workerEntry = { tasks: 0, completed: 0, totalRounds: 0, totalDurationMs: 0 };
      byWorker[task.worker] = workerEntry;
    }
    workerEntry.tasks += 1;
    if (task.status === 'COMPLETED') workerEntry.completed += 1;
    workerEntry.totalRounds += task.rounds.length;

    for (const round of task.rounds) {
      const roundDuration =
        round.usage?.durationMs ??
        (round.finishedAt
          ? Math.max(0, new Date(round.finishedAt).getTime() - new Date(round.startedAt).getTime())
          : 0);
      totalWorkerDurationMs += roundDuration;
      workerEntry.totalDurationMs += roundDuration;

      const rawChars = round.rawOutputChars + (round.gateReport?.rawOutputChars ?? 0);
      const packetChars = round.gateReport?.compressedPacketChars ?? round.assistantSummary.length;
      totalWorkerRawChars += rawChars;
      totalReviewPacketChars += packetChars;

      const reportedTokens =
        (round.usage?.inputTokens ?? 0) + (round.usage?.outputTokens ?? 0);
      estimatedOffloadedTokens += reportedTokens > 0 ? reportedTokens : Math.ceil(rawChars / 4);

      if (round.gateReport) {
        scopeViolationsCaught += round.gateReport.scopeViolations.length;
        if (!round.gateReport.commandsPassed) {
          gateFailuresCaught += 1;
        }
      }
    }
  }

  const firstPassApprovalRate =
    completedTasks > 0 ? Math.round((firstPassCompleted / completedTasks) * 1000) / 10 : 0;
  const averageRoundsPerCompletedTask =
    completedTasks > 0 ? Math.round((totalCompletedRounds / completedTasks) * 100) / 100 : 0;

  const contextCompressionPercent =
    totalWorkerRawChars > 0
      ? Math.max(
          0,
          Math.round(((totalWorkerRawChars - totalReviewPacketChars) / totalWorkerRawChars) * 1000) /
            10,
        )
      : 0;

  const plannerReviewTokens = Math.ceil(totalReviewPacketChars / 4);
  const estimatedPlannerTokensSaved = Math.max(0, estimatedOffloadedTokens - plannerReviewTokens);

  return {
    range,
    generatedAt: now.toISOString(),
    totalTasks: filtered.length,
    completedTasks,
    abortedTasks,
    failedTasks,
    activeTasks,
    firstPassApprovalRate,
    averageRoundsPerCompletedTask,
    totalWorkerDurationMs,
    totalWorkerRawChars,
    totalReviewPacketChars,
    contextCompressionPercent,
    estimatedPlannerTokensSaved,
    scopeViolationsCaught,
    gateFailuresCaught,
    circuitBreakersTriggered,
    byWorker,
  };
}

export function formatTelemetryMarkdown(summary: TelemetrySummary): string {
  const lines = [
    `# CortexHands Telemetry Report (${summary.range})`,
    '',
    `| Metric | Value |`,
    `| :--- | :--- |`,
    `| Total Tasks | ${summary.totalTasks} (Completed: ${summary.completedTasks}, Active: ${summary.activeTasks}, Aborted: ${summary.abortedTasks}, Failed: ${summary.failedTasks}) |`,
    `| First-Pass Approval Rate | ${summary.firstPassApprovalRate}% |`,
    `| Avg Rounds / Completed Task | ${summary.averageRoundsPerCompletedTask} |`,
    `| Context Compression Ratio | ${summary.contextCompressionPercent}% (${summary.totalWorkerRawChars} raw chars -> ${summary.totalReviewPacketChars} review chars) |`,
    `| Est. Planner Tokens Saved | ~${summary.estimatedPlannerTokensSaved.toLocaleString('en-US')} tokens |`,
    `| Scope Violations Intercepted | ${summary.scopeViolationsCaught} |`,
    `| Automated Gate Failures Caught | ${summary.gateFailuresCaught} |`,
    `| Circuit Breakers Triggered | ${summary.circuitBreakersTriggered} |`,
    `| Total Worker Execution Time | ${(summary.totalWorkerDurationMs / 1000).toFixed(1)}s |`,
  ];

  const workerNames = Object.keys(summary.byWorker);
  if (workerNames.length > 0) {
    lines.push('', '## Breakdown By Worker', '', '| Worker | Tasks | Completed | Rounds | Time |', '| :--- | :--- | :--- | :--- | :--- |');
    for (const name of workerNames) {
      const w = summary.byWorker[name]!;
      lines.push(
        `| ${name} | ${w.tasks} | ${w.completed} | ${w.totalRounds} | ${(w.totalDurationMs / 1000).toFixed(1)}s |`,
      );
    }
  }

  lines.push(
    '',
    '> *Note: Estimated planner tokens saved compares offloaded worker token/character volume against the compressed review packets returned to the planner.*',
  );
  return lines.join('\n');
}

export class TelemetryReporter {
  constructor(private readonly store: TaskStore) {}

  getSummary(range: TelemetryRange = 'all'): TelemetrySummary {
    return buildTelemetrySummary(this.store.list(), range);
  }

  getMarkdownReport(range: TelemetryRange = 'all'): string {
    return formatTelemetryMarkdown(this.getSummary(range));
  }
}
