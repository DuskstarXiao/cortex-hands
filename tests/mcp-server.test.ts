import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, describe, expect, it } from 'vitest';
import { MockWorkerAdapter } from '../src/adapters/mock.js';
import { AdapterRegistry } from '../src/adapters/registry.js';
import { Orchestrator } from '../src/core/orchestrator.js';
import { TaskStore } from '../src/core/store.js';
import { runGit } from '../src/git/worktree.js';
import { createCortexHandsServer } from '../src/mcp/server.js';

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('MCP Server JSON-RPC protocol integration', () => {
  it('registers all 11 tools and completes full dispatch -> merge -> telemetry flow over MCP', async () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'cortex-hands-mcp-'));
    tempDirs.push(base);
    const repoDir = path.join(base, 'repo');
    const stateDir = path.join(base, 'state');

    fs.mkdirSync(repoDir, { recursive: true });
    fs.writeFileSync(path.join(repoDir, 'README.md'), '# Demo\n', 'utf8');
    await runGit(repoDir, ['init', '-b', 'main']);
    await runGit(repoDir, ['config', 'user.name', 'MCP Test']);
    await runGit(repoDir, ['config', 'user.email', 'mcp@local']);
    await runGit(repoDir, ['add', '-A']);
    await runGit(repoDir, ['commit', '-m', 'init']);

    const registry = new AdapterRegistry(false);
    registry.register(new MockWorkerAdapter());
    const orchestrator = new Orchestrator({
      store: new TaskStore(stateDir),
      registry,
    });

    const server = createCortexHandsServer(orchestrator);
    const client = new Client({ name: 'test-planner', version: '1.0.0' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();

    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

    try {
      const listed = await client.listTools();
      const toolNames = listed.tools.map((t) => t.name).sort();
      expect(toolNames).toEqual([
        'abort_task',
        'app_get_overview',
        'approve_and_merge',
        'dispatch_batch',
        'dispatch_task',
        'get_review_packet',
        'get_task_status',
        'get_telemetry_report',
        'list_tasks',
        'open_control_plane',
        'request_rework',
      ]);

      const dispatchRes = await client.callTool({
        name: 'dispatch_task',
        arguments: {
          repoPath: repoDir,
          title: 'MCP protocol smoke task',
          prompt: 'Create mock-output.txt',
          acceptanceCriteria: ['mock-output.txt exists'],
          worker: 'mock',
        },
      });
      const dispatchText = (dispatchRes.content as Array<{ type: string; text: string }>)[0]!.text;
      expect(dispatchText).toContain('READY_FOR_PLANNER_REVIEW');

      const match = dispatchText.match(/\*\*Task ID\*\*: `(task-[^`]+)`/);
      expect(match?.[1]).toBeTruthy();
      const taskId = match![1]!;

      const approveRes = await client.callTool({
        name: 'approve_and_merge',
        arguments: {
          taskId,
          mergeStrategy: 'squash',
        },
      });
      const approveText = (approveRes.content as Array<{ type: string; text: string }>)[0]!.text;
      expect(approveText).toContain('"status": "COMPLETED"');

      const reportRes = await client.callTool({
        name: 'get_telemetry_report',
        arguments: { range: 'all' },
      });
      const reportText = (reportRes.content as Array<{ type: string; text: string }>)[0]!.text;
      expect(reportText).toContain('CortexHands Telemetry Report');
      expect(reportText).toContain('First-Pass Approval Rate | 100%');
    } finally {
      await client.close();
      await server.close();
    }
  });
});
