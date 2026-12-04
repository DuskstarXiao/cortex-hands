import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { Orchestrator } from '../core/orchestrator.js';
import { MCP_APP_HTML } from '../mcp-app/generated-html.js';
import { TelemetryReporter, type TelemetryRange } from '../telemetry/reporter.js';
import type { ReviewPacket } from '../types.js';
import { defaultLogger } from '../utils/logger.js';

export const SERVER_VERSION = '0.3.0';
export const MCP_APP_URI = 'ui://cortex-hands/app.html';
export const MCP_APP_MIME = 'text/html;profile=mcp-app';

const INLINE_UI_META = {
  ui: { resourceUri: MCP_APP_URI },
};

const CONTROL_PLANE_UI_META = {
  ui: { resourceUri: MCP_APP_URI },
  'com.google.antigravity/ui': {
    entrypoints: [
      { type: 'aux_pane', title: 'CortexHands' },
      { type: 'global', title: 'CortexHands' },
    ],
  },
};

const APP_ONLY_META = {
  ui: { visibility: ['app'] },
};

function formatReviewPacketMarkdown(packet: ReviewPacket): string {
  const lines: string[] = [
    `# Review Packet: ${packet.title}`,
    `- **Task ID**: \`${packet.taskId}\``,
    `- **Status**: \`${packet.status}\` | **Worker**: \`${packet.worker}\` | **Round**: ${packet.currentRound}/${packet.maxRounds}`,
    `- **Branch**: \`${packet.branch}\`${packet.sessionId ? ` | **Session**: \`${packet.sessionId}\`` : ''}`,
    `- **Recommendation**: **${packet.recommendation}**`,
  ];

  if (packet.circuitBreakerTriggered) {
    lines.push(`- **Circuit Breaker**: TRIPPED — ${packet.circuitBreakerReason ?? ''}`);
  }

  if (packet.latestAssistantSummary) {
    lines.push('', '## Worker Summary', packet.latestAssistantSummary);
  }

  if (packet.latestErrors.length > 0) {
    lines.push('', '## Worker Errors', ...packet.latestErrors.map((e) => `- ${e}`));
  }

  if (packet.gateReport) {
    const g = packet.gateReport;
    lines.push(
      '',
      `## Automated Quality Gate: ${g.passed ? 'PASS' : 'FAIL'}`,
      `- **Scope Guard**: ${g.scopePassed ? 'PASS' : `FAIL (${g.scopeViolations.length} violation(s))`}`,
      `- **Gate Commands**: ${g.commandsPassed ? 'PASS' : 'FAIL'}`,
      `- **Changed Files**: ${g.changedFiles.length}`,
      `- **Compression**: ${g.rawOutputChars} raw chars -> ${g.compressedPacketChars} packet chars`,
    );

    if (g.scopeViolations.length > 0) {
      lines.push(
        '',
        '### Scope Violations (MUST FIX)',
        ...g.scopeViolations.map((v) => `- \`${v.file}\`: ${v.reason}`),
      );
    }

    if (g.commandResults.length > 0) {
      lines.push('', '### Gate Command Results');
      for (const c of g.commandResults) {
        lines.push(
          `- [${c.passed ? 'PASS' : 'FAIL'}] \`${c.command}\` (exit=${c.exitCode}, ${c.durationMs}ms)${c.timedOut ? ' [TIMED OUT]' : ''}`,
        );
        if (!c.passed || c.summary) {
          lines.push('```text', c.summary, '```');
        }
      }
    }

    lines.push('', '### Diff Stat', '```text', g.diffStat, '```');
    lines.push(
      '',
      `### Diff Excerpt (${g.totalDiffLines} lines total${g.diffTruncated ? ', truncated' : ''})`,
      '```diff',
      g.diffExcerpt,
      '```',
    );
  }

  return lines.join('\n');
}

