/**
 * Copyright 2026 One Work
 */

import type { IMcpServer } from '@/common/config/storage';

/**
 * 内置 MCP 启动脚本的路径自愈（纯函数，便于单测）。
 *
 * 内置 MCP 注册时把脚本绝对路径写进 `transport.args[0]`，且只在首次插入时写一次。
 * 应用升级、换安装目录后，这条路径指向旧目录，node 报 MODULE_NOT_FOUND，MCP 启动
 * 超时，每次开对话都要白等一轮。这里每次启动都把「文件名相同、路径不同」的内置
 * 记录对齐到当前安装的真实脚本。
 *
 * 只认 `builtin-mcp-*.js` 这种文件名，用户自己加的 stdio MCP 一律不碰。
 * 目标文件不存在时不改写，避免把记录指向另一个不存在的路径。
 *
 * Self-heal for the built-in MCP entry scripts. The absolute path is written once
 * at first insert, so after an upgrade or an install-dir move it keeps pointing at
 * the old location and node fails with MODULE_NOT_FOUND on every launch. Realign
 * every built-in stdio record to the script that actually ships with this install.
 */

export const BUILTIN_MCP_SCRIPT_FILE_PATTERN = /^builtin-mcp-[a-z0-9-]+\.js$/;

export interface BuiltinScriptRepairPlan {
  id: string;
  name: string;
  fromPath: string;
  toPath: string;
  /** 替换后的 transport.args（保留 args[0] 之后的参数） */
  args: string[];
  /** 与 args 同步重写后的 original_json */
  originalJson: string;
}

export interface BuiltinScriptRepairOptions {
  /** 把脚本文件名（如 builtin-mcp-page-reader.js）解析成本安装的绝对路径 */
  resolveScriptPath: (scriptFileName: string) => string;
  /** 目标文件是否真实存在 */
  fileExists: (absolutePath: string) => boolean;
  /** 记录缺失时的日志回调，可选 */
  onSkip?: (name: string, reason: string) => void;
}

/** 取路径最后一段，兼容 Windows 反斜杠与 POSIX 斜杠。 */
export function scriptFileNameOf(rawPath: string): string {
  const segments = rawPath.split(/[\\/]/);
  return segments[segments.length - 1] ?? '';
}

export function planBuiltinScriptRepairs(
  servers: IMcpServer[],
  options: BuiltinScriptRepairOptions
): BuiltinScriptRepairPlan[] {
  const plans: BuiltinScriptRepairPlan[] = [];

  for (const server of servers) {
    const transport = server.transport;
    if (transport.type !== 'stdio') continue;

    // Defense in depth: even though the filename pattern below already narrows
    // this to `builtin-mcp-*.js`, also require the row to be marked as ours.
    // A non-builtin row could in principle carry a script with a matching name
    // (an imported config, a company-provisioned MCP) and must never be
    // silently repointed at our bundled script.
    if (server.builtin !== true) continue;

    const args = transport.args ?? [];
    const currentPath = args[0];
    if (typeof currentPath !== 'string') continue;

    const fileName = scriptFileNameOf(currentPath);
    if (!BUILTIN_MCP_SCRIPT_FILE_PATTERN.test(fileName)) continue;

    const desiredPath = options.resolveScriptPath(fileName);
    if (desiredPath === currentPath) continue;

    if (!options.fileExists(desiredPath)) {
      options.onSkip?.(server.name, `target script missing: ${desiredPath}`);
      continue;
    }

    const nextArgs = [desiredPath, ...args.slice(1)];
    const originalJson = JSON.stringify(
      {
        mcpServers: {
          [server.name]: {
            command: transport.command,
            args: nextArgs,
          },
        },
      },
      null,
      2
    );

    plans.push({
      id: server.id,
      name: server.name,
      fromPath: currentPath,
      toPath: desiredPath,
      args: nextArgs,
      originalJson,
    });
  }

  return plans;
}
