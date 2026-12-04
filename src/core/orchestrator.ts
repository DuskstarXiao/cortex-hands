import crypto from 'node:crypto';
import type {
  ApproveTaskInput,
  BatchDispatchResult,
  BatchSubtaskInput,
  BatchTaskOutcome,
  DispatchBatchInput,
  DispatchTaskInput,
  ReviewPacket,
  ReworkTaskInput,
  RoundRecord,
  TaskEvent,
  TaskRecord,
} from '../types.js';
import { AdapterRegistry } from '../adapters/registry.js';
import type { WorkerAdapter } from '../adapters/types.js';
import { loadProjectConfig } from '../config/project-config.js';
import { detectProjectGateCommands } from '../gate/auto-detect.js';
import { GateRunner } from '../gate/runner.js';
import { DEFAULT_FORBIDDEN_PATHS, matchGlob, normalizeRelativePath } from '../git/scope-guard.js';
import { WorktreeManager, type MergeResult } from '../git/worktree.js';
import { globalProcessRegistry } from '../process/kill-tree.js';
import { defaultLogger, type Logger } from '../utils/logger.js';
import { TaskStore } from './store.js';

export interface OrchestratorOptions {
  store?: TaskStore;
  registry?: AdapterRegistry;
  worktreeManager?: WorktreeManager;
  gateRunner?: GateRunner;
  logger?: Logger;
  defaultMaxRounds?: number;
  defaultMaxTurnsPerRound?: number;
  defaultTimeoutMs?: number;
}

export interface TaskStatusView {
  taskId: string;
  title: string;
  status: TaskRecord['status'];
  worker: string;
  currentRound: number;
  maxRounds: number;
  branch: string;
  worktreePath: string;
  sessionId?: string;
  circuitBreakerTriggered: boolean;
  circuitBreakerReason?: string;
  updatedAt: string;
  recentEvents: TaskEvent[];
  latestRoundSummary?: string;
  gatePassed?: boolean;
}

function generateTaskId(): string {
  const ts = Date.now().toString(36);
  const rand = crypto.randomBytes(2).toString('hex');
  return `task-${ts}-${rand}`;
}

/**
 * Checks whether parallel batch subtasks declare overlapping allowedPaths (or unbounded scope),
 * helping the planner catch potential merge conflicts before dispatching.
 */
export function detectScopeOverlapWarnings(tasks: BatchSubtaskInput[]): string[] {
  const warnings: string[] = [];
  for (let i = 0; i < tasks.length; i++) {
    const a = tasks[i]!;
    const aAllowed = (a.allowedPaths ?? []).filter((p) => !p.startsWith('!'));
    if (aAllowed.length === 0) {
      warnings.push(
        `Subtask "${a.title}" has no allowedPaths restriction; parallel edits may overlap other tasks.`,
      );
      continue;
    }

    for (let j = i + 1; j < tasks.length; j++) {
      const b = tasks[j]!;
      const bAllowed = (b.allowedPaths ?? []).filter((p) => !p.startsWith('!'));
      if (bAllowed.length === 0) continue;

      const overlaps = aAllowed.some((pa) => {
        const na = normalizeRelativePath(pa).replace(/\/\*\*$/, '');
        return bAllowed.some((pb) => {
          const nb = normalizeRelativePath(pb).replace(/\/\*\*$/, '');
          return (
            na === nb ||
            matchGlob(na, pb) ||
            matchGlob(nb, pa) ||
            na.startsWith(nb + '/') ||
            nb.startsWith(na + '/')
          );
        });
      });

      if (overlaps) {
        warnings.push(
          `Potential merge overlap between "${a.title}" (${aAllowed.join(', ')}) and "${b.title}" (${bAllowed.join(', ')}).`,
        );
      }
    }
  }
  return warnings;
}

export function buildWorkerSystemContract(task: TaskRecord): string {
  const lines = [
    'You are an execution worker orchestrated by CortexHands inside an isolated Git worktree.',
    `Worktree root: ${task.worktreePath}`,
    'Follow these strict rules:',
    '1. Make minimal, clean, well-tested changes that satisfy the acceptance criteria.',
    '2. Do NOT run git push, git merge, or modify files outside this worktree.',
  ];

  if (task.allowedPaths.length > 0) {
    lines.push(`3. Scope boundary — ONLY edit files matching: ${task.allowedPaths.join(', ')}`);
  }
  if (task.acceptanceCriteria.length > 0) {
    lines.push('Acceptance criteria:');
    for (const [idx, item] of task.acceptanceCriteria.entries()) {
      lines.push(`  ${idx + 1}. ${item}`);
    }
  }
  if (task.gateCommands.length > 0) {
    lines.push(`Before finishing, make sure these checks pass: ${task.gateCommands.join(' && ')}`);
  }
  lines.push('End your response with a concise summary of what changed and what you verified.');
  return lines.join('\n');
}

