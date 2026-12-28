/**
 * Copyright 2026 One Work
 */

import { execFileSync } from 'child_process';
import * as crypto from 'crypto';
import * as fs from 'fs/promises';
import { readFileSync } from 'node:fs';
import * as os from 'os';
import type { BrowserWindow } from 'electron';
import { app, session, shell, webContents } from 'electron';
import { registerDownloadOwner, trackBrowserDownloads } from '@process/utils/browserDownloads';
import { ipcBridge } from '@/common';
import { resolveBrowserPartition } from '@process/utils/browserPartition';
import { ProcessConfig } from '@process/utils/initStorage';
import { getZoomFactor, setZoomFactor } from '@process/utils/zoom';
import { getCdpStatus, updateCdpConfig } from '@process/utils/configureChromium';
import { getCdpBridgeHandle } from '@process/utils/cdpBridgeRegistry';
import { getGpuStatus, setGpuUserOverride } from '@process/utils/gpuRecovery';
import { setGovernanceEndpoint } from '@process/services/governanceEndpoint';
import * as path from 'path';
import { initApplicationBridgeCore } from './applicationBridgeCore';
import type {
  IExtractRagFileResult,
  IReadTextFilesResult,
  IRuntimeNodeIdentity,
  IStartOnBootStatus,
} from '@/common/adapter/ipcBridge';
import { restartApplication } from './restartApplication';
import { extractTextFromFile, extractTextFromUrl } from '@process/utils/documentTextExtraction';

/** Largest original the knowledge library keeps (the backend enforces the same cap). */
const RAG_SOURCE_LIMIT_BYTES = 100 * 1024 * 1024;
/** Largest slice of an original returned per call. */
const RAG_SOURCE_CHUNK_BYTES = 8 * 1024 * 1024;

const RUNTIME_MACHINE_ID_KEY = 'runtime.machineId';
let governanceEndpointRevision = 0;

/**
 * The identifier this machine reports itself under in the enterprise runtime
 * roster, persisted so restarts and re-logins do not produce a new node.
 *
 * Prefer something the OS keeps per machine, and fall back to a UUID.
 *
 * A per-install UUID is stable for one installation and nothing wider, so the
 * same physical computer shows up once per profile, per reinstall, per moved
 * data directory — one audited machine, several rows, and blocking one of them
 * leaves the others running. Reading the OS value collapses those into one
 * node for every install made from here on.
 *
 * Deliberately not retroactive: an install that already persisted a UUID keeps
 * it. Re-deriving would re-register every existing client under a new id at
 * once, which is the same duplication this is meant to remove, applied to
 * everybody on upgrade day.
 */
async function getOrCreateMachineId(): Promise<string> {
  const existing = await ProcessConfig.get(RUNTIME_MACHINE_ID_KEY);
  if (typeof existing === 'string' && existing) {
    return existing;
  }
  const id = readPlatformMachineId() ?? crypto.randomUUID();
  await ProcessConfig.set(RUNTIME_MACHINE_ID_KEY, id);
  return id;
}

/**
 * The OS's own per-machine identifier, or `null` when it cannot be read.
 *
 * Each of these is the platform's conventional answer and is stable across
 * reinstalls of this app. Read synchronously at first use only, and every
 * failure mode — missing file, absent registry key, unexpected output, a
 * platform not listed here — returns `null` so the caller falls back to a UUID
 * rather than reporting a shared or empty id.
 */
function readPlatformMachineId(): string | null {
  try {
    if (process.platform === 'win32') {
      // Backslashes MUST be escaped. Written as a single-quoted
      // 'HKLM\SOFTWARE\...' this collapses to 'HKLMSOFTWARE...' — JS drops the
      // backslash for every escape it does not recognise — so `reg query` was
      // handed a key that cannot exist, threw, and every Windows install fell
      // through to the random-UUID branch. That is the exact duplication this
      // function was added to remove, so the failure was invisible: an id was
      // always produced, just never a stable one.
      const registryKey = 'HKLM\\SOFTWARE\\Microsoft\\Cryptography';
      const out = execFileSync('reg', ['query', registryKey, '/v', 'MachineGuid', '/reg:64'], {
        encoding: 'utf8',
        timeout: 3000,
        windowsHide: true,
      });
      return /MachineGuid\s+REG_SZ\s+(\S+)/i.exec(out)?.[1] ?? null;
    }
    if (process.platform === 'darwin') {
      const out = execFileSync('ioreg', ['-rd1', '-c', 'IOPlatformExpertDevice'], {
        encoding: 'utf8',
        timeout: 3000,
      });
      return /"IOPlatformUUID"\s*=\s*"([^"]+)"/.exec(out)?.[1] ?? null;
    }
    if (process.platform === 'linux') {
      for (const path of ['/etc/machine-id', '/var/lib/dbus/machine-id']) {
        try {
          const value = readFileSync(path, 'utf8').trim();
          if (value) return value;
        } catch {
          // Try the next well-known location.
        }
      }
    }
  } catch {
    // Any failure means "no stable id available here" — never fatal.
  }
  return null;
}

