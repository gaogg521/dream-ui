/**
 * @license
 * Copyright 2026 One Work
 * SPDX-License-Identifier: Apache-2.0
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

type LogLevel = string | false;

type LogMock = {
  transports: {
    file: {
      fileName: string;
      level: LogLevel;
      maxSize: number;
      resolvePathFn?: (variables: { libraryDefaultDir: string; fileName: string }, message?: { date?: Date }) => string;
    };
    console: {
      level: LogLevel;
    };
  };
  hooks: {
    push: ReturnType<typeof vi.fn>;
  };
  initialize: ReturnType<typeof vi.fn>;
  functions: Partial<Console>;
};

const originalConsole = {
  log: console.log,
  info: console.info,
  warn: console.warn,
  error: console.error,
  debug: console.debug,
};

const createLogMock = (): LogMock => ({
  transports: {
    file: {
      fileName: '',
      level: false,
      maxSize: 0,
    },
    console: {
      level: 'silly',
    },
  },
  hooks: {
    push: vi.fn(),
  },
  initialize: vi.fn(),
  functions: {
    log: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  },
});

const loadConfigureConsoleLog = async (isPackaged: boolean): Promise<LogMock> => {
  vi.resetModules();

  const logMock = createLogMock();

  vi.doMock('electron', () => ({
    app: {
      isPackaged,
      setAppLogsPath: vi.fn(),
    },
  }));

  vi.doMock('electron-log/main', () => ({
    default: logMock,
  }));

  await import('@process/utils/configureConsoleLog');

  return logMock;
};

describe('configureConsoleLog', () => {
  it('aligns the daily log and feedback lookup even with a cached platform default', async () => {
    const log = await loadConfigureConsoleLog(true);
    const { setMainLogDirectory } = await import('@process/utils/configureConsoleLog');
    const { app } = await import('electron');
    const root = mkdtempSync(path.join(os.tmpdir(), 'one-log-override-'));
    try {
      const configured = path.join(root, 'custom logs');
      setMainLogDirectory(configured);
      expect(app.setAppLogsPath).toHaveBeenCalledWith(configured);
      const resolve = log.transports.file.resolvePathFn!;
      const file = resolve({ libraryDefaultDir: root, fileName: '' }, { date: new Date(2026, 11, 27) });
      expect(file).toBe(path.join(configured, '2026/12/27/2026-12-27.log'));
      expect(existsSync(path.dirname(file))).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('keeps the platform fallback if the configured location is a file', async () => {
    const log = await loadConfigureConsoleLog(false);
    const { setMainLogDirectory } = await import('@process/utils/configureConsoleLog');
    const root = mkdtempSync(path.join(os.tmpdir(), 'one-log-unavailable-'));
    try {
      const bad = path.join(root, 'occupied');
      writeFileSync(bad, 'test');
      setMainLogDirectory(bad);
      const file = log.transports.file.resolvePathFn!(
        { libraryDefaultDir: root, fileName: '' },
        { date: new Date(2026, 11, 27) }
      );
      expect(file).toBe(path.join(root, '2026/12/27/2026-12-27.log'));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  afterEach(() => {
    Object.assign(console, originalConsole);
    vi.resetModules();
    vi.clearAllMocks();
  });

  it('disables stdout console transport in packaged builds', async () => {
    const log = await loadConfigureConsoleLog(true);

    expect(log.transports.console.level).toBe(false);
    expect(log.transports.file.level).toBe('info');
    expect(log.initialize).toHaveBeenCalledOnce();
  });

  it('keeps stdout console transport available during development', async () => {
    const log = await loadConfigureConsoleLog(false);

    expect(log.transports.console.level).toBe('silly');
  });

  it('remaps the level of bridged backend log lines to match their tracing level', async () => {
    const log = await loadConfigureConsoleLog(false);
    const hook = log.hooks.push.mock.calls[0]?.[0] as (
      message: { level: string; data: unknown[] },
      transport?: unknown
    ) => { level: string; data: unknown[] };
    expect(hook).toBeTypeOf('function');

    // dreamcore writes tracing to stdout, which the spawner bridges as
    // `console.log('[dreamcore] …')` — default level `info`. An ERROR line
    // must come back out of the hook at `error`.
    const remapped = hook({
      level: 'info',
      data: ['[dreamcore] 2026-09-03T02:01:15.849577Z ERROR dreamcore::commands::cmd_server: boom'],
    });
    expect(remapped.level).toBe('error');
    expect(remapped.data[0]).toBe('[dreamcore] dreamcore::commands::cmd_server: boom');

    // A non-backend line is passed through untouched.
    const untouched = hook({ level: 'info', data: ['just a normal renderer log'] });
    expect(untouched.level).toBe('info');
  });

  it('routes cross-day frontend log writes into the matching date directory', async () => {
    const log = await loadConfigureConsoleLog(false);
    const logsRoot = mkdtempSync(path.join(os.tmpdir(), 'one-log-test-'));

    try {
      const resolvedPath = log.transports.file.resolvePathFn?.(
        {
          libraryDefaultDir: logsRoot,
          fileName: '2026/07/02/2026-07-02.log',
        },
        { date: new Date(2026, 6, 3, 0, 1) }
      );

      expect(resolvedPath).toBe(path.join(logsRoot, '2026/07/03/2026-07-03.log'));
    } finally {
      rmSync(logsRoot, { recursive: true, force: true });
    }
  });
});
