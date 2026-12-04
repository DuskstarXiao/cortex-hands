import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import type { ChangeKind, FileChange, MergeStrategy } from '../types.js';
import { normalizeRelativePath } from './scope-guard.js';

const execFileAsync = promisify(execFile);

const GIT_MAX_BUFFER = 25 * 1024 * 1024;
const UNTRACKED_MAX_BYTES = 128 * 1024;

export interface RepoInspection {
  repoRoot: string;
  baseBranch: string;
  baseCommit: string;
  isDirty: boolean;
}

export interface DiffSnapshot {
  changedFiles: FileChange[];
  diffStat: string;
  diffExcerpt: string;
  diffTruncated: boolean;
  totalDiffLines: number;
  rawDiffChars: number;
}

export interface MergeResult {
  mergedCommit?: string;
  patchFilePath?: string;
  changedFileCount: number;
  stashApplied?: boolean;
  stashWarning?: string;
}

export async function runGit(
  cwd: string,
  args: string[],
  allowFailure = false,
): Promise<{ stdout: string; stderr: string; exitCode: number }> {
  try {
    const { stdout, stderr } = await execFileAsync(
      'git',
      ['-c', 'core.quotepath=false', ...args],
      {
        cwd,
        maxBuffer: GIT_MAX_BUFFER,
        windowsHide: true,
      },
    );
    return { stdout, stderr, exitCode: 0 };
  } catch (err: unknown) {
    const e = err as { stdout?: string; stderr?: string; code?: number | string; message?: string };
    const exitCode = typeof e.code === 'number' ? e.code : 1;
    if (allowFailure) {
      return {
        stdout: e.stdout ?? '',
        stderr: e.stderr ?? e.message ?? '',
        exitCode,
      };
    }
    throw new Error(
      `git ${args.join(' ')} failed (code ${exitCode}): ${(e.stderr || e.message || '').trim()}`,
    );
  }
}

export class WorktreeManager {
  async inspectRepo(repoPath: string): Promise<RepoInspection> {
    const resolved = path.resolve(repoPath);
    if (!fs.existsSync(resolved)) {
      throw new Error(`Repository path does not exist: ${resolved}`);
    }

    const rootRes = await runGit(resolved, ['rev-parse', '--show-toplevel']);
    const repoRoot = path.resolve(rootRes.stdout.trim());

    const commitRes = await runGit(repoRoot, ['rev-parse', 'HEAD'], true);
    if (commitRes.exitCode !== 0) {
      throw new Error(
        `Git repository at ${repoRoot} has no commits yet. Please make an initial commit before dispatching tasks.`,
      );
    }
    const baseCommit = commitRes.stdout.trim();

    const branchRes = await runGit(repoRoot, ['rev-parse', '--abbrev-ref', 'HEAD']);
    const baseBranch = branchRes.stdout.trim();

    const statusRes = await runGit(repoRoot, ['status', '--porcelain']);
    const isDirty = statusRes.stdout.trim().length > 0;

    return { repoRoot, baseBranch, baseCommit, isDirty };
  }

  /**
   * Adds ".cortex-hands/" to .git/info/exclude so internal worktrees & state never pollute git status
   * or modify the user's tracked .gitignore.
   */
  async ensureLocalExclude(repoRoot: string): Promise<void> {
    const gitDirRes = await runGit(repoRoot, ['rev-parse', '--git-common-dir']);
    const gitDirRaw = gitDirRes.stdout.trim();
    const gitDir = path.isAbsolute(gitDirRaw) ? gitDirRaw : path.resolve(repoRoot, gitDirRaw);
    const excludePath = path.join(gitDir, 'info', 'exclude');
    fs.mkdirSync(path.dirname(excludePath), { recursive: true });

    const existing = fs.existsSync(excludePath) ? fs.readFileSync(excludePath, 'utf8') : '';
    if (!existing.split(/\r?\n/).some((line) => line.trim() === '.cortex-hands/')) {
      const prefix = existing.length > 0 && !existing.endsWith('\n') ? '\n' : '';
      fs.appendFileSync(excludePath, `${prefix}.cortex-hands/\n`, 'utf8');
    }
  }