/** Every non-internal IPv4 address across all network interfaces. */
function listIpAddresses(): string[] {
  const nets = os.networkInterfaces();
  const addresses: string[] = [];
  for (const netInfo of Object.values(nets)) {
    if (!netInfo) continue;
    for (const net of netInfo) {
      const isIPv4 = net.family === 'IPv4' || (net.family as unknown) === 4;
      if (isIPv4 && !net.internal) {
        addresses.push(net.address);
      }
    }
  }
  return addresses;
}

async function getRuntimeNodeIdentity(): Promise<IRuntimeNodeIdentity> {
  return {
    machineId: await getOrCreateMachineId(),
    hostname: os.hostname(),
    ipAddresses: listIpAddresses(),
  };
}

let mainWindowRef: BrowserWindow | null = null;

const START_ON_BOOT_UNSUPPORTED_MESSAGE = 'Start on boot is only available in packaged macOS and Windows apps.';
export const START_ON_BOOT_WINDOWS_ARG = '--start-on-boot';

const isStartOnBootSupported = (): boolean => {
  return app.isPackaged && (process.platform === 'darwin' || process.platform === 'win32');
};

const getStartOnBootWindowsArgs = (): string[] => [START_ON_BOOT_WINDOWS_ARG];

const getLoginItemSettings = () => {
  return process.platform === 'win32'
    ? app.getLoginItemSettings({ args: getStartOnBootWindowsArgs() })
    : app.getLoginItemSettings();
};

export function wasLaunchedAtLogin(): boolean {
  if (!app.isPackaged) {
    return false;
  }

  if (process.platform === 'darwin') {
    return Boolean(getLoginItemSettings().wasOpenedAtLogin);
  }

  if (process.platform === 'win32') {
    return process.argv.includes(START_ON_BOOT_WINDOWS_ARG);
  }

  return false;
}

export function getStartOnBootStatus(): IStartOnBootStatus {
  if (!isStartOnBootSupported()) {
    return {
      supported: false,
      enabled: false,
      isPackaged: app.isPackaged,
      platform: process.platform,
    };
  }

  const settings = getLoginItemSettings();
  const enabled =
    process.platform === 'win32'
      ? Boolean(settings.openAtLogin || settings.executableWillLaunchAtLogin)
      : Boolean(settings.openAtLogin);

  return {
    supported: true,
    enabled,
    isPackaged: app.isPackaged,
    platform: process.platform,
  };
}

export function setStartOnBootEnabled(enabled: boolean): IStartOnBootStatus {
  const currentStatus = getStartOnBootStatus();
  if (!currentStatus.supported) {
    return currentStatus;
  }

  app.setLoginItemSettings({
    openAtLogin: enabled,
    ...(process.platform === 'win32'
      ? {
          args: getStartOnBootWindowsArgs(),
          enabled: true,
        }
      : {}),
  });

  return getStartOnBootStatus();
}

export function setApplicationMainWindow(win: BrowserWindow): void {
  mainWindowRef = win;
}

