import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import type { WorkerDetectionResult, WorkerUsage } from '../types.js';
import { globalProcessRegistry, killProcessTree } from '../process/kill-tree.js';
import type {
  WorkerAdapter,
  WorkerExecutionRequest,
  WorkerExecutionResult,
  WorkerProgressEvent,
} from './types.js';
import { discoverWorkBuddyCli, type WorkBuddyBinaryInfo } from './workbuddy-discovery.js';

const execFileAsync = promisify(execFile);

export interface ParsedStreamState {
  sessionId?: string;
  model?: string;
  assistantTexts: string[];
  errors: string[];
  usage?: WorkerUsage;
  isErrorResult: boolean;
  authRequired: boolean;
}

export function createInitialStreamState(): ParsedStreamState {
  return {
    assistantTexts: [],
    errors: [],
    isErrorResult: false,
    authRequired: false,
  };
}

/**
 * Pure NDJSON parser for WorkBuddy / CodeBuddy `--output-format stream-json` events.
 * Safely ignores non-JSON telemetry or startup noise lines.
 */
export function applyWorkBuddyStreamLine(
  line: string,
  state: ParsedStreamState,
): WorkerProgressEvent | null {
  const trimmed = line.trim();
  if (!trimmed.startsWith('{')) return null;

  let obj: Record<string, unknown>;
  try {
    obj = JSON.parse(trimmed) as Record<string, unknown>;
  } catch {
    return null;
  }

  if (typeof obj.session_id === 'string' && obj.session_id) {
    state.sessionId = obj.session_id;
  }

  const type = typeof obj.type === 'string' ? obj.type : '';

  if (type === 'system' && obj.subtype === 'init') {
    if (typeof obj.model === 'string') state.model = obj.model;
    return {
      type: 'init',
      sessionId: state.sessionId,
      message: `WorkBuddy session initialized (model: ${state.model ?? 'auto'})`,
    };
  }

  if (type === 'assistant') {
    const message = obj.message as { content?: Array<{ type?: string; text?: string; name?: string }> } | undefined;
    const blocks = Array.isArray(message?.content) ? message.content : [];
    const textParts: string[] = [];
    const toolNames: string[] = [];

    for (const block of blocks) {
      if (block?.type === 'text' && typeof block.text === 'string' && block.text.trim()) {
        textParts.push(block.text.trim());
      } else if (block?.type === 'tool_use' && typeof block.name === 'string') {
        toolNames.push(block.name);
      }
    }

    if (textParts.length > 0) {
      const joined = textParts.join('\n');
      state.assistantTexts.push(joined);
      if (/authentication required|please use \/login/i.test(joined)) {
        state.authRequired = true;
      }
      return {
        type: 'assistant',
        sessionId: state.sessionId,
        message: joined.slice(0, 240),
      };
    }

    if (toolNames.length > 0) {
      return {
        type: 'tool',
        sessionId: state.sessionId,
        message: `Worker invoking tool(s): ${toolNames.join(', ')}`,
      };
    }
    return null;
  }

  if (type === 'result') {
    state.isErrorResult = obj.is_error === true;
    if (Array.isArray(obj.errors)) {
      for (const e of obj.errors) {
        if (typeof e === 'string' && e.trim()) {
          state.errors.push(e.trim());
          if (/authentication required|please use \/login/i.test(e)) {
            state.authRequired = true;
          }
        }
      }
    }
    if (typeof obj.result === 'string' && obj.result.trim()) {
      state.assistantTexts.push(obj.result.trim());
    }

    const usageObj = obj.usage as Record<string, unknown> | undefined;
    state.usage = {
      inputTokens: typeof usageObj?.input_tokens === 'number' ? usageObj.input_tokens : undefined,
      outputTokens: typeof usageObj?.output_tokens === 'number' ? usageObj.output_tokens : undefined,
      cacheReadTokens:
        typeof usageObj?.cache_read_input_tokens === 'number'
          ? usageObj.cache_read_input_tokens
          : undefined,
      totalCostUsd: typeof obj.total_cost_usd === 'number' ? obj.total_cost_usd : undefined,
      numTurns: typeof obj.num_turns === 'number' ? obj.num_turns : undefined,
      durationMs: typeof obj.duration_ms === 'number' ? obj.duration_ms : undefined,
      model: state.model,
    };

    return {
      type: state.isErrorResult ? 'error' : 'result',
      sessionId: state.sessionId,
      message: state.isErrorResult
        ? `WorkBuddy finished with error: ${state.errors.join('; ') || 'unknown error'}`
        : `WorkBuddy completed in ${state.usage.numTurns ?? '?'} turn(s) (${state.usage.durationMs ?? '?'}ms)`,
    };
  }

  return null;
}