export function createCortexHandsServer(orchestrator = new Orchestrator()): McpServer {
  const telemetry = new TelemetryReporter(orchestrator.store);

  const server = new McpServer({
    name: 'cortex-hands',
    version: SERVER_VERSION,
  });

  const buildOverviewPayload = async (range: TelemetryRange = 'all') => {
    const workers = await orchestrator.registry.detectAll();
    const tasks = orchestrator.store
      .list()
      .slice(0, 25)
      .map((t) => ({
        taskId: t.id,
        title: t.title,
        status: t.status,
        worker: t.worker,
        round: `${t.currentRound}/${t.maxRounds}`,
        updatedAt: t.updatedAt,
      }));
    const summary = telemetry.getSummary(range);
    return {
      kind: 'overview' as const,
      telemetry: summary,
      workers,
      tasks,
    };
  };

  // Register self-contained MCP App HTML resource (SEP-1865 + Antigravity extensions)
  server.registerResource(
    'cortex-hands-app',
    MCP_APP_URI,
    {
      title: 'CortexHands Interactive Review & Control Plane',
      description: 'Interactive diff reviewer, gate inspector, and token-savings control plane.',
      mimeType: MCP_APP_MIME,
      _meta: { ui: { prefersBorder: false } },
    },
    async (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: MCP_APP_MIME,
          text: MCP_APP_HTML,
          _meta: { ui: { prefersBorder: false } },
        },
      ],
    }),
  );

  // 1. dispatch_task (renders inline interactive Review Packet card in Antigravity)
  server.registerTool(
    'dispatch_task',
    {
      title: 'Dispatch Task to Worker',
      description:
        'Dispatch a bounded coding task to a cheap/local execution worker (e.g. WorkBuddy, DeepSeek, Ollama) inside an isolated Git worktree. Automatically runs Scope Guard and gate commands before returning a compressed Review Packet to save planner tokens.',
      inputSchema: {
        repoPath: z.string().min(1).describe('Absolute path to the target Git repository root or subfolder.'),
        title: z.string().min(1).max(160).describe('Short human-readable task title.'),
        prompt: z.string().min(1).describe('Detailed implementation instructions for the worker.'),
        acceptanceCriteria: z
          .array(z.string().min(1))
          .min(1)
          .describe('Explicit checklist the worker and reviewer verify before merge.'),
        allowedPaths: z
          .array(z.string())
          .optional()
          .describe('Optional glob whitelist restricting editable files (e.g. ["src/auth/**", "tests/auth/**"]). Supports "!pattern" exclusions.'),
        gateCommands: z
          .array(z.string())
          .optional()
          .describe('Optional verification commands run automatically inside the worktree (e.g. ["npm run typecheck", "npm test"]).'),
        autoDetectGates: z
          .boolean()
          .optional()
          .describe('If true and gateCommands is omitted, auto-detect fast checks from package.json / go.mod / Cargo.toml / pytest.'),
        worker: z
          .string()
          .optional()
          .describe('Worker adapter name: "workbuddy" (default if detected), "openai-api", "generic-cli", or "mock".'),
        model: z.string().optional().describe('Optional model override passed to the worker.'),
        maxRounds: z
          .number()
          .int()
          .min(1)
          .max(10)
          .optional()
          .describe('Circuit breaker max rounds before stopping rework retries (default: 3).'),
        maxTurnsPerRound: z
          .number()
          .int()
          .min(1)
          .max(50)
          .optional()
          .describe('Max agentic turns per worker round (default: 15).'),
        timeoutMs: z
          .number()
          .int()
          .min(5000)
          .max(1_800_000)
          .optional()
          .describe('Per-round timeout in milliseconds (default: 300000).'),
        async: z
          .boolean()
          .optional()
          .describe('If true, return immediately and poll via get_task_status (default: false).'),
      },
      _meta: INLINE_UI_META,
    },
    async (args) => {
      try {
        const result = await orchestrator.dispatchTask(args);
        if (result.reviewPacket) {
          return {
            content: [{ type: 'text', text: formatReviewPacketMarkdown(result.reviewPacket) }],
            structuredContent: { kind: 'review', packet: result.reviewPacket },
          };
        }
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify(
                {
                  taskId: result.task.id,
                  status: result.task.status,
                  worker: result.task.worker,
                  branch: result.task.branch,
                  worktreePath: result.task.worktreePath,
                  note: 'Task started asynchronously. Poll get_task_status(taskId) until AWAITING_REVIEW.',
                },
                null,
                2,
              ),
            },
          ],
        };
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        return {
          isError: true,
          content: [{ type: 'text', text: `dispatch_task failed: ${msg}` }],
        };
      }
    },
  );

  // 2. get_task_status
  server.registerTool(
    'get_task_status',
    {
      title: 'Get Task Status',
      description: 'Inspect the live status, round progress, and recent events of a dispatched task.',
      inputSchema: {
        taskId: z.string().min(1).describe('Task ID returned by dispatch_task.'),
      },
    },
    async ({ taskId }) => {
      try {
        const status = orchestrator.getTaskStatus(taskId);
        return {
          content: [{ type: 'text', text: JSON.stringify(status, null, 2) }],
        };
      } catch (err: unknown) {
        return {
          isError: true,
          content: [{ type: 'text', text: err instanceof Error ? err.message : String(err) }],
        };
      }
    },
  );

  // 3. get_review_packet (interactive inline review card)
  server.registerTool(
    'get_review_packet',
    {
      title: 'Get Compressed Review Packet',
      description:
        'Fetch the token-compressed Review Packet (Scope Guard results, gate test summaries, diff stat, and bounded git diff) for planner review.',
      inputSchema: {
        taskId: z.string().min(1).describe('Task ID to inspect.'),
        maxDiffLines: z
          .number()
          .int()
          .min(20)
          .max(2000)
          .optional()
          .describe('Override max diff lines returned (default: 300).'),
      },
      _meta: INLINE_UI_META,
    },
    async ({ taskId, maxDiffLines }) => {
      try {
        const packet = await orchestrator.getReviewPacket(taskId, maxDiffLines);
        return {
          content: [{ type: 'text', text: formatReviewPacketMarkdown(packet) }],
          structuredContent: { kind: 'review', packet },
        };
      } catch (err: unknown) {
        return {
          isError: true,
          content: [{ type: 'text', text: err instanceof Error ? err.message : String(err) }],
        };
      }
    },
  );

  // 4. request_rework (renders updated inline review card)
  server.registerTool(
    'request_rework',
    {
      title: 'Request Targeted Rework',
      description:
        'Reject the worker output and send targeted review comments back to the SAME worktree and worker session (--resume). Automatically enforces the maxRounds circuit breaker.',
      inputSchema: {
        taskId: z.string().min(1).describe('Task ID to rework.'),
        reviewComments: z
          .string()
          .min(1)
          .describe('Precise, actionable feedback describing what failed or must be fixed.'),
        focusFiles: z
          .array(z.string())
          .optional()
          .describe('Optional list of relative file paths the worker should focus on.'),
        additionalGateCommands: z
          .array(z.string())
          .optional()
          .describe('Optional extra gate commands to run after rework.'),
        async: z.boolean().optional().describe('Run rework asynchronously (default: false).'),
      },
      _meta: INLINE_UI_META,
    },
    async (args) => {
      try {
        const res = await orchestrator.requestRework(args);
        if (res.reviewPacket) {
          return {
            content: [{ type: 'text', text: formatReviewPacketMarkdown(res.reviewPacket) }],
            structuredContent: { kind: 'review', packet: res.reviewPacket },
          };
        }
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify(
                {
                  taskId: res.task.id,
                  status: res.task.status,
                  currentRound: res.task.currentRound,
                  maxRounds: res.task.maxRounds,
                },
                null,
                2,
              ),
            },
          ],
        };
      } catch (err: unknown) {
        return {
          isError: true,
          content: [{ type: 'text', text: err instanceof Error ? err.message : String(err) }],
        };
      }
    },
  );

  // 5. approve_and_merge
  server.registerTool(
    'approve_and_merge',
    {
      title: 'Approve & Merge Worktree',
      description:
        'Approve the reviewed worktree changes, merge them cleanly into the repository (or export a patch), and clean up the temporary Git worktree.',
      inputSchema: {
        taskId: z.string().min(1).describe('Task ID to approve and merge.'),
        mergeStrategy: z
          .enum(['squash', 'merge', 'patch-only'])
          .optional()
          .describe('Merge mode: "squash" (default, clean single commit), "merge" (--no-ff), or "patch-only" (export .patch without touching main branch).'),
        commitMessage: z
          .string()
          .optional()
          .describe('Custom Git commit message for the merged change.'),
        forceWithoutGatePass: z
          .boolean()
          .optional()
          .describe('Explicitly allow merging even if automated gate checks failed (default: false).'),
        autoStash: z
          .boolean()
          .optional()
          .describe('If true and the main repo has uncommitted edits, safely stash -> merge -> pop automatically (default: false).'),
      },
    },
    async (args) => {
      try {
        const { task, mergeResult } = await orchestrator.approveAndMerge(args);
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify(
                {
                  taskId: task.id,
                  status: task.status,
                  baseBranch: task.baseBranch,
                  mergedCommit: mergeResult.mergedCommit,
                  patchFilePath: mergeResult.patchFilePath,
                  changedFileCount: mergeResult.changedFileCount,
                  stashApplied: mergeResult.stashApplied,
                  stashWarning: mergeResult.stashWarning,
                  roundsUsed: task.rounds.length,
                },
                null,
                2,
              ),
            },
          ],
        };
      } catch (err: unknown) {
        return {
          isError: true,
          content: [{ type: 'text', text: err instanceof Error ? err.message : String(err) }],
        };
      }
    },
  );

  // 6. abort_task
  server.registerTool(
    'abort_task',
    {
      title: 'Abort Task & Clean Worktree',
      description:
        'Cancel a running or pending task, terminate its worker process tree safely, and remove its isolated Git worktree without touching the main branch.',
      inputSchema: {
        taskId: z.string().min(1).describe('Task ID to abort.'),
        reason: z.string().optional().describe('Optional reason recorded in audit history.'),
      },
    },
    async ({ taskId, reason }) => {
      try {
        const task = await orchestrator.abortTask(taskId, reason);
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify(
                {
                  taskId: task.id,
                  status: task.status,
                  abortReason: task.abortReason,
                  worktreeCleaned: true,
                },
                null,
                2,
              ),
            },
          ],
        };
      } catch (err: unknown) {
        return {
          isError: true,
          content: [{ type: 'text', text: err instanceof Error ? err.message : String(err) }],
        };
      }
    },
  );

  // 7. list_tasks
  server.registerTool(
    'list_tasks',
    {
      title: 'List Tasks & Workers',
      description:
        'List recent CortexHands tasks and available workers so the planner can resume pending reviews or check active runs.',
      inputSchema: {
        limit: z.number().int().min(1).max(50).optional().describe('Max tasks to return (default: 15).'),
      },
    },
    async ({ limit }) => {
      const tasks = orchestrator.store
        .list()
        .slice(0, limit ?? 15)
        .map((t) => ({
          taskId: t.id,
          title: t.title,
          status: t.status,
          worker: t.worker,
          round: `${t.currentRound}/${t.maxRounds}`,
          updatedAt: t.updatedAt,
        }));
      const workers = await orchestrator.registry.detectAll();
      return {
        content: [{ type: 'text', text: JSON.stringify({ workers, tasks }, null, 2) }],
      };
    },
  );

  // 8. get_telemetry_report (renders inline Control Plane / Telemetry card)
  server.registerTool(
    'get_telemetry_report',
    {
      title: 'Get Token-Savings Telemetry Report',
      description:
        'Generate a Markdown cost-savings and quality-gate report showing context compression ratio, cache-deduped planner tokens saved, first-pass approval rate, and caught violations.',
      inputSchema: {
        range: z
          .enum(['today', '7d', 'all'])
          .optional()
          .describe('Time window: "today", "7d", or "all" (default: "all").'),
      },
      _meta: INLINE_UI_META,
    },
    async ({ range }) => {
      const chosenRange = range ?? 'all';
      const report = telemetry.getMarkdownReport(chosenRange);
      const overview = await buildOverviewPayload(chosenRange);
      return {
        content: [{ type: 'text', text: report }],
        structuredContent: overview,
      };
    },
  );

  // 9. dispatch_batch
  server.registerTool(
    'dispatch_batch',
    {
      title: 'Dispatch Parallel Batch Tasks',
      description:
        'Dispatch multiple independent subtasks concurrently across separate isolated Git worktrees (bounded concurrency pool + pre-flight scope overlap warnings). Ideal for parallelizing disjoint modules or tests.',
      inputSchema: {
        repoPath: z.string().min(1).describe('Absolute path to the target Git repository.'),
        tasks: z
          .array(
            z.object({
              title: z.string().min(1).max(160),
              prompt: z.string().min(1),
              acceptanceCriteria: z.array(z.string().min(1)).min(1),
              allowedPaths: z.array(z.string()).optional(),
              gateCommands: z.array(z.string()).optional(),
              autoDetectGates: z.boolean().optional(),
              worker: z.string().optional(),
              model: z.string().optional(),
              maxRounds: z.number().int().min(1).max(10).optional(),
              maxTurnsPerRound: z.number().int().min(1).max(50).optional(),
              timeoutMs: z.number().int().min(5000).max(1_800_000).optional(),
            }),
          )
          .min(1)
          .max(5)
          .describe('1 to 5 independent subtasks with disjoint allowedPaths.'),
        maxConcurrency: z
          .number()
          .int()
          .min(1)
          .max(5)
          .optional()
          .describe('Max workers running concurrently (default: 3).'),
        defaultWorker: z.string().optional().describe('Default worker adapter for subtasks.'),
        defaultModel: z.string().optional().describe('Default model override for subtasks.'),
      },
    },
    async (args) => {
      try {
        const batch = await orchestrator.dispatchBatch(args);
        const lines = [
          `# Batch Dispatch Summary (${batch.succeeded}/${batch.totalTasks} succeeded)`,
          `- **Repository**: \`${batch.repoRoot}\``,
        ];
        if (batch.scopeOverlapWarnings.length > 0) {
          lines.push(
            '',
            '## Scope Overlap Warnings',
            ...batch.scopeOverlapWarnings.map((w) => `- ${w}`),
          );
        }
        for (const item of batch.results) {
          lines.push('', '---', '');
          if (item.ok && item.reviewPacket) {
            lines.push(formatReviewPacketMarkdown(item.reviewPacket));
          } else {
            lines.push(`## Failed Subtask: ${item.title}\n- Error: ${item.error ?? 'Unknown error'}`);
          }
        }
        return { content: [{ type: 'text', text: lines.join('\n') }] };
      } catch (err: unknown) {
        return {
          isError: true,
          content: [{ type: 'text', text: err instanceof Error ? err.message : String(err) }],
        };
      }
    },
  );

  // 10. open_control_plane (Antigravity side-pane & global sidebar entrypoint)
  server.registerTool(
    'open_control_plane',
    {
      title: 'CortexHands Control Plane',
      description:
        'Open the interactive CortexHands Control Plane UI in the Antigravity side pane or sidebar to inspect tasks, colored diffs, quality gates, and token savings.',
      inputSchema: {
        range: z
          .enum(['today', '7d', 'all'])
          .optional()
          .describe('Optional telemetry range (default: "all").'),
      },
      _meta: CONTROL_PLANE_UI_META,
    },
    async ({ range }) => {
      const chosenRange = range ?? 'all';
      const overview = await buildOverviewPayload(chosenRange);
      return {
        content: [{ type: 'text', text: telemetry.getMarkdownReport(chosenRange) }],
        structuredContent: overview,
      };
    },
  );

  // App-only helper tool (hidden from model, callable only by the MCP App UI)
  server.registerTool(
    'app_get_overview',
    {
      title: 'Refresh Control Plane Overview',
      description: 'Internal app-only tool used by the CortexHands MCP App UI to refresh telemetry and tasks.',
      inputSchema: {
        range: z.enum(['today', '7d', 'all']).optional(),
      },
      _meta: APP_ONLY_META,
    },
    async ({ range }) => {
      const overview = await buildOverviewPayload(range ?? 'all');
      return {
        content: [{ type: 'text', text: 'ok' }],
        structuredContent: overview,
      };
    },
  );

  return server;
}

export async function startStdioMcpServer(orchestrator = new Orchestrator()): Promise<void> {
  const server = createCortexHandsServer(orchestrator);
  const transport = new StdioServerTransport();
  await server.connect(transport);
  defaultLogger.info('CortexHands MCP server running over stdio', {
    version: SERVER_VERSION,
    stateDir: orchestrator.store.getStateDir(),
  });
}