  async createWorktree(
    repoRoot: string,
    taskId: string,
    baseCommit: string,
  ): Promise<{ branch: string; worktreePath: string }> {
    await this.ensureLocalExclude(repoRoot);

    const branch = `cortex-hands/${taskId}`;
    const worktreesDir = path.join(repoRoot, '.cortex-hands', 'worktrees');
    fs.mkdirSync(worktreesDir, { recursive: true });
    const worktreePath = path.join(worktreesDir, taskId);

    if (fs.existsSync(worktreePath)) {
      await this.removeWorktree(repoRoot, worktreePath, branch);
    }

    await runGit(repoRoot, ['worktree', 'add', '-b', branch, worktreePath, baseCommit]);
    return { branch, worktreePath };
  }

  async getDiffSnapshot(
    worktreePath: string,
    baseCommit: string,
    maxDiffLines = 300,
  ): Promise<DiffSnapshot> {
    const changesMap = new Map<string, FileChange>();

    // 1. Tracked changes relative to baseCommit (captures both committed & uncommitted worktree edits)
    const nameStatusRes = await runGit(worktreePath, ['diff', '--name-status', baseCommit]);
    const numstatRes = await runGit(worktreePath, ['diff', '--numstat', baseCommit]);

    const numstatLookup = new Map<string, { add: number; del: number; binary: boolean }>();
    for (const line of numstatRes.stdout.split(/\r?\n/)) {
      if (!line.trim()) continue;
      const parts = line.split('\t');
      if (parts.length < 3) continue;
      const [addStr, delStr, ...fileParts] = parts;
      const file = normalizeRelativePath(fileParts[fileParts.length - 1] ?? '');
      const binary = addStr === '-' || delStr === '-';
      numstatLookup.set(file, {
        add: binary ? 0 : Number.parseInt(addStr ?? '0', 10) || 0,
        del: binary ? 0 : Number.parseInt(delStr ?? '0', 10) || 0,
        binary,
      });
    }

    for (const line of nameStatusRes.stdout.split(/\r?\n/)) {
      if (!line.trim()) continue;
      const parts = line.split('\t');
      const code = parts[0] ?? 'M';
      const targetFile = normalizeRelativePath(parts[parts.length - 1] ?? '');
      if (!targetFile || targetFile.startsWith('.cortex-hands/')) continue;

      let kind: ChangeKind = 'modified';
      if (code.startsWith('A')) kind = 'added';
      else if (code.startsWith('D')) kind = 'deleted';
      else if (code.startsWith('R')) kind = 'renamed';

      const stats = numstatLookup.get(targetFile);
      changesMap.set(targetFile, {
        path: targetFile,
        kind,
        additions: stats?.add ?? 0,
        deletions: stats?.del ?? 0,
        binary: stats?.binary,
      });
    }

    // 2. Untracked new files inside worktree
    const untrackedRes = await runGit(worktreePath, [
      'ls-files',
      '--others',
      '--exclude-standard',
    ]);
    const untrackedDiffBlocks: string[] = [];

    for (const rawLine of untrackedRes.stdout.split(/\r?\n/)) {
      const rel = normalizeRelativePath(rawLine.trim());
      if (!rel || rel.startsWith('.cortex-hands/')) continue;

      const absFile = path.join(worktreePath, rel);
      if (!fs.existsSync(absFile) || fs.statSync(absFile).isDirectory()) continue;

      const buf = fs.readFileSync(absFile);
      const isBinary = buf.includes(0);
      if (isBinary) {
        changesMap.set(rel, {
          path: rel,
          kind: 'untracked',
          additions: 0,
          deletions: 0,
          binary: true,
        });
        untrackedDiffBlocks.push(
          `diff --git a/${rel} b/${rel}\nnew file mode 100644\nBinary files /dev/null and b/${rel} differ`,
        );
      } else {
        const text =
          buf.byteLength > UNTRACKED_MAX_BYTES
            ? buf.subarray(0, UNTRACKED_MAX_BYTES).toString('utf8') + '\n... [truncated large untracked file]'
            : buf.toString('utf8');
        const lines = text.split(/\r?\n/);
        changesMap.set(rel, {
          path: rel,
          kind: 'untracked',
          additions: lines.length,
          deletions: 0,
          binary: false,
        });
        const formatted = lines.map((l) => `+${l}`).join('\n');
        untrackedDiffBlocks.push(
          `diff --git a/${rel} b/${rel}\nnew file mode 100644\n--- /dev/null\n+++ b/${rel}\n@@ -0,0 +1,${lines.length} @@\n${formatted}`,
        );
      }
    }

    const trackedDiffRes = await runGit(worktreePath, ['diff', baseCommit]);
    const statRes = await runGit(worktreePath, ['diff', '--stat', baseCommit]);

    const combinedDiffParts: string[] = [];
    if (trackedDiffRes.stdout.trim()) {
      combinedDiffParts.push(trackedDiffRes.stdout.trimEnd());
    }
    if (untrackedDiffBlocks.length > 0) {
      combinedDiffParts.push(untrackedDiffBlocks.join('\n'));
    }

    const fullDiff = combinedDiffParts.join('\n');
    const allDiffLines = fullDiff ? fullDiff.split(/\r?\n/) : [];
    const totalDiffLines = allDiffLines.length;
    const diffTruncated = totalDiffLines > maxDiffLines;
    const diffExcerpt = diffTruncated
      ? [
          ...allDiffLines.slice(0, maxDiffLines),
          `\n... [diff truncated: showing ${maxDiffLines} of ${totalDiffLines} lines. Increase maxDiffLines or inspect specific files.]`,
        ].join('\n')
      : fullDiff;

    const changedFiles = Array.from(changesMap.values()).sort((a, b) =>
      a.path.localeCompare(b.path),
    );

    const untrackedStatLines = changedFiles
      .filter((f) => f.kind === 'untracked')
      .map((f) => ` ${f.path} (new untracked) | ${f.binary ? 'Bin' : `+${f.additions}`}`);
    const diffStat = [statRes.stdout.trimEnd(), ...untrackedStatLines]
      .filter(Boolean)
      .join('\n');

    return {
      changedFiles,
      diffStat: diffStat || '(no file changes detected)',
      diffExcerpt: diffExcerpt || '(empty diff)',
      diffTruncated,
      totalDiffLines,
      rawDiffChars: fullDiff.length,
    };
  }

