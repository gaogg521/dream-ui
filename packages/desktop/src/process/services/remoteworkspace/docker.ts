import { execFile } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { normalizeDockerEndpoint } from '@/common/types/dockerEndpoint';
import type { RemoteDockerContainersResult, RemoteDockerEngine } from '@/common/types/remoteWorkspace';

const run = promisify(execFile);
const options = { timeout: 8_000, windowsHide: true, maxBuffer: 512 * 1024 };
const contextName = /^[a-z\d][a-z\d_.-]{0,254}$/i;
const distributionName = /^[\p{L}\p{N}][\p{L}\p{N}_. -]{0,254}$/u;

export function isWslDistributionName(name: string): boolean {
  return process.platform === 'win32' && distributionName.test(name);
}

export function isDockerEngine(value: unknown): value is RemoteDockerEngine {
  if (typeof value !== 'object' || value === null) return false;
  const { kind, name } = value as Partial<RemoteDockerEngine>;
  if (typeof name !== 'string') return false;
  if (kind === 'context') return contextName.test(name);
  if (kind === 'endpoint') return normalizeDockerEndpoint(name) === name;
  return kind === 'wsl' && isWslDistributionName(name);
}

export function dockerInvocation(engine: RemoteDockerEngine | undefined, args: string[]) {
  if (!engine) return { file: 'docker', args };
  if (!isDockerEngine(engine)) throw new Error('Invalid Docker engine');
  if (engine.kind === 'wsl') {
    return { file: 'wsl.exe', args: ['--distribution', engine.name, '--exec', 'docker', ...args] };
  }
  return { file: 'docker', args: [engine.kind === 'endpoint' ? '--host' : '--context', engine.name, ...args] };
}

function lines(stdout: string) {
  // wsl.exe may return UTF-16LE on Windows when output is redirected. The NUL
  // is the point here: it is what those bytes leave behind once decoded as
  // UTF-8, so the rule's "that control character looks accidental" does not
  // apply.
  return (
    stdout
      // eslint-disable-next-line no-control-regex
      .replace(/[\u0000\uFEFF\uFFFD]/g, '')
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
  );
}

async function nativeContexts(): Promise<RemoteDockerEngine[]> {
  const { stdout } = await run(
    'docker',
    ['context', 'ls', '--format', '{{.Name}}\t{{.Current}}\t{{.DockerEndpoint}}'],
    options
  );
  const contexts = lines(stdout).map((line) => line.split('\t'));
  return contexts
    .sort((a, b) => Number(b[1] === 'true') - Number(a[1] === 'true'))
    .map(([name, , endpoint]) => ({
      kind: 'context' as const,
      name,
      local: /^(?:npipe|unix):|^tcp:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::|$)/i.test(endpoint ?? ''),
    }))
    .filter(isDockerEngine);
}

export async function listWslDistributions(): Promise<string[]> {
  if (process.platform !== 'win32') return [];
  try {
    const { stdout } = await run('wsl.exe', ['--list', '--quiet'], {
      ...options,
      encoding: 'buffer',
      env: { ...process.env, WSL_UTF8: '1' },
    });
    const output = stdout.toString(stdout.includes(0) ? 'utf16le' : 'utf8');
    return lines(output).filter((name) => isWslDistributionName(name) && !/^docker-desktop(?:-data)?$/i.test(name));
  } catch {
    return [];
  }
}

export async function listDockerEngines(): Promise<RemoteDockerEngine[]> {
  const [native, distros] = await Promise.all([
    nativeContexts().catch((): RemoteDockerEngine[] => []),
    listWslDistributions(),
  ]);
  const wsl = distros.map((name) => ({ kind: 'wsl' as const, name, local: true }));
  const local = native.filter((engine) => engine.local);
  const remote = native.filter((engine) => !engine.local);
  const recommended = (await firstReachableEngine(local)) ?? (await firstReachableEngine(wsl));
  return [
    ...(recommended ? [recommended] : []),
    ...[...local, ...wsl].filter((engine) => engine !== recommended),
    ...remote,
  ];
}

async function firstReachableEngine(engines: RemoteDockerEngine[]): Promise<RemoteDockerEngine | undefined> {
  const available = await Promise.all(engines.map(async (engine) => (await listDockerContainers(engine)).ok));
  return engines.find((_, index) => available[index]);
}

export async function listDockerContainers(engine: unknown): Promise<RemoteDockerContainersResult> {
  if (!isDockerEngine(engine)) return { ok: false };
  const { file, args } = dockerInvocation(engine, ['ps', '--format', '{{.Names}}\t{{.Image}}']);
  const read = () => run(file, args, engine.kind === 'wsl' ? { ...options, timeout: 15_000 } : options);
  try {
    const { stdout } = await read().catch(async (error: unknown) => {
      if (engine.kind !== 'wsl') throw error;
      await delay(600);
      return read();
    });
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
