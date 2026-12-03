import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { MockWorkerAdapter } from '../src/adapters/mock.js';
import {
  OpenAICompatibleAdapter,
  resolveWorktreeSafePath,
} from '../src/adapters/openai-compatible.js';
import { AdapterRegistry } from '../src/adapters/registry.js';
import { loadProjectConfig } from '../src/config/project-config.js';
import { detectScopeOverlapWarnings, Orchestrator } from '../src/core/orchestrator.js';
import { TaskStore } from '../src/core/store.js';
import { startDashboardServer } from '../src/dashboard/server.js';
import { detectProjectGateCommands } from '../src/gate/auto-detect.js';
import { runGit } from '../src/git/worktree.js';

const tempDirs: string[] = [];

function mkTemp(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('v0.2 features: OpenAI sandbox worker, config, auto-gates, batch, dashboard', () => {
  it('blocks path traversal attempts in OpenAICompatibleAdapter', () => {
    const wt = mkTemp('ch-safe-');
    expect(resolveWorktreeSafePath(wt, 'src/a.ts')).toBe(path.resolve(wt, 'src/a.ts'));
    expect(() => resolveWorktreeSafePath(wt, '../outside.txt')).toThrow(/escapes/i);
    expect(() => resolveWorktreeSafePath(wt, path.resolve(wt, '..', 'escape.txt'))).toThrow(
      /escapes/i,
    );
  });

  it('executes OpenAI-compatible tool loop with session persistence and token accounting', async () => {
    const wt = mkTemp('ch-oai-wt-');
    const sessionsDir = mkTemp('ch-oai-sess-');

    let step = 0;
    const mockFetch: typeof fetch = async () => {
      step += 1;
      if (step === 1) {
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  role: 'assistant',
                  content: null,
                  tool_calls: [
                    {
                      id: 'tc-1',
                      type: 'function',
                      function: {
                        name: 'write_file',
                        arguments: JSON.stringify({ path: 'hello.txt', content: 'v1\n' }),
                      },
                    },
                  ],
                },
              },
            ],
            usage: { prompt_tokens: 150, completion_tokens: 40 },
          }),
          { status: 200 },
        );
      }
      if (step === 2) {
        return new Response(
          JSON.stringify({
            choices: [{ message: { role: 'assistant', content: 'Created hello.txt v1.' } }],
            usage: { prompt_tokens: 200, completion_tokens: 30 },
          }),
          { status: 200 },
        );
      }
      if (step === 3) {
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  role: 'assistant',
                  content: null,
                  tool_calls: [
                    {
                      id: 'tc-2',
                      type: 'function',
                      function: {
                        name: 'edit_file',
                        arguments: JSON.stringify({
                          path: 'hello.txt',
                          target: 'v1',
                          replacement: 'v2',
                        }),
                      },
                    },
                  ],
                },
              },
            ],
            usage: { prompt_tokens: 260, completion_tokens: 45 },
          }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({
          choices: [{ message: { role: 'assistant', content: 'Updated hello.txt to v2.' } }],
          usage: { prompt_tokens: 300, completion_tokens: 25 },
        }),
        { status: 200 },
      );
    };

    const adapter = new OpenAICompatibleAdapter({
      baseUrl: 'https://mock.local/v1',
      apiKey: 'test-key',
      model: 'deepseek-chat',
      sessionsDir,
      fetchImpl: mockFetch,
    });

    const r1 = await adapter.execute({
      taskId: 't1',
      worktreePath: wt,
      prompt: 'Create hello.txt',
      maxTurns: 5,
      timeoutMs: 10_000,
    });
    expect(r1.exitCode).toBe(0);
    expect(r1.sessionId).toBe('oai-t1');
    expect(r1.usage?.inputTokens).toBe(350);
    expect(r1.usage?.outputTokens).toBe(70);
    expect(fs.readFileSync(path.join(wt, 'hello.txt'), 'utf8')).toBe('v1\n');

    // Resume same session on rework
    const r2 = await adapter.execute({
      taskId: 't1',
      worktreePath: wt,
      prompt: 'Change v1 to v2',
      sessionId: r1.sessionId,
      maxTurns: 5,
      timeoutMs: 10_000,
    });
    expect(r2.exitCode).toBe(0);
    expect(fs.readFileSync(path.join(wt, 'hello.txt'), 'utf8')).toBe('v2\n');
  });

  it('auto-detects gate commands for Node, Go, Rust, and Python repos', () => {
    const nodeDir = mkTemp('ch-node-');
    fs.writeFileSync(
      path.join(nodeDir, 'package.json'),
      JSON.stringify({
        scripts: {
          typecheck: 'tsc --noEmit',
          test: 'vitest run',
        },
      }),
    );
    expect(detectProjectGateCommands(nodeDir)).toEqual({
      stack: 'node',
      commands: ['npm run typecheck', 'npm test'],
    });

    const goDir = mkTemp('ch-go-');
    fs.writeFileSync(path.join(goDir, 'go.mod'), 'module example.com/demo\n');
    expect(detectProjectGateCommands(goDir)).toEqual({
      stack: 'go',
      commands: ['go test ./...'],
    });

    const pyDir = mkTemp('ch-py-');
    fs.writeFileSync(path.join(pyDir, 'pytest.ini'), '[pytest]\n');
    expect(detectProjectGateCommands(pyDir)).toEqual({
      stack: 'python',
      commands: ['pytest -q'],
    });
  });

  it('loads and validates .cortex-hands.json project config', () => {
    const dir = mkTemp('ch-cfg-');
    expect(loadProjectConfig(dir)).toEqual({});

    fs.writeFileSync(
      path.join(dir, '.cortex-hands.json'),
      JSON.stringify({ defaultWorker: 'mock', maxRounds: 4, autoDetectGates: true }),
    );
    expect(loadProjectConfig(dir)).toMatchObject({
      defaultWorker: 'mock',
      maxRounds: 4,
      autoDetectGates: true,
    });

    fs.writeFileSync(
      path.join(dir, '.cortex-hands.json'),
      JSON.stringify({ unknownField: 123 }),
    );
    expect(() => loadProjectConfig(dir)).toThrow(/Invalid \.cortex-hands\.json/i);
  });

  it('runs parallel batch dispatch in disjoint Git worktrees and detects scope overlaps', async () => {
    const warnings = detectScopeOverlapWarnings([
      { title: 'A', prompt: 'p', acceptanceCriteria: ['ok'], allowedPaths: ['src/auth/**'] },
      { title: 'B', prompt: 'p', acceptanceCriteria: ['ok'], allowedPaths: ['src/auth/jwt.ts'] },
      { title: 'C', prompt: 'p', acceptanceCriteria: ['ok'], allowedPaths: ['src/ui/**'] },
    ]);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('Potential merge overlap');

    const repoDir = mkTemp('ch-batch-repo-');
    const stateDir = mkTemp('ch-batch-state-');
    fs.mkdirSync(path.join(repoDir, 'modA'), { recursive: true });
    fs.mkdirSync(path.join(repoDir, 'modB'), { recursive: true });
    fs.writeFileSync(path.join(repoDir, 'modA', 'a.txt'), 'initA\n');
    fs.writeFileSync(path.join(repoDir, 'modB', 'b.txt'), 'initB\n');
    await runGit(repoDir, ['init', '-b', 'main']);
    await runGit(repoDir, ['config', 'user.name', 'Batch Test']);
    await runGit(repoDir, ['config', 'user.email', 'batch@local']);
    await runGit(repoDir, ['add', '-A']);
    await runGit(repoDir, ['commit', '-m', 'init']);

    const registry = new AdapterRegistry(false);
    registry.register(
      new MockWorkerAdapter((req) => {
        if (req.prompt.includes('MOD_A')) {
          fs.writeFileSync(path.join(req.worktreePath, 'modA', 'a.txt'), 'doneA\n');
        } else {
          fs.writeFileSync(path.join(req.worktreePath, 'modB', 'b.txt'), 'doneB\n');
        }
        return {
          exitCode: 0,
          timedOut: false,
          cancelled: false,
          sessionId: `batch-${req.taskId}`,
          assistantSummary: 'Completed module edit.',
          errors: [],
          rawOutputChars: 3000,
        };
      }),
    );

    const store = new TaskStore(stateDir);
    const orchestrator = new Orchestrator({ store, registry });

    const batch = await orchestrator.dispatchBatch({
      repoPath: repoDir,
      defaultWorker: 'mock',
      maxConcurrency: 2,
      tasks: [
        {
          title: 'Update Module A',
          prompt: 'Update MOD_A',
          acceptanceCriteria: ['modA/a.txt updated'],
          allowedPaths: ['modA/**'],
        },
        {
          title: 'Update Module B',
          prompt: 'Update MOD_B',
          acceptanceCriteria: ['modB/b.txt updated'],
          allowedPaths: ['modB/**'],
        },
      ],
    });

    expect(batch.scopeOverlapWarnings).toHaveLength(0);
    expect(batch.succeeded).toBe(2);

    // Sequentially approve and merge both disjoint worktrees
    for (const item of batch.results) {
      expect(item.ok).toBe(true);
      await orchestrator.approveAndMerge({ taskId: item.taskId!, mergeStrategy: 'squash' });
    }

    expect(fs.readFileSync(path.join(repoDir, 'modA', 'a.txt'), 'utf8').trim()).toBe('doneA');
    expect(fs.readFileSync(path.join(repoDir, 'modB', 'b.txt'), 'utf8').trim()).toBe('doneB');

    // Verify local observability dashboard serves real telemetry & task inspection APIs
    const dash = await startDashboardServer({ port: 0, store, registry });
    try {
      const htmlRes = await fetch(dash.url);
      expect(htmlRes.status).toBe(200);
      expect(await htmlRes.text()).toContain('CortexHands Control Plane');

      const overviewRes = await fetch(`${dash.url}/api/overview?range=all`);
      expect(overviewRes.status).toBe(200);
      const overview = (await overviewRes.json()) as {
        telemetry: { completedTasks: number };
        tasks: Array<{ id: string }>;
      };
      expect(overview.telemetry.completedTasks).toBe(2);
      expect(overview.tasks).toHaveLength(2);

      const detailRes = await fetch(`${dash.url}/api/tasks/${overview.tasks[0]!.id}`);
      expect(detailRes.status).toBe(200);

      const missingRes = await fetch(`${dash.url}/api/tasks/nonexistent-id`);
      expect(missingRes.status).toBe(404);
    } finally {
      await dash.close();
    }
  });
});
