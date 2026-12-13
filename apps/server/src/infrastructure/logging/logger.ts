import fs from 'node:fs';
import path from 'node:path';

export type LogLevel = 'info' | 'warn' | 'error' | 'debug';

export interface LogEntry {
  ts: string;
  level: LogLevel;
  scope: string;
  message: string;
  meta?: Record<string, unknown>;
}

/**
 * Structured daily-rotating NDJSON file logger under `<dataDir>/logs/orkeva-YYYY-MM-DD.log`.
 * Ensures real server/LLM/tool diagnostics are persisted and visible in Storage -> Logs.
 */
export class AppLogger {
  private logsDir: string | null = null;

  public init(dataDir: string): void {
    this.logsDir = path.join(dataDir, 'logs');
    try {
      fs.mkdirSync(this.logsDir, { recursive: true });
    } catch {
      // Non-fatal if directory creation fails
    }
  }

  public info(scope: string, message: string, meta?: Record<string, unknown>): void {
    this.write('info', scope, message, meta);
  }

  public warn(scope: string, message: string, meta?: Record<string, unknown>): void {
    this.write('warn', scope, message, meta);
  }

  public error(scope: string, message: string, meta?: Record<string, unknown>): void {
    this.write('error', scope, message, meta);
  }

  public debug(scope: string, message: string, meta?: Record<string, unknown>): void {
    this.write('debug', scope, message, meta);
  }

  private write(level: LogLevel, scope: string, message: string, meta?: Record<string, unknown>): void {
    const now = new Date();
    const entry: LogEntry = {
      ts: now.toISOString(),
      level,
      scope,
      message,
      ...(meta ? { meta } : {}),
    };

    if (level === 'error') {
      console.error(`[orkeva:${scope}] ${message}`, meta ?? '');
    } else if (level === 'warn') {
      console.warn(`[orkeva:${scope}] ${message}`, meta ?? '');
    }

    if (!this.logsDir) return;
    try {
      fs.mkdirSync(this.logsDir, { recursive: true });
      const dateStr = now.toISOString().slice(0, 10);
      const logFile = path.join(this.logsDir, `orkeva-${dateStr}.log`);
      fs.appendFileSync(logFile, `${JSON.stringify(entry)}\n`, 'utf8');
    } catch {
      // Never throw on logging failure
    }
  }
}

export const logger = new AppLogger();
