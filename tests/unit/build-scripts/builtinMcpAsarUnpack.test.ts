/**
 * Copyright 2026 One Work
 */

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * 守护测试：每个会被外部 node 进程 spawn 的内置 MCP 脚本，都必须列在 electron-builder
 * 的 asarUnpack 里。漏掉一个，它就留在 app.asar 里，node 找不到文件，MCP 启动超时。
 *
 * Guard: every built-in MCP entry script produced by build-mcp-servers.js must be
 * listed in asarUnpack, or node cannot spawn it from inside app.asar.
 */

const ROOT = path.resolve(__dirname, '..', '..', '..');
const BUILDER_CONFIG = path.join(ROOT, 'packages', 'desktop', 'electron-builder.yml');
const BUILD_SCRIPT = path.join(ROOT, 'scripts', 'build-mcp-servers.js');

function builtinScriptsProduced(): string[] {
  const source = readFileSync(BUILD_SCRIPT, 'utf8');
  const names = new Set<string>();
  for (const match of source.matchAll(/out\/main\/(builtin-mcp-[a-z0-9-]+\.js)/g)) {
    names.add(match[1]!);
  }
  return [...names].toSorted();
}

describe('builtin MCP scripts ship unpacked', () => {
  const produced = builtinScriptsProduced();

  it('finds the built-in scripts in the build script', () => {
    expect(produced).toEqual(
      expect.arrayContaining([
        'builtin-mcp-browser.js',
        'builtin-mcp-export-pdf.js',
        'builtin-mcp-image-gen.js',
        'builtin-mcp-page-reader.js',
        'builtin-mcp-team-knowledge.js',
        'builtin-mcp-web-search.js',
      ])
    );
  });

  it.each(produced)('%s is listed in asarUnpack', (script) => {
    const config = readFileSync(BUILDER_CONFIG, 'utf8');
    expect(config).toContain(`'out/main/${script}'`);
  });
});