  /**
   * Commits any pending worktree edits, then safely merges back into the main repository
   * (or exports a patch file). Always preserves the main branch intact on conflict.
   */
  async mergeWorktree(
    repoRoot: string,
    worktreePath: string,
    branch: string,
    baseCommit: string,
    strategy: MergeStrategy,
    commitMessage: string,
    taskId: string,
    autoStash = false,
  ): Promise<MergeResult> {
    if (!fs.existsSync(worktreePath)) {
      throw new Error(`Worktree path no longer exists: ${worktreePath}`);
    }

    // 1. Ensure all worktree changes are committed on the isolated branch
    const wtStatus = await runGit(worktreePath, ['status', '--porcelain']);
    if (wtStatus.stdout.trim().length > 0) {
      await runGit(worktreePath, ['add', '-A']);
      await runGit(worktreePath, [
        '-c',
        'user.name=CortexHands Worker',
        '-c',
        'user.email=cortex-hands@local',
        'commit',
        '-m',
        commitMessage,
      ]);
    }

    const diffFilesRes = await runGit(worktreePath, ['diff', '--name-only', baseCommit]);
    const changedFileList = diffFilesRes.stdout
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);

    if (changedFileList.length === 0) {
      throw new Error('No changes found in worktree to merge.');
    }

    // 2. Patch-only mode: export unified patch without touching main working tree
    if (strategy === 'patch-only') {
      const patchDir = path.join(repoRoot, '.cortex-hands', 'patches');
      fs.mkdirSync(patchDir, { recursive: true });
      const patchFilePath = path.join(patchDir, `${taskId}.patch`);
      const patchRes = await runGit(worktreePath, ['diff', baseCommit]);
      fs.writeFileSync(patchFilePath, patchRes.stdout, 'utf8');
      return { patchFilePath, changedFileCount: changedFileList.length };
    }

