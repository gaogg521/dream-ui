import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseKnownKeys } from '../../packages/desktop/src/process/services/remoteworkspace/password';
import { downloadCore, validateProfile } from '../../packages/desktop/src/process/services/remoteworkspace/ssh';
import type { RemoteWorkspaceProfile } from '../../packages/desktop/src/common/types/remoteWorkspace';

const profile: RemoteWorkspaceProfile = {
  id: '12345678-1234-4321-a323-123456789abc',
  target: 'builder@host.example',
  directory: "/home/builder/team's project",
  port: 2222,
  identityFile: 'C:\\Users\\builder\\.ssh\\id_ed25519',
};

describe('remote workspace profile', () => {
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
    { authentication: 'password', identityFile: 'another-key' },
  ])('rejects an invalid connection input %j', (changes) => {
    expect(() => validateProfile({ ...profile, ...changes } as RemoteWorkspaceProfile)).toThrow();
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

  it('rejects a corrupt archive', async () => {
    mockRelease('0'.repeat(64));
    await expect(downloadCore(version, target, new AbortController().signal)).rejects.toThrow('checksum mismatch');
  });

  it('rejects an unrecognized release target before any network request', async () => {
    const fetcher = vi.fn();
    vi.stubGlobal('fetch', fetcher);
    await expect(downloadCore(version, '../unexpected', new AbortController().signal)).rejects.toThrow();
    expect(fetcher).not.toHaveBeenCalled();
  });
});
