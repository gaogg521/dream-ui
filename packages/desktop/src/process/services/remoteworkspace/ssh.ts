import { spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createServer, type Socket } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import type { RemoteWorkspaceProfile } from '@/common/types/remoteWorkspace';
import type { CompatibilityBuild } from './compatibility';
import { dockerInvocation, isDockerEngine, isWslDistributionName } from './docker';
import type { PasswordTarget } from './password';

// All remote arguments are transported as a single POSIX shell command.
function quote(value: string): string {
  return "'" + value.replaceAll("'", "'\\''") + "'";
}

function hasControlCharacters(value: string): boolean {
  for (const character of value) {
    const code = character.charCodeAt(0);
    if (code < 32 || code === 127) return true;
  }
  return false;
}

export function validateProfile(value: RemoteWorkspaceProfile): void {
  if (
    !value ||
    typeof value.id !== 'string' ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value.id) ||
    typeof value.target !== 'string' ||
    !validTarget(value) ||
    value.target.length > 255 ||
    typeof value.directory !== 'string' ||
    !value.directory.startsWith('/') ||
    hasControlCharacters(value.directory) ||
    value.directory.length > 4096 ||
    (value.identityFile !== undefined &&
      (typeof value.identityFile !== 'string' ||
        value.identityFile.length > 4096 ||
        hasControlCharacters(value.identityFile))) ||
    (value.authentication !== undefined &&
      ((value.authentication !== 'key' && value.authentication !== 'password') ||
        (value.kind !== undefined && value.kind !== 'ssh'))) ||
    (value.authentication === 'password' && value.identityFile !== undefined) ||
    (value.dockerEngine !== undefined && (value.kind !== 'docker' || !isDockerEngine(value.dockerEngine))) ||
    (value.port !== undefined && (!Number.isInteger(value.port) || value.port < 1 || value.port > 65535))
  ) {
    throw new Error('Invalid SSH workspace profile');
  }
}

function validTarget(value: RemoteWorkspaceProfile): boolean {
  if (value.kind === undefined || value.kind === 'ssh') {
    return /^(?:[a-z\d_.-]+@)?(?:[a-z\d][a-z\d_.-]*|\[[a-f\d:]+\])$/i.test(value.target);
  }
  if (value.port !== undefined || value.identityFile !== undefined) return false;
  if (value.kind === 'wsl') return isWslDistributionName(value.target);
  return value.kind === 'docker' && /^[a-z\d][a-z\d_.-]*$/i.test(value.target);
}

function sshArguments(profile: RemoteWorkspaceProfile): string[] {
  const options = [
    '-T',
    '-o',
    'BatchMode=yes',
    '-o',
    'StrictHostKeyChecking=yes',
    '-o',
    'ForwardAgent=no',
    '-o',
    'ForwardX11=no',
    '-o',
    'PermitLocalCommand=no',
    '-o',
    'RequestTTY=no',
    '-o',
    'RemoteCommand=none',
    '-o',
    'ConnectTimeout=12',
    '-o',
    'ServerAliveInterval=10',
    '-o',
    'ServerAliveCountMax=2',
  ];
  if (profile.port !== undefined) options.push('-p', String(profile.port));
  if (profile.identityFile) options.push('-o', 'IdentitiesOnly=yes', '-i', profile.identityFile);
  return options;
}

function shellCommand(shell: 'sh' | 'bash', script: string, args: string[]): string[] {
  return [shell, '-c', script.replaceAll('\r\n', '\n'), 'one-work', ...args];
}

function targetInvocation(profile: RemoteWorkspaceProfile, command: string[]): { file: string; args: string[] } {
  if (profile.kind === 'wsl') {
    return { file: 'wsl.exe', args: ['--distribution', profile.target, '--exec', ...command] };
  }
  if (profile.kind === 'docker') {
    return dockerInvocation(profile.dockerEngine, ['exec', '-i', '--', profile.target, ...command]);
  }
  return { file: 'ssh', args: [...sshArguments(profile), '--', profile.target, command.map(quote).join(' ')] };
}

