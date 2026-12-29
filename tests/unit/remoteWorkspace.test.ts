import { createHash } from 'node:crypto';
import { listProjectConversations } from '../../packages/desktop/src/process/services/remoteworkspace/conversations';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { normalizeDockerEndpoint } from '../../packages/desktop/src/common/types/dockerEndpoint';
import { listSshConfigAliases } from '../../packages/desktop/src/process/services/remoteworkspace/sshConfig';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseKnownKeys } from '../../packages/desktop/src/process/services/remoteworkspace/password';
import { dockerInvocation } from '../../packages/desktop/src/process/services/remoteworkspace/docker';
import {
  newestBaseline,
  parseRuntime,
  selectCompatibilityBuild,
} from '../../packages/desktop/src/process/services/remoteworkspace/compatibility';
import {
  downloadCompatibilityCatalog,
  downloadCore,
  validateProfile,
} from '../../packages/desktop/src/process/services/remoteworkspace/ssh';
import { launch, probe, stop, uninstall } from '../../packages/desktop/src/process/services/remoteworkspace/bootstrap';
import { maskSecret } from '../../packages/desktop/src/process/services/remoteworkspace/credentials';
import { providerPayload, providersToCopy } from '../../packages/desktop/src/process/services/remoteworkspace/models';
import {
  connectionKey,
  deviceKey,
  readRemotePreferences,
} from '../../packages/desktop/src/renderer/components/workspace/remoteWorkspaceProfiles';
import {
  reconnectOnStart,
  reconnectable,
  resetReconnectOnStart,
} from '../../packages/desktop/src/renderer/components/workspace/remoteReconnectOnStart';
import type { RemoteWorkspaceProfile } from '../../packages/desktop/src/common/types/remoteWorkspace';
import { splitSshTarget } from '../../packages/desktop/src/renderer/components/workspace/remoteWorkspaceProfiles';
import { connectionStatus } from '../../packages/desktop/src/renderer/components/workspace/RemoteConnectionStatus';

const profile: RemoteWorkspaceProfile = {
  id: '12345678-1234-4321-a323-123456789abc',
  target: 'builder@host.example',
  directory: "/home/builder/team's project",
  port: 2222,
  identityFile: 'C:\\Users\\builder\\.ssh\\id_ed25519',
};

describe('remote project conversation list', () => {
  it('paginates the remote origin and keeps sessions under their assigned project only', async () => {
    const server = vi.fn(async (url: string) => {
      const route = new URL(url);
      if (route.pathname === '/api/projects/legacy') {
        return Response.json({
          data: { explorer: { entries: [{ role: 'workspace', display_path: '/srv/project' }] } },
        });
      }
      return Response.json({
        data: route.searchParams.has('cursor')
          ? { has_more: false, items: [{ id: 'legacy-thread', name: 'Legacy', project_id: 'legacy', created_at: 2 }] }
          : {
              has_more: true,
              items: [
                { id: 'other', name: 'Other project', extra: { workspace: '/srv/other' } },
                {
                  id: 'moved',
                  name: 'Moved',
                  extra: { workspace: '/srv/project', sidebar_project_workspace: '/srv/other' },
                },
                { id: 'health', name: 'Health check', extra: { workspace: '/srv/project', is_health_check: true } },
                { id: 'match', name: 'Matching conversation', modified_at: 3, extra: { workspace: '/srv/project/' } },
              ],
            },
      });
    });
    expect(await listProjectConversations(server, 'http://127.0.0.1:3000', '/srv/project')).toEqual([
      { id: 'match', title: 'Matching conversation', updatedAt: 3 },
      { id: 'legacy-thread', title: 'Legacy', updatedAt: 2 },
    ]);
    expect(server.mock.calls[1][0]).toContain('cursor=match');
  });
});