export function buildReworkPrompt(input: ReworkTaskInput, prevRound?: RoundRecord): string {
  const parts = [
    'The reviewer rejected the previous attempt and requested targeted rework.',
    '',
    '## Reviewer Feedback',
    input.reviewComments.trim(),
  ];

  if (input.focusFiles && input.focusFiles.length > 0) {
    parts.push('', '## Focus Files', ...input.focusFiles.map((f) => `- ${f}`));
  }

  if (prevRound?.gateReport && !prevRound.gateReport.passed) {
    parts.push('', '## Automated Gate Failures From Previous Round');
    for (const v of prevRound.gateReport.scopeViolations) {
      parts.push(`- [SCOPE VIOLATION] ${v.file}: ${v.reason} (revert or move this change)`);
    }
    for (const cmd of prevRound.gateReport.commandResults.filter((c) => !c.passed)) {
      parts.push(`- [GATE FAILED] \`${cmd.command}\` (exit ${cmd.exitCode}):\n${cmd.summary}`);
    }
  }

  parts.push(
    '',
    'Fix ALL issues above inside this same worktree without breaking existing behavior, then summarize your fixes concisely.',
  );
  return parts.join('\n');
}

export class Orchestrator {
  readonly store: TaskStore;
  readonly registry: AdapterRegistry;
  readonly worktreeManager: WorktreeManager;
  readonly gateRunner: GateRunner;
  private readonly logger: Logger;
  private readonly defaultMaxRounds: number;
  private readonly defaultMaxTurnsPerRound: number;
  private readonly defaultTimeoutMs: number;
  private readonly activeControllers = new Map<string, AbortController>();

  constructor(options: OrchestratorOptions = {}) {
    this.store = options.store ?? new TaskStore();
    this.registry = options.registry ?? new AdapterRegistry(true);
    this.worktreeManager = options.worktreeManager ?? new WorktreeManager();
    this.gateRunner = options.gateRunner ?? new GateRunner(this.worktreeManager);
    this.logger = options.logger ?? defaultLogger;
    this.defaultMaxRounds = options.defaultMaxRounds ?? 3;
    this.defaultMaxTurnsPerRound = options.defaultMaxTurnsPerRound ?? 15;
    this.defaultTimeoutMs = options.defaultTimeoutMs ?? 300_000;
  }

  private addEvent(
    task: TaskRecord,
    type: string,
    message: string,
    meta?: Record<string, unknown>,
  ): void {
    const evt: TaskEvent = {
      timestamp: new Date().toISOString(),
      type,
      message,
      ...(meta ? { meta } : {}),
    };
    task.events.push(evt);
    if (task.events.length > 100) {
      task.events = task.events.slice(-100);
    }
    task.updatedAt = evt.timestamp;
    this.store.appendAuditEvent(task.id, evt);
  }

