import type { WorkerDetectionResult } from '../types.js';
import { GenericCliAdapter } from './generic-cli.js';
import { MockWorkerAdapter } from './mock.js';
import { OpenAICompatibleAdapter } from './openai-compatible.js';
import type { WorkerAdapter } from './types.js';
import { WorkBuddyAdapter } from './workbuddy.js';

export class AdapterRegistry {
  private readonly adapters = new Map<string, WorkerAdapter>();

  constructor(registerBuiltins = true) {
    if (registerBuiltins) {
      this.register(new WorkBuddyAdapter());
      this.register(new OpenAICompatibleAdapter());
      this.register(new GenericCliAdapter());
      this.register(new MockWorkerAdapter());
    }
  }

  register(adapter: WorkerAdapter): void {
    this.adapters.set(adapter.name, adapter);
  }

  get(name: string): WorkerAdapter | undefined {
    return this.adapters.get(name);
  }

  list(): WorkerAdapter[] {
    return Array.from(this.adapters.values());
  }

  async detectAll(): Promise<WorkerDetectionResult[]> {
    const results: WorkerDetectionResult[] = [];
    for (const adapter of this.adapters.values()) {
      results.push(await adapter.detect());
    }
    return results;
  }

  async resolveWorker(preferred?: string): Promise<WorkerAdapter> {
    if (preferred) {
      const found = this.adapters.get(preferred);
      if (!found) {
        const names = Array.from(this.adapters.keys()).join(', ');
        throw new Error(`Unknown worker "${preferred}". Available workers: ${names}`);
      }
      return found;
    }

    const envDefault = process.env.CORTEX_HANDS_DEFAULT_WORKER;
    if (envDefault && this.adapters.has(envDefault)) {
      return this.adapters.get(envDefault)!;
    }

    // Priority: WorkBuddy -> OpenAI-compatible API -> Generic CLI
    for (const name of ['workbuddy', 'openai-api', 'generic-cli']) {
      const candidate = this.adapters.get(name);
      if (candidate && (await candidate.detect()).available) {
        return candidate;
      }
    }

    throw new Error(
      'No real execution worker available (WorkBuddy CLI not found, CORTEX_HANDS_OPENAI_BASE_URL unset, and CORTEX_HANDS_GENERIC_CLI_CMD unset). Run `cortex-hands doctor` or pass worker="mock" for testing.',
    );
  }
}
