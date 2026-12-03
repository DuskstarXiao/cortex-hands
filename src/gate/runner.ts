import { spawn } from 'node:child_process';
import type { GateCommandResult, GateReport } from '../types.js';
import { DEFAULT_FORBIDDEN_PATHS, evaluateScope } from '../git/scope-guard.js';
import { WorktreeManager } from '../git/worktree.js';
import { killProcessTree } from '../process/kill-tree.js';

const ANSI_ESCAPE_RE = /\u001b\[[0-9;]*[a-zA-Z]/g;

export interface GateRunOptions {
  worktreePath: string;
  baseCommit: string;
  allowedPaths?: string[];
  forbiddenPaths?: string[];
  gateCommands?: string[];
  commandTimeoutMs?: number;
  maxDiffLines?: number;
}

export function stripAnsi(input: string): string {
  return input.replace(ANSI_ESCAPE_RE, '');
}

/**
 * Compresses noisy build/test output into a token-efficient summary for the planner model.
 */
export function compressCommandOutput(raw: string, passed: boolean, maxChars?: number): string {
  const cleaned = stripAnsi(raw).replace(/\r\n/g, '\n').trim();
  if (!cleaned) {
    return passed ? 'Passed (no output)' : 'Failed (no output)';
  }

  const limit = maxChars ?? (passed ? 300 : 2200);
  if (cleaned.length <= limit) {
    return cleaned;
  }

  const lines = cleaned.split('\n');
  if (passed) {
    // Keep only the last few summary lines on pass
    return lines.slice(-6).join('\n').slice(-limit);
  }

  // On failure, prioritize error lines + tail context
  const head = lines.slice(0, 15).join('\n');
  const tail = lines.slice(-30).join('\n');
  const combined = `${head}\n... [${lines.length - 45} lines omitted] ...\n${tail}`;
  return combined.length <= limit ? combined : combined.slice(-limit);
}

export class GateRunner {
  constructor(private readonly worktreeManager: WorktreeManager) {}

  async runSingleCommand(
    cwd: string,
    command: string,
    timeoutMs = 120_000,
  ): Promise<GateCommandResult> {
    const start = Date.now();
    return new Promise((resolve) => {
      const child = spawn(command, {
        cwd,
        shell: true,
        windowsHide: true,
        env: { ...process.env, CI: 'true', FORCE_COLOR: '0' },
      });

      let raw = '';
      let timedOut = false;

      const timer = setTimeout(() => {
        timedOut = true;
        if (child.pid) {
          void killProcessTree(child.pid);
        }
      }, timeoutMs);

      child.stdout?.on('data', (chunk: Buffer) => {
        raw += chunk.toString('utf8');
      });
      child.stderr?.on('data', (chunk: Buffer) => {
        raw += chunk.toString('utf8');
      });

      child.on('error', (err) => {
        clearTimeout(timer);
        const durationMs = Date.now() - start;
        resolve({
          command,
          passed: false,
          exitCode: -1,
          durationMs,
          timedOut: false,
          summary: `Failed to spawn gate command: ${err.message}`,
          rawOutputChars: err.message.length,
        });
      });

      child.on('close', (code) => {
        clearTimeout(timer);
        const durationMs = Date.now() - start;
        const passed = !timedOut && code === 0;
        const summary = timedOut
          ? `Timed out after ${timeoutMs}ms.\n${compressCommandOutput(raw, false, 1000)}`
          : compressCommandOutput(raw, passed);
        resolve({
          command,
          passed,
          exitCode: code,
          durationMs,
          timedOut,
          summary,
          rawOutputChars: raw.length,
        });
      });
    });
  }

  async evaluate(options: GateRunOptions): Promise<GateReport> {
    const snapshot = await this.worktreeManager.getDiffSnapshot(
      options.worktreePath,
      options.baseCommit,
      options.maxDiffLines ?? 300,
    );

    const scopeViolations = evaluateScope(
      snapshot.changedFiles,
      options.allowedPaths ?? [],
      options.forbiddenPaths ?? DEFAULT_FORBIDDEN_PATHS,
    );
    const scopePassed = scopeViolations.length === 0;

    const commandResults: GateCommandResult[] = [];
    for (const cmd of options.gateCommands ?? []) {
      const trimmed = cmd.trim();
      if (!trimmed) continue;
      const result = await this.runSingleCommand(
        options.worktreePath,
        trimmed,
        options.commandTimeoutMs ?? 120_000,
      );
      commandResults.push(result);
    }

    const commandsPassed = commandResults.every((r) => r.passed);
    const rawOutputChars =
      snapshot.rawDiffChars +
      commandResults.reduce((sum, r) => sum + r.rawOutputChars, 0);
    const compressedPacketChars =
      snapshot.diffStat.length +
      snapshot.diffExcerpt.length +
      commandResults.reduce((sum, r) => sum + r.summary.length, 0);

    return {
      passed: scopePassed && commandsPassed,
      scopePassed,
      commandsPassed,
      scopeViolations,
      commandResults,
      changedFiles: snapshot.changedFiles,
      diffStat: snapshot.diffStat,
      diffExcerpt: snapshot.diffExcerpt,
      diffTruncated: snapshot.diffTruncated,
      totalDiffLines: snapshot.totalDiffLines,
      rawOutputChars,
      compressedPacketChars,
    };
  }
}
