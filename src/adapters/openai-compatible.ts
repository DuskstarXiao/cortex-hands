import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { WorkerDetectionResult } from '../types.js';
import { checkCommandSafety } from '../process/command-guard.js';
import { globalProcessRegistry, killProcessTree } from '../process/kill-tree.js';
import type {
  WorkerAdapter,
  WorkerExecutionRequest,
  WorkerExecutionResult,
} from './types.js';

interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | null;
  tool_call_id?: string;
  tool_calls?: Array<{
    id: string;
    type: 'function';
    function: { name: string; arguments: string };
  }>;
}

interface ChatCompletionResponse {
  choices?: Array<{
    message?: ChatMessage;
    finish_reason?: string;
  }>;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
  };
  error?: { message?: string };
}

export interface OpenAICompatibleConfig {
  baseUrl?: string;
  apiKey?: string;
  model?: string;
  sessionsDir?: string;
  fetchImpl?: typeof fetch;
}

const SKIP_DIRS = new Set(['.git', 'node_modules', '.cortex-hands', 'dist', 'build', '.next']);

/**
 * Ensures any path requested by the LLM strictly stays inside the isolated worktree.
 * Prevents path traversal ("../../etc/passwd" or absolute escape).
 */
export function resolveWorktreeSafePath(worktreeRoot: string, userPath: string): string {
  const root = path.resolve(worktreeRoot);
  const candidate = path.resolve(root, userPath);
  const rel = path.relative(root, candidate);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error(`Security error: path "${userPath}" escapes the isolated worktree.`);
  }
  return candidate;
}

function listFilesRecursive(root: string, dir: string, maxFiles = 200, acc: string[] = []): string[] {
  if (acc.length >= maxFiles) return acc;
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    if (acc.length >= maxFiles) break;
    if (SKIP_DIRS.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      listFilesRecursive(root, full, maxFiles, acc);
    } else {
      acc.push(path.relative(root, full).replace(/\\/g, '/'));
    }
  }
  return acc;
}

async function runSandboxCommand(
  taskId: string,
  cwd: string,
  command: string,
  timeoutMs = 30_000,
): Promise<string> {
  return new Promise((resolve) => {
    const child = spawn(command, {
      cwd,
      shell: true,
      windowsHide: true,
      env: { ...process.env, CI: 'true', FORCE_COLOR: '0' },
    });
    globalProcessRegistry.register(taskId, child.pid);

    let out = '';
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      if (child.pid) void killProcessTree(child.pid);
    }, timeoutMs);

    const append = (chunk: Buffer) => {
      if (out.length < 16_000) out += chunk.toString('utf8');
    };
    child.stdout?.on('data', append);
    child.stderr?.on('data', append);

    child.on('error', (err) => {
      clearTimeout(timer);
      globalProcessRegistry.unregister(taskId, child.pid);
      resolve(`Command error: ${err.message}`);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      globalProcessRegistry.unregister(taskId, child.pid);
      const status = timedOut ? `TIMED OUT (${timeoutMs}ms)` : `exit=${code}`;
      resolve(`[${status}]\n${out.trim().slice(0, 4000)}`);
    });
  });
}

const TOOL_DEFINITIONS = [
  {
    type: 'function',
    function: {
      name: 'list_files',
      description: 'List files inside the isolated worktree (up to 200 files).',
      parameters: {
        type: 'object',
        properties: {
          dir: { type: 'string', description: 'Optional relative subdirectory (default ".")' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'read_file',
      description: 'Read a text file inside the isolated worktree.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Relative path inside the worktree' },
          startLine: { type: 'number', description: '1-based start line (optional)' },
          endLine: { type: 'number', description: '1-based end line (optional)' },
        },
        required: ['path'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'write_file',
      description: 'Create or overwrite a file inside the isolated worktree.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Relative file path' },
          content: { type: 'string', description: 'Full file contents' },
        },
        required: ['path', 'content'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'edit_file',
      description: 'Replace an exact text block inside an existing file in the worktree.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Relative file path' },
          target: { type: 'string', description: 'Exact existing snippet to replace' },
          replacement: { type: 'string', description: 'Replacement text' },
        },
        required: ['path', 'target', 'replacement'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'run_command',
      description: 'Run a verification or build command inside the worktree (e.g. npm test).',
      parameters: {
        type: 'object',
        properties: {
          command: { type: 'string', description: 'Shell command to execute' },
        },
        required: ['command'],
      },
    },
  },
];

/**
 * Zero-dependency OpenAI-compatible coding worker supporting DeepSeek, Ollama, SiliconFlow,
 * OpenRouter, Moonshot/Kimi, Zhipu, or any `/v1/chat/completions` endpoint.
 * Includes worktree path sandboxing and persistent session continuity for rework rounds.
 */
export class OpenAICompatibleAdapter implements WorkerAdapter {
  readonly name = 'openai-api';
  readonly description =
    'Built-in sandboxed coding agent for any OpenAI-compatible API (DeepSeek / Ollama / SiliconFlow / OpenRouter)';

