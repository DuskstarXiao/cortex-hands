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
  configDir?: string;
  source: string;
}

function inspectCandidateCli(cliPath: string, source: string): WorkBuddyBinaryInfo | null {
  if (!fs.existsSync(cliPath)) return null;

  const isNodeScript =
    cliPath.endsWith('.mjs') ||
    cliPath.endsWith('.cjs') ||
    cliPath.endsWith('.js') ||
    path.basename(cliPath) === 'codebuddy';

  // WorkBuddy 5.11.3+ bundles dist/codebuddy-lite-wb.mjs instead of dist/codebuddy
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
  const configDir = envConfigDir || (fs.existsSync(defaultWbConfig) ? defaultWbConfig : undefined);

  return {
    cliPath,
    isNodeScript,
    forceLiteWbBundle,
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

  // 1. Common direct install paths across drives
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

  // 2. Windows Uninstall registry lookup (read-only)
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
      const first = stdout
        .split(/\r?\n/)
        .map((s) => s.trim())
        .find(Boolean);
      if (first && fs.existsSync(first)) return first;
    } catch {
      // Not on PATH
    }
  }
  return null;
}

/**
 * Automatically locates the official WorkBuddy / CodeBuddy CLI across Windows, macOS, and Linux.
 */
export async function discoverWorkBuddyCli(): Promise<WorkBuddyBinaryInfo | null> {
  // Priority 1: Explicit environment variable
  const explicit = process.env.CORTEX_HANDS_WORKBUDDY_CLI || process.env.WB_CLI;
  if (explicit) {
    const info = inspectCandidateCli(explicit, 'env:CORTEX_HANDS_WORKBUDDY_CLI');
    if (info) return info;
  }

  // Priority 2: Windows Desktop installation (registry + common drives)
  if (process.platform === 'win32') {
    const winDirs = await discoverWindowsInstallDirs();
    for (const dir of winDirs) {
      for (const candidate of cliFromDesktopDir(dir)) {
        const info = inspectCandidateCli(candidate, `windows-desktop:${dir}`);
        if (info) return info;
      }
    }
  }

  // Priority 3: macOS Desktop app bundle
  if (process.platform === 'darwin') {
    const macApps = [
      '/Applications/WorkBuddy.app',
      path.join(os.homedir(), 'Applications', 'WorkBuddy.app'),
    ];
    for (const appDir of macApps) {
      for (const candidate of cliFromDesktopDir(appDir)) {
        const info = inspectCandidateCli(candidate, `macos-app:${appDir}`);
        if (info) return info;
      }
    }
  }

  // Priority 4: Standalone CLI on PATH
  const onPath = await discoverPathBinary();
  if (onPath) {
    return inspectCandidateCli(onPath, 'system-path');
  }

  return null;
}
