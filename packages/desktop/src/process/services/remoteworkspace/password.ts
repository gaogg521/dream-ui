import { execFile } from 'node:child_process';
import { createServer, type Socket } from 'node:net';
import { homedir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type { Client as SshClient, ServerHostKeyAlgorithm } from 'ssh2';
import type { RemoteWorkspaceProfile } from '@/common/types/remoteWorkspace';
import type { WorkspaceForward } from './ssh';

const runOpenSsh = promisify(execFile);

export class PasswordSshError extends Error {
  constructor(readonly reason: 'passwordRejected' | 'untrustedHost') {
    super(reason);
  }
}

const knownKeyAlgorithms: Readonly<Record<string, ServerHostKeyAlgorithm[]>> = {
  'ssh-ed25519': ['ssh-ed25519'],
  'ecdsa-sha2-nistp256': ['ecdsa-sha2-nistp256'],
  'ecdsa-sha2-nistp384': ['ecdsa-sha2-nistp384'],
  'ecdsa-sha2-nistp521': ['ecdsa-sha2-nistp521'],
  'ssh-rsa': ['rsa-sha2-512', 'rsa-sha2-256', 'ssh-rsa'],
  'ssh-dss': ['ssh-dss'],
};

type KnownKeys = { trusted: Buffer[]; revoked: Buffer[]; algorithms: Set<ServerHostKeyAlgorithm> };

/** Parse matching records returned by ssh-keygen, including revocation markers. */
export function parseKnownKeys(entries: string[]): KnownKeys {
  const keys: KnownKeys = { trusted: [], revoked: [], algorithms: new Set() };
  for (const text of entries) {
    for (const line of text.split(/\r?\n/)) {
      const fields = line.trim().split(/\s+/);
      if (!fields[0] || fields[0].startsWith('#') || fields[0] === '@cert-authority') continue;
      const marker = fields[0].startsWith('@') ? fields.shift() : undefined;
      const encoded = fields[2];
      if (!encoded || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) continue;
      if (marker === '@revoked') keys.revoked.push(Buffer.from(encoded, 'base64'));
      else if (marker === undefined) {
        keys.trusted.push(Buffer.from(encoded, 'base64'));
        for (const algorithm of knownKeyAlgorithms[fields[1]] ?? []) keys.algorithms.add(algorithm);
      }
    }
  }
  return keys;
}

function configField(config: string, key: string): string | undefined {
  const value = config
    .split(/\r?\n/)
    .find((line) => line.startsWith(key + ' '))
    ?.slice(key.length + 1)
    .trim();
  return value === 'none' ? undefined : value;
}

function knownHostFiles(value: string | undefined): string[] {
  if (!value) return [];
  return value
    .split(/\s+(?=~[/\\]|[/\\]|[a-z]:[/\\]|__PROGRAMDATA__|none(?:\s|$))/i)
    .filter((file) => file !== 'none')
    .map((file) => {
      if (file.startsWith('~/')) return path.join(homedir(), file.slice(2));
      if (file.startsWith('__PROGRAMDATA__')) {
        return file.replace('__PROGRAMDATA__', process.env.ProgramData ?? 'C:\\ProgramData');
      }
      return file;
    });
}

async function resolveHost(profile: RemoteWorkspaceProfile, signal: AbortSignal) {
  const options = { signal, timeout: 8_000, maxBuffer: 256 * 1024, windowsHide: true };
  const portOption = profile.port === undefined ? [] : ['-p', String(profile.port)];
  const { stdout } = await runOpenSsh('ssh', ['-G', ...portOption, '--', profile.target], options);
  const host = configField(stdout, 'hostname');
  const username = configField(stdout, 'user');
  const port = Number(configField(stdout, 'port'));
  if (!host || !username || !Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new Error('Invalid resolved SSH target');
  }
  if (configField(stdout, 'proxycommand') || configField(stdout, 'proxyjump')) {
    throw new Error('SSH password mode requires a direct connection');
  }
  const hostKey = configField(stdout, 'hostkeyalias') ?? (port === 22 ? host : '[' + host + ']:' + port);
  const files = [
    ...knownHostFiles(configField(stdout, 'userknownhostsfile')),
    ...knownHostFiles(configField(stdout, 'globalknownhostsfile')),
  ];
  const records = await Promise.all(
    files.map(async (file) => {
      try {
        return (await runOpenSsh('ssh-keygen', ['-F', hostKey, '-f', file], options)).stdout;
      } catch {
        signal.throwIfAborted();
        return '';
      }
    })
  );
  const keys = parseKnownKeys(records);
  if (keys.trusted.length === 0) throw new PasswordSshError('untrustedHost');
  const configured = configField(stdout, 'hostkeyalgorithms')?.split(',') ?? [];
  const algorithms = configured.filter((algorithm): algorithm is ServerHostKeyAlgorithm =>
    keys.algorithms.has(algorithm as ServerHostKeyAlgorithm)
  );
  if (algorithms.length === 0) throw new PasswordSshError('untrustedHost');
  return { host, username, port, keys, algorithms };
}

export async function createPasswordTarget(profile: RemoteWorkspaceProfile, password: string, signal: AbortSignal) {
  const { host, username, port, keys, algorithms } = await resolveHost(profile, signal);
  const { default: ssh2 } = await import('ssh2');

  function connect(connectionSignal: AbortSignal): Promise<SshClient> {
    connectionSignal.throwIfAborted();
    return new Promise((resolve, reject) => {
      const client = new ssh2.Client();
      let rejectedHost = false;
      const abort = () => {
        client.destroy();
        reject(connectionSignal.reason);
      };
      connectionSignal.addEventListener('abort', abort, { once: true });
      const releaseSignal = () => connectionSignal.removeEventListener('abort', abort);
      client.once('ready', () => {
        releaseSignal();
        resolve(client);
      });
      client.once('close', () => {
        releaseSignal();
        reject(new Error('SSH connection closed'));
      });
      client.on('error', (error: Error & { level?: string }) => {
        releaseSignal();
        if (rejectedHost) reject(new PasswordSshError('untrustedHost'));
        else if (error.level === 'client-authentication') reject(new PasswordSshError('passwordRejected'));
        else reject(new Error('SSH connection failed'));
      });
      client.connect({
        host,
        username,
        port,
        password,
        readyTimeout: 15_000,
        keepaliveInterval: 10_000,
        keepaliveCountMax: 2,
        algorithms: { serverHostKey: algorithms },
        hostVerifier: (key: Buffer) => {
          rejectedHost =
            keys.revoked.some((known) => known.equals(key)) || !keys.trusted.some((known) => known.equals(key));
          return !rejectedHost;
        },
      });
    });
  }

  return {
    async run(command: string, commandSignal: AbortSignal, input?: Buffer): Promise<string> {
      const client = await connect(commandSignal);
      const abort = () => client.destroy();
      commandSignal.addEventListener('abort', abort, { once: true });
      try {
        commandSignal.throwIfAborted();
        return await new Promise((resolve, reject) => {
          client.once('close', () => reject(new Error('SSH command connection closed')));
          client.exec(command, (error, channel) => {
            if (error) {
              reject(error);
              return;
            }
            let output = '';
            channel.setEncoding('utf8');
            channel.stderr.resume();
            channel.on('data', (chunk: string) => {
              output += chunk;
              if (output.length > 16_384) client.destroy();
            });
            channel.on('error', reject);
            channel.once('close', (code: number) => {
              if (code === 0 && output.length <= 16_384) resolve(output.trim());
              else reject(new Error('SSH command failed'));
            });
            channel.end(input);
          });
        });
      } finally {
        commandSignal.removeEventListener('abort', abort);
        client.end();
      }
    },

    async forward(local: number, remote: number, connectionSignal: AbortSignal): Promise<WorkspaceForward> {
      const client = await connect(connectionSignal);
      const connections = new Set<Socket>();
      const server = createServer((socket) => {
        connections.add(socket);
        socket.once('close', () => connections.delete(socket));
        socket.on('error', () => socket.destroy());
        client.forwardOut('127.0.0.1', socket.remotePort ?? 0, '127.0.0.1', remote, (error, channel) => {
          if (error) {
            socket.destroy();
            return;
          }
          channel.on('error', () => socket.destroy());
          if (socket.destroyed) {
            channel.destroy();
            return;
          }
          socket.once('close', () => channel.destroy());
          socket.pipe(channel).pipe(socket);
        });
      });
      const stop = () => {
        for (const socket of connections) socket.destroy();
        if (server.listening) server.close();
        client.destroy();
      };
      try {
        await new Promise<void>((resolve, reject) => {
          server.once('error', reject);
          server.listen(local, '127.0.0.1', () => {
            server.off('error', reject);
            resolve();
          });
        });
      } catch (error) {
        stop();
        throw error;
      }
      server.on('error', stop);
      client.once('close', stop);
      return {
        stop,
        onClose: (callback) => {
          server.once('close', callback);
        },
      };
    },
  };
}

export type PasswordTarget = Awaited<ReturnType<typeof createPasswordTarget>>;