  private readonly baseUrl?: string;
  private readonly apiKey?: string;
  private readonly defaultModel?: string;
  private readonly sessionsDir: string;
  private readonly fetchImpl: typeof fetch;

  constructor(config: OpenAICompatibleConfig = {}) {
    this.baseUrl = config.baseUrl ?? process.env.CORTEX_HANDS_OPENAI_BASE_URL;
    this.apiKey = config.apiKey ?? process.env.CORTEX_HANDS_OPENAI_API_KEY;
    this.defaultModel = config.model ?? process.env.CORTEX_HANDS_OPENAI_MODEL;
    this.sessionsDir =
      config.sessionsDir ??
      path.join(
        process.env.CORTEX_HANDS_STATE_DIR ?? path.join(os.homedir(), '.cortex-hands'),
        'openai-sessions',
      );
    this.fetchImpl = config.fetchImpl ?? fetch;
  }

  async detect(): Promise<WorkerDetectionResult> {
    if (!this.baseUrl || !this.defaultModel) {
      return {
        name: this.name,
        available: false,
        details: 'Not configured (set CORTEX_HANDS_OPENAI_BASE_URL and CORTEX_HANDS_OPENAI_MODEL).',
        remediation:
          'Example for DeepSeek/Ollama: CORTEX_HANDS_OPENAI_BASE_URL=https://api.deepseek.com/v1 CORTEX_HANDS_OPENAI_MODEL=deepseek-chat CORTEX_HANDS_OPENAI_API_KEY=sk-...',
      };
    }

    return {
      name: this.name,
      available: true,
      version: this.defaultModel,
      details: `Endpoint: ${this.baseUrl} (model=${this.defaultModel})`,
    };
  }

  private sessionFile(sessionId: string): string {
    fs.mkdirSync(this.sessionsDir, { recursive: true });
    return path.join(this.sessionsDir, `${sessionId.replace(/[^a-zA-Z0-9_-]/g, '')}.json`);
  }

  private loadSession(sessionId: string): ChatMessage[] | null {
    const file = this.sessionFile(sessionId);
    if (!fs.existsSync(file)) return null;
    try {
      return JSON.parse(fs.readFileSync(file, 'utf8')) as ChatMessage[];
    } catch {
      return null;
    }
  }

  private saveSession(sessionId: string, messages: ChatMessage[]): void {
    fs.writeFileSync(this.sessionFile(sessionId), JSON.stringify(messages), 'utf8');
  }

  private async runTool(
    taskId: string,
    worktreePath: string,
    name: string,
    rawArgs: string,
  ): Promise<string> {
    let args: Record<string, unknown>;
    try {
      args = rawArgs ? (JSON.parse(rawArgs) as Record<string, unknown>) : {};
    } catch {
      return `Invalid JSON tool arguments: ${rawArgs}`;
    }

    try {
      if (name === 'list_files') {
        const sub = typeof args.dir === 'string' && args.dir ? args.dir : '.';
        const target = resolveWorktreeSafePath(worktreePath, sub);
        if (!fs.existsSync(target)) return `Directory not found: ${sub}`;
        const files = listFilesRecursive(worktreePath, target);
        return files.length > 0 ? files.join('\n') : '(no files)';
      }

      if (name === 'read_file') {
        const filePath = resolveWorktreeSafePath(worktreePath, String(args.path ?? ''));
        if (!fs.existsSync(filePath)) return `File not found: ${args.path}`;
        const lines = fs.readFileSync(filePath, 'utf8').split(/\r?\n/);
        const start = typeof args.startLine === 'number' ? Math.max(1, args.startLine) : 1;
        const end = typeof args.endLine === 'number' ? Math.min(lines.length, args.endLine) : Math.min(lines.length, start + 249);
        return lines
          .slice(start - 1, end)
          .map((l, idx) => `${start + idx}: ${l}`)
          .join('\n');
      }

      if (name === 'write_file') {
        const filePath = resolveWorktreeSafePath(worktreePath, String(args.path ?? ''));
        fs.mkdirSync(path.dirname(filePath), { recursive: true });
        fs.writeFileSync(filePath, String(args.content ?? ''), 'utf8');
        return `Wrote ${args.path} successfully.`;
      }

      if (name === 'edit_file') {
        const filePath = resolveWorktreeSafePath(worktreePath, String(args.path ?? ''));
        if (!fs.existsSync(filePath)) return `File not found: ${args.path}`;
        const existing = fs.readFileSync(filePath, 'utf8');
        const target = String(args.target ?? '');
        const replacement = String(args.replacement ?? '');
        if (!target || !existing.includes(target)) {
          return `Target snippet not found in ${args.path}. Read the file first to get exact text.`;
        }
        fs.writeFileSync(filePath, existing.replace(target, replacement), 'utf8');
        return `Edited ${args.path} successfully.`;
      }

      if (name === 'run_command') {
        const cmd = String(args.command ?? '').trim();
        const check = checkCommandSafety(cmd);
        if (!check.allowed) {
          return `Blocked unsafe command: ${check.reason}`;
        }
        return await runSandboxCommand(taskId, worktreePath, cmd);
      }

      return `Unknown tool: ${name}`;
    } catch (err: unknown) {
      return `Tool ${name} error: ${err instanceof Error ? err.message : String(err)}`;
    }
  }