  async dispatchTask(
    input: DispatchTaskInput,
  ): Promise<{ task: TaskRecord; reviewPacket?: ReviewPacket }> {
    const repo = await this.worktreeManager.inspectRepo(input.repoPath);
    const projectConfig = loadProjectConfig(repo.repoRoot);
    const worker = await this.registry.resolveWorker(input.worker ?? projectConfig.defaultWorker);

    let resolvedGateCommands: string[];
    if (input.gateCommands !== undefined) {
      resolvedGateCommands = input.gateCommands;
    } else if (projectConfig.gateCommands !== undefined) {
      resolvedGateCommands = projectConfig.gateCommands;
    } else if (input.autoDetectGates ?? projectConfig.autoDetectGates ?? false) {
      resolvedGateCommands = detectProjectGateCommands(repo.repoRoot).commands;
    } else {
      resolvedGateCommands = [];
    }

    const taskId = generateTaskId();
    const now = new Date().toISOString();

    const task: TaskRecord = {
      id: taskId,
      title: input.title,
      repoRoot: repo.repoRoot,
      baseBranch: repo.baseBranch,
      baseCommit: repo.baseCommit,
      branch: `cortex-hands/${taskId}`,
      worktreePath: '',
      worker: worker.name,
      model: input.model ?? projectConfig.defaultModel,
      status: 'QUEUED',
      acceptanceCriteria: input.acceptanceCriteria,
      allowedPaths: input.allowedPaths ?? projectConfig.allowedPaths ?? [],
      forbiddenPaths: input.forbiddenPaths ?? projectConfig.forbiddenPaths ?? DEFAULT_FORBIDDEN_PATHS,
      gateCommands: resolvedGateCommands,
      maxRounds: Math.max(1, input.maxRounds ?? projectConfig.maxRounds ?? this.defaultMaxRounds),
      maxTurnsPerRound: Math.max(
        1,
        input.maxTurnsPerRound ?? projectConfig.maxTurnsPerRound ?? this.defaultMaxTurnsPerRound,
      ),
      timeoutMs: Math.max(5_000, input.timeoutMs ?? projectConfig.timeoutMs ?? this.defaultTimeoutMs),
      currentRound: 0,
      rounds: [],
      events: [],
      createdAt: now,
      updatedAt: now,
      circuitBreakerTriggered: false,
    };

    this.addEvent(task, 'queued', `Task queued for worker "${worker.name}"`, {
      repoRoot: repo.repoRoot,
      baseBranch: repo.baseBranch,
      baseCommit: repo.baseCommit.slice(0, 8),
      gateCommands: resolvedGateCommands,
    });

    task.status = 'ISOLATING';
    this.store.save(task);

    try {
      const wt = await this.worktreeManager.createWorktree(repo.repoRoot, taskId, repo.baseCommit);
      task.branch = wt.branch;
      task.worktreePath = wt.worktreePath;
      this.addEvent(task, 'isolated', `Created isolated git worktree at ${wt.worktreePath}`, {
        branch: wt.branch,
      });
      this.store.save(task);
    } catch (err: unknown) {
      task.status = 'FAILED';
      const msg = err instanceof Error ? err.message : String(err);
      this.addEvent(task, 'error', `Failed to create worktree: ${msg}`);
      this.store.save(task);
      throw err;
    }

    const roundPromise = this.executeRound(task, worker, input.prompt);
    if (input.async) {
      void roundPromise.catch((err: unknown) => {
        this.logger.error('Async round execution error', {
          taskId: task.id,
          error: err instanceof Error ? err.message : String(err),
        });
      });
      return { task };
    }

    await roundPromise;
    const updated = this.store.get(task.id) ?? task;
    const reviewPacket = await this.getReviewPacket(updated.id);
    return { task: updated, reviewPacket };
  }

  /**
   * Dispatches multiple independent subtasks concurrently into separate isolated Git worktrees,
   * using a bounded worker pool and pre-flight scope overlap warnings.
   */
  async dispatchBatch(input: DispatchBatchInput): Promise<BatchDispatchResult> {
    if (input.tasks.length === 0) {
      throw new Error('dispatchBatch requires at least one subtask.');
    }
    const repo = await this.worktreeManager.inspectRepo(input.repoPath);
    const scopeOverlapWarnings = detectScopeOverlapWarnings(input.tasks);
    const maxConcurrency = Math.min(5, Math.max(1, input.maxConcurrency ?? 3));

    const results: BatchTaskOutcome[] = new Array(input.tasks.length);
    let nextIdx = 0;

    const runNext = async (): Promise<void> => {
      while (nextIdx < input.tasks.length) {
        const idx = nextIdx;
        nextIdx += 1;
        const sub = input.tasks[idx]!;
        try {
          const { task, reviewPacket } = await this.dispatchTask({
            repoPath: repo.repoRoot,
            title: sub.title,
            prompt: sub.prompt,
            acceptanceCriteria: sub.acceptanceCriteria,
            allowedPaths: sub.allowedPaths,
            gateCommands: sub.gateCommands,
            autoDetectGates: sub.autoDetectGates,
            worker: sub.worker ?? input.defaultWorker,
            model: sub.model ?? input.defaultModel,
            maxRounds: sub.maxRounds,
            maxTurnsPerRound: sub.maxTurnsPerRound,
            timeoutMs: sub.timeoutMs,
            async: false,
          });
          results[idx] = {
            title: sub.title,
            ok: true,
            taskId: task.id,
            status: task.status,
            reviewPacket,
          };
        } catch (err: unknown) {
          results[idx] = {
            title: sub.title,
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          };
        }
      }
    };

    const poolSize = Math.min(maxConcurrency, input.tasks.length);
    await Promise.all(Array.from({ length: poolSize }, () => runNext()));

    const succeeded = results.filter((r) => r.ok).length;
    return {
      repoRoot: repo.repoRoot,
      totalTasks: input.tasks.length,
      succeeded,
      failed: input.tasks.length - succeeded,
      scopeOverlapWarnings,
      results,
    };
  }

