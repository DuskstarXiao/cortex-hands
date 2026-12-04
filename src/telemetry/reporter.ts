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
 * Computes honest, auditable cost-savings and quality-gate telemetry across tasks.
 *
 * Key rigor safeguards:
 * 1. `--resume` deduplication: CLI tools such as WorkBuddy report cumulative token totals
 *    when resuming the same sessionId. We compute per-round deltas so resumed rounds are never
 *    double-counted.
 * 2. Prompt-cache separation: `cacheReadTokens` are separated from uncached input tokens so
 *    estimated planner savings are conservative and never inflated by cache hits.
 * 3. Estimation formula:
 *    offloadedWorkTokens = uncachedInputTokens + outputTokens (or rawChars / 4 if unreported)
 *    plannerReviewTokens = reviewPacketChars / 4
 *    estimatedPlannerTokensSaved = max(0, offloadedWorkTokens - plannerReviewTokens)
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
  let totalWorkerUncachedInputTokens = 0;
  let totalWorkerCacheReadTokens = 0;
  let totalWorkerOutputTokens = 0;
  let totalWorkerCostUsd = 0;
  let estimatedOffloadedTokens = 0;
  let scopeViolationsCaught = 0;
  let gateFailuresCaught = 0;
  let circuitBreakersTriggered = 0;

  const byWorker: TelemetrySummary['byWorker'] = {};
  const workerModelSets = new Map<string, Set<string>>();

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
      workerEntry = {
        tasks: 0,
        completed: 0,
        totalRounds: 0,
        totalDurationMs: 0,
        totalCostUsd: 0,
        models: [],
      };
      byWorker[task.worker] = workerEntry;
      workerModelSets.set(task.worker, new Set<string>());
    }
    workerEntry.tasks += 1;
    if (task.status === 'COMPLETED') workerEntry.completed += 1;
    workerEntry.totalRounds += task.rounds.length;

    // Track last cumulative totals per sessionId inside this task to deduplicate --resume runs
    const prevBySession = new Map<
      string,
      { input: number; cache: number; output: number; cost: number }
    >();

    for (const round of task.rounds) {
      const roundDuration =
        round.usage?.durationMs ??
        (round.finishedAt
          ? Math.max(0, new Date(round.finishedAt).getTime() - new Date(round.startedAt).getTime())
          : 0);
      totalWorkerDurationMs += roundDuration;
      workerEntry.totalDurationMs += roundDuration;

      if (round.usage?.model) {
        workerModelSets.get(task.worker)!.add(round.usage.model);
      }

      const rawChars = round.rawOutputChars + (round.gateReport?.rawOutputChars ?? 0);
      const packetChars = round.gateReport?.compressedPacketChars ?? round.assistantSummary.length;
      totalWorkerRawChars += rawChars;
      totalReviewPacketChars += packetChars;

      const rawInput = round.usage?.inputTokens ?? 0;
      const rawCache = round.usage?.cacheReadTokens ?? 0;
      const rawOutput = round.usage?.outputTokens ?? 0;
      const rawCost = round.usage?.totalCostUsd ?? 0;

      let deltaInput = rawInput;
      let deltaCache = rawCache;
      let deltaOutput = rawOutput;
      let deltaCost = rawCost;

      if (round.sessionId && (rawInput > 0 || rawOutput > 0)) {
        const prev = prevBySession.get(round.sessionId);
        if (prev && rawInput >= prev.input && rawOutput >= prev.output) {
          deltaInput = rawInput - prev.input;
          deltaCache = Math.max(0, rawCache - prev.cache);
          deltaOutput = rawOutput - prev.output;
          deltaCost = Math.max(0, rawCost - prev.cost);
        }
        prevBySession.set(round.sessionId, {
          input: rawInput,
          cache: rawCache,
          output: rawOutput,
          cost: rawCost,
        });
      }

      const uncachedInput = Math.max(0, deltaInput - deltaCache);
      totalWorkerUncachedInputTokens += uncachedInput;
      totalWorkerCacheReadTokens += deltaCache;
      totalWorkerOutputTokens += deltaOutput;
      totalWorkerCostUsd += deltaCost;
      workerEntry.totalCostUsd += deltaCost;

      const reportedNonCacheTokens = uncachedInput + deltaOutput;
      estimatedOffloadedTokens +=
        reportedNonCacheTokens > 0 ? reportedNonCacheTokens : Math.ceil(rawChars / 4);

      if (round.gateReport) {
        scopeViolationsCaught += round.gateReport.scopeViolations.length;
        if (!round.gateReport.commandsPassed) {
          gateFailuresCaught += 1;
        }
      }
    }
  }

  for (const [workerName, modelSet] of workerModelSets.entries()) {
    byWorker[workerName]!.models = Array.from(modelSet).sort();
    byWorker[workerName]!.totalCostUsd =
      Math.round(byWorker[workerName]!.totalCostUsd * 10000) / 10000;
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
  totalWorkerCostUsd = Math.round(totalWorkerCostUsd * 10000) / 10000;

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
    totalWorkerUncachedInputTokens,
    totalWorkerCacheReadTokens,
    totalWorkerOutputTokens,
    totalWorkerCostUsd,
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
    `| Context Compression Ratio | ${summary.contextCompressionPercent}% (${summary.totalWorkerRawChars.toLocaleString('en-US')} raw chars -> ${summary.totalReviewPacketChars.toLocaleString('en-US')} review chars) |`,
    `| Worker New (Uncached) Tokens | ${summary.totalWorkerUncachedInputTokens.toLocaleString('en-US')} in + ${summary.totalWorkerOutputTokens.toLocaleString('en-US')} out |`,
    `| Worker Prompt Cache Hits | ${summary.totalWorkerCacheReadTokens.toLocaleString('en-US')} tokens (excluded from savings) |`,
    `| Est. Planner Tokens Saved | ~${summary.estimatedPlannerTokensSaved.toLocaleString('en-US')} tokens (cache-deduped & resume-deduped) |`,
    `| Worker Reported Cost | $${summary.totalWorkerCostUsd.toFixed(4)} |`,
    `| Scope Violations Intercepted | ${summary.scopeViolationsCaught} |`,
    `| Automated Gate Failures Caught | ${summary.gateFailuresCaught} |`,
    `| Circuit Breakers Triggered | ${summary.circuitBreakersTriggered} |`,
    `| Total Worker Execution Time | ${(summary.totalWorkerDurationMs / 1000).toFixed(1)}s |`,
  ];

  const workerNames = Object.keys(summary.byWorker);
  if (workerNames.length > 0) {
    lines.push(
      '',
      '## Breakdown By Worker',
      '',
      '| Worker | Models | Tasks | Completed | Rounds | Cost | Time |',
      '| :--- | :--- | :--- | :--- | :--- | :--- | :--- |',
    );
    for (const name of workerNames) {
      const w = summary.byWorker[name]!;
      lines.push(
        `| ${name} | ${w.models.join(', ') || 'n/a'} | ${w.tasks} | ${w.completed} | ${w.totalRounds} | $${w.totalCostUsd.toFixed(4)} | ${(w.totalDurationMs / 1000).toFixed(1)}s |`,
      );
    }
  }

  lines.push(
    '',
    '> *Methodology: Resumed CLI sessions are deduplicated per round, and prompt-cache hits are excluded so planner savings remain strictly conservative.*',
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
