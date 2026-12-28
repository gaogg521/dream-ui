/**
 * Copyright 2026 One Work
 */

/**
 * Redirect main-process console output to electron-log so that all
 * console.log / console.warn / console.error calls are persisted to
 * daily log files on disk.
 *
 * Default locations until the configured log directory is loaded:
 *   - macOS:   ~/Library/Logs/Dream UI/YYYY/MM/DD/YYYY-MM-DD.log
 *   - Windows: %USERPROFILE%\AppData\Roaming\Dream UI\logs\YYYY\MM\DD\YYYY-MM-DD.log
 *   - Linux:   ~/.config/Dream UI/logs/YYYY/MM/DD/YYYY-MM-DD.log
 *
 * Users can share the relevant date's file for debugging (#1157).
 *
 * Must be imported as early as possible in the main process entry point,
 * BEFORE any other module emits console output.
 */

import { app } from 'electron';
import log from 'electron-log/main';
import fs from 'node:fs';
import path from 'node:path';

const FILE_SIZE_LIMIT = 10 * 1024 * 1024; // 10 MB
const FILE_LOG_LEVEL = 'info';
const CONSOLE_LOG_LEVEL = 'silly';

type LogPathMessage = {
  date?: Date | number | string;
};

function formatLocalDateParts(date: Date): { year: string; month: string; day: string; dateStr: string } {
  const year = String(date.getFullYear()).padStart(4, '0');
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return {
    year,
    month,
    day,
    dateStr: `${year}-${month}-${day}`,
  };
}

export function buildDatedLogFileName(date = new Date()): string {
  const { year, month, day, dateStr } = formatLocalDateParts(date);
  return `${year}/${month}/${day}/${dateStr}.log`;
}

function resolveMessageDate(message?: LogPathMessage): Date {
  const rawDate = message?.date;
  const date = rawDate instanceof Date ? rawDate : rawDate ? new Date(rawDate) : new Date();
  return Number.isNaN(date.getTime()) ? new Date() : date;
}

let mainLogDirectory: string | undefined;

/** Align the file transport and Electron's feedback-log lookup with the engine. */
export function setMainLogDirectory(directory?: string): void {
  if (!directory || !path.isAbsolute(directory)) return;
  try {
    fs.mkdirSync(directory, { recursive: true });
    fs.accessSync(directory, fs.constants.W_OK);
    app.setAppLogsPath(directory);
    // electron-log can cache libraryDefaultDir before storage is initialized.
    mainLogDirectory = directory;
  } catch (error) {
    console.warn('[OneWork] Configured log directory is unavailable, retaining default logs', error);
  }
}

// Daily log file: e.g. 2026/03/12/2026-03-12.log
log.transports.file.fileName = buildDatedLogFileName();
log.transports.file.resolvePathFn = (variables, message?: LogPathMessage) => {
  const filePath = path.join(
    mainLogDirectory ?? variables.libraryDefaultDir,
    buildDatedLogFileName(resolveMessageDate(message))
  );
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  return filePath;
};

// --- Main-process logger (frontend) ---
log.transports.file.level = FILE_LOG_LEVEL;
log.transports.file.maxSize = FILE_SIZE_LIMIT;
log.transports.console.level = app.isPackaged ? false : CONSOLE_LOG_LEVEL;

// Must match the prefix `BackendLifecycleManager` puts on bridged backend
// stdout/stderr lines (`[dreamcore] …`). The rebrand renamed the emit side
// but left this at the legacy prefix, so the level-remap hook below silently
// stopped firing and every backend stdout line (including ERROR/WARN from
// dreamcore's tracing) landed in the log file at electron-log's default
// `info` level.
const BACKEND_PREFIX = '[dreamcore]';

// Strip ANSI escape sequences from a string.
const ANSI_RE = new RegExp(String.raw`\u001B\[[0-9;]*m`, 'g');

const TRACING_LEVEL_MAP: Record<string, string> = {
  TRACE: 'verbose',
  DEBUG: 'debug',
  INFO: 'info',
  WARN: 'warn',
  ERROR: 'error',
};

// Parse tracing output: "2026-04-25T11:17:43.184875Z  INFO target: message"
// Returns { level, body } where body is "target: message" (timestamp and level stripped).
const TRACING_RE = /^\d{4}-\d{2}-\d{2}T[\d:.]+Z\s+(TRACE|DEBUG|INFO|WARN|ERROR)\s+([\s\S]*)$/;

function parseTracingLine(raw: string): { level: string; body: string } {
  const clean = raw.replace(ANSI_RE, '');
  const m = TRACING_RE.exec(clean);
  if (m) return { level: TRACING_LEVEL_MAP[m[1]] ?? 'info', body: m[2] };
  return { level: 'info', body: clean };
}

// Clean up backend subprocess log lines: strip tracing timestamps/levels,
// resolve the log level, and keep them in the shared log file.
log.hooks.push((message, _transport) => {
  const first = message.data[0];
  if (typeof first !== 'string' || !first.startsWith(BACKEND_PREFIX)) return message;

  const raw = first.slice(BACKEND_PREFIX.length + 1);
  const { level, body } = parseTracingLine(raw);
  const resolved = level as typeof message.level;

  return { ...message, level: resolved, data: [`${BACKEND_PREFIX} ${body}`, ...message.data.slice(1)] };
});

// Patch global console so every console.log/warn/error from any module
// goes through electron-log (and thus to the file transport).
log.initialize();

// log.initialize() only patches the renderer via preload.
// Explicitly redirect main-process console to electron-log.
Object.assign(console, log.functions);