  private async executeRound(
    task: TaskRecord,
    worker: WorkerAdapter,
    prompt: string,
  ): Promise<void> {
    task.currentRound += 1;
    task.status = 'RUNNING';
    const roundRecord: RoundRecord = {
      round: task.currentRound,
      prompt,
      startedAt: new Date().toISOString(),
      rawOutputChars: 0,
      assistantSummary: '',
      errors: [],
    };
    task.rounds.push(roundRecord);
    this.addEvent(
      task,
      'round_started',
      `Round ${task.currentRound}/${task.maxRounds} started on worker "${worker.name}"`,
      { resumeSessionId: task.sessionId },
    );
    this.store.save(task);

    const controller = new AbortController();
    this.activeControllers.set(task.id, controller);

    try {
      const result = await worker.execute({
        taskId: task.id,
        worktreePath: task.worktreePath,
        prompt,
        systemPromptAppend: buildWorkerSystemContract(task),
        sessionId: task.sessionId,
        model: task.model,
        maxTurns: task.maxTurnsPerRound,
        timeoutMs: task.timeoutMs,
        signal: controller.signal,
        onProgress: (evt) => {
          if (evt.sessionId && !task.sessionId) {
            task.sessionId = evt.sessionId;
          }
          this.addEvent(task, `worker_${evt.type}`, evt.message);
          this.store.save(task);
        },
      });

      roundRecord.finishedAt = new Date().toISOString();
      roundRecord.exitCode = result.exitCode;
      roundRecord.timedOut = result.timedOut;
      roundRecord.cancelled = result.cancelled;
      roundRecord.rawOutputChars = result.rawOutputChars;
      roundRecord.assistantSummary = result.assistantSummary;
      roundRecord.errors = result.errors;
      roundRecord.usage = result.usage;
      if (result.sessionId) {
        roundRecord.sessionId = result.sessionId;
        task.sessionId = result.sessionId;
      }

      const latestStoredStatus = this.store.get(task.id)?.status;
      if (result.cancelled || controller.signal.aborted || latestStoredStatus === 'ABORTED') {
        task.status = 'ABORTED';
        this.addEvent(task, 'aborted', 'Round cancelled');
        this.store.save(task);
        return;
      }

      // Run automated quality gate even if worker returned non-zero, so planner sees exact state
      task.status = 'GATING';
      this.addEvent(task, 'gating', 'Running Scope Guard and automated verification gates');
      this.store.save(task);

      const gateReport = await this.gateRunner.evaluate({
        worktreePath: task.worktreePath,
        baseCommit: task.baseCommit,
        allowedPaths: task.allowedPaths,
        forbiddenPaths: task.forbiddenPaths,
        gateCommands: task.gateCommands,
      });
      roundRecord.gateReport = gateReport;

      const workerErrored =
        result.timedOut ||
        (result.exitCode !== null && result.exitCode !== 0) ||
        result.errors.length > 0;

      if (workerErrored && gateReport.changedFiles.length === 0) {
        task.status = 'FAILED';
        this.addEvent(
          task,
          'round_failed',
          `Round ${task.currentRound} failed without code changes: ${result.errors.join('; ') || `exit ${result.exitCode}`}`,
        );
      } else {
        task.status = 'AWAITING_REVIEW';
        this.addEvent(
          task,
          'awaiting_review',
          `Round ${task.currentRound} ready for planner review (gate=${gateReport.passed ? 'PASS' : 'FAIL'}, files=${gateReport.changedFiles.length})`,
        );
      }

      this.store.save(task);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      roundRecord.finishedAt = new Date().toISOString();
      roundRecord.errors.push(msg);
      task.status = 'FAILED';
      this.addEvent(task, 'error', `Round ${task.currentRound} threw exception: ${msg}`);
      this.store.save(task);
    } finally {
      this.activeControllers.delete(task.id);
    }
  }