export function runTargetCommand(
  profile: RemoteWorkspaceProfile,
  script: string,
  args: string[],
  signal: AbortSignal,
  input?: Buffer,
  passwordTarget?: PasswordTarget
): Promise<string> {
  const command = shellCommand('sh', script, args);
  if (passwordTarget) return passwordTarget.run(command.map(quote).join(' '), signal, input);

  const invocation = targetInvocation(profile, command);
  return new Promise((resolve, reject) => {
    const child = spawn(invocation.file, invocation.args, {
      stdio: ['pipe', 'pipe', 'ignore'],
      windowsHide: true,
      signal,
    });
    let output = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      output += chunk;
      if (output.length > 16_384) child.kill();
    });
    child.stdin.on('error', () => {
      // Premature EOF is reflected in the SSH process exit status.
    });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0 && output.length <= 16_384) resolve(output.trim());
      else reject(new Error('Remote workspace command failed'));
    });
    child.stdin.end(input);
  });
}

export type WorkspaceForward = { stop: () => void; onClose: (callback: () => void) => void };

export async function openForward(
  profile: RemoteWorkspaceProfile,
  local: number,
  remote: number
): Promise<WorkspaceForward> {
  if (profile.kind === 'wsl' || profile.kind === 'docker') return openLocalTargetForward(profile, local, remote);
  const child = spawn(
    'ssh',
    [
      ...sshArguments(profile),
      '-o',
      'ExitOnForwardFailure=yes',
      '-N',
      '-L',
      '127.0.0.1:' + local + ':127.0.0.1:' + remote,
      '--',
      profile.target,
    ],
    { stdio: 'ignore', windowsHide: true }
  );
  child.on('error', () => {
    // awaitForward handles startup or exit failures.
  });
  return {
    stop: () => {
      child.kill();
    },
    onClose: (callback) => {
      if (child.exitCode !== null || child.signalCode !== null) queueMicrotask(callback);
      else child.once('close', callback);
    },
  };
}