describe('remote device connection status', () => {
  it('uses live connectivity before a previously saved failure', () => {
    expect(connectionStatus({ ...profile, lastResult: 'probe' }, true)).toBe('connected');
  });

  it('distinguishes old or incomplete records, failures, and completed connections that were closed', () => {
    expect(connectionStatus(profile, false)).toBe('incomplete');
    expect(connectionStatus({ ...profile, lastResult: 'incompatibleGlibc' }, false)).toBe('failed');
    expect(connectionStatus({ ...profile, lastResult: 'success' }, false)).toBe('disconnected');
  });
});

describe('remote workspace profile', () => {
  it('fills separate SSH fields for saved or pasted targets and leaves alias users implicit', () => {
    expect(splitSshTarget('root@62.234.93.202')).toEqual({ username: 'root', host: '62.234.93.202' });
    expect(splitSshTarget('onework-62')).toEqual({ username: '', host: 'onework-62' });
    expect(splitSshTarget('root@runtime', 'wsl')).toEqual({ username: '', host: 'root@runtime' });
  });

  it('accepts an SSH profile with a directory and key path containing ordinary punctuation', () => {
    expect(() => validateProfile(profile)).not.toThrow();
  });

  it.each([
    { target: '-oProxyCommand=touch' },
    { target: 'user@host\nanother' },
    { directory: 'relative/path' },
    { directory: '/tmp/\u0000file' },
    { id: '../../../escape' },
    { port: 65536 },
    { kind: 'docker', port: 22 },
    { kind: 'docker', dockerEngine: { kind: 'context', name: '--host' } },
    { dockerEngine: { kind: 'context', name: 'test' } },
    { authentication: 'password', identityFile: 'another-key' },
  ])('rejects an invalid connection input %j', (changes) => {
    expect(() => validateProfile({ ...profile, ...changes } as RemoteWorkspaceProfile)).toThrow();
  });
});

