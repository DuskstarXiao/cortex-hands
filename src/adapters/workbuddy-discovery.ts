import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export interface WorkBuddyBinaryInfo {
  cliPath: string;
  isNodeScript: boolean;
  forceLiteWbBundle: boolean;
  supportsInteractiveTui: boolean;
  configDir?: string;
  source: string;
}

/**
 * Resolves a Windows npm `.cmd` shim (e.g. `...\npm\codebuddy.cmd`) to its underlying
 * Node.js entrypoint script so we can spawn `node <script>` directly with `shell: false`,
 * avoiding cmd.exe quoting issues and the 8191-char command line limit.
 */
function resolveWindowsNpmShim(shimPath: string): string | null {
  const dir = path.dirname(shimPath);
  const pkgDir = path.join(dir, 'node_modules', '@tencent-ai', 'codebuddy-code');
  const pkgJsonPath = path.join(pkgDir, 'package.json');
  if (fs.existsSync(pkgJsonPath)) {
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgJsonPath, 'utf8')) as {
        bin?: string | Record<string, string>;
      };
      const relBin =
        typeof pkg.bin === 'string'
          ? pkg.bin
          : pkg.bin?.codebuddy ?? pkg.bin?.cbc ?? Object.values(pkg.bin ?? {})[0];
      if (relBin) {
        const resolved = path.resolve(pkgDir, relBin);
        if (fs.existsSync(resolved)) return resolved;
      }
    } catch {
      // Fallback below
    }
  }

  // Fallback: inspect .cmd shim for node script path
  if (shimPath.toLowerCase().endsWith('.cmd') && fs.existsSync(shimPath)) {
    try {
      const content = fs.readFileSync(shimPath, 'utf8');
      const match = content.match(/"%dp0%\\([^"]+?)"/i);
      if (match?.[1]) {
        const resolved = path.resolve(dir, match[1]);
        if (fs.existsSync(resolved)) return resolved;
      }
    } catch {
      // ignore
    }
  }
  return null;
}

function isJsShebangOrScript(filePath: string): boolean {
  if (/\.(mjs|cjs|js)$/i.test(filePath)) return true;
  if (/\.(exe|cmd|bat)$/i.test(filePath)) return false;
  try {
    const fd = fs.openSync(filePath, 'r');
    const buf = Buffer.alloc(128);
    const bytes = fs.readSync(fd, buf, 0, 128, 0);
    fs.closeSync(fd);
    const head = buf.subarray(0, bytes).toString('utf8');
    if (head.startsWith('#!/bin/sh') || head.startsWith('#!/usr/bin/env sh')) {
      return false;
    }
    if (head.includes('node') || path.basename(filePath) === 'codebuddy') {
      return true;
    }
  } catch {
    // ignore
  }
  return false;
}

function inspectCandidateCli(
  rawCliPath: string,
  source: string,
  isDesktopBundled: boolean,
): WorkBuddyBinaryInfo | null {
  if (!fs.existsSync(rawCliPath)) return null;

  let cliPath = rawCliPath;
  if (
    process.platform === 'win32' &&
    (cliPath.toLowerCase().endsWith('.cmd') || !isJsShebangOrScript(cliPath))
  ) {
    const unwrapped = resolveWindowsNpmShim(cliPath);
    if (unwrapped) {
      cliPath = unwrapped;
    }
  }

  const isNodeScript = isJsShebangOrScript(cliPath);

  // WorkBuddy Desktop 5.11.3+ bundles dist/codebuddy-lite-wb.mjs (TUI stripped) instead of dist/codebuddy
  const cliRoot = path.resolve(path.dirname(cliPath), '..');
  const liteBundlePath = path.join(cliRoot, 'dist', 'codebuddy-lite-wb.mjs');
  const standardBundleJs = path.join(cliRoot, 'dist', 'codebuddy.js');
  const standardBundleCjs = path.join(cliRoot, 'dist', 'codebuddy.cjs');
  const forceLiteWbBundle =
    fs.existsSync(liteBundlePath) &&
    !fs.existsSync(standardBundleJs) &&
    !fs.existsSync(standardBundleCjs);

  const envConfigDir = process.env.CORTEX_HANDS_WORKBUDDY_CONFIG_DIR;
  const defaultWbConfig = path.join(os.homedir(), '.workbuddy');
  // Only force .workbuddy config dir for desktop-bundled WorkBuddy or explicit override;
  // standalone `@tencent-ai/codebuddy-code` uses its own ~/.codebuddy login cleanly.
  const configDir =
    envConfigDir || (isDesktopBundled && fs.existsSync(defaultWbConfig) ? defaultWbConfig : undefined);

  return {
    cliPath,
    isNodeScript,
    forceLiteWbBundle,
    supportsInteractiveTui: !forceLiteWbBundle,
    configDir,
    source,
  };
}