  getTaskStatus(taskId: string): TaskStatusView {
    const task = this.requireTask(taskId);
    const latest = task.rounds[task.rounds.length - 1];
    return {
      taskId: task.id,
      title: task.title,
      status: task.status,
      worker: task.worker,
      currentRound: task.currentRound,
      maxRounds: task.maxRounds,
      branch: task.branch,
      worktreePath: task.worktreePath,
      sessionId: task.sessionId,
      circuitBreakerTriggered: task.circuitBreakerTriggered,
      circuitBreakerReason: task.circuitBreakerReason,
      updatedAt: task.updatedAt,
      recentEvents: task.events.slice(-8),
      latestRoundSummary: latest?.assistantSummary,
      gatePassed: latest?.gateReport?.passed,
    };
  }

  async getReviewPacket(taskId: string, maxDiffLines?: number): Promise<ReviewPacket> {
    const task = this.requireTask(taskId);
    const latest = task.rounds[task.rounds.length - 1];
    let gateReport = latest?.gateReport;

    // Allow planner to request a larger/smaller diff window on demand
    if (
      maxDiffLines &&
      gateReport &&
      task.worktreePath &&
      ['AWAITING_REVIEW', 'FAILED'].includes(task.status)
    ) {
      const refreshed = await this.worktreeManager.getDiffSnapshot(
        task.worktreePath,
        task.baseCommit,
        maxDiffLines,
      );
      gateReport = {
        ...gateReport,
        diffStat: refreshed.diffStat,
        diffExcerpt: refreshed.diffExcerpt,
        diffTruncated: refreshed.diffTruncated,
        totalDiffLines: refreshed.totalDiffLines,
      };
    }

    let recommendation = 'INSPECT_STATUS';
    if (task.circuitBreakerTriggered) {
      recommendation =
        'CIRCUIT_BREAKER_TRIPPED: Worker reached max rework rounds. Take over manually or call abort_task.';
    } else if (task.status === 'RUNNING' || task.status === 'GATING') {
      recommendation = 'WAIT: Task is still executing. Poll get_task_status shortly.';
    } else if (task.status === 'FAILED') {
      recommendation =
        'WORKER_FAILED: Inspect latestErrors; fix environment/auth or abort_task.';
    } else if (gateReport) {
      if (!gateReport.scopePassed) {
        recommendation = `NEEDS_REWORK: ${gateReport.scopeViolations.length} scope violation(s) detected. Call request_rework to revert out-of-scope edits.`;
      } else if (!gateReport.commandsPassed) {
        const failedCount = gateReport.commandResults.filter((c) => !c.passed).length;
        recommendation = `NEEDS_REWORK: ${failedCount} automated gate command(s) failed. Call request_rework with targeted fix instructions.`;
      } else if (gateReport.changedFiles.length === 0) {
        recommendation =
          'NO_CHANGES: Worker made no file edits. Call request_rework or abort_task.';
      } else {
        recommendation =
          'READY_FOR_PLANNER_REVIEW: Scope Guard and automated gates passed. Review diffExcerpt against acceptanceCriteria, then call approve_and_merge or request_rework.';
      }
    }

    return {
      taskId: task.id,
      title: task.title,
      status: task.status,
      worker: task.worker,
      currentRound: task.currentRound,
      maxRounds: task.maxRounds,
      sessionId: task.sessionId,
      branch: task.branch,
      worktreePath: task.worktreePath,
      acceptanceCriteria: task.acceptanceCriteria,
      circuitBreakerTriggered: task.circuitBreakerTriggered,
      circuitBreakerReason: task.circuitBreakerReason,
      latestAssistantSummary: latest?.assistantSummary ?? '',
      latestErrors: latest?.errors ?? [],
      gateReport,
      recommendation,
    };
  }