describe('local SSH configuration import', () => {
  it('lists literal aliases in included configs without resolving or executing directives', async () => {
    const home = await mkdtemp(path.join(tmpdir(), 'one-work-ssh-'));
    try {
      const configDirectory = path.join(home, '.ssh');
      const includeDirectory = path.join(configDirectory, 'extra hosts');
      await mkdir(includeDirectory, { recursive: true });
      await writeFile(
        path.join(configDirectory, 'config'),
        ['Host * !excluded dev DEV # comment', 'Include "extra hosts/*.conf"', 'Match exec "exit 1"'].join('\n')
      );
      await writeFile(path.join(includeDirectory, 'qa.conf'), 'Host qa alias-qa *.example');
      expect(await listSshConfigAliases(home)).toEqual(['alias-qa', 'dev', 'qa']);
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });
});

describe('Docker engine selection', () => {
  it('routes commands to the selected context while preserving the legacy default', () => {
    const args = ['exec', '-i', '--', 'project'];
    expect(dockerInvocation(undefined, args)).toEqual({ file: 'docker', args });
    expect(dockerInvocation({ kind: 'context', name: 'office-lab' }, args)).toEqual({
      file: 'docker',
      args: ['--context', 'office-lab', ...args],
    });
  });

  it('normalizes manual addresses and uses the same endpoint for discovery and exec', () => {
    expect(normalizeDockerEndpoint('  build.example:2376  ')).toBe('tcp://build.example:2376');
    expect(normalizeDockerEndpoint('[2001:db8::2]:2376')).toBe('tcp://[2001:db8::2]:2376');
    const endpoint = 'ssh://builder@build.example:2222';
    expect(normalizeDockerEndpoint(endpoint)).toBe(endpoint);
    for (const args of [['ps'], ['exec', '-i', '--', 'project']]) {
      expect(dockerInvocation({ kind: 'endpoint', name: endpoint }, args)).toEqual({
        file: 'docker',
        args: ['--host', endpoint, ...args],
      });
    }
  });

  it.each([
    'https://build.example/admin',
    'ssh://user:secret@build.example',
    'ssh://%0auser@build.example',
    'ssh://build.example/project',
    'tcp://build.example',
    'tcp://build.example:0',
    'tcp://build.example:65536',
  ])('rejects an invalid Docker address %s', (address) => {
    expect(normalizeDockerEndpoint(address)).toBeUndefined();
  });

  it.skipIf(process.platform !== 'win32')('uses the selected WSL distribution as a single argument', () => {
    const args = ['ps'];
    expect(dockerInvocation({ kind: 'wsl', name: 'Work Ubuntu' }, args)).toEqual({
      file: 'wsl.exe',
      args: ['--distribution', 'Work Ubuntu', '--exec', 'docker', 'ps'],
    });
  });
});

describe('password authentication host trust', () => {
  it('uses matching OpenSSH records without treating CA or revoked keys as trusted', () => {
    const keys = parseKnownKeys([
      '# Host match from ssh-keygen\n|1|hashed-host|salt ssh-ed25519 AQID',
      '@revoked example.test ssh-ed25519 BAUG\n@cert-authority *.test ssh-ed25519 BwgJ',
    ]);
    expect(keys.trusted).toEqual([Buffer.from([1, 2, 3])]);
    expect(keys.revoked).toEqual([Buffer.from([4, 5, 6])]);
    expect([...keys.algorithms]).toEqual(['ssh-ed25519']);
  });
});

describe('remote workspace runtime selection', () => {
  const version = 'v0.1.109';
  const target = 'x86_64-unknown-linux-gnu';
  const checksum = 'a'.repeat(64);
  const releases = [
    `${checksum}  dreamcore-${version}-${target}-glibc-2.31.tar.gz`,
    `${checksum}  dreamcore-${version}-${target}-glibc-2.28.tar.gz`,
    `${checksum}  dreamcore-${version}-aarch64-unknown-linux-gnu-glibc-2.24.tar.gz`,
    `${checksum}  dreamcore-v0.1.110-${target}-glibc-2.24.tar.gz`,
    `${checksum}  dreamcore-${version}-${target}-glibc-2.25/../unexpected.tar.gz`,
  ].join('\n');

  const id = 'f43a0ba084b4f4a5d96ab0382afe7b7b';
  it('reads the actual libc version and preserves valid installed build names', () => {
    expect(
      parseRuntime(
        target + '\r\nglibc 2.28.1\r\ncentos:8\r\nbuild-01\r\nbuilder\r\n' + id + '\r\nv0.1.109-glibc-2.28\r\n'
      )
    ).toEqual({
      target,
      glibc: '2.28',
      distribution: 'centos:8',
      hostname: 'build-01',
      user: 'builder',
      deviceId: id,
      installed: ['v0.1.109-glibc-2.28'],
    });
    expect(parseRuntime(target + '\nunknown').glibc).toBeUndefined();
    expect(() => parseRuntime('armv7l-unknown-linux-gnu\nglibc 2.28')).toThrow('Unsupported remote target');
  });

  it('chooses the highest available compatible baseline for its architecture and Core release', () => {
    expect(selectCompatibilityBuild(releases, version, target, '2.33')).toEqual({ glibc: '2.31', checksum });
    expect(selectCompatibilityBuild(releases, version, target, '2.28')).toEqual({ glibc: '2.28', checksum });
    expect(selectCompatibilityBuild(releases, version, target, '2.27')).toBeUndefined();
    expect(newestBaseline(['2.9', '2.10', '2.30'], '2.28')).toBe('2.10');
  });
});

describe('remote workspace release verification', () => {
  const version = 'v0.1.109';
  const target = 'x86_64-unknown-linux-gnu';
  const archive = Buffer.from('release asset fixture');

  afterEach(() => vi.unstubAllGlobals());

  function mockRelease(checksum: string) {
    const asset = 'dreamcore-v0.1.109-x86_64-unknown-linux-gnu.tar.gz';
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async (url: string) =>
          new Response(url.endsWith(asset) ? new Uint8Array(archive) : checksum + '  ' + asset + '\n')
      )
    );
  }

  it('returns bytes only after matching the published digest', async () => {
    mockRelease(createHash('sha256').update(archive).digest('hex'));
    await expect(downloadCore(version, target, new AbortController().signal)).resolves.toEqual(archive);
  });

  it('downloads the selected compatibility asset and checks its published digest', async () => {
    const checksum = createHash('sha256').update(archive).digest('hex');
    const filename = 'dreamcore-v0.1.109-x86_64-unknown-linux-gnu-glibc-2.28.tar.gz';
    const fetcher = vi.fn(
      async (url: string) =>
        new Response(url.endsWith(filename) ? new Uint8Array(archive) : checksum + '  ' + filename + '\n')
    );
    vi.stubGlobal('fetch', fetcher);
    const signal = new AbortController().signal;
    const catalog = await downloadCompatibilityCatalog(version, signal);
    const build = selectCompatibilityBuild(catalog, version, target, '2.28');
    expect(build).toEqual({ glibc: '2.28', checksum });
    await expect(downloadCore(version, target, signal, build)).resolves.toEqual(archive);
    expect(fetcher.mock.calls.map(([url]) => url.split('/').at(-1))).toEqual([
      'dreamcore-compatibility-checksums.txt',
      filename,
    ]);
  });

  it('accepts older releases that have no compatibility catalog', async () => {
    vi.stubGlobal('fetch', async () => new Response(null, { status: 404 }));
    await expect(downloadCompatibilityCatalog(version, new AbortController().signal)).resolves.toBe('');
  });

  it('rejects a corrupt archive', async () => {
    mockRelease('0'.repeat(64));
    await expect(downloadCore(version, target, new AbortController().signal)).rejects.toThrow('checksum mismatch');
  });

  it('retries an interrupted range and verifies the reassembled release', async () => {
    const partSize = 8 * 1024 * 1024;
    const payload = Buffer.alloc(partSize + 19, 17);
    payload.fill(42, partSize);
    const requests: string[] = [];
    const digest = createHash('sha256').update(payload).digest('hex');
    vi.stubGlobal('fetch', async (url: string, options: RequestInit) => {
      if (url.endsWith('dreamcore-checksums.txt')) {
        return new Response(digest + '  dreamcore-v0.1.109-x86_64-unknown-linux-gnu.tar.gz\n');
      }
      const range = new Headers(options.headers).get('range') ?? '';
      requests.push(range);
      if (requests.length === 2) throw new Error('Temporary download failure');
      const [, rawStart, rawEnd] = /^bytes=(\d+)-(\d+)$/.exec(range) ?? [];
      const start = Number(rawStart);
      const end = Math.min(Number(rawEnd), payload.length - 1);
      return new Response(new Uint8Array(payload.subarray(start, end + 1)), {
        status: 206,
        headers: { 'Content-Range': 'bytes ' + start + '-' + end + '/' + payload.length },
      });
    });

    const downloaded = await downloadCore(version, target, new AbortController().signal);
    expect(downloaded.equals(payload)).toBe(true);
    expect(requests).toEqual(['bytes=0-8388607', 'bytes=8388608-8388626', 'bytes=8388608-8388626']);
  });

  it('rejects an unrecognized release target before any network request', async () => {
    const fetcher = vi.fn();
    vi.stubGlobal('fetch', fetcher);
    await expect(downloadCore(version, '../unexpected', new AbortController().signal)).rejects.toThrow();
    expect(fetcher).not.toHaveBeenCalled();
  });
});

