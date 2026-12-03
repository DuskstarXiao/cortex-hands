import fs from 'node:fs';
import path from 'node:path';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error' | 'silent';

const LEVEL_RANK: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
  silent: 99,
};

/**
 * Strict stderr-only logger.
 * Never writes to stdout so MCP stdio JSON-RPC frames remain uncorrupted.
 */
export class Logger {
  private level: LogLevel;
  private logFilePath?: string;

  constructor(level?: LogLevel, logFilePath?: string) {
    const envLevel = (process.env.CORTEX_HANDS_LOG_LEVEL?.toLowerCase() ?? 'info') as LogLevel;
    this.level = level ?? (envLevel in LEVEL_RANK ? envLevel : 'info');
    this.logFilePath = logFilePath;
  }

  setLogFile(filePath: string): void {
    this.logFilePath = filePath;
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
  }

  private emit(level: Exclude<LogLevel, 'silent'>, message: string, meta?: Record<string, unknown>): void {
    if (LEVEL_RANK[level] < LEVEL_RANK[this.level]) {
      return;
    }

    const entry = {
      ts: new Date().toISOString(),
      level,
      msg: message,
      ...(meta ? { meta } : {}),
    };

    const line = `[cortex-hands][${level.toUpperCase()}] ${message}${meta ? ' ' + JSON.stringify(meta) : ''}\n`;
    process.stderr.write(line);

    if (this.logFilePath) {
      try {
        fs.appendFileSync(this.logFilePath, JSON.stringify(entry) + '\n', 'utf8');
      } catch {
        // Never crash the MCP server due to file logging issues.
      }
    }
  }

  debug(message: string, meta?: Record<string, unknown>): void {
    this.emit('debug', message, meta);
  }

  info(message: string, meta?: Record<string, unknown>): void {
    this.emit('info', message, meta);
  }

  warn(message: string, meta?: Record<string, unknown>): void {
    this.emit('warn', message, meta);
  }

  error(message: string, meta?: Record<string, unknown>): void {
    this.emit('error', message, meta);
  }
}

export const defaultLogger = new Logger();
