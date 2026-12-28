import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import type { BrowserWindow } from 'electron';

const mocks = vi.hoisted(() => ({ dir: '', quit: vi.fn(), confirm: vi.fn(), verify: vi.fn(), spawn: vi.fn() }));
vi.mock('electron', () => ({
  app: {
    isPackaged: true,
    getVersion: () => '3.0.26',
    getPath: () => mocks.dir,
    getLocale: () => 'zh-CN',
    quit: mocks.quit,
  },
  dialog: { showMessageBox: mocks.confirm },
}));
vi.mock('node:child_process', () => ({ spawn: mocks.spawn }));
vi.mock('@/process/services/verifyWindowsUpdate', () => ({ verifyWindowsUpdate: mocks.verify }));
vi.mock('@/process/services/updateFeed', () => ({ CDN_UPDATE_BASE_URLS: ['https://updates.invalid/releases'] }));
const host = { isDestroyed: () => false } as BrowserWindow;
const name = (version: string) => 'One-Work-' + version + '-win-' + process.arch + '.exe';
const resources = process.resourcesPath;
beforeEach(() => {
  vi.resetModules();
  vi.resetAllMocks();
  mocks.dir = fs.mkdtempSync(path.join(os.tmpdir(), 'one-rollback-'));
  Object.defineProperty(process, 'resourcesPath', { value: mocks.dir, configurable: true });
  fs.writeFileSync(path.join(mocks.dir, 'app-update.yml'), 'publisherName: [Publisher]');
  const dir = path.join(mocks.dir, 'Updates');
  fs.mkdirSync(path.join(dir, 'pending'), { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'preferences.json'),
    JSON.stringify({ version: '3.0.25', previous: '3.0.24', autoInstall: true })
  );
  fs.writeFileSync(path.join(dir, 'pending', name('3.0.26')), 'current');
  fs.writeFileSync(path.join(dir, name('3.0.25')), 'previous');
  mocks.confirm.mockResolvedValue({ response: 1 });
  mocks.verify.mockResolvedValue(null);
  mocks.spawn.mockImplementation(() => {
    const child = Object.assign(new EventEmitter(), { unref: vi.fn() });
    queueMicrotask(() => child.emit('spawn'));
    return child;
  });
  vi.stubGlobal(
    'fetch',
    vi.fn().mockImplementation(async () => new Response('download'))
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  Object.defineProperty(process, 'resourcesPath', { value: resources, configurable: true });
  fs.rmSync(mocks.dir, { recursive: true, force: true });
});
describe('Windows rollback', () => {
  it('archives current, checks local previous build and disables automatic upgrade', async () => {
    const { rollback, updatePolicy, updatesDir } = await import('@/process/services/windowsUpdates');
    await rollback(host);
    expect(fs.readFileSync(path.join(updatesDir(), name('3.0.26')), 'utf8')).toBe('current');
    const file = path.join(updatesDir(), name('3.0.25'));
    expect(mocks.verify).toHaveBeenCalledWith(['Publisher'], file, '3.0.25');
    expect(fetch).not.toHaveBeenCalled();
    expect(mocks.spawn).toHaveBeenCalledWith(file, ['--updated', '--force-run'], expect.anything());
    expect(updatePolicy().autoInstall).toBe(false);
    expect(mocks.quit).toHaveBeenCalledOnce();
  });
  it('never launches an invalid local or downloaded installer', async () => {
    const { rollback, updatePolicy } = await import('@/process/services/windowsUpdates');
    mocks.verify.mockResolvedValue('invalid');
    await expect(rollback(host)).rejects.toThrow(/verified/);
    expect(fetch).toHaveBeenCalledOnce();
    expect(mocks.verify).toHaveBeenCalledTimes(2);
    expect(mocks.spawn).not.toHaveBeenCalled();
    expect(updatePolicy().autoInstall).toBe(true);
  });
  it('downloads only the recorded version when missing', async () => {
    const { rollback, updatesDir } = await import('@/process/services/windowsUpdates');
    fs.unlinkSync(path.join(updatesDir(), name('3.0.25')));
    await rollback(host);
    expect(fetch).toHaveBeenCalledWith(
      'https://updates.invalid/releases/3.0.25/' + name('3.0.25'),
      expect.objectContaining({ redirect: 'error' })
    );
    expect(mocks.spawn).toHaveBeenCalledOnce();
  });
  it('allows cancellation before any installer access', async () => {
    const { rollback } = await import('@/process/services/windowsUpdates');
    mocks.confirm.mockResolvedValue({ response: 0 });
    await rollback(host);
    expect(mocks.verify).not.toHaveBeenCalled();
    expect(mocks.spawn).not.toHaveBeenCalled();
  });
});
