import fs from 'node:fs';
import path from 'node:path';
import type { WorkerDetectionResult } from '../types.js';
import type {
  WorkerAdapter,
  WorkerExecutionRequest,
  WorkerExecutionResult,
} from './types.js';

export type MockHandler = (
  request: WorkerExecutionRequest,
  invocationIndex: number,
) => Promise<WorkerExecutionResult> | WorkerExecutionResult;

/**
 * Deterministic built-in Mock Worker for CI testing and zero-cost live demos.
 * By default writes a small file in the worktree (or runs custom test handler).
 */
export class MockWorkerAdapter implements WorkerAdapter {
  readonly name = 'mock';
  readonly description =
    'Deterministic mock worker for automated CI tests and zero-cost workflow demonstrations';

  private invocationCount = 0;

  constructor(private readonly handler?: MockHandler) {}

  async detect(): Promise<WorkerDetectionResult> {
    return {
      name: this.name,
      available: true,
      version: 'builtin-1.0',
      details: 'Always available for testing and offline workflow verification.',
    };
  }

  async execute(request: WorkerExecutionRequest): Promise<WorkerExecutionResult> {
    this.invocationCount += 1;
    const callNum = this.invocationCount;

    if (this.handler) {
      return this.handler(request, callNum);
    }

    const sessionId = request.sessionId ?? `mock-sess-${request.taskId}`;
    request.onProgress?.({
      type: 'init',
      sessionId,
      message: `Mock worker started (call #${callNum})`,
    });

    const targetFile = path.join(request.worktreePath, 'mock-output.txt');
    const content = `Task: ${request.taskId}\nRound call: ${callNum}\nPrompt excerpt: ${request.prompt.slice(0, 120)}\n`;
    fs.writeFileSync(targetFile, content, 'utf8');

    // Simulate verbose raw worker output so telemetry compression ratio is observable
    const simulatedRawLogs =
      `[mock-worker] explored 12 files, ran diagnostics, edited mock-output.txt\n`.repeat(40);

    request.onProgress?.({
      type: 'result',
      sessionId,
      message: 'Mock worker updated mock-output.txt',
    });

    return {
      exitCode: 0,
      timedOut: false,
      cancelled: false,
      sessionId,
      assistantSummary: `Updated mock-output.txt cleanly on attempt #${callNum}.`,
      errors: [],
      rawOutputChars: simulatedRawLogs.length,
      usage: {
        inputTokens: 1200,
        outputTokens: 350,
        numTurns: 2,
        durationMs: 45,
        model: 'mock-fast-v1',
      },
    };
  }
}
