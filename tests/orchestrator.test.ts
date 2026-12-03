import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { MockWorkerAdapter } from '../src/adapters/mock.js';
import { AdapterRegistry } from '../src/adapters/registry.js';
import { Orchestrator } from '../src/core/orchestrator.js';
import { TaskStore } from '../src/core/store.js';
import { runGit } from '../src/git/worktree.js';
import { TelemetryReporter } from '../src/telemetry/reporter.js';

const tempDirs: string[] = [];

async function createTempGitRepo(): Promise<{ repoDir: string; stateDir: string }> {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'cortex-hands-test-'));
  tempDirs.push(base);
  const repoDir = path.join(base, 'repo');
  const stateDir = path.join(base, 'state');

  fs.mkdirSync(path.join(repoDir, 'src'), { recursive: true });
  fs.writeFileSync(
    path.join(repoDir, 'src', 'calc.mjs'),
    'export function add(a, b) {\n  return a + b;\n}\n',
    'utf8',
  );
  fs.writeFileSync(
    path.join(repoDir, 'verify.mjs'),
    [
      "import assert from 'node:assert/strict';",
      "import { add, sub } from './src/calc.mjs';",
      'assert.equal(add(1, 2), 3);',
      'assert.equal(sub(5, 2), 3);',
    ].join('\n') + '\n',
    'utf8',
  );

  await runGit(repoDir, ['init', '-b', 'main']);
  await runGit(repoDir, ['config', 'user.name', 'Test Bot']);
  await runGit(repoDir, ['config', 'user.email', 'test@local']);
  await runGit(repoDir, ['add', '-A']);
  await runGit(repoDir, ['commit', '-m', 'chore: initial commit']);

  return { repoDir, stateDir };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('Orchestrator end-to-end with real Git worktrees', () => {
  it('runs rework loop with session continuity, blocks bad merge, then squash-merges cleanly', async () => {
    const { repoDir, stateDir } = await createTempGitRepo();
    const seenSessionIds: Array<string | undefined> = [];

    const registry = new AdapterRegistry(false);
    registry.register(
      new MockWorkerAdapter((req, callNum) => {
        seenSessionIds.push(req.sessionId);
        if (callNum === 1) {
          fs.writeFileSync(
            path.join(req.worktreePath, 'src', 'calc.mjs'),
            'export function add(a, b) { return a + b; }\nexport function sub(a, b) { return a + b; }\n',
            'utf8',
          );
          fs.writeFileSync(path.join(req.worktreePath, '.env'), 'SECRET=1\n', 'utf8');
          return {
            exitCode: 0,
            timedOut: false,
            cancelled: false,
            sessionId: 'wb-session-42',
            assistantSummary: 'Added sub() attempt 1',
            errors: [],
            rawOutputChars: 10_000,
            usage: { inputTokens: 2500, outputTokens: 500, durationMs: 200 },
          };
        }

        fs.writeFileSync(
          path.join(req.worktreePath, 'src', 'calc.mjs'),
          'export function add(a, b) { return a + b; }\nexport function sub(a, b) { return a - b; }\n',
          'utf8',
        );
        fs.rmSync(path.join(req.worktreePath, '.env'), { force: true });
        return {
          exitCode: 0,
          timedOut: false,
          cancelled: false,
          sessionId: req.sessionId ?? 'wb-session-42',
          assistantSummary: 'Fixed sub() and removed .env',
          errors: [],
          rawOutputChars: 4_000,
          usage: { inputTokens: 1000, outputTokens: 250, durationMs: 120 },
        };
      }),
    );

    const store = new TaskStore(stateDir);
    const orchestrator = new Orchestrator({ store, registry });

    // Round 1: fails both Scope Guard and test gate
    const r1 = await orchestrator.dispatchTask({
      repoPath: repoDir,
      title: 'Implement sub()',
      prompt: 'Add sub(a, b) to src/calc.mjs',
      acceptanceCriteria: ['sub(5, 2) === 3', 'Only modify src/**'],
      allowedPaths: ['src/**'],
      gateCommands: ['node verify.mjs'],
      worker: 'mock',
      maxRounds: 3,
    });

    expect(r1.task.status).toBe('AWAITING_REVIEW');
    expect(r1.reviewPacket?.gateReport?.passed).toBe(false);
    expect(r1.reviewPacket?.gateReport?.scopePassed).toBe(false);
    expect(r1.reviewPacket?.gateReport?.commandsPassed).toBe(false);

    // Main branch must still be untouched!
    expect(fs.existsSync(path.join(repoDir, '.env'))).toBe(false);
    expect(fs.readFileSync(path.join(repoDir, 'src', 'calc.mjs'), 'utf8')).not.toContain('sub');

    // Merge guard refuses to merge failed gate unless forced
    await expect(
      orchestrator.approveAndMerge({ taskId: r1.task.id }),
    ).rejects.toThrow(/quality gate did not pass/i);

    // Round 2: Rework reuses same sessionId
    const r2 = await orchestrator.requestRework({
      taskId: r1.task.id,
      reviewComments: 'Revert .env and return a - b in sub()',
      focusFiles: ['src/calc.mjs'],
    });

    expect(seenSessionIds).toEqual([undefined, 'wb-session-42']);
    expect(r2.reviewPacket?.gateReport?.passed).toBe(true);
    expect(r2.reviewPacket?.gateReport?.scopeViolations).toHaveLength(0);

    // Approve & squash merge
    const merged = await orchestrator.approveAndMerge({
      taskId: r1.task.id,
      mergeStrategy: 'squash',
      commitMessage: 'feat: add sub helper',
    });

    expect(merged.task.status).toBe('COMPLETED');
    expect(merged.mergeResult.mergedCommit).toBeTruthy();
    expect(fs.readFileSync(path.join(repoDir, 'src', 'calc.mjs'), 'utf8')).toContain('return a - b');
    // Temporary worktree is cleaned up
    expect(fs.existsSync(r1.task.worktreePath)).toBe(false);

    // Telemetry records caught violations, gate failures, and compression
    const telemetry = new TelemetryReporter(store).getSummary('all');
    expect(telemetry.completedTasks).toBe(1);
    expect(telemetry.averageRoundsPerCompletedTask).toBe(2);
    expect(telemetry.scopeViolationsCaught).toBe(1);
    expect(telemetry.gateFailuresCaught).toBe(1);
    expect(telemetry.estimatedPlannerTokensSaved).toBeGreaterThan(0);
  });

  it('trips the circuit breaker when maxRounds is exhausted', async () => {
    const { repoDir, stateDir } = await createTempGitRepo();
    const registry = new AdapterRegistry(false);
    registry.register(new MockWorkerAdapter());

    const orchestrator = new Orchestrator({
      store: new TaskStore(stateDir),
      registry,
    });

    const { task } = await orchestrator.dispatchTask({
      repoPath: repoDir,
      title: 'Bounded retry test',
      prompt: 'Edit file',
      acceptanceCriteria: ['Works'],
      worker: 'mock',
      maxRounds: 1,
    });

    const reworkRes = await orchestrator.requestRework({
      taskId: task.id,
      reviewComments: 'Try again',
    });

    expect(reworkRes.task.circuitBreakerTriggered).toBe(true);
    expect(reworkRes.reviewPacket?.recommendation).toContain('CIRCUIT_BREAKER_TRIPPED');
  });

  it('cleans up worktree and branch cleanly on abort_task', async () => {
    const { repoDir, stateDir } = await createTempGitRepo();
    const registry = new AdapterRegistry(false);
    registry.register(new MockWorkerAdapter());

    const orchestrator = new Orchestrator({
      store: new TaskStore(stateDir),
      registry,
    });

    const { task } = await orchestrator.dispatchTask({
      repoPath: repoDir,
      title: 'Abortable task',
      prompt: 'Create mock file',
      acceptanceCriteria: ['File created'],
      worker: 'mock',
    });

    expect(fs.existsSync(task.worktreePath)).toBe(true);
    const aborted = await orchestrator.abortTask(task.id, 'No longer needed');
    expect(aborted.status).toBe('ABORTED');
    expect(fs.existsSync(task.worktreePath)).toBe(false);

    // Main repo stays spotless
    const status = await runGit(repoDir, ['status', '--porcelain']);
    expect(status.stdout.trim()).toBe('');
  });

  it('supports patch-only merge strategy even when main repo has uncommitted changes', async () => {
    const { repoDir, stateDir } = await createTempGitRepo();
    const registry = new AdapterRegistry(false);
    registry.register(new MockWorkerAdapter());

    const orchestrator = new Orchestrator({
      store: new TaskStore(stateDir),
      registry,
    });

    const { task } = await orchestrator.dispatchTask({
      repoPath: repoDir,
      title: 'Patch export test',
      prompt: 'Generate file',
      acceptanceCriteria: ['File exists'],
      worker: 'mock',
    });

    // Make main repo dirty after dispatch
    fs.writeFileSync(path.join(repoDir, 'local-wip.txt'), 'unsaved work\n', 'utf8');

    const { mergeResult } = await orchestrator.approveAndMerge({
      taskId: task.id,
      mergeStrategy: 'patch-only',
    });

    expect(mergeResult.patchFilePath).toBeTruthy();
    expect(fs.existsSync(mergeResult.patchFilePath!)).toBe(true);
    expect(fs.readFileSync(mergeResult.patchFilePath!, 'utf8')).toContain('mock-output.txt');

    // Clean up worktree manually since patch-only keeps branch intact until aborted/removed
    await orchestrator.worktreeManager.removeWorktree(repoDir, task.worktreePath, task.branch);
  });
});