describe('stopping a remote workspace Core', () => {
  // These run on the host, not here, so the checks that keep them from killing the wrong
  // process are asserted on the script itself; the behaviour is verified on a real host.
  const lines = stop.split('\n').map((line) => line.trim());
  const indexOf = (needle: string) => lines.findIndex((line) => line.includes(needle));

  it('takes the launch lock before reading the recorded pid', () => {
    // Reading first would let a launch that is starting a replacement Core in parallel
    // have that brand new process killed by the pid this script read a moment earlier.
    expect(indexOf('flock -w 30 9')).toBeGreaterThan(-1);
    expect(indexOf('flock -w 30 9')).toBeLessThan(indexOf('pid=$(cat "$root/pid")'));
  });

  it('signals nothing until the recorded pid is still this workspace’s own Core', () => {
    // Pids are reused, and a host can keep a stale pid file for weeks.
    const guard = indexOf('readlink "/proc/$pid/exe"');
    expect(guard).toBeGreaterThan(-1);
    expect(guard).toBeLessThan(indexOf('kill "$pid"'));
    expect(indexOf('binary=$(readlink -f "$release/dreamcore"')).toBeLessThan(guard);
  });

  it('clears the recorded pid and port instead of killing a stranger', () => {
    const guard = indexOf('readlink "/proc/$pid/exe"');
    const clear = lines.findIndex((line, index) => index > guard && line.includes('rm -f -- "$root/pid"'));
    expect(clear).toBeGreaterThan(guard);
    expect(lines[clear + 1]).toBe('exit 0');
  });

  it('escalates to SIGKILL only after waiting, and always clears the recorded pid', () => {
    expect(indexOf('kill "$pid"')).toBeLessThan(indexOf('kill -9 "$pid"'));
    expect(lines.at(-1)).toBe('rm -f -- "$root/pid" "$root/port"');
  });

  it('resolves the same per-workspace paths the launch script writes', () => {
    for (const shared of ['root="$HOME/.local/share/one-work/remote-workspaces/$id"', 'exec 9>"$root/launch.lock"']) {
      expect(launch).toContain(shared);
      expect(stop).toContain(shared);
    }
  });
});

