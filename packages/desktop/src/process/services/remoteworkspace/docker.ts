import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { RemoteDockerContainersResult, RemoteDockerEngine } from '@/common/types/remoteWorkspace';

const run = promisify(execFile);
const options = { timeout: 8_000, windowsHide: true, maxBuffer: 512 * 1024 };
const contextName = /^[a-z\d][a-z\d_.-]{0,254}$/i;
const distributionName = /^[a-z\d][a-z\d_. -]{0,254}$/i;

export function isDockerEngine(value: unknown): value is RemoteDockerEngine {
  if (typeof value !== 'object' || value === null) return false;
  const { kind, name } = value as Partial<RemoteDockerEngine>;
  if (typeof name !== 'string') return false;
  if (kind === 'context') return contextName.test(name);
  return kind === 'wsl' && process.platform === 'win32' && distributionName.test(name);
}

export function dockerInvocation(engine: RemoteDockerEngine | undefined, args: string[]) {
  if (!engine) return { file: 'docker', args };
  if (!isDockerEngine(engine)) throw new Error('Invalid Docker engine');
  if (engine.kind === 'wsl') {
    return { file: 'wsl.exe', args: ['--distribution', engine.name, '--exec', 'docker', ...args] };
  }
  return { file: 'docker', args: ['--context', engine.name, ...args] };
}

function lines(stdout: string) {
  // wsl.exe may return UTF-16LE on Windows when output is redirected.
  return stdout
    .replace(/[\u0000\uFEFF\uFFFD]/g, '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

async function nativeContexts(): Promise<RemoteDockerEngine[]> {
  const { stdout } = await run('docker', ['context', 'ls', '--format', '{{.Name}}\t{{.Current}}'], options);
  const contexts = lines(stdout).map((line) => line.split('\t'));
  return contexts
    .sort((a, b) => Number(b[1] === 'true') - Number(a[1] === 'true'))
    .map(([name]) => ({ kind: 'context' as const, name }))
    .filter(isDockerEngine);
}

async function wslEngines(): Promise<RemoteDockerEngine[]> {
  if (process.platform !== 'win32') return [];
  const { stdout } = await run('wsl.exe', ['--list', '--quiet'], options);
  return lines(stdout)
    .filter((name) => !/^docker-desktop(?:-data)?$/i.test(name))
    .map((name) => ({ kind: 'wsl' as const, name }))
    .filter(isDockerEngine);
}

export async function listDockerEngines(): Promise<RemoteDockerEngine[]> {
  const results = await Promise.allSettled([nativeContexts(), wslEngines()]);
  return results.flatMap((result) => (result.status === 'fulfilled' ? result.value : []));
}

export async function listDockerContainers(engine: unknown): Promise<RemoteDockerContainersResult> {
  if (!isDockerEngine(engine)) return { ok: false };
  const { file, args } = dockerInvocation(engine, ['ps', '--format', '{{.Names}}\t{{.Image}}']);
  try {
    const { stdout } = await run(file, args, options);
    return {
      ok: true,
      containers: lines(stdout)
        .map((line) => {
          const [name, image = ''] = line.split('\t');
          return { name, image };
        })
        .filter(({ name }) => contextName.test(name))
        .sort((a, b) => a.name.localeCompare(b.name)),
    };
  } catch {
    return { ok: false };
  }
}
