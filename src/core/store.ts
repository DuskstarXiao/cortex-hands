import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { TaskEvent, TaskRecord } from '../types.js';

export class TaskStore {
  private readonly tasksDir: string;
  private readonly eventsFile: string;

  constructor(private readonly stateDir?: string) {
    const resolvedRoot =
      stateDir ?? process.env.CORTEX_HANDS_STATE_DIR ?? path.join(os.homedir(), '.cortex-hands');
    this.stateDir = resolvedRoot;
    this.tasksDir = path.join(resolvedRoot, 'tasks');
    this.eventsFile = path.join(resolvedRoot, 'events.jsonl');
    fs.mkdirSync(this.tasksDir, { recursive: true });
  }

  getStateDir(): string {
    return this.stateDir!;
  }

  private taskPath(taskId: string): string {
    const safeId = taskId.replace(/[^a-zA-Z0-9_-]/g, '');
    return path.join(this.tasksDir, `${safeId}.json`);
  }

  save(task: TaskRecord): void {
    fs.mkdirSync(this.tasksDir, { recursive: true });
    const target = this.taskPath(task.id);
    const tmp = `${target}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(task, null, 2), 'utf8');
    fs.renameSync(tmp, target);
  }

  get(taskId: string): TaskRecord | undefined {
    const target = this.taskPath(taskId);
    if (!fs.existsSync(target)) return undefined;
    try {
      return JSON.parse(fs.readFileSync(target, 'utf8')) as TaskRecord;
    } catch {
      return undefined;
    }
  }

  list(): TaskRecord[] {
    if (!fs.existsSync(this.tasksDir)) return [];
    const files = fs.readdirSync(this.tasksDir).filter((f) => f.endsWith('.json'));
    const tasks: TaskRecord[] = [];
    for (const file of files) {
      try {
        const raw = fs.readFileSync(path.join(this.tasksDir, file), 'utf8');
        tasks.push(JSON.parse(raw) as TaskRecord);
      } catch {
        // Skip unreadable/corrupted file rather than failing all reads
      }
    }
    return tasks.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  appendAuditEvent(taskId: string, event: TaskEvent): void {
    try {
      fs.mkdirSync(path.dirname(this.eventsFile), { recursive: true });
      fs.appendFileSync(
        this.eventsFile,
        JSON.stringify({ taskId, ...event }) + '\n',
        'utf8',
      );
    } catch {
      // Non-fatal
    }
  }
}