describe('saved SSH password hint', () => {
  it('shows only the ends of a password so a mistyped one is recognisable', () => {
    const masked = maskSecret('Correct-Horse-9');
    expect(masked.startsWith('C')).toBe(true);
    expect(masked.endsWith('-9')).toBe(true);
    expect(masked).not.toContain('orrect');
  });

  it('hides the length, so the mask never grows with the secret', () => {
    expect(maskSecret('Correct-Horse-9')).toHaveLength(maskSecret('Correct-Horse-Battery-Staple-9').length);
  });

  it('masks a short secret completely, where the ends would be most of it', () => {
    expect(maskSecret('abcdefgh')).toBe('*****');
    expect(maskSecret('')).toBe('*****');
  });
});

describe('remote Core environment', () => {
  it('exports the trial broker URL before starting the Core, and only when one is given', () => {
    // The remote Core inherits nothing from the desktop launcher, so dreamcore keeps the
    // trial-key endpoint closed and the remote window reports the trial as unavailable.
    const lines = launch.split('\n').map((line) => line.trim());
    const exported = lines.findIndex((line) => line.includes('export DREAM_TRIAL_BROKER_URL'));
    expect(exported).toBeGreaterThan(-1);
    expect(lines[exported]).toContain('if [ -n "$trial_broker" ]');
    expect(exported).toBeLessThan(lines.findIndex((line) => line.startsWith('nohup "$binary"')));
  });
});

describe('remote project directory checks', () => {
  it('aborts both probe and launch on any failed directory check before starting a service', () => {
    for (const [script, path] of [
      [probe, '$3'],
      [launch, '$directory'],
    ]) {
      const guard = 'test -d "' + path + '" && test -r "' + path + '" && test -x "' + path + '" || exit 1';
      expect(script).toContain(guard);
      expect(script.split(guard)[0]).not.toContain('mkdir -p');
    }
  });
});

