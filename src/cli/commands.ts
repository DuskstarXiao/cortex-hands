import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AdapterRegistry } from '../adapters/registry.js';
import { MockWorkerAdapter } from '../adapters/mock.js';
import { discoverWorkBuddyCli } from '../adapters/workbuddy-discovery.js';
import { Orchestrator } from '../core/orchestrator.js';
import { TaskStore } from '../core/store.js';
import { startDashboardServer } from '../dashboard/server.js';
import { runGit } from '../git/worktree.js';
import { SERVER_VERSION, startStdioMcpServer } from '../mcp/server.js';
import { TelemetryReporter, type TelemetryRange } from '../telemetry/reporter.js';

function getPackageRoot(): string {
  const currentFile = fileURLToPath(import.meta.url);
  // Handles both dist/index.js and src/cli/commands.ts
  let dir = path.dirname(currentFile);
  for (let i = 0; i < 4; i++) {
    if (fs.existsSync(path.join(dir, 'package.json'))) {
      return dir;
    }
    dir = path.dirname(dir);
  }
  return process.cwd();
}

function getFlagValue(args: string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  if (idx !== -1 && idx + 1 < args.length) {
    return args[idx + 1];
  }
  const prefixed = args.find((a) => a.startsWith(`${flag}=`));
  return prefixed ? prefixed.slice(flag.length + 1) : undefined;
}

export async function runDoctorCommand(): Promise<number> {
  console.log(`\nCortexHands Doctor v${SERVER_VERSION}`);
  console.log('='.repeat(48));

  // 1. Node.js
  const nodeMajor = Number.parseInt(process.versions.node.split('.')[0] ?? '0', 10);
  console.log(`[${nodeMajor >= 20 ? 'OK' : 'WARN'}] Node.js: v${process.versions.node} (requires >= 20)`);

  // 2. Git
  const gitRes = await runGit(process.cwd(), ['--version'], true);
  if (gitRes.exitCode === 0) {
    console.log(`[OK] Git: ${gitRes.stdout.trim()}`);
  } else {
    console.log('[FAIL] Git not found on PATH. Git is required for isolated worktrees.');
  }

  // 3. Workers
  const registry = new AdapterRegistry(true);
  const detections = await registry.detectAll();
  console.log('\nWorker Adapters:');
  for (const d of detections) {
    const icon = d.available ? 'OK' : 'INFO';
    console.log(`  [${icon}] ${d.name}${d.version ? ` (${d.version})` : ''}`);
    console.log(`       ${d.details}`);
    if (d.executablePath) console.log(`       path: ${d.executablePath}`);
    if (d.remediation) console.log(`       tip:  ${d.remediation}`);
  }

  // 4. Antigravity plugin check
  const agyPluginDir = path.join(os.homedir(), '.gemini', 'config', 'plugins', 'cortex-hands');
  const agyInstalled = fs.existsSync(path.join(agyPluginDir, 'plugin.json'));
  console.log('\nClient Integrations:');
  console.log(
    `  [${agyInstalled ? 'OK' : 'INFO'}] Antigravity Plugin: ${agyInstalled ? `installed at ${agyPluginDir}` : 'not installed yet (run `cortex-hands init --target antigravity`)'}`,
  );

  // 5. WorkBuddy login & daily credit reminder
  const wb = detections.find((d) => d.name === 'workbuddy');
  if (wb?.available) {
    console.log(
      '\nTip: If headless WorkBuddy reports "Authentication required", run:\n  cortex-hands login-workbuddy\nand sign in once. Remember to claim your official daily free credits inside the WorkBuddy app when needed.',
    );
  }

  console.log('');
  return gitRes.exitCode === 0 ? 0 : 1;
}

