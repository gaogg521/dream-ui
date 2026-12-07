/**
 * Copyright 2026 One Work
 */

import { describe, expect, it } from 'vitest';
import type { IMcpServer } from '@/common/config/storage';
import { planBuiltinScriptRepairs, scriptFileNameOf } from '@process/utils/builtinMcpScriptRepair';

const NEW_DIR = 'C:\\Users\\u\\AppData\\Local\\Programs\\onework\\resources\\app.asar.unpacked\\out\\main';

function resolve(fileName: string): string {
  return `${NEW_DIR}\\${fileName}`;
}

function server(overrides: Partial<IMcpServer> & { args: string[] }): IMcpServer {
  const { args, ...rest } = overrides;
  return {
    id: rest.id ?? 'id-1',
    name: rest.name ?? 'one-page-reader',
    enabled: true,
    builtin: true,
    transport: { type: 'stdio', command: 'node', args },
    ...rest,
  } as IMcpServer;
}

describe('scriptFileNameOf', () => {
  it('takes the last segment for both Windows and POSIX separators', () => {
    expect(scriptFileNameOf('C:\\a\\b\\builtin-mcp-page-reader.js')).toBe('builtin-mcp-page-reader.js');
    expect(scriptFileNameOf('/opt/app/builtin-mcp-web-search.js')).toBe('builtin-mcp-web-search.js');
    expect(scriptFileNameOf('plain.js')).toBe('plain.js');
  });
});

describe('planBuiltinScriptRepairs', () => {
  it('realigns a stale old-install path to the current script and rewrites original_json', () => {
    const stale = server({
      args: ['C:\\Programs\\onework\\resources\\app.asar\\out\\main\\builtin-mcp-page-reader.js'],
    });

    const plans = planBuiltinScriptRepairs([stale], { resolveScriptPath: resolve, fileExists: () => true });

    expect(plans).toHaveLength(1);
    expect(plans[0]?.toPath).toBe(resolve('builtin-mcp-page-reader.js'));
    expect(plans[0]?.args).toEqual([resolve('builtin-mcp-page-reader.js')]);
    expect(JSON.parse(plans[0]!.originalJson).mcpServers['one-page-reader'].args).toEqual([
      resolve('builtin-mcp-page-reader.js'),
    ]);
  });

  it('is a no-op when the record already points at the current script', () => {
    const current = server({ args: [resolve('builtin-mcp-web-search.js')] });

    expect(planBuiltinScriptRepairs([current], { resolveScriptPath: resolve, fileExists: () => true })).toEqual([]);
  });

  it('never rewrites to a target that does not exist, and reports why', () => {
    const stale = server({ args: ['/old/builtin-mcp-web-search.js'] });
    const skipped: string[] = [];

    const plans = planBuiltinScriptRepairs([stale], {
      resolveScriptPath: resolve,
      fileExists: () => false,
      onSkip: (name, reason) => skipped.push(`${name}: ${reason}`),
    });

    expect(plans).toEqual([]);
    expect(skipped).toEqual([`one-page-reader: target script missing: ${resolve('builtin-mcp-web-search.js')}`]);
  });

  it('leaves user-authored stdio servers alone even when their node path is stale', () => {
    const userServer = server({
      id: 'user-1',
      name: 'my-tool',
      builtin: false,
      args: ['/home/me/tools/my-server.js'],
    });

    expect(planBuiltinScriptRepairs([userServer], { resolveScriptPath: resolve, fileExists: () => true })).toEqual([]);
  });

  it('refuses a non-builtin row even if its script name matches the builtin-mcp-*.js pattern', () => {
    const spoofedName = server({
      id: 'spoofed-1',
      name: 'imported-page-reader',
      builtin: false,
      args: ['/old/builtin-mcp-page-reader.js'],
    });

    expect(planBuiltinScriptRepairs([spoofedName], { resolveScriptPath: resolve, fileExists: () => true })).toEqual([]);
  });

  it('ignores non-stdio transports', () => {
    const http = {
      id: 'h1',
      name: 'remote',
      enabled: true,
      builtin: true,
      transport: { type: 'http', url: 'https://example.com/mcp' },
    } as unknown as IMcpServer;

    expect(planBuiltinScriptRepairs([http], { resolveScriptPath: resolve, fileExists: () => true })).toEqual([]);
  });

  it('preserves arguments after the script path and the row env is not touched by the plan', () => {
    const withExtra = server({ args: ['/old/builtin-mcp-page-reader.js', '--verbose'] });

    const [plan] = planBuiltinScriptRepairs([withExtra], { resolveScriptPath: resolve, fileExists: () => true });

    expect(plan?.args).toEqual([resolve('builtin-mcp-page-reader.js'), '--verbose']);
  });

  it('handles several built-in rows independently in one pass', () => {
    const rows = [
      server({ id: 'a', name: 'one-page-reader', args: ['/old/builtin-mcp-page-reader.js'] }),
      server({ id: 'b', name: 'one-web-search', args: ['/old/builtin-mcp-web-search.js'] }),
      server({ id: 'c', name: 'one-browser', args: [resolve('builtin-mcp-browser.js')] }),
    ];

    const plans = planBuiltinScriptRepairs(rows, { resolveScriptPath: resolve, fileExists: () => true });

    expect(plans.map((plan) => plan.id)).toEqual(['a', 'b']);
  });
});