  async execute(request: WorkerExecutionRequest): Promise<WorkerExecutionResult> {
    const model = request.model ?? this.defaultModel;
    if (!this.baseUrl || !model) {
      throw new Error(
        'OpenAICompatibleAdapter requires CORTEX_HANDS_OPENAI_BASE_URL and CORTEX_HANDS_OPENAI_MODEL.',
      );
    }

    const sessionId = request.sessionId ?? `oai-${request.taskId}`;
    const existingMessages = request.sessionId ? this.loadSession(sessionId) : null;
    const messages: ChatMessage[] = existingMessages ?? [
      {
        role: 'system',
        content:
          request.systemPromptAppend ??
          'You are a careful coding agent working inside an isolated Git worktree. Use tools to inspect and edit files, then summarize your work.',
      },
    ];
    messages.push({ role: 'user', content: request.prompt });

    const endpoint = `${this.baseUrl.replace(/\/+$/, '')}/chat/completions`;
    const startedAt = Date.now();
    const deadline = startedAt + request.timeoutMs;
    let inputTokens = 0;
    let outputTokens = 0;
    let rawOutputChars = 0;
    let turns = 0;
    let assistantSummary = '';
    const errors: string[] = [];
    let timedOut = false;
    let cancelled = false;

    request.onProgress?.({
      type: 'init',
      sessionId,
      message: `OpenAI-compatible worker started (model: ${model})`,
    });

    while (turns < request.maxTurns) {
      if (request.signal?.aborted) {
        cancelled = true;
        errors.push('Worker cancelled');
        break;
      }
      if (Date.now() > deadline) {
        timedOut = true;
        errors.push(`Worker timed out after ${request.timeoutMs}ms`);
        break;
      }

      turns += 1;
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (this.apiKey) headers.Authorization = `Bearer ${this.apiKey}`;

      let data: ChatCompletionResponse;
      try {
        const resp = await this.fetchImpl(endpoint, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            model,
            messages,
            tools: TOOL_DEFINITIONS,
            tool_choice: 'auto',
            temperature: 0.1,
          }),
          signal: request.signal,
        });

        const text = await resp.text();
        rawOutputChars += text.length;
        data = JSON.parse(text) as ChatCompletionResponse;
        if (!resp.ok) {
          errors.push(`API HTTP ${resp.status}: ${data.error?.message ?? text.slice(0, 300)}`);
          break;
        }
      } catch (err: unknown) {
        if (request.signal?.aborted) {
          cancelled = true;
          errors.push('Worker cancelled');
        } else {
          errors.push(`API request failed: ${err instanceof Error ? err.message : String(err)}`);
        }
        break;
      }

      inputTokens += data.usage?.prompt_tokens ?? 0;
      outputTokens += data.usage?.completion_tokens ?? 0;

      const msg = data.choices?.[0]?.message;
      if (!msg) {
        errors.push('Empty response from model');
        break;
      }

      messages.push(msg);
      if (msg.content?.trim()) {
        assistantSummary = msg.content.trim();
        request.onProgress?.({
          type: 'assistant',
          sessionId,
          message: assistantSummary.slice(0, 200),
        });
      }

      const toolCalls = msg.tool_calls ?? [];
      if (toolCalls.length === 0) {
        break;
      }

      for (const call of toolCalls) {
        request.onProgress?.({
          type: 'tool',
          sessionId,
          message: `Calling ${call.function.name}`,
        });
        const toolOutput = await this.runTool(
          request.taskId,
          request.worktreePath,
          call.function.name,
          call.function.arguments,
        );
        rawOutputChars += toolOutput.length;
        messages.push({
          role: 'tool',
          tool_call_id: call.id,
          content: toolOutput,
        });
      }
    }

    this.saveSession(sessionId, messages);
    const durationMs = Date.now() - startedAt;

    request.onProgress?.({
      type: errors.length > 0 ? 'error' : 'result',
      sessionId,
      message:
        errors.length > 0
          ? `OpenAI-compatible worker failed: ${errors[0]}`
          : `Completed in ${turns} turn(s) (${durationMs}ms)`,
    });

    return {
      exitCode: errors.length > 0 ? 1 : 0,
      timedOut,
      cancelled,
      sessionId,
      assistantSummary: assistantSummary || errors[0] || '(no summary)',
      errors,
      rawOutputChars,
      usage: {
        inputTokens,
        outputTokens,
        numTurns: turns,
        durationMs,
        model,
      },
    };
  }
}