export async function runLoginWorkBuddyCommand(): Promise<number> {
  const info = await discoverWorkBuddyCli();
  if (!info) {
    console.error('WorkBuddy / CodeBuddy CLI not found.');
    console.error('Install the official full CLI with:\n  npm install -g @tencent-ai/codebuddy-code');
    return 1;
  }

  if (!info.supportsInteractiveTui) {
    console.log(`\nDetected headless-only WorkBuddy Desktop bundle at:\n  ${info.cliPath}\n`);
    console.log(
      'WorkBuddy Desktop 5.11.3+ strips the interactive TUI (`codebuddy-lite-wb.mjs`), so it cannot open an interactive `/login` prompt.',
    );
    console.log('\nInstall Tencent\'s official full CodeBuddy CLI once (same account & quota):');
    console.log('  npm install -g @tencent-ai/codebuddy-code');
    console.log('\nThen run `codebuddy` (or `cortex-hands login-workbuddy`) to complete browser login.');
    return 1;
  }

  console.log(`Launching interactive CodeBuddy / WorkBuddy CLI from:\n  ${info.cliPath}`);
  console.log('Follow the login prompt (or type `/login`), then `/exit` once signed in.\n');

  const env: NodeJS.ProcessEnv = { ...process.env };
  if (info.forceLiteWbBundle) env.CODEBUDDY_FORCE_LITE_WB_BUNDLE = '1';
  if (info.configDir && !env.CODEBUDDY_CONFIG_DIR) env.CODEBUDDY_CONFIG_DIR = info.configDir;

  const command = info.isNodeScript ? process.execPath : info.cliPath;
  const args = info.isNodeScript ? [info.cliPath] : [];

  return new Promise<number>((resolve) => {
    const child = spawn(command, args, {
      stdio: 'inherit',
      env,
      shell: !info.isNodeScript && process.platform === 'win32' && command.toLowerCase().endsWith('.cmd'),
    });
    child.on('close', (code) => resolve(code ?? 0));
    child.on('error', (err) => {
      console.error(`Failed to launch CLI: ${err.message}`);
      resolve(1);
    });
  });
}