// WSL and Docker transport TCP over their byte-preserving exec streams. The
// Core port can stay on the target's loopback even with container isolation.
async function openLocalTargetForward(
  profile: RemoteWorkspaceProfile,
  local: number,
  remote: number
): Promise<WorkspaceForward> {
  const connections = new Map<Socket, ChildProcess>();
  const bridge =
    'exec 3<>"/dev/tcp/127.0.0.1/$1" || exit 1; cat <&3 & reader=$!; trap \'kill "$reader" 2>/dev/null || :\' EXIT; cat >&3';
  const command = targetInvocation(profile, shellCommand('bash', bridge, [String(remote)]));
  const server = createServer((socket) => {
    const child = spawn(command.file, command.args, { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
    connections.set(socket, child);
    child.on('error', () => socket.destroy());
    child.stdin.on('error', () => socket.destroy());
    child.once('close', () => socket.destroy());
    socket.on('error', () => socket.destroy());
    socket.once('close', () => {
      connections.delete(socket);
      child.kill();
    });
    socket.pipe(child.stdin);
    child.stdout.pipe(socket);
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(local, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });
  server.on('error', () => server.close());
  return {
    stop: () => {
      for (const [socket, child] of connections) {
        socket.destroy();
        child.kill();
      }
      server.close();
    },
    onClose: (callback) => {
      server.once('close', callback);
    },
  };
}

const releaseBase = 'https://github.com/gaogg521/dream-core/releases/download/';
const archivePartSize = 8 * 1024 * 1024;
const maxArchiveSize = 256 * 1024 * 1024;
const archiveConcurrency = 3;

function archiveRange(url: string, start: number, end: number, signal: AbortSignal): Promise<Response> {
  return fetch(url, { signal, headers: { Range: 'bytes=' + start + '-' + end } });
}

function verifyRange(response: Response, start: number, end: number, size: number): void {
  if (response.status !== 206 || response.headers.get('content-range') !== 'bytes ' + start + '-' + end + '/' + size) {
    throw new Error('Invalid Dream Core release range');
  }
}

async function retryDownload<T>(signal: AbortSignal, read: (attemptSignal: AbortSignal) => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    signal.throwIfAborted();
    try {
      return await read(AbortSignal.any([signal, AbortSignal.timeout(45_000)]));
    } catch (error) {
      if (attempt === 3 || signal.aborted) throw error;
      await delay(350 * attempt, undefined, { signal });
    }
  }
}

async function firstArchivePart(url: string, signal: AbortSignal): Promise<{ bytes: Buffer; size: number }> {
  const first = await archiveRange(url, 0, archivePartSize - 1, signal);
  if (first.status === 200) {
    if (Number(first.headers.get('content-length')) > maxArchiveSize)
      throw new Error('Dream Core release is too large');
    const bytes = Buffer.from(await first.arrayBuffer());
    if (bytes.length > maxArchiveSize) throw new Error('Dream Core release is too large');
    return { bytes, size: bytes.length };
  }

  const range = /^bytes 0-\d+\/(\d+)$/.exec(first.headers.get('content-range') ?? '');
  const size = Number(range?.[1]);
  if (!Number.isSafeInteger(size) || size < 1 || size > maxArchiveSize) {
    throw new Error('Invalid Dream Core release size');
  }

  const firstEnd = Math.min(archivePartSize, size) - 1;
  verifyRange(first, 0, firstEnd, size);
  const firstPart = Buffer.from(await first.arrayBuffer());
  if (firstPart.length !== firstEnd + 1) throw new Error('Incomplete Dream Core release range');
  return { bytes: firstPart, size };
}

async function downloadArchive(url: string, signal: AbortSignal): Promise<Buffer> {
  const first = await retryDownload(signal, (attempt) => firstArchivePart(url, attempt));
  if (first.size === first.bytes.length) return first.bytes;
  const { size } = first;
  const bytes = Buffer.allocUnsafe(size);
  first.bytes.copy(bytes);

  for (let position = archivePartSize; position < size; position += archivePartSize * archiveConcurrency) {
    const starts = Array.from({ length: archiveConcurrency }, (_, index) => position + index * archivePartSize).filter(
      (start) => start < size
    );
    await Promise.all(
      starts.map((start) =>
        retryDownload(signal, async (attempt) => {
          const end = Math.min(start + archivePartSize, size) - 1;
          const response = await archiveRange(url, start, end, attempt);
          verifyRange(response, start, end, size);
          const part = Buffer.from(await response.arrayBuffer());
          if (part.length !== end - start + 1) throw new Error('Incomplete Dream Core release range');
          part.copy(bytes, start);
        })
      )
    );
  }
  return bytes;
}

async function readChecksums(version: string, name: string, signal: AbortSignal, optional = false): Promise<string> {
  if (!/^v\d+\.\d+\.\d+$/.test(version)) throw new Error('Invalid Dream Core release');
  return retryDownload(signal, async (attempt) => {
    const response = await fetch(releaseBase + version + '/' + name, { signal: attempt });
    if (optional && response.status === 404) return '';
    if (!response.ok) throw new Error('Dream Core release checksum download failed');
    return response.text();
  });
}

export function downloadCompatibilityCatalog(version: string, signal: AbortSignal): Promise<string> {
  return readChecksums(version, 'dreamcore-compatibility-checksums.txt', signal, true);
}

export async function downloadCore(
  version: string,
  target: string,
  signal: AbortSignal,
  build?: CompatibilityBuild
): Promise<Buffer> {
  if (!/^v\d+\.\d+\.\d+$/.test(version) || !/^(x86_64|aarch64)-unknown-linux-gnu$/.test(target)) {
    throw new Error('Invalid Dream Core release');
  }
  if (build && !/^\d{1,3}\.\d{1,3}$/.test(build.glibc)) throw new Error('Invalid compatibility baseline');
  const suffix = build ? '-glibc-' + build.glibc : '';
  const asset = 'dreamcore-' + version + '-' + target + suffix + '.tar.gz';
  const [archive, checksums] = await Promise.all([
    downloadArchive(releaseBase + version + '/' + asset, signal),
    build ? Promise.resolve('') : readChecksums(version, 'dreamcore-checksums.txt', signal),
  ]);
  const checksum =
    build?.checksum ??
    checksums
      .split(/\r?\n/)
      .map((line) => line.trim().split(/\s+/))
      .find(([, name]) => name === asset)?.[0];
  if (!checksum || createHash('sha256').update(archive).digest('hex') !== checksum) {
    throw new Error('Dream Core release checksum mismatch');
  }
  return archive;
}

export async function awaitForward(
  child: WorkspaceForward,
  local: number,
  version: string,
  signal: AbortSignal
): Promise<void> {
  let exited = false;
  child.onClose(() => {
    exited = true;
  });
  for (let attempt = 0; attempt < 45; attempt++) {
    if (exited) break;
    signal.throwIfAborted();
    try {
      const response = await fetch('http://127.0.0.1:' + local + '/health', {
        signal: AbortSignal.any([signal, AbortSignal.timeout(1_000)]),
      });
      const status = (await response.json()) as { status?: string; version?: string };
      if (response.ok && status.status === 'ok' && status.version === version.slice(1)) return;
    } catch {
      // Forwarding and the remote listener may not be ready yet.
    }
    await delay(300, undefined, { signal });
  }
  throw new Error('Dream Core forwarding is unavailable');
}
