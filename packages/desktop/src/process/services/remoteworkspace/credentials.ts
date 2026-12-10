import { app, safeStorage } from 'electron';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import type { RemoteWorkspaceProfile } from '@/common/types/remoteWorkspace';
import { validateProfile } from './ssh';

function location(profile: RemoteWorkspaceProfile) {
  validateProfile(profile);
  if (profile.kind && profile.kind !== 'ssh') throw new Error('Expected an SSH profile');
  const directory = path.join(app.getPath('userData'), 'remote-ssh-credentials');
  const file = path.join(directory, profile.id + '.enc');
  const binding = JSON.stringify([profile.target, profile.port, profile.authentication ?? 'key']);
  return { directory, file, binding };
}

function available() {
  return (
    safeStorage.isEncryptionAvailable() &&
    (process.platform !== 'linux' || safeStorage.getSelectedStorageBackend() !== 'basic_text')
  );
}

/**
 * A saved secret shown as its first and last characters only, so somebody can tell which
 * password is on file without revealing it. The middle is a fixed run of stars rather
 * than one star per character, so the length stays hidden too. Anything short enough that
 * the ends would give most of it away is masked completely.
 */
export function maskSecret(secret: string): string {
  const visibleEnds = 3;
  if (secret.length < visibleEnds * 3) return '*'.repeat(5);
  return secret[0] + '*'.repeat(5) + secret.slice(-2);
}

export async function loadSshCredential(profile: RemoteWorkspaceProfile): Promise<string | undefined> {
  try {
    if (!available()) return undefined;
    const { file, binding } = location(profile);
    const saved = JSON.parse(safeStorage.decryptString(await readFile(file)));
    if (saved.binding === binding && typeof saved.secret === 'string') return saved.secret;
  } catch {
    // Missing or inaccessible credentials require user input.
  }
}

export async function saveSshCredential(profile: RemoteWorkspaceProfile, secret: string): Promise<boolean> {
  try {
    if (!available() || typeof secret !== 'string' || secret.length === 0 || secret.length > 4096) return false;
    const { directory, file, binding } = location(profile);
    const encrypted = safeStorage.encryptString(JSON.stringify({ binding, secret }));
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const temporary = file + '.' + randomUUID();
    try {
      await writeFile(temporary, encrypted, { flag: 'wx', mode: 0o600 });
      await rename(temporary, file);
    } finally {
      await rm(temporary, { force: true }).catch(() => {});
    }
    return true;
  } catch {
    return false;
  }
}

export async function forgetSshCredential(profile: RemoteWorkspaceProfile): Promise<void> {
  try {
    await rm(location(profile).file, { force: true });
  } catch {
    // An invalid profile or inaccessible credential can't be removed here.
  }
}
