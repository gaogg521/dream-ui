import { app, dialog, type BrowserWindow } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { pipeline } from 'node:stream/promises';
import { load } from 'js-yaml';
import { gt, valid } from 'semver';
import { verifyWindowsUpdate } from './verifyWindowsUpdate';
import { CDN_UPDATE_BASE_URLS } from './updateFeed';

type Policy = { version: string; previous?: string; autoInstall: boolean };
export function nextPolicy(last: Partial<Policy>, version: string): Policy {
  const previous = last.version === version ? last.previous : last.version;
  const downgrade = !!(last.version && valid(last.version) && gt(last.version, version));
  return {
    version,
    previous: previous && valid(previous) && gt(version, previous) ? previous : undefined,
    autoInstall: !downgrade && last.autoInstall !== false,
  };
}
export function updatesDir() {
  return path.join(app.getPath('userData'), 'Updates');
}
const settings = () => path.join(updatesDir(), 'preferences.json');
let policy: Policy | undefined;
let applyInstall: ((enabled: boolean) => void) | undefined;
let suspended = false;
function persist(value: Policy) {
  fs.mkdirSync(updatesDir(), { recursive: true });
  const tmp = settings() + '.' + randomUUID();
  fs.writeFileSync(tmp, JSON.stringify(value), { flag: 'wx' });
  fs.renameSync(tmp, settings());
  policy = value;
}
const installerName = (version: string) => 'One-Work-' + version + '-win-' + process.arch + '.exe';

// NSIS leaves its completed download in pending. Move it before the updater
// clears that directory on the next download. Never execute it without verification.
function archiveInstalled(last: Partial<Policy>, next: Policy) {
  if (!app.isPackaged) return;
  const name = installerName(next.version);
  const pending = path.join(updatesDir(), 'pending', name);
  const archive = path.join(updatesDir(), name);
  try {
    if (fs.lstatSync(pending, { throwIfNoEntry: false })?.isFile() && !fs.existsSync(archive))
      fs.renameSync(pending, archive);
    if (last.previous && valid(last.previous) && last.previous !== next.previous && last.previous !== next.version) {
      const stale = path.join(updatesDir(), installerName(last.previous));
      if (fs.lstatSync(stale, { throwIfNoEntry: false })?.isFile()) fs.unlinkSync(stale);
    }
  } catch (error) {
    console.warn('[update] Installer archive unavailable', error);
  }
}
export function updatePolicy() {
  if (!policy) {
    const last = fs.existsSync(settings()) ? JSON.parse(fs.readFileSync(settings(), 'utf8')) : {};
    const next = nextPolicy(last, app.getVersion());
    persist(next);
    archiveInstalled(last, next);
  }
  return { ...policy!, folder: updatesDir() };
}
export function bindInstallPreference(apply: (enabled: boolean) => void) {
  applyInstall = apply;
  try {
    apply(!suspended && updatePolicy().autoInstall);
  } catch (error) {
    apply(false);
    console.warn('[update] Invalid settings', error);
  }
}
export function suspendInstall() {
  suspended = true;
  applyInstall?.(false);
}
export function changeInstall(enabled: boolean) {
  const { version, previous } = updatePolicy();
  persist({ version, previous, autoInstall: enabled });
  applyInstall?.(!suspended && enabled);
  return updatePolicy();
}

async function rollbackInstaller(version: string) {
  const config = load(fs.readFileSync(path.join(process.resourcesPath, 'app-update.yml'), 'utf8')) as {
    publisherName?: string | string[];
  };
  const names = [config.publisherName ?? []].flat().filter(Boolean);
  if (!names.length) throw Error('Missing publisher');
  const name = installerName(version);
  const file = path.join(updatesDir(), name);
  if (fs.existsSync(file) && (await verifyWindowsUpdate(names, file, version)) === null) return file;
  // Only fetch the recorded previous version, never a renderer-provided path or URL.
  for (const base of CDN_UPDATE_BASE_URLS) {
    const tmp = path.join(updatesDir(), randomUUID() + '.exe');
    try {
      const response = await fetch(base + '/' + version + '/' + name, {
        redirect: 'error',
        signal: AbortSignal.timeout(900000),
      });
      if (!response.ok || !response.body) throw Error('HTTP ' + response.status);
      const reader = response.body.getReader();
      async function* chunks() {
        while (true) {
          const { done, value } = await reader.read();
          if (done) return;
          yield value;
        }
      }
      await pipeline(chunks(), fs.createWriteStream(tmp, { flags: 'wx' }));
      const failure = await verifyWindowsUpdate(names, tmp, version);
      if (failure) throw Error(failure);
      await fs.promises.rename(tmp, file);
      return file;
    } catch (error) {
      console.warn('[update] Cannot prepare previous installer', error);
    } finally {
      await fs.promises.rm(tmp, { force: true });
    }
  }
  throw Error('No verified previous installer');
}

export async function rollback(host: BrowserWindow) {
  const { previous, autoInstall } = updatePolicy();
  if (!previous) throw Error('Rollback unavailable');
  const zh = app.getLocale().startsWith('zh');
  const confirm = await dialog.showMessageBox(host, {
    type: 'warning',
    defaultId: 0,
    cancelId: 0,
    buttons: zh ? ['取消', '确认回滚'] : ['Cancel', 'Roll back'],
    message: (zh ? '回滚到上一版本 ' : 'Roll back to ') + previous + '?',
    detail: zh
      ? '请先保存工作并备份数据。优先使用本地安装包，缺失时从官方源下载，校验通过后退出并安装。仅回滚应用，不还原数据库，旧版可能无法读取新数据。自动安装将关闭。'
      : 'Save your work and back up first. The installer will be downloaded if needed, verified and run on exit. Data is not rolled back and may be incompatible. Automatic installation will be disabled.',
  });
  if (confirm.response !== 1) return;
  if (!app.isPackaged || process.env.DREAM_E2E_TEST === '1') throw Error('Rollback unavailable in development');
  // A normal exit while fetching the previous installer must not install
  // the version the user is trying to leave.
  applyInstall?.(false);
  let file: string;
  try {
    file = await rollbackInstaller(previous);
  } catch (error) {
    applyInstall?.(!suspended && autoInstall);
    throw error;
  }
  if (host.isDestroyed() || suspended) {
    applyInstall?.(!suspended && autoInstall);
    throw Error('Application state changed');
  }
  changeInstall(false);
  try {
    const child = spawn(file, ['--updated', '--force-run'], { cwd: updatesDir(), detached: true, stdio: 'ignore' });
    await once(child, 'spawn');
    child.unref();
  } catch (error) {
    changeInstall(autoInstall);
    throw error;
  }
  suspendInstall();
  app.quit();
}