describe('launching over a stale previous-version Core', () => {
  // Like stopping, this runs on the host, so the checks that keep it from killing the
  // wrong process are asserted on the script itself; the behaviour is verified on a real host.
  const lines = launch.split('\n').map((line) => line.trim());
  const indexOf = (needle: string) => lines.findIndex((line) => line.includes(needle));

  it('stops a stale previous-version Core before starting its replacement', () => {
    // A version bump orphans the previous Core outside any pid file, and the data
    // directory instance guard it holds makes every later connection fail at start.
    const call = lines.findIndex((line) => line === 'stop_stale_peer');
    expect(call).toBeGreaterThan(indexOf('= "$binary"; then exit 1; fi'));
    expect(call).toBeLessThan(lines.findIndex((line) => line.startsWith('nohup "$binary"')));
  });

  it('sweeps only managed release binaries serving this workspace’s data directory', () => {
    const start = lines.findIndex((line) => line.includes('stop_stale_peer() {'));
    const body = lines.slice(start, lines.indexOf('}', start)).join('\n');
    expect(body).toContain('$HOME/.local/share/one-work/remote-releases/');
    expect(body).toContain('grep -Fxq -- "$root/data"');
    expect(body).toContain('kill -9');
  });
});

describe('copying model providers into a remote workspace', () => {
  const local = [
    { id: 'own', platform: 'openai', name: 'Mine', base_url: 'https://api.example', api_key: 'sk-real' },
    { id: 'company', platform: 'openai', name: 'Channel', api_key: 'token', managed_by: 'enterprise' },
    { id: 'broken', platform: 'openai', name: 'Lost', api_key: 'cipher', key_status: 'unrecoverable' },
  ];

  it('leaves a company-provisioned channel behind', () => {
    // Its key is a revocable token issued to this client, and the remote host is not
    // enrolled in that company, so copying it would leak a company credential.
    expect(providersToCopy(local, []).map((provider) => provider.id)).not.toContain('company');
  });

  it('skips a provider whose stored key could not be decrypted', () => {
    expect(providersToCopy(local, []).map((provider) => provider.id)).not.toContain('broken');
  });

  it('copies the user’s own provider', () => {
    expect(providersToCopy(local, []).map((provider) => provider.id)).toEqual(['own']);
  });

  it('never overwrites what the remote already has', () => {
    expect(providersToCopy(local, [{ id: 'own' }])).toEqual([]);
  });

  it('sends the key and the per-model settings, not the read-only status fields', () => {
    const payload = providerPayload({
      ...local[0],
      models: ['gpt-x'],
      model_settings: { 'gpt-x': { temperature: 1 } },
      key_status: 'ok',
      created_at: 1,
    });
    expect(payload.api_key).toBe('sk-real');
    expect(payload.models).toEqual(['gpt-x']);
    expect(payload.model_settings).toEqual({ 'gpt-x': { temperature: 1 } });
    expect(payload).not.toHaveProperty('key_status');
    expect(payload).not.toHaveProperty('created_at');
  });
});

describe('the request that copies a provider', () => {
  const provider = { id: 'own', platform: 'openai', name: 'Mine', base_url: 'https://api.example', api_key: 'sk' };
  const envelope = (data: unknown) =>
    ({ ok: true, json: async () => ({ success: true, data }), body: undefined }) as unknown as Response;

  it('carries the CSRF token the Core requires for a state change', async () => {
    // Without the header the Core answers 403 CSRF_INVALID and the remote stays empty.
    const calls: RequestInit[] = [];
    const remoteFetch = vi.fn(async (_url: string, options?: RequestInit) => {
      if (options?.method === 'POST') {
        calls.push(options);
        return { ok: true, body: undefined } as unknown as Response;
      }
      return envelope([]);
    });
    // syncModelProviders reads this machine's providers off the co-located Core.
    vi.stubGlobal('__backendPort', 1234);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => envelope([provider]))
    );
    const { syncModelProviders } = await import('../../packages/desktop/src/process/services/remoteworkspace/models');
    const result = await syncModelProviders(remoteFetch, 'http://127.0.0.1:1', AbortSignal.timeout(5_000), 'tok3n');
    expect(result.copied).toBe(1);
    expect(calls).toHaveLength(1);
    expect((calls[0].headers as Record<string, string>)['x-csrf-token']).toBe('tok3n');
  });
});