  async requestRework(
    input: ReworkTaskInput,
  ): Promise<{ task: TaskRecord; reviewPacket?: ReviewPacket }> {
    const task = this.requireTask(input.taskId);
    if (!['AWAITING_REVIEW', 'FAILED'].includes(task.status)) {
      throw new Error(
        `Cannot request rework when task "${task.id}" is in status "${task.status}".`,
      );
    }

    // Circuit Breaker protection: prevent infinite cheap-model loops
    if (task.currentRound >= task.maxRounds) {
      task.circuitBreakerTriggered = true;
      task.circuitBreakerReason = `Reached max rework limit (${task.maxRounds} rounds). Stopping automated retries to avoid wasted time and drift.`;
      this.addEvent(task, 'circuit_breaker', task.circuitBreakerReason);
      this.store.save(task);
      const packet = await this.getReviewPacket(task.id);
      return { task, reviewPacket: packet };
    }

    if (input.additionalGateCommands && input.additionalGateCommands.length > 0) {
      for (const cmd of input.additionalGateCommands) {
        if (!task.gateCommands.includes(cmd)) {
          task.gateCommands.push(cmd);
        }
      }
    }

    const worker = await this.registry.resolveWorker(task.worker);
    const prevRound = task.rounds[task.rounds.length - 1];
    const reworkPrompt = buildReworkPrompt(input, prevRound);

    task.status = 'REWORK';
    this.addEvent(task, 'rework_requested', 'Planner requested targeted rework', {
      focusFiles: input.focusFiles,
      nextRound: task.currentRound + 1,
    });
    this.store.save(task);

    const roundPromise = this.executeRound(task, worker, reworkPrompt);
    if (input.async) {
      void roundPromise.catch((err: unknown) => {
        this.logger.error('Async rework error', {
          taskId: task.id,
          error: err instanceof Error ? err.message : String(err),
        });
      });
      return { task };
    }

    await roundPromise;
    const updated = this.store.get(task.id) ?? task;
    const reviewPacket = await this.getReviewPacket(updated.id);
    return { task: updated, reviewPacket };
  }

  async approveAndMerge(
    input: ApproveTaskInput,
  ): Promise<{ task: TaskRecord; mergeResult: MergeResult }> {
    const task = this.requireTask(input.taskId);
    if (task.status !== 'AWAITING_REVIEW') {
      throw new Error(
        `Cannot approve task "${task.id}" in status "${task.status}". Expected AWAITING_REVIEW.`,
      );
    }

    const latestGate = task.rounds[task.rounds.length - 1]?.gateReport;
    if (latestGate && !latestGate.passed && !input.forceWithoutGatePass) {
      throw new Error(
        `Automated quality gate did not pass for "${task.id}" (scopePassed=${latestGate.scopePassed}, commandsPassed=${latestGate.commandsPassed}). Fix via request_rework or explicitly set forceWithoutGatePass=true.`,
      );
    }

    const strategy = input.mergeStrategy ?? 'squash';
    const commitMsg = input.commitMessage?.trim() || `feat(cortex-hands): ${task.title}`;

    task.status = 'MERGING';
    this.addEvent(task, 'merging', `Merging worktree via strategy "${strategy}"`);
    this.store.save(task);

    try {
      const mergeResult = await this.worktreeManager.mergeWorktree(
        task.repoRoot,
        task.worktreePath,
        task.branch,
        task.baseCommit,
        strategy,
        commitMsg,
        task.id,
        input.autoStash ?? false,
      );

      task.status = 'COMPLETED';
      task.completedAt = new Date().toISOString();
      task.mergedCommit = mergeResult.mergedCommit;
      task.patchFilePath = mergeResult.patchFilePath;
      this.addEvent(
        task,
        'completed',
        mergeResult.mergedCommit
          ? `Merged into ${task.baseBranch} as ${mergeResult.mergedCommit.slice(0, 8)} and cleaned worktree`
          : `Exported patch to ${mergeResult.patchFilePath}`,
      );
      this.store.save(task);
      return { task, mergeResult };
    } catch (err: unknown) {
      task.status = 'AWAITING_REVIEW';
      const msg = err instanceof Error ? err.message : String(err);
      this.addEvent(task, 'merge_failed', msg);
      this.store.save(task);
      throw err;
    }
  }

  async abortTask(taskId: string, reason = 'Aborted by planner/user'): Promise<TaskRecord> {
    const task = this.requireTask(taskId);
    const controller = this.activeControllers.get(taskId);
    if (controller) {
      controller.abort();
    }
    await globalProcessRegistry.killTaskProcesses(taskId);

    if (task.worktreePath && task.repoRoot) {
      await this.worktreeManager.removeWorktree(task.repoRoot, task.worktreePath, task.branch);
    }

    task.status = 'ABORTED';
    task.abortReason = reason;
    task.completedAt = new Date().toISOString();
    this.addEvent(task, 'aborted', reason);
    this.store.save(task);
    return task;
  }

  private requireTask(taskId: string): TaskRecord {
    const task = this.store.get(taskId);
    if (!task) {
      throw new Error(`Task not found: "${taskId}"`);
    }
    return task;
  }
}