function copyDirRecursive(src: string, dest: string): void {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      copyDirRecursive(srcPath, destPath);
    } else {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

export async function runInitCommand(args: string[]): Promise<number> {
  const target = (getFlagValue(args, '--target') ?? 'antigravity').toLowerCase();
  const dryRun = args.includes('--dry-run');
  const pkgRoot = getPackageRoot();
  const distEntry = path.join(pkgRoot, 'dist', 'index.js');
  const useLocalDist = fs.existsSync(distEntry);

  const mcpServerConfig = useLocalDist
    ? {
        command: process.execPath,
        args: [distEntry, 'serve'],
      }
    : {
        command: 'npx',
        args: ['-y', 'cortex-hands', 'serve'],
      };

  if (target === 'antigravity') {
    const srcPluginDir = path.join(pkgRoot, 'plugin');
    const destPluginDir = path.join(os.homedir(), '.gemini', 'config', 'plugins', 'cortex-hands');

    if (!fs.existsSync(srcPluginDir)) {
      console.error(`Bundled plugin directory not found at ${srcPluginDir}`);
      return 1;
    }

    if (dryRun) {
      console.log(`[dry-run] Would install Antigravity plugin from ${srcPluginDir} -> ${destPluginDir}`);
      console.log('[dry-run] Generated mcp_config.json:');
      console.log(JSON.stringify({ mcpServers: { 'cortex-hands': mcpServerConfig } }, null, 2));
      return 0;
    }

    copyDirRecursive(srcPluginDir, destPluginDir);
    fs.writeFileSync(
      path.join(destPluginDir, 'mcp_config.json'),
      JSON.stringify({ mcpServers: { 'cortex-hands': mcpServerConfig } }, null, 2) + '\n',
      'utf8',
    );

    console.log(`Installed Antigravity plugin to:\n  ${destPluginDir}\n`);
    console.log('Restart or start a new Antigravity conversation — the `cortex-hands` MCP tools and workflow skill will load automatically.');
    return 0;
  }

  if (target === 'codex') {
    console.log('# Paste into ~/.codex/config.toml:\n');
    console.log('[mcp_servers.cortex_hands]');
    console.log(`command = ${JSON.stringify(mcpServerConfig.command)}`);
    console.log(`args = ${JSON.stringify(mcpServerConfig.args)}`);
    return 0;
  }

  // Claude Code / Cursor / generic JSON
  console.log(`# Paste into your ${target} MCP configuration file:\n`);
  console.log(
    JSON.stringify(
      {
        mcpServers: {
          'cortex-hands': mcpServerConfig,
        },
      },
      null,
      2,
    ),
  );
  return 0;
}

export async function runReportCommand(args: string[]): Promise<number> {
  const rawRange = (getFlagValue(args, '--range') ?? 'all') as TelemetryRange;
  const range: TelemetryRange = ['today', '7d', 'all'].includes(rawRange) ? rawRange : 'all';
  const reporter = new TelemetryReporter(new TaskStore());
  console.log(reporter.getMarkdownReport(range));
  return 0;
}

/**
 * Zero-cost end-to-end live demonstration using a temporary Git repo and deterministic Mock worker:
 * Round 1: Worker writes buggy code AND violates scope (.env) -> Scope Guard + Test Gate catch both!
 * Round 2: Planner calls request_rework (--resume) -> Worker fixes bug and removes out-of-scope file -> Gate PASS!
 * Approve: Squash-merges cleanly into main branch, deletes temporary worktree, prints Telemetry Report!
 */
export async function runDemoCommand(args: string[] = []): Promise<number> {
  const persist = args.includes('--persist');
  const tempBase = fs.mkdtempSync(path.join(os.tmpdir(), 'cortex-hands-demo-'));
  const repoDir = path.join(tempBase, 'demo-repo');
  const stateDir = persist ? undefined : path.join(tempBase, 'state');

  try {
    fs.mkdirSync(path.join(repoDir, 'src'), { recursive: true });
    fs.writeFileSync(
      path.join(repoDir, 'src', 'math.mjs'),
      'export function add(a, b) {\n  return a + b;\n}\n',
      'utf8',
    );
    fs.writeFileSync(
      path.join(repoDir, 'test.mjs'),
      [
        "import assert from 'node:assert/strict';",
        "import { add, multiply } from './src/math.mjs';",
        'assert.equal(add(2, 3), 5);',
        'assert.equal(multiply(3, 4), 12);',
        "console.log('ALL_TESTS_PASSED');",
      ].join('\n') + '\n',
      'utf8',
    );

    await runGit(repoDir, ['init', '-b', 'main']);
    await runGit(repoDir, ['config', 'user.name', 'Demo User']);
    await runGit(repoDir, ['config', 'user.email', 'demo@example.com']);
    await runGit(repoDir, ['add', '-A']);
    await runGit(repoDir, ['commit', '-m', 'chore: initial demo repo']);

    const registry = new AdapterRegistry(false);
    registry.register(
      new MockWorkerAdapter((req, callNum) => {
        if (callNum === 1) {
          // Deliberate mistake: wrong implementation + out-of-scope edit
          fs.writeFileSync(
            path.join(req.worktreePath, 'src', 'math.mjs'),
            'export function add(a, b) {\n  return a + b;\n}\nexport function multiply(a, b) {\n  return a + b; // BUG!\n}\n',
            'utf8',
          );
          fs.writeFileSync(path.join(req.worktreePath, '.env'), 'LEAKED=1\n', 'utf8');
          return {
            exitCode: 0,
            timedOut: false,
            cancelled: false,
            sessionId: 'demo-session-001',
            assistantSummary: 'Implemented multiply() in src/math.mjs (attempt 1).',
            errors: [],
            rawOutputChars: 14_500,
            usage: { inputTokens: 3200, outputTokens: 850, numTurns: 3, durationMs: 320, model: 'cheap-worker' },
          };
        }

        // Round 2: fixes bug and removes out-of-scope .env
        fs.writeFileSync(
          path.join(req.worktreePath, 'src', 'math.mjs'),
          'export function add(a, b) {\n  return a + b;\n}\nexport function multiply(a, b) {\n  return a * b;\n}\n',
          'utf8',
        );
        const envFile = path.join(req.worktreePath, '.env');
        if (fs.existsSync(envFile)) fs.unlinkSync(envFile);
        return {
          exitCode: 0,
          timedOut: false,
          cancelled: false,
          sessionId: req.sessionId ?? 'demo-session-001',
          assistantSummary: 'Fixed multiply() to return a * b and removed out-of-scope .env.',
          errors: [],
          rawOutputChars: 6_200,
          usage: { inputTokens: 1400, outputTokens: 420, numTurns: 2, durationMs: 180, model: 'cheap-worker' },
        };
      }),
    );

    const store = new TaskStore(stateDir);
    const orchestrator = new Orchestrator({ store, registry });

    console.log('\n=== CortexHands End-to-End Demo (Zero API Spend) ===\n');
    console.log('[Step 1] Planner dispatches task to isolated Git worktree with allowedPaths=["src/**"] & gate=["node test.mjs"]...');
    const { task, reviewPacket: r1 } = await orchestrator.dispatchTask({
      repoPath: repoDir,
      title: 'Add multiply() helper',
      prompt: 'Export multiply(a, b) from src/math.mjs so node test.mjs passes.',
      acceptanceCriteria: ['multiply(3, 4) returns 12', 'Only files under src/ are modified'],
      allowedPaths: ['src/**'],
      gateCommands: ['node test.mjs'],
      worker: 'mock',
    });

    console.log(`  -> Task ID: ${task.id}`);
    console.log(`  -> Round 1 Gate Passed: ${r1?.gateReport?.passed}`);
    console.log(`  -> Scope Violations Caught: ${r1?.gateReport?.scopeViolations.map((v) => v.file).join(', ')}`);
    console.log(`  -> Test Gate Result: ${r1?.gateReport?.commandResults[0]?.passed ? 'PASS' : 'FAIL'}`);
    console.log(`  -> Recommendation: ${r1?.recommendation}`);

    console.log('\n[Step 2] Planner rejects & calls request_rework (reusing sessionId="demo-session-001")...');
    const { reviewPacket: r2 } = await orchestrator.requestRework({
      taskId: task.id,
      reviewComments: '1. Remove .env (out of scope). 2. multiply(a, b) currently returns a + b; fix it to a * b.',
      focusFiles: ['src/math.mjs'],
    });
    console.log(`  -> Round 2 Gate Passed: ${r2?.gateReport?.passed}`);
    console.log(`  -> Scope Violations: ${r2?.gateReport?.scopeViolations.length}`);
    console.log(`  -> Test Gate Result: ${r2?.gateReport?.commandResults[0]?.passed ? 'PASS' : 'FAIL'}`);

    console.log('\n[Step 3] Planner approves & squash-merges into main branch...');
    const { mergeResult } = await orchestrator.approveAndMerge({
      taskId: task.id,
      mergeStrategy: 'squash',
      commitMessage: 'feat: add multiply helper via CortexHands',
    });
    console.log(`  -> Merged Commit: ${mergeResult.mergedCommit?.slice(0, 8)} (worktree automatically cleaned up)`);

    console.log('\n[Step 4] Telemetry Report:\n');
    const reporter = new TelemetryReporter(store);
    console.log(reporter.getMarkdownReport('all'));
    return 0;
  } finally {
    fs.rmSync(tempBase, { recursive: true, force: true });
  }
}

export async function runDashboardCommand(args: string[]): Promise<number> {
  const portRaw = getFlagValue(args, '--port');
  const port = portRaw ? Number.parseInt(portRaw, 10) : 3847;
  if (Number.isNaN(port) || port < 0 || port > 65535) {
    console.error(`Invalid port: "${portRaw}"`);
    return 1;
  }

  const handle = await startDashboardServer({ port });
  console.log(`\nCortexHands Observability Dashboard running at:\n  ${handle.url}\n`);
  console.log('Press Ctrl+C to stop.');

  await new Promise<void>((resolve) => {
    const shutdown = () => {
      void handle.close().finally(() => resolve());
    };
    process.once('SIGINT', shutdown);
    process.once('SIGTERM', shutdown);
  });
  return 0;
}

export function printHelp(): void {
  console.log(`
CortexHands v${SERVER_VERSION}
Heterogeneous Planner-Executor-Reviewer MCP Orchestrator

Usage:
  cortex-hands serve                     Start stdio MCP server (default)
  cortex-hands dashboard [--port 3847]   Start local live observability dashboard (127.0.0.1)
  cortex-hands doctor                    Inspect Node, Git, WorkBuddy CLI & plugin health
  cortex-hands init [--target <client>]  Install Antigravity plugin or print MCP config
                                         Targets: antigravity (default), claude, cursor, codex
  cortex-hands login-workbuddy           Launch interactive WorkBuddy CLI to run /login once
  cortex-hands report [--range today|7d|all]
                                         Print cost-savings and quality-gate telemetry report
  cortex-hands demo [--persist]          Run a zero-cost end-to-end Git worktree + rework demo
                                         (--persist saves the demo run for the dashboard)
  cortex-hands --version | --help        Show version or help
`);
}

export async function runCli(argv: string[]): Promise<number> {
  const [cmd, ...rest] = argv;
  if (!cmd || cmd === 'serve') {
    await startStdioMcpServer();
    return 0;
  }
  if (cmd === '--version' || cmd === '-v') {
    console.log(SERVER_VERSION);
    return 0;
  }
  if (cmd === '--help' || cmd === '-h' || cmd === 'help') {
    printHelp();
    return 0;
  }
  if (cmd === 'doctor') {
    return runDoctorCommand();
  }
  if (cmd === 'dashboard') {
    return runDashboardCommand(rest);
  }
  if (cmd === 'init') {
    return runInitCommand(rest);
  }
  if (cmd === 'login-workbuddy') {
    return runLoginWorkBuddyCommand();
  }
  if (cmd === 'report') {
    return runReportCommand(rest);
  }
  if (cmd === 'demo') {
    return runDemoCommand(rest);
  }

  console.error(`Unknown command: "${cmd}"`);
  printHelp();
  return 1;
}