export class WorkBuddyAdapter implements WorkerAdapter {
  readonly name = 'workbuddy';
  readonly description =
    'Official Tencent WorkBuddy / CodeBuddy desktop CLI adapter (Windows & macOS auto-discovery, stream-json, --resume rework)';

  private cachedBinary: WorkBuddyBinaryInfo | null = null;

  constructor(private readonly customBinaryInfo?: WorkBuddyBinaryInfo) {}

  private async resolveBinary(): Promise<WorkBuddyBinaryInfo | null> {
    if (this.customBinaryInfo) return this.customBinaryInfo;
    if (!this.cachedBinary) {
      this.cachedBinary = await discoverWorkBuddyCli();
    }
    return this.cachedBinary;
  }

  private buildEnv(info: WorkBuddyBinaryInfo): NodeJS.ProcessEnv {
    const env: NodeJS.ProcessEnv = { ...process.env };
    if (info.forceLiteWbBundle) {
      env.CODEBUDDY_FORCE_LITE_WB_BUNDLE = '1';
    }
    if (info.configDir && !env.CODEBUDDY_CONFIG_DIR) {
      env.CODEBUDDY_CONFIG_DIR = info.configDir;
    }
    return env;
  }

  async detect(): Promise<WorkerDetectionResult> {
    const info = await this.resolveBinary();
    if (!info) {
      return {
        name: this.name,
        available: false,
        details: 'WorkBuddy / CodeBuddy CLI not found.',
        remediation:
          'Install Tencent WorkBuddy Desktop or set CORTEX_HANDS_WORKBUDDY_CLI to your codebuddy CLI path.',
      };
    }

    const command = info.isNodeScript ? process.execPath : info.cliPath;
    const args = info.isNodeScript ? [info.cliPath, '--version'] : ['--version'];

    try {
      const { stdout } = await execFileAsync(command, args, {
        env: this.buildEnv(info),
        windowsHide: true,
        timeout: 8000,
      });
      const version = stdout.trim().split(/\r?\n/)[0]?.trim() || 'unknown';
      return {
        name: this.name,
        available: true,
        version,
        executablePath: info.cliPath,
        details: `Detected via ${info.source}${info.forceLiteWbBundle ? ' (lite-wb bundle mode)' : ''}${info.configDir ? `, configDir=${info.configDir}` : ''}`,
      };
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        name: this.name,
        available: false,
        executablePath: info.cliPath,
        details: `CLI found at ${info.cliPath} but version probe failed: ${msg}`,
        remediation:
          'Verify Node.js >= 20 is installed and WorkBuddy installation is intact.',
      };
    }
  }

  async execute(request: WorkerExecutionRequest): Promise<WorkerExecutionResult> {
    const info = await this.resolveBinary();
    if (!info) {
      throw new Error(
        'WorkBuddy CLI not detected. Run `cortex-hands doctor` or set CORTEX_HANDS_WORKBUDDY_CLI.',
      );
    }

    const cliArgs: string[] = [];
    if (info.isNodeScript) {
      cliArgs.push(info.cliPath);
    }

    cliArgs.push(
      '-p',
      request.prompt,
      '--output-format',
      'stream-json',
      '--max-turns',
      String(request.maxTurns),
      '-y',
    );

    if (request.sessionId) {
      cliArgs.push('--resume', request.sessionId);
    }
    if (request.model) {
      cliArgs.push('--model', request.model);
    }
    if (request.systemPromptAppend) {
      cliArgs.push('--append-system-prompt', request.systemPromptAppend);
    }

    const command = info.isNodeScript ? process.execPath : info.cliPath;
    const state = createInitialStreamState();
    let rawOutputChars = 0;
    let stderrBuf = '';
    let stdoutRemainder = '';
    let timedOut = false;
    let cancelled = false;

    return new Promise<WorkerExecutionResult>((resolve) => {
      const child = spawn(command, cliArgs, {
        cwd: request.worktreePath,
        env: this.buildEnv(info),
        shell: false,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });

      globalProcessRegistry.register(request.taskId, child.pid);

      const timer = setTimeout(() => {
        timedOut = true;
        if (child.pid) {
          void killProcessTree(child.pid);
        }
      }, request.timeoutMs);

      const onAbort = () => {
        cancelled = true;
        if (child.pid) {
          void killProcessTree(child.pid);
        }
      };

      if (request.signal) {
        if (request.signal.aborted) {
          onAbort();
        } else {
          request.signal.addEventListener('abort', onAbort, { once: true });
        }
      }

      const handleLine = (line: string) => {
        const evt = applyWorkBuddyStreamLine(line, state);
        if (evt && request.onProgress) {
          request.onProgress(evt);
        }
      };

      child.stdout?.on('data', (chunk: Buffer) => {
        const text = chunk.toString('utf8');
        rawOutputChars += text.length;
        stdoutRemainder += text;
        const lines = stdoutRemainder.split(/\r?\n/);
        stdoutRemainder = lines.pop() ?? '';
        for (const line of lines) {
          handleLine(line);
        }
      });

      child.stderr?.on('data', (chunk: Buffer) => {
        const text = chunk.toString('utf8');
        rawOutputChars += text.length;
        // Keep bounded stderr excerpt
        if (stderrBuf.length < 4000) {
          stderrBuf += text;
        }
      });

      const finalize = (exitCode: number | null) => {
        clearTimeout(timer);
        if (request.signal) {
          request.signal.removeEventListener('abort', onAbort);
        }
        globalProcessRegistry.unregister(request.taskId, child.pid);

        if (stdoutRemainder.trim()) {
          handleLine(stdoutRemainder);
        }

        const errors = [...state.errors];
        if (state.authRequired) {
          errors.push(
            'WorkBuddy CLI is not signed in for headless mode. Launch interactive login once with `cortex-hands login-workbuddy` (or set CODEBUDDY_API_KEY).',
          );
        }
        if (timedOut) {
          errors.push(`Worker timed out after ${request.timeoutMs}ms`);
        }
        if (cancelled) {
          errors.push('Worker cancelled by user/orchestrator');
        }
        if (exitCode !== 0 && !timedOut && !cancelled && errors.length === 0 && stderrBuf.trim()) {
          errors.push(stderrBuf.trim().slice(0, 800));
        }

        const summary =
          state.assistantTexts.length > 0
            ? state.assistantTexts[state.assistantTexts.length - 1]!.slice(0, 1500)
            : errors.length > 0
              ? errors[0]!
              : '(WorkBuddy produced no text summary)';

        resolve({
          exitCode: state.isErrorResult && exitCode === 0 ? 1 : exitCode,
          timedOut,
          cancelled,
          sessionId: state.sessionId,
          assistantSummary: summary,
          errors,
          rawOutputChars,
          usage: state.usage,
        });
      };

      child.on('error', (err) => {
        state.errors.push(`Failed to spawn WorkBuddy CLI: ${err.message}`);
        finalize(-1);
      });

      child.on('close', (code) => {
        finalize(code);
      });
    });
  }
}