    // 3. Protect user's uncommitted work in main repository (optionally via auto-stash)
    const mainStatus = await runGit(repoRoot, ['status', '--porcelain']);
    let stashed = false;
    const stashMessage = `cortex-hands-autostash-${taskId}`;
    if (mainStatus.stdout.trim().length > 0) {
      if (!autoStash) {
        throw new Error(
          'Main repository has uncommitted changes. Commit/stash them first, pass autoStash=true, or use mergeStrategy="patch-only" to avoid overwriting local work.',
        );
      }
      await runGit(repoRoot, ['stash', 'push', '--include-untracked', '-m', stashMessage]);
      stashed = true;
    }

    const restoreStashOnFailure = async () => {
      if (stashed) {
        await runGit(repoRoot, ['stash', 'pop'], true);
      }
    };

    // 4. Merge into current main HEAD with automatic conflict rollback
    if (strategy === 'squash') {
      const mergeRes = await runGit(repoRoot, ['merge', '--squash', branch], true);
      if (mergeRes.exitCode !== 0) {
        await runGit(repoRoot, ['reset', '--hard', 'HEAD'], true);
        await restoreStashOnFailure();
        throw new Error(
          `Squash merge conflict detected; main branch was cleanly restored. Details:\n${mergeRes.stdout}\n${mergeRes.stderr}`,
        );
      }
      await runGit(repoRoot, [
        '-c',
        'user.name=CortexHands',
        '-c',
        'user.email=cortex-hands@local',
        'commit',
        '-m',
        commitMessage,
      ]);
    } else {
      const mergeRes = await runGit(
        repoRoot,
        [
          '-c',
          'user.name=CortexHands',
          '-c',
          'user.email=cortex-hands@local',
          'merge',
          '--no-ff',
          branch,
          '-m',
          commitMessage,
        ],
        true,
      );
      if (mergeRes.exitCode !== 0) {
        await runGit(repoRoot, ['merge', '--abort'], true);
        await restoreStashOnFailure();
        throw new Error(
          `Merge conflict detected; main branch was cleanly restored. Details:\n${mergeRes.stdout}\n${mergeRes.stderr}`,
        );
      }
    }

    const headRes = await runGit(repoRoot, ['rev-parse', 'HEAD']);
    const mergedCommit = headRes.stdout.trim();

    await this.removeWorktree(repoRoot, worktreePath, branch);

    let stashWarning: string | undefined;
    if (stashed) {
      const popRes = await runGit(repoRoot, ['stash', 'pop'], true);
      if (popRes.exitCode !== 0) {
        stashWarning = `Merged successfully, but restoring auto-stash "${stashMessage}" hit a conflict. Your changes remain safely saved in \`git stash list\`.`;
      }
    }

    return {
      mergedCommit,
      changedFileCount: changedFileList.length,
      ...(stashed ? { stashApplied: !stashWarning } : {}),
      ...(stashWarning ? { stashWarning } : {}),
    };
  }

  async removeWorktree(repoRoot: string, worktreePath: string, branch: string): Promise<void> {
    if (fs.existsSync(worktreePath)) {
      await runGit(repoRoot, ['worktree', 'remove', '--force', worktreePath], true);
      // Windows file-lock retry fallback
      for (let attempt = 0; attempt < 4 && fs.existsSync(worktreePath); attempt++) {
        try {
          fs.rmSync(worktreePath, { recursive: true, force: true });
          break;
        } catch {
          await new Promise((r) => setTimeout(r, 250 * (attempt + 1)));
        }
      }
    }
    await runGit(repoRoot, ['worktree', 'prune'], true);
    await runGit(repoRoot, ['branch', '-D', branch], true);
  }
}