describe('what the host reports about itself', () => {
  const probeOutput = (lines: string[]) => lines.join('\n');

  it('reads the hostname and the account the connection resolved to', () => {
    const runtime = parseRuntime(
      probeOutput([
        'x86_64-unknown-linux-gnu',
        'glibc 2.35',
        'ubuntu:22.04',
        'VM-0-7-centos',
        'root',
        'f43a0ba084b4f4a5d96ab0382afe7b7b',
        'v0.1.113',
      ])
    );
    expect(runtime.hostname).toBe('VM-0-7-centos');
    expect(runtime.user).toBe('root');
    expect(runtime.deviceId).toBe('f43a0ba084b4f4a5d96ab0382afe7b7b');
    expect(runtime.installed).toEqual(['v0.1.113']);
  });

  it('drops a name the host did not report plainly, rather than rendering it', () => {
    const runtime = parseRuntime(
      probeOutput([
        'x86_64-unknown-linux-gnu',
        'glibc 2.35',
        'ubuntu:22.04',
        'a b; rm -rf /',
        '',
        'not-a-digest',
        'v0.1.113',
      ])
    );
    expect(runtime.hostname).toBeUndefined();
    expect(runtime.user).toBeUndefined();
    expect(runtime.deviceId).toBeUndefined();
    expect(runtime.installed).toEqual(['v0.1.113']);
  });
});

describe('reinstalling the remote service', () => {
  it('refuses a version that could escape the releases directory', () => {
    expect(uninstall).toContain('case "$version" in */*|.|..|"") exit 1 ;; esac');
  });

  it('takes the install lock and removes only the release, never the workspace data', () => {
    expect(uninstall).toContain('flock -w 30 9');
    expect(uninstall).toContain('rm -rf -- "$release"');
    expect(uninstall).not.toContain('"$root"');
  });
});

describe('grouping saved connections into devices', () => {
  const facts = { deviceId: 'f43a0ba084b4f4a5d96ab0382afe7b7b' };

  it('treats an SSH alias and the address it resolves to as one machine', () => {
    // They were two cards before: the id the host derives for itself is the only thing
    // that holds across two spellings of the same destination.
    const alias = { id: 'a', target: 'onework-62', directory: '/root/backup', device: facts };
    const address = { id: 'b', target: '62.234.93.202', port: 22, directory: '/root/other', device: facts };
    expect(deviceKey(alias)).toBe(deviceKey(address));
  });

  it('ignores the reported id for WSL and Docker, which are addressed by a local name', () => {
    // A container's machine-id usually comes from its image or is minted per container,
    // so grouping on it would split the card in two on every rebuild.
    const container = { id: 'a', kind: 'docker' as const, target: 'web', directory: '/x', device: facts };
    const other = { id: 'b', kind: 'docker' as const, target: 'api', directory: '/x', device: facts };
    expect(deviceKey(container)).not.toBe(deviceKey(other));
    const distro = { id: 'c', kind: 'wsl' as const, target: 'Ubuntu', directory: '/x', device: facts };
    expect(deviceKey(distro)).not.toBe(deviceKey({ ...distro, id: 'd', target: 'Debian' }));
  });

  it('falls back to the address when the host never reported an id', () => {
    expect(deviceKey({ id: 'a', target: 'host-a', directory: '/x' })).not.toBe(
      deviceKey({ id: 'b', target: 'host-b', directory: '/x' })
    );
  });

  it('keeps different ports apart as separate connections to one device', () => {
    const base = { id: 'a', target: 'h', directory: '/x', device: facts };
    expect(connectionKey(base)).not.toBe(connectionKey({ ...base, port: 2222 }));
  });
});

