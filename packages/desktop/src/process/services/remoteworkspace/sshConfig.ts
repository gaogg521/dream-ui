import { glob, readFile, realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';

const literalAlias = /^[a-z\d][a-z\d_.-]{0,254}$/i;
const maxFiles = 64;
const maxConfigBytes = 256 * 1024;

export async function listSshConfigAliases(home = homedir()): Promise<string[]> {
  const sshDirectory = path.join(home, '.ssh');
  const visited = new Set<string>();
  const aliases = new Map<string, string>();

  async function visit(filename: string, depth: number): Promise<void> {
    if (depth > 12 || visited.size >= maxFiles) return;
    let content: string;
    try {
      const canonical = await realpath(filename);
      if (visited.has(canonical)) return;
      visited.add(canonical);
      const file = await stat(canonical);
      if (!file.isFile() || file.size > maxConfigBytes) return;
      content = await readFile(canonical, 'utf8');
    } catch {
      return;
    }

    for (const line of content.split(/\r?\n/)) {
      const directive = /^(host|include)(?:\s*=\s*|\s+)(.*)$/i.exec(line.trim());
      if (!directive) continue;
      for (const token of directive[2].matchAll(/"([^"]*)"|'([^']*)'|([^\s#]+)|(#.*)/g)) {
        if (token[4]) break;
        const value = token[1] ?? token[2] ?? token[3];
        if (directive[1].toLowerCase() === 'host') {
          if (literalAlias.test(value)) aliases.set(value.toLowerCase(), aliases.get(value.toLowerCase()) ?? value);
          continue;
        }
        if (visited.size >= maxFiles || (value.startsWith('~') && !/^~[/\\]/.test(value))) continue;
        const include = /^~[/\\]/.test(value) ? path.resolve(home, value.slice(2)) : path.resolve(sshDirectory, value);
        // Enumerate Include paths without invoking OpenSSH. Resolving a config can run Match exec.
        if (!/[?*\[]/.test(include)) {
          await visit(include, depth + 1);
          continue;
        }
        if (depth === 12) continue;
        const root = path.parse(include).root;
        try {
          const matches = glob(path.relative(root, include).replaceAll('\\', '/'), { cwd: root });
          for await (const match of matches) {
            if (visited.size >= maxFiles) break;
            await visit(path.join(root, match), depth + 1);
          }
        } catch {
          // A missing or unreadable Include doesn't prevent importing the remaining aliases.
        }
      }
    }
  }

  await visit(path.join(sshDirectory, 'config'), 0);
  return [...aliases.values()].sort((a, b) => a.localeCompare(b));
}
