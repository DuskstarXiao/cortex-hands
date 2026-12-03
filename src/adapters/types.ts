import type { WorkerDetectionResult, WorkerUsage } from '../types.js';

export interface WorkerProgressEvent {
  type: 'init' | 'assistant' | 'tool' | 'status' | 'error' | 'result';
  message: string;
  sessionId?: string;
  meta?: Record<string, unknown>;
}

export interface WorkerExecutionRequest {
  taskId: string;
  worktreePath: string;
  prompt: string;
  systemPromptAppend?: string;
  sessionId?: string;
  model?: string;
  maxTurns: number;
  timeoutMs: number;
  signal?: AbortSignal;
  onProgress?: (event: WorkerProgressEvent) => void;
}

export interface WorkerExecutionResult {
  exitCode: number | null;
  timedOut: boolean;
  cancelled: boolean;
  sessionId?: string;
  assistantSummary: string;
  errors: string[];
  rawOutputChars: number;
  usage?: WorkerUsage;
}

export interface WorkerAdapter {
  readonly name: string;
  readonly description: string;
  detect(): Promise<WorkerDetectionResult>;
  execute(request: WorkerExecutionRequest): Promise<WorkerExecutionResult>;
}
