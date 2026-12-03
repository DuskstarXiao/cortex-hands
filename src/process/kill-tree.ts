import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

/**
 * Cross-platform process tree killer.
 * On Windows, child.kill() often leaves grandchildren (e.g. node / test runners / shells)
 * alive holding directory locks that prevent git worktree cleanup.
 */
export async function killProcessTree(pid: number): Promise<void> {
  if (!Number.isInteger(pid) || pid <= 0) return;

  if (process.platform === 'win32') {
    try {
      await execFileAsync('taskkill', ['/PID', String(pid), '/T', '/F'], {
        windowsHide: true,
        timeout: 5000,
      });
      return;
    } catch {
      try {
        process.kill(pid, 'SIGTERM');
      } catch {
        // Process already exited
      }
    }
    return;
  }

  // POSIX: try process group first, then direct PID
  try {
    process.kill(-pid, 'SIGTERM');
  } catch {
    try {
      process.kill(pid, 'SIGTERM');
    } catch {
      return;
    }
  }

  await new Promise((r) => setTimeout(r, 400));
  try {
    process.kill(-pid, 'SIGKILL');
  } catch {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // Already exited
    }
  }
}

/**
 * Tracks active child processes across tasks so process shutdown cleans up every worker cleanly.
 */
export class ActiveProcessRegistry {
  private readonly pids = new Map<string, Set<number>>();
  private hooksInstalled = false;

  register(taskId: string, pid: number | undefined): void {
    if (!pid) return;
    let set = this.pids.get(taskId);
    if (!set) {
      set = new Set<number>();
      this.pids.set(taskId, set);
    }
    set.add(pid);
    this.ensureCleanupHooks();
  }

  unregister(taskId: string, pid: number | undefined): void {
    if (!pid) return;
    const set = this.pids.get(taskId);
    if (!set) return;
    set.delete(pid);
    if (set.size === 0) {
      this.pids.delete(taskId);
    }
  }

  async killTaskProcesses(taskId: string): Promise<void> {
    const set = this.pids.get(taskId);
    if (!set || set.size === 0) return;
    const targets = Array.from(set);
    this.pids.delete(taskId);
    await Promise.all(targets.map((pid) => killProcessTree(pid)));
  }

  async killAll(): Promise<void> {
    const allTasks = Array.from(this.pids.keys());
    await Promise.all(allTasks.map((id) => this.killTaskProcesses(id)));
  }

  private ensureCleanupHooks(): void {
    if (this.hooksInstalled) return;
    this.hooksInstalled = true;

    const cleanup = () => {
      for (const pidSet of this.pids.values()) {
        for (const pid of pidSet) {
          void killProcessTree(pid);
        }
      }
      this.pids.clear();
    };

    process.once('SIGINT', cleanup);
    process.once('SIGTERM', cleanup);
    process.once('beforeExit', cleanup);
  }
}

export const globalProcessRegistry = new ActiveProcessRegistry();