export function initApplicationBridge(): void {
  // Platform-agnostic handlers: systemInfo, updateSystemInfo, getPath
  initApplicationBridgeCore();

  const downloads = app
    .whenReady()
    .then(() =>
      trackBrowserDownloads(
        session.fromPartition(resolveBrowserPartition()),
        path.join(app.getPath('userData'), 'browser-downloads.json'),
        (row) => ipcBridge.application.browserDownloadChanged.emit(row)
      )
    );
  ipcBridge.application.browserDownloads.provider(async () => (await downloads).list());
  ipcBridge.application.revealBrowserDownload.provider(async (id) => {
    if (!id) {
      return (await shell.openPath(app.getPath('downloads'))) === '';
    }
    const target = (await downloads).target(id);
    if (!target || !(await fs.stat(target).catch((): null => null))?.isFile()) return false;
    shell.showItemInFolder(target);
    return true;
  });

  ipcBridge.application.restart.provider(async () => {
    // Backend subprocess shutdown is handled by backendManager.stop() in the
    // main window's before-quit hook; agent children are killed transitively
    // when backend exits.
    return restartApplication(app);
  });

  // Keeps every main-process governance caller — the team-knowledge MCP tool
  // and the media spend gate — pointed at whichever backend actually holds the
  // company's data (local, or the remote server in enterprise client mode).
  ipcBridge.application.setGovernanceEndpoint.provider(async (endpoint) => {
    const revision = ++governanceEndpointRevision;
    setGovernanceEndpoint(endpoint ?? null);
    if (endpoint) {
      const machineId = await getOrCreateMachineId();
      if (revision === governanceEndpointRevision) setGovernanceEndpoint({ ...endpoint, machineId });
    }
  });

  ipcBridge.application.isDevToolsOpened.provider(() => {
    if (mainWindowRef && !mainWindowRef.isDestroyed()) {
      return Promise.resolve(mainWindowRef.webContents.isDevToolsOpened());
    }
    return Promise.resolve(false);
  });

  ipcBridge.application.openDevTools.provider(() => {
    if (mainWindowRef && !mainWindowRef.isDestroyed()) {
      const win = mainWindowRef;
      const wasOpen = win.webContents.isDevToolsOpened();

      if (wasOpen) {
        win.webContents.closeDevTools();
        return Promise.resolve(false);
      } else {
        return new Promise((resolve) => {
          const onOpened = () => {
            win.webContents.off('devtools-opened', onOpened);
            resolve(true);
          };

          win.webContents.once('devtools-opened', onOpened);
          win.webContents.openDevTools();

          setTimeout(() => {
            win.webContents.off('devtools-opened', onOpened);
            if (win.isDestroyed()) {
              resolve(false);
              return;
            }
            resolve(win.webContents.isDevToolsOpened());
          }, 500);
        });
      }
    }
    return Promise.resolve(false);
  });

  ipcBridge.application.getZoomFactor.provider(() => Promise.resolve(getZoomFactor()));

  ipcBridge.application.setZoomFactor.provider(async ({ factor }) => {
    const updatedFactor = setZoomFactor(factor);
    try {
      await ProcessConfig.set('ui.zoomFactor', updatedFactor);
    } catch (error) {
      console.error('[ApplicationBridge] Failed to persist zoom factor:', error);
    }
    return updatedFactor;
  });

  ipcBridge.application.writeRendererLog.provider(async ({ level, tag, message, data }) => {
    const prefix = `[Renderer:${tag}] ${message}`;
    const args = data === undefined ? [prefix] : [prefix, data];
    if (level === 'error') {
      console.error(...args);
    } else if (level === 'warn') {
      console.warn(...args);
    } else if (level === 'debug') {
      console.debug(...args);
    } else {
      console.info(...args);
    }
  });

  // CDP status and configuration
  ipcBridge.application.getCdpStatus.provider(async () => {
    try {
      const status = getCdpStatus();
      // If port is set, CDP is considered enabled (verification is optional)
      return { success: true, data: status };
    } catch (e) {
      return { success: false, msg: e.message || e.toString() };
    }
  });

  ipcBridge.application.updateCdpConfig.provider(async (config) => {
    try {
      const updatedConfig = updateCdpConfig(config);
      return { success: true, data: updatedConfig };
    } catch (e) {
      return { success: false, msg: e.message || e.toString() };
    }
  });

  /**
   * 清空应用内浏览器的登录态与缓存。
   *
   * 登录态是全局共享的（所有 tab、所有项目共用一个 partition），所以这里是唯一
   * 的"退出全部网站"入口。已打开的浏览器 tab 需要刷新后才会体现，这在设置项的
   * 说明文案里告诉用户。
   *
   * Clear the in-app browser's sign-in state and cache. Sign-in state is globally
   * shared (one partition across all tabs and projects), so this is the only way
   * to sign out everywhere. Already-open browser tabs reflect it after a reload,
   * which the settings copy tells the user.
   */
  ipcBridge.application.clearBrowserData.provider(async (options) => {
    try {
      const browserSession = session.fromPartition(resolveBrowserPartition());
      // clearStorageData 只清 cookie 和各类 storage，不含 HTTP 缓存和认证缓存 ——
      // 而设置里的文案承诺了「清理缓存」，所以三个都要清。
      //
      // clearStorageData covers cookies and storages but neither the HTTP cache nor
      // the HTTP auth cache, and the settings copy promises the cache is cleared.
      if (options && options.cacheOnly) {
        await browserSession.clearCache();
        await browserSession.clearStorageData({ storages: ['cachestorage'] });
        return { success: true };
      }
      await browserSession.clearStorageData();
      await browserSession.clearCache();
      await browserSession.clearAuthCache();
      return { success: true };
    } catch (e) {
      return { success: false, msg: e instanceof Error ? e.message : String(e) };
    }
  });

  ipcBridge.application.reportBrowserWebContentsId.provider(async ({ webContentsId, owner, active }) => {
    // Only a foreground tab switch may retarget an already attached conversation.
    try {
      const guest = webContents.fromId(webContentsId);
      if (guest && !guest.isDestroyed()) registerDownloadOwner(guest, owner);
      const handle = getCdpBridgeHandle();
      if (!handle) return { success: false, msg: 'Agent browser control is not enabled.' };
      const result = handle.attach(webContentsId, owner, active);
      if (result.ok === false) return { success: false, msg: result.reason };
      return { success: true };
    } catch (e) {
      return { success: false, msg: e instanceof Error ? e.message : String(e) };
    }
  });

  ipcBridge.application.getStartOnBootStatus.provider(async () => {
    try {
      return { success: true, data: getStartOnBootStatus() };
    } catch (e) {
      return { success: false, msg: e.message || e.toString() };
    }
  });

  ipcBridge.application.setStartOnBoot.provider(async ({ enabled }) => {
    try {
      const status = setStartOnBootEnabled(enabled);
      if (!status.supported) {
        return { success: false, msg: START_ON_BOOT_UNSUPPORTED_MESSAGE, data: status };
      }
      return { success: true, data: status };
    } catch (e) {
      return { success: false, msg: e.message || e.toString() };
    }
  });

  ipcBridge.application.getRuntimeNodeIdentity.provider(async () => getRuntimeNodeIdentity());

  const ragExtractionJobs = new Map<string, AbortController>();
  ipcBridge.application.cancelRagExtraction.provider(async ({ jobId }) => {
    ragExtractionJobs.get(jobId)?.abort();
  });

  ipcBridge.application.extractRagDocumentFiles.provider(async ({ filePaths, jobId }) => {
    const controller = new AbortController();
    if (jobId) ragExtractionJobs.set(jobId, controller);
    const results: IExtractRagFileResult[] = [];
    try {
      for (const filePath of filePaths) {
        const fileName = path.basename(filePath);
        let fileSize = 0;
        try {
          fileSize = (await fs.stat(filePath)).size;
          // The original is capped at 100 MiB on upload; parsing a file that can never be stored only burns minutes.
          if (fileSize > RAG_SOURCE_LIMIT_BYTES) throw new Error('File exceeds 100 MiB');
          const extracted = await extractTextFromFile(filePath, controller.signal);
          results.push({ filePath, fileName, fileSize, ...extracted });
        } catch (e) {
          results.push({ filePath, fileName, fileSize, error: e instanceof Error ? e.message : String(e) });
        }
        if (controller.signal.aborted) break;
      }
    } finally {
      if (jobId) ragExtractionJobs.delete(jobId);
    }
    return results;
  });

  ipcBridge.application.readRagSourceChunk.provider(async ({ filePath, offset, length }) => {
    try {
      const handle = await fs.open(filePath, 'r');
      try {
        const { size } = await handle.stat();
        if (size > RAG_SOURCE_LIMIT_BYTES) return { error: 'File exceeds 100 MiB' };
        // Keep each reply far below the bridge's 50 MiB message cap (base64 adds a third).
        const wanted = Math.max(0, Math.min(length, RAG_SOURCE_CHUNK_BYTES, size - offset));
        const buffer = Buffer.alloc(wanted);
        const { bytesRead } = await handle.read(buffer, 0, wanted, offset);
        return {
          name: path.basename(filePath),
          size,
          base64: buffer.subarray(0, bytesRead).toString('base64'),
        };
      } finally {
        await handle.close();
      }
    } catch (e) {
      return { error: e instanceof Error ? e.message : String(e) };
    }
  });

  ipcBridge.application.extractRagDocumentUrl.provider(async ({ url }) => extractTextFromUrl(url));

  ipcBridge.application.readTextFiles.provider(async ({ filePaths }) => {
    const results: IReadTextFilesResult[] = [];
    for (const filePath of filePaths) {
      const fileName = path.basename(filePath);
      try {
        const content = await fs.readFile(filePath, 'utf-8');
        results.push({ filePath, fileName, content });
      } catch (e) {
        results.push({ filePath, fileName, error: e instanceof Error ? e.message : String(e) });
      }
    }
    return results;
  });

  ipcBridge.application.getGpuStatus.provider(async () => {
    try {
      return { success: true, data: getGpuStatus() };
    } catch (e) {
      return { success: false, msg: e.message || e.toString() };
    }
  });

  ipcBridge.application.setGpuOverride.provider(async ({ override }) => {
    try {
      return { success: true, data: setGpuUserOverride(override) };
    } catch (e) {
      return { success: false, msg: e.message || e.toString() };
    }
  });
}