describe('choosing what to reconnect at start', () => {
  const now = 1_700_000_000_000;
  const day = 24 * 60 * 60 * 1000;
  const withSuccess = (id: string, at: number, extra = {}) => ({
    id,
    target: 'h-' + id,
    directory: '/x',
    recentLog: [{ at, result: 'success' as const }],
    ...extra,
  });

  it('skips a device that has not connected within the window', () => {
    const profiles = [withSuccess('fresh', now - day), withSuccess('stale', now - 8 * day)];
    expect(reconnectable(profiles, () => true, now).map((p) => p.id)).toEqual(['fresh']);
  });

  it('skips a password connection with no saved secret, rather than prompting at launch', () => {
    const profiles = [withSuccess('needs-typing', now - day, { authentication: 'password' })];
    expect(reconnectable(profiles, () => false, now)).toEqual([]);
    expect(reconnectable(profiles, () => true, now).map((p) => p.id)).toEqual(['needs-typing']);
  });

  it('never reopens a connection that only ever failed', () => {
    const profiles = [{ id: 'x', target: 'h', directory: '/x', recentLog: [{ at: now, result: 'probe' as const }] }];
    expect(reconnectable(profiles, () => true, now)).toEqual([]);
  });

  it('opens one project per device, the most recent one', () => {
    const older = { ...withSuccess('old', now - 2 * day), target: 'same' };
    const newer = { ...withSuccess('new', now - day), target: 'same' };
    expect(reconnectable([older, newer], () => true, now).map((p) => p.id)).toEqual(['new']);
  });
});

/** These modules persist through the renderer's localStorage, which node does not have. */
function stubLocalStorage() {
  const store = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => void store.set(key, value),
    removeItem: (key: string) => void store.delete(key),
  });
}

describe('running the reconnect pass only once', () => {
  it('does nothing on a second call, however often its caller is mounted', async () => {
    // The caller lives in the sidebar, which unmounts every time it is collapsed; without
    // the guard, collapsing and reopening it fires another round of SSH connections.
    stubLocalStorage();
    resetReconnectOnStart();
    localStorage.setItem('onework.remoteWorkspacePreferences', JSON.stringify({ reconnectOnStart: true }));
    const savedSshCredentialHint = vi.fn(async () => null);
    const connect = vi.fn(async () => ({ ok: false as const, reason: 'probe' as const }));
    vi.stubGlobal('window', {
      ...globalThis.window,
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => true,
      remoteWorkspace: { savedSshCredentialHint, connect, onProgress: () => () => {} },
    });
    localStorage.setItem(
      'onework.remoteWorkspaces',
      JSON.stringify([{ id: 'a', target: 'h', directory: '/x', recentLog: [{ at: Date.now(), result: 'success' }] }])
    );
    await reconnectOnStart();
    expect(connect).toHaveBeenCalledTimes(1);
    await reconnectOnStart();
    expect(connect).toHaveBeenCalledTimes(1);
    resetReconnectOnStart();
  });
});

describe('remembering which device cards are open', () => {
  it('keeps only the choices a person actually made', () => {
    stubLocalStorage();
    localStorage.setItem(
      'onework.remoteWorkspacePreferences',
      JSON.stringify({ expandedDevices: { 'id:a': true, 'id:b': false, 'id:junk': 'yes' } })
    );
    // A device nobody touched has no entry, so it still follows the connected default.
    expect(readRemotePreferences().expandedDevices).toEqual({ 'id:a': true, 'id:b': false });
    localStorage.removeItem('onework.remoteWorkspacePreferences');
  });

  it('survives a preferences blob that is not an object', () => {
    stubLocalStorage();
    localStorage.setItem('onework.remoteWorkspacePreferences', '"nonsense"');
    expect(readRemotePreferences().expandedDevices).toEqual({});
    expect(readRemotePreferences().reconnectOnStart).toBe(false);
    localStorage.removeItem('onework.remoteWorkspacePreferences');
  });
});
