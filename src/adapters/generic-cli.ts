import { spawn } from 'node:child_process';
import type { WorkerDetectionResult } from '../types.js';
import { globalProcessRegistry, killProcessTree } from '../process/kill-tree.js';
import type {
  WorkerAdapter,
  WorkerExecutionRequest,
  WorkerExecutionResult,
} from './types.js';

export interface GenericCliConfig {
  name?: string;
  /** Command template supporting {prompt}, {worktree}, {sessionId}, {model} */
  commandTemplate?: string;
}

/**
 * Pluggable CLI adapter so CortexHands is never locked to a single vendor.
 * Works with OpenCode, Aider, Codex CLI, Claude CLI, or any custom local coding agent command.
 * Configure via CORTEX_HANDS_GENERIC_CLI_CMD, e.g.:
 *   CORTEX_HANDS_GENERIC_CLI_CMD="opencode run {prompt}"
 */
export class GenericCliAdapter implements WorkerAdapter {
  readonly name: string;
  readonly description =
    'Generic CLI worker adapter (OpenCode / Aider / custom local coding agent via CORTEX_HANDS_GENERIC_CLI_CMD)';

  private readonly template?: string;

  constructor(config?: GenericCliConfig) {
    this.name = config?.name ?? 'generic-cli';
    this.template = config?.commandTemplate ?? process.env.CORTEX_HANDS_GENERIC_CLI_CMD;
  }

  async detect(): Promise<WorkerDetectionResult> {
    if (!this.template) {
      return {
        name: this.name,
        available: false,
        details: 'Not configured (CORTEX_HANDS_GENERIC_CLI_CMD is unset).',
        remediation:
          'Set CORTEX_HANDS_GENERIC_CLI_CMD (e.g. "opencode run {prompt}") to enable another CLI worker.',
      };
    }

    return {
      name: this.name,
      available: true,
      details: `Configured command template: ${this.template}`,
    };
  }

  async execute(request: WorkerExecutionRequest): Promise<WorkerExecutionResult> {
    if (!this.template) {
      throw new Error(
        'GenericCliAdapter requires CORTEX_HANDS_GENERIC_CLI_CMD environment variable.',
      );
    }

    const combinedPrompt = request.systemPromptAppend
      ? `${request.systemPromptAppend}\n\n${request.prompt}`
      : request.prompt;

    const usesPlaceholder = this.template.includes('{prompt}');
    const renderedCmd = this.template
      .replaceAll('{worktree}', request.worktreePath)
      .replaceAll('{sessionId}', request.sessionId ?? '')
      .replaceAll('{model}', request.model ?? '')
      .replaceAll('{prompt}', JSON.stringify(combinedPrompt));

    const start = Date.now();
    let raw = '';
    let timedOut = false;
    let cancelled = false;

    return new Promise((resolve) => {
      const child = spawn(renderedCmd, {
        cwd: request.worktreePath,
        shell: true,
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
      });

      globalProcessRegistry.register(request.taskId, child.pid);

      if (!usesPlaceholder && child.stdin) {
        child.stdin.write(combinedPrompt);
        child.stdin.end();
      } else {
        child.stdin?.end();
      }

      const timer = setTimeout(() => {
        timedOut = true;
        if (child.pid) void killProcessTree(child.pid);
      }, request.timeoutMs);

      const onAbort = () => {
        cancelled = true;
        if (child.pid) void killProcessTree(child.pid);
      };

      if (request.signal) {
        if (request.signal.aborted) onAbort();
        else request.signal.addEventListener('abort', onAbort, { once: true });
      }

      child.stdout?.on('data', (chunk: Buffer) => {
        raw += chunk.toString('utf8');
      });
      child.stderr?.on('data', (chunk: Buffer) => {
        raw += chunk.toString('utf8');
      });

      const finish = (exitCode: number | null, spawnErr?: string) => {
        clearTimeout(timer);
        if (request.signal) request.signal.removeEventListener('abort', onAbort);
        globalProcessRegistry.unregister(request.taskId, child.pid);

        const errors: string[] = [];
        if (spawnErr) errors.push(spawnErr);
        if (timedOut) errors.push(`Generic CLI timed out after ${request.timeoutMs}ms`);
        if (cancelled) errors.push('Generic CLI cancelled');
        if (exitCode !== 0 && errors.length === 0) {
          errors.push(`Generic CLI exited with code ${exitCode}`);
        }

        const trimmed = raw.trim();
        resolve({
          exitCode,
          timedOut,
          cancelled,
          sessionId: request.sessionId ?? `generic-${request.taskId}`,
          assistantSummary: trimmed ? trimmed.slice(-1500) : '(no output)',
          errors,
          rawOutputChars: raw.length,
          usage: {
            durationMs: Date.now() - start,
            model: request.model ?? 'generic-cli',
          },
        });
      };

      child.on('error', (err) => finish(-1, err.message));
      child.on('close', (code) => finish(code));
    });
  }
}