function cliFromDesktopDir(desktopDir: string): string[] {
  return [
    path.join(desktopDir, 'resources', 'app.asar.unpacked', 'cli', 'bin', 'codebuddy'),
    path.join(desktopDir, 'resources', 'app.asar.unpacked', 'cli', 'dist', 'codebuddy-lite-wb.mjs'),
    path.join(desktopDir, 'Contents', 'Resources', 'app.asar.unpacked', 'cli', 'bin', 'codebuddy'),
    path.join(
      desktopDir,
      'Contents',
      'Resources',
      'app.asar.unpacked',
      'cli',
      'dist',
      'codebuddy-lite-wb.mjs',
    ),
  ];
}

async function discoverWindowsInstallDirs(): Promise<string[]> {
  if (process.platform !== 'win32') return [];
  const dirs = new Set<string>();

  const localAppData = process.env.LOCALAPPDATA ?? '';
  const programFiles = process.env.ProgramFiles ?? 'C:\\Program Files';
  const guesses = [
    path.join(localAppData, 'Programs', 'WorkBuddy'),
    path.join(localAppData, 'WorkBuddy'),
    path.join(programFiles, 'WorkBuddy'),
    'C:\\WorkBuddy',
    'D:\\WorkBuddy',
    'D:\\workbuddy',
    'E:\\WorkBuddy',
    'E:\\workbuddy',
  ];
  for (const g of guesses) {
    if (g && fs.existsSync(g)) dirs.add(g);
  }

  try {
    const psScript = [
      "$paths = @('HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*','HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*','HKLM:\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*')",
      "Get-ItemProperty $paths -ErrorAction SilentlyContinue | Where-Object { $_.DisplayName -match 'WorkBuddy' } | ForEach-Object { if ($_.InstallLocation) { $_.InstallLocation }; if ($_.DisplayIcon) { ($_.DisplayIcon -split ',')[0] } }",
    ].join('; ');
    const { stdout } = await execFileAsync(
      'powershell',
      ['-NoProfile', '-NonInteractive', '-Command', psScript],
      { windowsHide: true, timeout: 5000 },
    );
    for (const raw of stdout.split(/\r?\n/)) {
      const cleaned = raw.trim().replace(/^"|"$/g, '');
      if (!cleaned) continue;
      const dir = cleaned.toLowerCase().endsWith('.exe') ? path.dirname(cleaned) : cleaned;
      if (fs.existsSync(dir)) dirs.add(dir);
    }
  } catch {
    // Registry lookup is best-effort
  }

  return Array.from(dirs);
}

async function discoverPathBinary(): Promise<string | null> {
  const cmd = process.platform === 'win32' ? 'where' : 'which';
  for (const binName of ['codebuddy', 'cbc']) {
    try {
      const { stdout } = await execFileAsync(cmd, [binName], {
        windowsHide: true,
        timeout: 3000,
      });
      const candidates = stdout
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter((s) => s && fs.existsSync(s));

      if (candidates.length === 0) continue;

      if (process.platform === 'win32') {
        // Prefer .exe or .cmd over POSIX shell shims on Windows
        const preferred =
          candidates.find((c) => c.toLowerCase().endsWith('.exe')) ??
          candidates.find((c) => c.toLowerCase().endsWith('.cmd')) ??
          candidates[0]!;
        return preferred;
      }
      return candidates[0]!;
    } catch {
      // Not on PATH
    }
  }
  return null;
}

/**
 * Automatically locates the official CodeBuddy / WorkBuddy CLI across Windows, macOS, and Linux.
 * Prefers full standalone `@tencent-ai/codebuddy-code` (supports interactive `/login` + headless)
 * and falls back to WorkBuddy Desktop's bundled CLI (including 5.11.3 `lite-wb` bundle).
 */
export async function discoverWorkBuddyCli(): Promise<WorkBuddyBinaryInfo | null> {
  // Priority 1: Explicit environment variable
  const explicit = process.env.CORTEX_HANDS_WORKBUDDY_CLI || process.env.WB_CLI;
  if (explicit) {
    const info = inspectCandidateCli(explicit, 'env:CORTEX_HANDS_WORKBUDDY_CLI', false);
    if (info) return info;
  }

  // Priority 2: Official full standalone CLI on PATH (`@tencent-ai/codebuddy-code`)
  const onPath = await discoverPathBinary();
  if (onPath) {
    const info = inspectCandidateCli(onPath, 'standalone-cli:PATH', false);
    if (info) return info;
  }

  // Priority 3: Windows Desktop installation (registry + common drives)
  if (process.platform === 'win32') {
    const winDirs = await discoverWindowsInstallDirs();
    for (const dir of winDirs) {
      for (const candidate of cliFromDesktopDir(dir)) {
        const info = inspectCandidateCli(candidate, `windows-desktop:${dir}`, true);
        if (info) return info;
      }
    }
  }

  // Priority 4: macOS Desktop app bundle
  if (process.platform === 'darwin') {
    const macApps = [
      '/Applications/WorkBuddy.app',
      path.join(os.homedir(), 'Applications', 'WorkBuddy.app'),
    ];
    for (const appDir of macApps) {
      for (const candidate of cliFromDesktopDir(appDir)) {
        const info = inspectCandidateCli(candidate, `macos-app:${appDir}`, true);
        if (info) return info;
      }
    }
  }

  return null;
}
