/**
 * Copyright 2026 One Work
 */

// configureChromium sets app name (dev isolation) and Chromium flags — must run before
// ANY module that calls app.getPath('userData'), because Electron caches the path on first call.
import { defaultProfileDirectory, takeVerifiedMove } from './process/utils/configureChromium';
import { isPackagedTestRun } from './common/platform/runtimeProfile';
import { installGpuCrashHandler } from './process/utils/gpuRecovery';
import { describeUncaughtError } from './process/utils/describeUncaughtError';
import type { UncaughtErrorDiagnostics } from './process/utils/describeUncaughtError';
import { createRendererRecoveryPolicy } from './process/utils/rendererRecovery';
import { captureBackendStartupFailure, initSentry, setSentryDeviceId } from './sentry';

initSentry();

import { setMainLogDirectory } from './process/utils/configureConsoleLog';
import { registerProfileSettings, offerProfileCleanup } from './process/bridge/profileSettings';
import { app, BrowserWindow, ipcMain, nativeImage, powerMonitor, session, shell } from 'electron';
import fixPath from 'fix-path';
import { config as loadDotenvConfig } from 'dotenv';

// Dev-only, opt-in local overrides (DREAM_TRIAL_BROKER_URL and similar) from
// a gitignored `.env` at the repo root — so `bun run dev` doesn't need the
// var re-exported in every shell session. Never touched in a packaged build:
// `resolveTrialBrokerUrl` (web-host/backend-launcher.ts) already injects its
// own production default there, and a stray `.env` in whatever directory a
// packaged install happens to launch from must not silently override it.
// Must run before `startBackendOrExit`/`buildSpawnEnv` read `process.env`.
if (!app.isPackaged) loadDotenvConfig();
import * as fs from 'fs';
import * as path from 'path';
import { resolveBrowserPartition } from '@process/utils/browserPartition';
import { initMainAdapterWithWindow } from './common/adapter/main';
import { ipcBridge } from './common';
import { initializeProcess } from './process';
import { installMediaProtocolHandler, registerMediaProtocolScheme } from '@process/services/mediaProtocol';
import { initMediaBridge, mediaJobRouteDeps } from '@process/bridge/mediaBridge';
import { startBackendOrExit } from './process/startup/backendStartup';
import { assertStartupArchitectureCompatible } from './process/startup/architectureCompatibility';
import { classifyBackendStartupFailure } from './process/startup/backendStartupFailure';
import { installQuitCleanup } from './process/startup/quitCleanup';
import { shouldRegisterBackendStartup } from './process/startup/singleInstanceGating';
import { ProcessConfig, ProcessEnv } from './process/utils/initStorage';
import type { BackendStartupFailureInfo } from './common/types/platform/electron';
import { registerWindowMaximizeListeners } from '@process/bridge';
import { BackendLifecycleManager } from '@dream/web-host';
import { resolveBinaryPath } from '@process/backend';
import './process/bridge/feedbackBridge';
import { wasLaunchedAtLogin } from '@process/bridge/applicationBridge';
import { onLanguageChanged } from './process/bridge/systemSettingsBridge';
import { setInitialLanguage } from '@process/services/i18n';
import { createDevOverlayIcon, DEV_TAG, isDevBuild } from '@process/utils/devBadge';
import { setupApplicationMenu } from './process/utils/appMenu';
import { startWebHost } from '@dream/web-host';
import { registerRemoteWorkspace } from '@process/services/remoteworkspace';
import { initializeZoomFactor, setupZoomForWindow } from './process/utils/zoom';
import { hydrateWindowsProcessPath } from './process/startup/windowsPath';
import { registerWindowsAppUserModelId } from './process/startup/windowsAppUserModelId';
import {
  MIN_WINDOW_WIDTH,
  MIN_WINDOW_HEIGHT,
  attachWindowBoundsPersistence,
  loadSavedWindowBounds,
  resolveInitialBounds,
} from './process/utils/windowBounds';
import {
  clearPendingDeepLinkUrl,
  getPendingDeepLinkUrl,
  handleDeepLinkUrl,
  ACCEPTED_PROTOCOL_SCHEMES,
  isDeepLinkUrl,
  PROTOCOL_SCHEME,
} from './process/utils/deepLink';
import {
  enqueueSecurePackageOpen,
  findSecurePackageArg,
  isSecurePackagePath,
} from './process/bridge/secureExportBridge';
import {
  attachDownloadHandler,
  bindMainWindowReferences,
  showAndFocusMainWindow,
  showOrCreateMainWindow,
} from './process/utils/mainWindowLifecycle';
import {
  loadUserWebUIConfig,
  resolveRemoteAccess,
  resolveWebUIPort,
  restoreDesktopWebUIFromPreferences,
} from './process/utils/webuiConfig';
import {
  createOrUpdateTray,
  destroyTray,
  getCloseToTrayEnabled,
  getIsQuitting,
  refreshTrayMenu,
  setCloseToTrayEnabled,
  setIsQuitting,
} from './process/utils/tray';
import { readCloseToTraySetting } from './process/utils/closeToTraySetting';
import { createMediaRouteDeps, handleMediaHttpRequest } from './process/services/mediaHttpRoute';
import { getMediaJobManager } from './process/services/mediaJob';
import { toMediaJobView } from './process/services/mediaJob/types';
// @ts-expect-error - electron-squirrel-startup doesn't have types
import electronSquirrelStartup from 'electron-squirrel-startup';

// Keep the legacy log location until the profile has been migrated.
setMainLogDirectory((ProcessEnv.getSync('one.dir') ?? ProcessEnv.getSync('aionui.dir'))?.logDir);

// ============ Single Instance Lock ============
// Acquire lock early so the second instance quits before doing unnecessary work.
// When a second instance starts (e.g. from protocol URL), it sends its data
// to the first instance via second-instance event, then quits.
// Privileged schemes must be declared before `app` emits `ready`, so this runs
// at module scope rather than alongside the handler install in handleAppReady.
registerMediaProtocolScheme();

const isE2ETestMode = process.env.DREAM_E2E_TEST === '1';
const isPackagedTestMode = isPackagedTestRun(app.isPackaged);
const skipSingleInstanceLock = isE2ETestMode || process.env.DREAM_MULTI_INSTANCE === '1';
const deepLinkFromArgv = process.argv.find((arg) => isDeepLinkUrl(arg));
/** A `.owenc` file the OS launched this process to open (double-click / Open With). */
const securePackageFromArgv = findSecurePackageArg(process.argv);
/** Profile-lock result — gates backend startup (a lock-losing instance must
 * not spawn a competing dreamcore over the same data directory). */
let gotTheLock = true;

/**
 * Machine-wide rendezvous lock for deep links, keyed by THIS build's protocol
 * scheme instead of the profile directory.
 *
 * The profile lock cannot route a protocol launch in dev: the OS registry
 * launches the app fresh with a bare environment — no DREAM_MULTI_INSTANCE —
 * so `getEnvAwareName` resolves a DIFFERENT profile directory and its profile
 * lock is free. The launched instance then boots a whole second app (own
 * profile, own WebUI) and the deep-link token dies there instead of reaching
 * the running dev instance (observed 2026-09-05: a browser-initiated
 * `dream-dev://sso-callback` spawned a second instance that stopped at the
 * database-version gate while the dev instance never saw the session).
 * The bus lives under appData with a scheme-suffixed fixed name, so a
 * protocol launch finds whichever instance of this build claimed it first,
 * forwards the URL through the normal `second-instance` event, and exits.
 *
 * ⚠︎ This MUST be the FIRST `requestSingleInstanceLock` call in the process:
 * Electron builds its ProcessSingleton on the first call using the userData
 * path at that moment, and every later call returns that cached result — a
 * "take the profile lock now, the bus lock afterwards" sequence silently
 * re-locks the profile instead (measured: the protocol instance booting a
 * full second app because its second, bus-targeted call returned the profile
 * lock's `true`).
 */
function requestDeepLinkBusLock(): boolean {
  const realUserData = app.getPath('userData');
  // requestSingleInstanceLock keys off the CURRENT userData path; point it at
  // a fixed per-scheme directory for the duration of the request only.
  const busDir = path.join(app.getPath('appData'), `one-deeplink-bus-${PROTOCOL_SCHEME}`);
  app.setPath('userData', busDir);
  try {
    return app.requestSingleInstanceLock({ deepLinkUrl: deepLinkFromArgv, securePackagePath: securePackageFromArgv });
  } finally {
    app.setPath('userData', realUserData);
  }
}

const onSecondInstance = (
  _event: unknown,
  argv: string[],
  _workingDirectory: string,
  additionalData: unknown
): void => {
  // Prefer additionalData (reliable on all platforms), fallback to argv scan
  const deepLinkUrl =
    (additionalData as { deepLinkUrl?: string } | undefined)?.deepLinkUrl || argv.find((arg) => isDeepLinkUrl(arg));
  // This path was silent for years — a dropped token looked identical to a
  // browser that never launched. Log the handoff either way.
  console.log('[OneWork] second-instance: deep link', deepLinkUrl ? 'received' : 'absent');
  if (deepLinkUrl) {
    handleDeepLinkUrl(deepLinkUrl);
  }
  const securePackagePath =
    (additionalData as { securePackagePath?: string } | undefined)?.securePackagePath || findSecurePackageArg(argv);
  if (securePackagePath) {
    enqueueSecurePackageOpen(securePackagePath);
  }
  // Focus existing window or recreate one if needed.
  if (isWebUIMode || isResetPasswordMode) {
    return;
  }

  // Skip window creation if app hasn't finished initializing
  if (!appReadyDone) return;

  if (app.isReady()) {
    showOrCreateMainWindow({
      mainWindow,
      createWindow: () => {
        console.log('[OneWork] second-instance received with no active main window, recreating main window');
        createWindow();
      },
    });
  }
};

// Which lock a process takes FIRST is mutually exclusive (see the warning on
// requestDeepLinkBusLock), so the choice is made once, up front — and the
// boundary is the BUILD TYPE, not the launch environment:
//
//  - EVERY dev-build instance claims the bus, whatever env it was started
//    with (plain dev, DREAM_MULTI_INSTANCE, E2E). Keying the bus on the env
//    was tried and regressed: a plain dev runner then never claimed the bus,
//    while the protocol instance — launched by the OS registry with a bare
//    environment, so without DREAM_MULTI_INSTANCE — fell back to the profile
//    branch, found no collision (the runner is on a different profile), and
//    booted a full second app with the token (measured 2026-09-05: bus dir
//    created by the protocol instance, 4→7 electron processes, no session).
//    The registry launch has no MULTI env, so the running instance must hold
//    the bus unconditionally for it to always find a holder.
//  - Packaged builds never touch the bus: the registry launch resolves the
//    SAME profile there (no env-dependent naming), so protocol launch and
//    running instance collide on the profile lock and forward exactly as they
//    did before the bus existed. Production behavior stays byte-identical.
const useDeepLinkBus = !isPackagedTestMode && (!app.isPackaged || skipSingleInstanceLock);

if (useDeepLinkBus) {
  if (requestDeepLinkBusLock()) {
    // Bus owner: the running dev instance (any launch config), or a protocol
    // launch that found the bus free — in which case it IS the app now and
    // its argv deep link flows through the normal pendingDeepLinkUrl path.
    app.on('second-instance', onSecondInstance);
  } else if (deepLinkFromArgv || securePackageFromArgv) {
    // The URL was delivered to the bus holder via additionalData — nothing
    // left to do here. Quit instead of booting a second app that would drop
    // the token into its own (bare-env) profile.
    console.warn('[OneWork] Deep-link bus held by a running instance; forwarding protocol URL and exiting.');
    app.quit();
  }
  // Bus busy + no protocol URL: a deliberate second dev instance. It boots
  // without the handler — deep links belong to the bus holder.
} else if (
  !(gotTheLock = app.requestSingleInstanceLock({
    deepLinkUrl: deepLinkFromArgv,
    securePackagePath: securePackageFromArgv,
  }))
) {
  console.warn('[OneWork] Another instance is already running; current process will exit.');
  app.quit();
} else {
  app.on('second-instance', onSecondInstance);
}

// Align GUI-launched PATH with what local CLIs expect on each desktop OS.
if (process.platform === 'darwin' || process.platform === 'linux') {
  fixPath();

  // Supplement nvm paths that fix-path might miss (nvm is often only in .zshrc, not .zshenv)
  const nvmDir = process.env.NVM_DIR || path.join(process.env.HOME || '', '.nvm');
  const nvmVersionsDir = path.join(nvmDir, 'versions', 'node');
  if (fs.existsSync(nvmVersionsDir)) {
    try {
      const versions = fs.readdirSync(nvmVersionsDir);
      const nvmPaths = versions.map((v) => path.join(nvmVersionsDir, v, 'bin')).filter((p) => fs.existsSync(p));
      if (nvmPaths.length > 0) {
        const currentPath = process.env.PATH || '';
        const missingPaths = nvmPaths.filter((p) => !currentPath.includes(p));
        if (missingPaths.length > 0) {
          process.env.PATH = [...missingPaths, currentPath].join(path.delimiter);
        }
      }
    } catch {
      // Ignore errors when reading nvm directory
    }
  }
} else if (process.platform === 'win32') {
  hydrateWindowsProcessPath();
  registerWindowsAppUserModelId({ app });
}

// Handle Squirrel startup events (Windows installer)
if (electronSquirrelStartup) {
  app.quit();
}

// Global error handlers for main process
// Sentry automatically captures these, but we keep the handlers to prevent Electron's default error dialog.
// Control flow is unchanged — both handlers still swallow the failure and keep the process alive; they only
// log allow-listed attribution first, because a Sentry event for e.g. `read ECONNRESET` otherwise carries
// nothing but Node-internal frames (TCP.onStreamRead) and cannot be traced back to a subsystem (legacy Sentry id AIONUI-128).
process.on('uncaughtException', (error, origin) => {
  logUncaught(describeUncaughtError(error, origin));
});

process.on('unhandledRejection', (reason, _promise) => {
  logUncaught(describeUncaughtError(reason, 'unhandledRejection'));
});

function logUncaught(diagnostics: UncaughtErrorDiagnostics): void {
  try {
    console.error(`[OneWork] ${diagnostics.origin}:`, diagnostics);
  } catch {
    // Logging must never escalate a swallowed error into a fatal one: a throw inside an
    // uncaughtException listener terminates the process, and the log transport itself can
    // fail (e.g. ENOSPC while appending to the daily log file).
  }
}

const hasSwitch = (flag: string) => process.argv.includes(`--${flag}`) || app.commandLine.hasSwitch(flag);
const getSwitchValue = (flag: string): string | undefined => {
  const withEqualsPrefix = `--${flag}=`;
  const equalsArg = process.argv.find((arg) => arg.startsWith(withEqualsPrefix));
  if (equalsArg) {
    return equalsArg.slice(withEqualsPrefix.length);
  }

  const argIndex = process.argv.indexOf(`--${flag}`);
  if (argIndex !== -1) {
    const nextArg = process.argv[argIndex + 1];
    if (nextArg && !nextArg.startsWith('--')) {
      return nextArg;
    }
  }

  const cliValue = app.commandLine.getSwitchValue(flag);
  return cliValue || undefined;
};
const hasCommand = (cmd: string) => process.argv.includes(cmd);

const isWebUIMode = hasSwitch('webui');
const isRemoteMode = hasSwitch('remote');
const isResetPasswordMode = hasCommand('--resetpass');
const isVersionMode = hasCommand('--version') || hasCommand('-v');

// Flag to distinguish intentional quit from unexpected exit in WebUI mode
let isExplicitQuit = false;

// Guard against premature window creation (e.g. macOS 'activate' firing during init).
// The activate event fires on first launch before handleAppReady finishes initializeProcess(),
// causing the renderer to load and compete with initStorage on the serial configFile queue,
// which blocks startup for 100-265 seconds.
let appReadyDone = false;

let mainWindow: BrowserWindow;
if (process.platform === 'win32') registerProfileSettings(defaultProfileDirectory, () => mainWindow);
registerRemoteWorkspace(
  () => mainWindow ?? null,
  path.join(__dirname, '../renderer'),
  app.isPackaged ? undefined : process.env['ELECTRON_RENDERER_URL']
);
const backendManager = new BackendLifecycleManager(
  {
    version: app.getVersion(),
    isPackaged: app.isPackaged,
    resourcesPath: process.resourcesPath,
    userDataPath: app.getPath('userData'),
  },
  resolveBinaryPath
);
let disposeCronResumeListener: (() => void) | null = null;

// Flag tracking whether the backend subprocess started successfully. Read by
// the deferred runBackendMigrations trigger in createWindow().
let backendStartedOk = false;
let repairedSource: string | undefined;
function maybeOfferCleanup() {
  if (!backendStartedOk || !repairedSource || !mainWindow || mainWindow.isDestroyed() || !mainWindow.isVisible())
    return;
  const move = takeVerifiedMove();
  if (move && move.source === repairedSource && move.target === app.getPath('userData')) {
    void offerProfileCleanup(mainWindow, move).catch((error) => console.warn('[profile] cleanup unavailable', error));
  }
}
let backendStartupFailed = false;
let backendStartupFailureInfo: BackendStartupFailureInfo | null = null;
let rendererInitialLanguage: string | null = null;
let backendMigrationsScheduled = false;
let ensureAdminUserPromise: Promise<void> | null = null;

ipcMain.on('get-backend-port', (event) => {
  event.returnValue = backendManager.port;
});

ipcMain.on('get-deep-link-scheme', (event) => {
  event.returnValue = PROTOCOL_SCHEME;
});

ipcMain.on('get-browser-partition', (event) => {
  event.returnValue = resolveBrowserPartition();
});

ipcMain.on('get-initial-language', (event) => {
  event.returnValue = rendererInitialLanguage;
});

ipcMain.on('get-backend-startup-failed', (event) => {
  event.returnValue = backendStartupFailed;
});

ipcMain.on('get-backend-startup-failure', (event) => {
  event.returnValue = backendStartupFailureInfo;
});

// Recovery must not depend on dreamcore: it is precisely what failed to start.
ipcMain.handle('app:open-download-latest', async (event) => {
  if (!mainWindow || event.sender !== mainWindow.webContents) throw new Error('Unexpected recovery download caller');
  await shell.openExternal('https://1work.vip/');
});

ipcMain.on('app:quit-from-recovery', (event) => {
  if (!mainWindow || event.sender !== mainWindow.webContents) return;
  isExplicitQuit = true;
  setIsQuitting(true);
  app.quit();
});

ipcMain.handle('backend:recover-corrupted-database', async () => {
  const { recoverCorruptedDatabaseAfterUserConfirmation } = await import('./process/startup/recoverCorruptedDatabase');
  const { terminateStaleBackendProcesses } = await import('./process/startup/terminateStaleBackendProcesses');
  const { getDataPath } = await import('./process/utils/utils');

  repairedSource = undefined;
  await recoverCorruptedDatabaseAfterUserConfirmation({
    getFailure: () => backendStartupFailureInfo,
    stopBackend: () => backendManager.stop(),
    terminateStaleBackendProcesses: () => terminateStaleBackendProcesses(getDataPath()),
    // A failed attempt must leave the failure state recoverable: the database
    // is still corrupt, and reclassifying the failure (as the plain startup
    // path does) turned every further click into a silent no-op (N3).
    markRecoveryFailed: (error) => {
      backendStartupFailed = true;
      backendStartupFailureInfo = {
        ...classifyBackendStartupFailure(error),
        reason: 'backend_recoverable_database_corruption',
        recoveryError: error instanceof Error ? error.message : String(error),
        appVersion: app.getVersion(),
      };
      broadcastBackendStartupState(backendStartupFailureInfo);
    },
    startBackendWithRecovery: async () => {
      try {
        const { getSystemDir } = await import('./process/utils/initStorage');
        const sysDir = getSystemDir();
        return await backendManager.start(
          getDataPath(),
          sysDir.logDir,
          {
            cacheDir: sysDir.cacheDir,
            workDir: sysDir.workDir,
            logDir: sysDir.logDir,
          },
          {
            allowPendingOnHealthTimeout: false,
            onHealthTimeout: async (error) => {
              markBackendStartupFailed(error);
              await captureBackendStartupFailure(error);
            },
            onPendingExit: async (error) => {
              markBackendStartupFailed(error);
              await captureBackendStartupFailure(error);
            },
            onReady: (backendPort) => {
              markBackendReady(backendPort, 'backendManager.recoverCorruptedDatabase.lateReady');
            },
            onRestartLimitExceeded: markBackendRuntimeCrashed,
          },
          undefined,
          { recoverCorruptedDatabase: true }
        );
      } catch (error) {
        markBackendStartupFailed(error);
        await captureBackendStartupFailure(error);
        throw error;
      }
    },
    markReady: markBackendReady,
    reloadMainWindow: () => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.reload();
      }
    },
    logInfo: console.info,
    logWarn: console.warn,
  });
});

// Push the latest backend startup state to the renderer so it can either show
// the "starting" view, switch to the honest-failure view, or return to the App.
// The renderer only reads window.__backendStartupFailure once at preload; this
// channel delivers subsequent ready/exit transitions.
function broadcastBackendStartupState(state: BackendStartupFailureInfo | null): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('backend-startup-state', state);
  }
}

function markBackendStartupFailed(error: unknown): void {
  backendStartupFailed = true;
  // Stamp the currently installed app version so failure dialogs (notably the
  // downgrade "update Dream UI" dialog) can tell the user which version they are
  // on now — i.e. that they need something newer than this.
  backendStartupFailureInfo = { ...classifyBackendStartupFailure(error), appVersion: app.getVersion() };
  (globalThis as typeof globalThis & { __backendStartupFailed?: boolean }).__backendStartupFailed = true;
  broadcastBackendStartupState(backendStartupFailureInfo);
}

/**
 * The backend ran, then crashed past its restart budget.
 *
 * Deliberately not routed through `classifyBackendStartupFailure`: that reads
 * the shape of a startup error, and there is no startup error here — the start
 * succeeded, possibly hours ago. The reason is known outright.
 *
 * Reuses the startup-failure channel because the surface is the same one the
 * user needs (a blocking dialog naming the problem, with diagnostics) and it
 * already exists; only the copy differs, which is what the separate reason is
 * for. Before this, the case had no surface at all.
 */
function markBackendRuntimeCrashed(context: { exitCode?: number; signal?: string; restartCount: number }): void {
  backendStartupFailed = true;
  backendStartupFailureInfo = {
    reason: 'backend_runtime_crashed',
    appVersion: app.getVersion(),
    backendBoundaryStage: `runtime_crash_exit_${context.exitCode ?? context.signal ?? 'unknown'}`,
  };
  (globalThis as typeof globalThis & { __backendStartupFailed?: boolean }).__backendStartupFailed = true;
  console.error('[OneWork] backend crashed past its restart budget; surfacing to the user', context);
  broadcastBackendStartupState(backendStartupFailureInfo);
}

function registerCronResumeBridge(backendPort: number): void {
  disposeCronResumeListener?.();

  const onResume = () => {
    void fetch(`http://127.0.0.1:${backendPort}/api/cron/internal/system-resume`, {
      method: 'POST',
      headers: {
        'x-dream-internal': '1',
        // Legacy duplicate: this app pairs with a pinned dreamcore release, and an
        // enterprise server older than the rename only accepts the previous spelling.
        // dream-core's `is_internal` check accepts both (dream-core-cron/src/routes.rs),
        // so this can go once the oldest supported server is past it — until then,
        // dropping it makes system-resume silently 403 on those remote setups.
        'x-one-internal': '1',
      },
    }).catch((error) => {
      console.error('[OneWork] Failed to notify backend about system resume:', error);
    });
  };

  powerMonitor.on('resume', onResume);
  disposeCronResumeListener = () => {
    powerMonitor.removeListener('resume', onResume);
  };
}

/**
 * Run one-shot backend migrations after the renderer has loaded. Some steps
 * (ConfigStorage.get, ipcBridge.listProviders) route through the renderer via
 * BroadcastChannel, so invoking them before the renderer exists deadlocks the
 * main process. Called from did-finish-load.
 */
const scheduleBackendMigrations = (): void => {
  if (backendMigrationsScheduled || !backendStartedOk) return;
  backendMigrationsScheduled = true;
  void (async () => {
    try {
      const { runBackendMigrations } = await import('./process/utils/runBackendMigrations');
      await runBackendMigrations(ProcessConfig);
      console.info('[OneWork] runBackendMigrations completed');
    } catch (error) {
      console.error('[OneWork] Backend migration hook threw:', error);
    }
  })();
};

function exposeBackendPort(backendPort: number): void {
  // Expose the backend port to main-process callers of httpBridge (e.g. the
  // one-shot assistant migration hook below). Must land BEFORE any
  // ipcBridge.* invoke from the main process — the renderer side reads
  // window.__backendPort via preload, but main has no `window`.
  (globalThis as typeof globalThis & { __backendPort?: number }).__backendPort = backendPort;
}

function ensureAdminUserOnce(backendPort: number): Promise<void> {
  if (!ensureAdminUserPromise) {
    ensureAdminUserPromise = (async () => {
      try {
        const { ensureAdminUser } = await import('./process/utils/ensureAdminUser');
        await ensureAdminUser(backendPort);
      } catch (err) {
        console.error('[WebUI] ensureAdminUser failed:', err);
      }
    })();
  }
  return ensureAdminUserPromise;
}

function markBackendReady(backendPort: number, source: string): void {
  if (backendStartedOk) return;
  console.log(`[OneWork] ${source} ready (port=${backendPort})`);
  exposeBackendPort(backendPort);
  registerCronResumeBridge(backendPort);
  backendStartedOk = true;
  maybeOfferCleanup();
  backendStartupFailed = false;
  backendStartupFailureInfo = null;
  (globalThis as typeof globalThis & { __backendStartupFailed?: boolean }).__backendStartupFailed = false;
  // Backend is ready: tell the renderer to drop any "starting" view and show the App.
  broadcastBackendStartupState(null);
  void ensureAdminUserOnce(backendPort);
  scheduleBackendMigrations();
}

function resolveDebugBackendStartupFailure(): BackendStartupFailureInfo | null {
  const reason = process.env.DREAM_DEBUG_BACKEND_STARTUP_FAILURE as BackendStartupFailureInfo['reason'] | undefined;
  if (!reason) {
    return null;
  }
  if ((app.isPackaged && !isE2ETestMode) || isWebUIMode || isResetPasswordMode) {
    console.warn('[OneWork] Ignoring DREAM_DEBUG_BACKEND_STARTUP_FAILURE outside desktop dev/e2e mode.');
    return null;
  }

  if (reason === 'backend_incompatible_runtime') {
    return { reason, runtime: 'glibc', requiredVersions: ['2.28'] };
  }
  if (reason === 'backend_package_architecture_mismatch') {
    return {
      reason,
      deviceArch: process.arch === 'arm64' ? 'arm64' : 'x64',
      expectedDownloadArch: process.arch === 'arm64' ? 'arm64' : 'x64',
      packageArch: process.arch === 'arm64' ? 'x64' : 'arm64',
    };
  }
  if (reason === 'backend_startup_failed') {
    return {
      reason,
      backendBoundaryCode: 'E2E_DEBUG_BACKEND_STARTUP_FAILURE',
      backendBoundaryStage: 'debug_injection',
    };
  }
  if (reason === 'backend_incomplete_installation') {
    return {
      reason,
      incompleteInstallationKind: 'missing_directory_resources',
      missingRuntimeDir: true,
      missingResources: ['managed node runtime', 'ACP adapters'],
    };
  }
  if (reason === 'backend_startup_pending_slow') {
    return { reason };
  }
  if (reason === 'backend_startup_exited') {
    return { reason };
  }
  if (reason === 'backend_startup_port_report_timeout') {
    return { reason };
  }

  console.warn(`[OneWork] Ignoring unknown DREAM_DEBUG_BACKEND_STARTUP_FAILURE value: ${reason}`);
  return null;
}

function applyDebugBackendStartupFailure(failure: BackendStartupFailureInfo): void {
  backendStartupFailed = true;
  backendStartupFailureInfo = failure;
  (globalThis as typeof globalThis & { __backendStartupFailed?: boolean }).__backendStartupFailed = true;
}

const createWindow = ({ showOnReady = true }: { showOnReady?: boolean } = {}): void => {
  console.log('[OneWork] Creating main window...');
  const { x: windowX, y: windowY, width: windowWidth, height: windowHeight } = resolveInitialBounds();

  // Get app icon for development mode (Windows/Linux need icon in BrowserWindow)
  // In production, icons are set via forge.config.ts packagerConfig
  let devIcon: Electron.NativeImage | undefined;
  if (!app.isPackaged) {
    try {
      // Windows: app.ico (no dev version), Linux: app_dev.png (with padding)
      const iconFile = process.platform === 'win32' ? 'app.ico' : 'app_dev.png';
      const iconPath = path.join(process.cwd(), 'resources', iconFile);
      if (fs.existsSync(iconPath)) {
        devIcon = nativeImage.createFromPath(iconPath);
        if (devIcon.isEmpty()) devIcon = undefined;
      }
    } catch {
      // Ignore icon loading errors in development
    }
  }

  // Create the browser window.
  mainWindow = new BrowserWindow({
    width: windowWidth,
    height: windowHeight,
    ...(windowX !== undefined && windowY !== undefined ? { x: windowX, y: windowY } : {}),
    minWidth: MIN_WINDOW_WIDTH,
    minHeight: MIN_WINDOW_HEIGHT,
    show: false, // Hide until CSS is loaded to prevent FOUC
    backgroundColor: '#ffffff',
    autoHideMenuBar: true,
    // Set icon for Windows/Linux in development mode
    ...(devIcon && process.platform !== 'darwin' ? { icon: devIcon } : {}),
    // Custom titlebar configuration / 自定义标题栏配置
    ...(process.platform === 'darwin'
      ? {
          titleBarStyle: 'hidden',
          // Align traffic-light vertical center with the titlebar button centers.
          // Titlebar is 45px; buttons are 36px flex-centered → button center y≈22.5.
          // Empirically y=13 places the traffic lights on the same horizontal line
          // as the sidebar / back / forward icons.
          // NOTE: requires a full app restart to take effect (BrowserWindow option).
          trafficLightPosition: { x: 10, y: 13 },
        }
      : { frame: false }),
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      webviewTag: true, // 启用 webview 标签用于 HTML 预览 / Enable webview tag for HTML preview
    },
  });
  mainWindow.once('show', maybeOfferCleanup);
  maybeOfferCleanup();
  console.log(`[OneWork] Main window created (id=${mainWindow.id})`);
  if (isPackagedTestMode) {
    mainWindow.on('page-title-updated', (event, title) => {
      event.preventDefault();
      mainWindow.setTitle(`[TEST] ${title.replace(/^\[TEST\]\s*/, '')}`);
    });
  }

  // The dev build and the installed app look the same on the taskbar; a red dot
  // overlay on the dev window's icon tells them apart.
  if (isDevBuild() && process.platform === 'win32') {
    mainWindow.setOverlayIcon(createDevOverlayIcon(), DEV_TAG);
  }

  // Show window after content is ready to prevent FOUC (Flash of Unstyled Content)
  // Use 'ready-to-show' which fires when renderer has painted first frame,
  // combined with 'did-finish-load' as belt-and-suspenders approach.
  if (showOnReady) {
    const showWindow = () => {
      if (!mainWindow.isDestroyed() && !mainWindow.isVisible()) {
        console.log('[OneWork] Showing main window');
        mainWindow.show();
        mainWindow.focus();
      }
    };
    mainWindow.once('ready-to-show', () => {
      console.log('[OneWork] Window ready-to-show');
      showWindow();
    });
    // Belt-and-suspenders: also show on did-finish-load in case ready-to-show already fired
    mainWindow.webContents.once('did-finish-load', () => {
      console.log('[OneWork] Renderer did-finish-load');
      showWindow();
      scheduleBackendMigrations();
    });
    // Fallback: show window after 5s even if events don't fire (e.g. loadURL failure)
    setTimeout(showWindow, 5000);
  } else if (process.platform === 'darwin' && app.dock) {
    void app.dock.hide();
  }

  initMainAdapterWithWindow(mainWindow);
  bindMainWindowReferences(mainWindow);
  attachDownloadHandler(mainWindow);

  setupApplicationMenu();

  setupZoomForWindow(mainWindow);
  registerWindowMaximizeListeners(mainWindow);
  attachWindowBoundsPersistence(mainWindow, (bounds) => ProcessConfig.set('window.bounds', bounds));

  // Initialize auto-updater service (skip when disabled via env, e.g. E2E / CI)
  // 初始化自动更新服务（通过环境变量禁用时跳过，例如 E2E / CI 场景）
  const isCiRuntime = process.env.CI === 'true' || process.env.CI === '1' || process.env.GITHUB_ACTIONS === 'true';
  const disableAutoUpdater =
    process.env.DREAM_DISABLE_AUTO_UPDATE === '1' ||
    process.env.DREAM_E2E_TEST === '1' ||
    isPackagedTestMode ||
    isCiRuntime;
  if (!disableAutoUpdater) {
    Promise.all([import('./process/services/autoUpdaterService'), import('./process/bridge/updateBridge')])
      .then(([{ autoUpdaterService }, { createAutoUpdateStatusBroadcast }]) => {
        // Create status broadcast callback that emits via ipcBridge (pure emitter, no window binding)
        const statusBroadcast = createAutoUpdateStatusBroadcast();
        autoUpdaterService.initialize(statusBroadcast);
        autoUpdaterService.setBeforeQuitAndInstall(async () => {
          await backendManager.stop();
        });
        // Check for updates after 3 seconds delay. Skipped in the discontinued
        // build: Dream UI's final version guides users to the website instead of
        // auto-checking, so startup stays silent. The flag is a compile-time
        // literal, so this branch is tree-shaken out of non-discontinued builds.
        // 3秒后检查更新。停更版启动静默，不做应用内检测。
        if (!process.env.IS_DISCONTINUED_BUILD) {
          setTimeout(() => {
            void autoUpdaterService.checkForUpdatesAndNotify();
          }, 3000);
        }
      })
      .catch((error) => {
        console.error('[App] Failed to initialize autoUpdaterService:', error);
      });
  } else {
    console.log('[OneWork] Auto-updater disabled via env/CI guard');
  }

  // Load the renderer: dev server URL in development, built HTML file in production
  const rendererUrl = process.env['ELECTRON_RENDERER_URL'];
  const fallbackFile = path.join(__dirname, '../renderer/index.html');

  if (!app.isPackaged && rendererUrl) {
    console.log(`[OneWork] Loading renderer URL: ${rendererUrl}`);
    mainWindow.loadURL(rendererUrl).catch((error) => {
      console.error('[OneWork] loadURL failed, falling back to file:', error.message || error);
      mainWindow.loadFile(fallbackFile).catch((e2) => {
        console.error('[OneWork] loadFile fallback also failed:', e2.message || e2);
      });
    });
  } else {
    console.log(`[OneWork] Loading renderer file: ${fallbackFile}`);
    mainWindow.loadFile(fallbackFile).catch((error) => {
      console.error('[OneWork] loadFile failed:', error.message || error);
    });
  }

  mainWindow.webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
    console.error('[OneWork] did-fail-load:', { errorCode, errorDescription, validatedURL, isMainFrame });
  });

  // Recovery policy for renderer crashes: reload with backoff for ordinary
  // crashes, escalate to a throttled app relaunch when the renderer cannot
  // launch at all (e.g. app files replaced by an update while running).
  // An unconditional immediate reload here caused a ~50/s crash storm on
  // `launch-failed` (legacy Sentry id AIONUI-DESKTOP-A).
  const rendererRecovery = createRendererRecoveryPolicy();

  mainWindow.webContents.on('render-process-gone', (_event, details) => {
    console.error('[OneWork] render-process-gone:', details);
    if (mainWindow.isDestroyed()) return;

    const action = rendererRecovery.onCrash(details.reason);

    if (action.kind === 'relaunch') {
      console.warn(`[OneWork] renderer cannot be recovered in-place (reason=${details.reason}); relaunching app`);
      app.relaunch();
      app.exit(0);
      return;
    }

    if (action.kind === 'give-up') {
      console.error(`[OneWork] renderer recovery exhausted (reason=${details.reason}); not retrying`);
      return;
    }

    // The isDestroyed() guard in adapter/main.ts prevents further sends
    // to the dead webContents while the reload is in progress.
    const reload = () => {
      if (mainWindow.isDestroyed()) return;
      console.log('[OneWork] Attempting to recover from renderer crash by reloading...');

      if (!app.isPackaged && rendererUrl) {
        mainWindow.loadURL(rendererUrl).catch((error) => {
          console.error('[OneWork] Recovery loadURL failed:', error.message || error);
        });
      } else {
        mainWindow.loadFile(fallbackFile).catch((error) => {
          console.error('[OneWork] Recovery loadFile failed:', error.message || error);
        });
      }
    };

    if (action.delayMs === 0) {
      reload();
    } else {
      setTimeout(reload, action.delayMs);
    }
  });

  mainWindow.webContents.on('unresponsive', () => {
    console.warn('[OneWork] Renderer became unresponsive');
  });

  mainWindow.on('closed', () => {
    console.log('[OneWork] Main window closed');
  });

  // DevTools is no longer auto-opened at startup.
  // Use the DevTools toggle in Settings > System (dev mode only) to open it.

  // Listen to DevTools state changes and notify Renderer
  mainWindow.webContents.on('devtools-opened', () => {
    ipcBridge.application.devToolsStateChanged.emit({ isOpen: true });
  });

  mainWindow.webContents.on('devtools-closed', () => {
    ipcBridge.application.devToolsStateChanged.emit({ isOpen: false });
  });

  // 关闭拦截：当启用"关闭到托盘"时，隐藏窗口而非关闭
  // Close interception: hide window instead of closing when "close to tray" is enabled
  mainWindow.on('close', (event) => {
    if (mainWindow.isDestroyed()) return;
    if (getCloseToTrayEnabled() && !getIsQuitting()) {
      event.preventDefault();
      mainWindow.hide();
    }
  });
};

const handleAppReady = async (): Promise<void> => {
  const t0 = performance.now();
  const mark = (label: string) => console.log(`[OneWork:ready] ${label} +${Math.round(performance.now() - t0)}ms`);
  mark('start');

  // Serves generated media to the renderer. Must be installed after ready; the
  // scheme itself is registered at module load (pre-ready), as Electron requires.
  installMediaProtocolHandler();
  // Media jobs outlive the tool call that started them, so the window learns
  // about them through this bridge rather than the conversation stream.
  initMediaBridge();

  if (!app.isPackaged) {
    try {
      const { default: installExtension, REACT_DEVELOPER_TOOLS } = await import('electron-devtools-installer');
      await installExtension(REACT_DEVELOPER_TOOLS);
      console.log('[DevTools] React Developer Tools installed');
    } catch (e) {
      console.warn('[DevTools] Failed to install React DevTools:', e);
    }
  }

  // CLI mode: print app version and exit immediately (used by CI smoke tests)
  if (isVersionMode) {
    console.log(app.getVersion());
    app.exit(0);
    return;
  }

  // Set dock icon in development mode on macOS
  // In production, the icon is set via forge.config.ts packagerConfig.icon
  if (process.platform === 'darwin' && !app.isPackaged && app.dock) {
    try {
      const iconPath = path.join(process.cwd(), 'resources', 'app_dev.png');
      if (fs.existsSync(iconPath)) {
        const icon = nativeImage.createFromPath(iconPath);
        if (!icon.isEmpty()) {
          app.dock.setIcon(icon);
        }
      }
    } catch {
      // Ignore dock icon errors in development
    }
  }

  setSentryDeviceId();

  // Allow the renderer's Local Font Access queries (window.queryLocalFonts),
  // used by the appearance font picker to enumerate installed fonts. Electron 37
  // surfaces the 'local-fonts' permission as 'unknown' and denies it when no
  // request handler is installed. Grant it here; other permissions are granted
  // too so installing this handler preserves Electron's default-grant behaviour
  // and regresses no capability the app already relies on. Runs once, before any
  // window is created.
  session.defaultSession.setPermissionRequestHandler((_webContents, _permission, callback) => {
    callback(true);
  });

  try {
    await initializeProcess();
    rendererInitialLanguage = ProcessConfig.getSync('language') ?? null;
    mark('initializeProcess');
  } catch (error) {
    console.error('Failed to initialize process:', error);
    app.exit(1);
    return;
  }

  /**
   * Recovery prompt for anyone left on a blank profile by the 3.0.1 userData
   * regression. Needs storage (it reads the saved language), so it cannot run
   * earlier; must run before the backend, so an accepted import never boots a
   * dreamcore against the directory it is about to move aside. Accepting
   * relaunches the app and never returns.
   */
  try {
    const { maybeOfferLegacyUserDataImport } = await import('./process/startup/legacyUserDataImport');
    if ((await maybeOfferLegacyUserDataImport()) === 'relaunching') return;
    mark('legacyUserDataImport');
  } catch (error) {
    // Never block startup on the recovery offer — a user with no legacy data
    // (everyone, eventually) must not be kept out of the app by it.
    console.error('[legacy-userdata] import offer failed; continuing', error);
  }

  /**
   * Second half of a userData move: the directory changed name, but every
   * absolute path persisted inside it still names the old one. No-op unless
   * the profile was actually moved (a marker file says so).
   *
   * ⚠️ Must stay BEFORE startBackendOrExit — it opens the catalog directly,
   * which is only safe while no dreamcore holds it.
   */
  try {
    const { repairMovedUserDataPaths } = await import('./process/startup/repairMovedUserDataPaths');
    const { getDataPath, getConfigPath, resolveWithLegacyName } = await import('./process/utils/utils');
    const dataDir = getDataPath();
    const repair = await repairMovedUserDataPaths({
      userDataDir: app.getPath('userData'),
      configDir: getConfigPath(),
      // Resolved exactly the way dreamcore resolves it: a pre-rebrand install
      // still keeps its catalog under the old name, and repairing the other
      // file would fix nothing while reporting success.
      dbPath: resolveWithLegacyName(dataDir, 'one-backend.db', 'aionui-backend.db'),
    });
    repairedSource = repair?.from;
    mark('repairMovedUserDataPaths');
  } catch (error) {
    // A profile with stale paths still opens; some old conversations just fail
    // to resume. Refusing to start would be strictly worse.
    console.error('[userdata-repair] path repair failed; continuing', error);
  }

  /**
   * 启动单目标 CDP 通道，并把端口/口令写进自己的 env。
   *
   * ⚠️ 必须在 startBackendOrExit() 之前 —— 这是硬顺序，不是风格问题。
   *
   * 两个值靠进程继承链传给 Agent：dreamcore 是本进程的子进程，内置浏览器 MCP 又是
   * dreamcore 的子进程，所以不用落库、不用写配置。但继承是「spawn 那一刻的快照」：
   * backend-launcher 用 `{ ...process.env }` spawn dreamcore，此后我们再改 process.env
   * 对已经起来的 dreamcore 毫无影响。一旦这段挪到 backend 启动之后，dreamcore 继承到的
   * 口令就是 undefined，浏览器 MCP 读不到凭证直接 exit(1)，「Agent 可控」这条链就断在
   * 最后一环 —— 而手动浏览、标签、前进后退全都正常，故障看起来跟浏览器无关，极难排查。
   *
   * 这里只起一个 node http/ws 服务，不碰 Electron 的 app.ready 相关能力，
   * 附加目标是后续渲染进程通过 IPC 报上来的，所以放在这个位置是安全的。
   *
   * Start the single-target CDP bridge and publish port/token into our own env.
   *
   * ⚠️ MUST run before startBackendOrExit(). This ordering is a hard requirement, not
   * style. Both values reach the agent by process inheritance (dreamcore is our child; the
   * in-app browser MCP is dreamcore's child), so neither is persisted. But inheritance is a
   * snapshot taken at spawn time: backend-launcher spawns dreamcore with
   * `{ ...process.env }`, and any later mutation of our process.env is invisible to the
   * already-running dreamcore. Move this block after backend startup and dreamcore inherits
   * an undefined token, so the browser MCP exits(1) for want of credentials and agent
   * control silently breaks at the last hop — while manual browsing, tabs and history all
   * keep working, making the failure look unrelated to the browser and very hard to trace.
   *
   * Safe this early: it only starts a node http/ws server and touches no app.ready-gated
   * Electron API. The attach target arrives later over IPC from the renderer.
   */
  const { cdpStartupEnabled, setActiveCdpPort } = await import('./process/utils/configureChromium');
  if (cdpStartupEnabled) {
    try {
      const { startCdpBridge } = await import('./process/resources/builtinMcp/cdpBridge');
      const { setCdpBridgeHandle } = await import('./process/utils/cdpBridgeRegistry');
      const bridge = await startCdpBridge(
        (owner) => ipcBridge.application.agentBrowserRequested.emit(owner),
        (owner) => ipcBridge.application.agentBrowserIdle.emit(owner)
      );
      setCdpBridgeHandle(bridge);
      /**
       * 回填真实端口，让设置页显示的是「连得上的地址」。
       * 以前这里显示的是 9230 段那个预留号，而通道走 listen(0) —— 用户照着复制的
       * MCP 配置根本连不上。
       *
       * Backfill the real port so the settings page shows a reachable address. It used to
       * display the reserved 9230-range number while the bridge listened on listen(0), so
       * any MCP config the user copied from there could never connect.
       */
      setActiveCdpPort(bridge.port);
      process.env.DREAM_CDP_ACTIVE_PORT = String(bridge.port);
      process.env.DREAM_CDP_BRIDGE_TOKEN = bridge.token;
      console.log(`[CDP] Single-target bridge listening on 127.0.0.1:${bridge.port} (token required)`);
      app.once('will-quit', () => {
        void bridge.close();
        setCdpBridgeHandle(null);
        setActiveCdpPort(null);
      });
      mark('cdpBridge');
    } catch (error) {
      /**
       * 通道起不来就不设 env。MCP 读不到端口/口令会自行退出（见 browserServer.ts），
       * 绝不会退回去自己开一个独立 Chrome —— 那正是我们要消灭的行为。
       *
       * If the bridge fails to start we leave the env unset. The MCP exits when it cannot
       * read port/token (see browserServer.ts) and never falls back to spawning its own
       * separate Chrome — the exact behaviour we are eliminating.
       */
      console.error('[CDP] Failed to start single-target bridge; agent browser control stays off.', error);
    }
  }

  const debugBackendStartupFailure = resolveDebugBackendStartupFailure();
  if (debugBackendStartupFailure) {
    applyDebugBackendStartupFailure(debugBackendStartupFailure);
    mark(`debugBackendStartupFailure:${debugBackendStartupFailure.reason}`);
  } else {
    // Start dreamcore only after initializeProcess(). initStorage may open
    // the legacy Electron SQLite catalog for a one-shot v26 migration and must
    // close it before the backend touches the same file.
    const backendStartup = await startBackendOrExit({
      startBackend: async () => {
        assertStartupArchitectureCompatible({
          arch: process.arch,
          isPackaged: app.isPackaged,
          platform: process.platform,
        });
        const { getDataPath } = await import('./process/utils/utils');
        const { getSystemDir } = await import('./process/utils/initStorage');
        const sysDir = getSystemDir();
        return backendManager.start(
          getDataPath(),
          sysDir.logDir,
          {
            cacheDir: sysDir.cacheDir,
            workDir: sysDir.workDir,
            logDir: sysDir.logDir,
          },
          {
            // Every peer retry is spent and the data directory is still
            // owned. A leftover dreamcore from a dead session holds the
            // instance guard indefinitely — waiting longer never clears it,
            // and it hides any other startup problem underneath (a damaged
            // database never reaches its own recovery dialog). Kill only a
            // dreamcore pointed at THIS data directory, then let the launcher
            // make one more attempt.
            onPeerRetriesExhausted: async () => {
              const { terminateStaleBackendProcesses } =
                await import('./process/startup/terminateStaleBackendProcesses');
              const killed = await terminateStaleBackendProcesses(getDataPath());
              console.warn(`[OneWork] Cleared ${killed} stale dreamcore process(es) holding the data directory.`);
            },
            allowPendingOnHealthTimeout: !(isWebUIMode || isResetPasswordMode),
            onHealthTimeout: async (error) => {
              markBackendStartupFailed(error);
              // Hard rule: while the process is still alive, a health timeout is a
              // recoverable "still starting" state — never auto-report to Sentry
              // or escalate to a fatal dialog. Only genuinely abnormal shapes that
              // fall through to a non-pending reason are captured.
              if (backendStartupFailureInfo?.reason === 'backend_startup_pending_slow') {
                return;
              }
              await captureBackendStartupFailure(error);
            },
            onPendingExit: async (error) => {
              markBackendStartupFailed(error);
              await captureBackendStartupFailure(error);
            },
            onReady: (backendPort) => {
              markBackendReady(backendPort, 'backendManager.lateReady');
            },
            onRestartLimitExceeded: markBackendRuntimeCrashed,
          }
        );
      },
      onStarted: (backendPort) => {
        exposeBackendPort(backendPort);
        if (backendManager.status === 'running') {
          markBackendReady(backendPort, 'backendManager.start');
          return;
        }
        mark(`backendManager.start pending health (port=${backendPort})`);
      },
      captureFailure: async (error) => {
        markBackendStartupFailed(error);
        await captureBackendStartupFailure(error);
      },
      exitApp: (code) => app.exit(code),
      exitOnFailure: isWebUIMode || isResetPasswordMode,
      logError: console.error,
    });
    if (!backendStartup.ok) {
      if (isWebUIMode || isResetPasswordMode) {
        return;
      }
    }

    // One-shot WebUI admin credential migration. Must run after the backend is
    // up (__backendPort set) and before any mode branch below that might log the
    // user in. Swallows its own errors; the next boot retries.
    const bootBackendPort = (globalThis as typeof globalThis & { __backendPort?: number }).__backendPort;
    if (backendStartedOk && bootBackendPort) {
      await ensureAdminUserOnce(bootBackendPort);
    }
  }

  // One-shot backend migrations are deferred until after the renderer finishes
  // loading. Some migration steps (ConfigStorage.get, ipcBridge.listProviders)
  // route through the renderer via BroadcastChannel; running them here would
  // deadlock because the renderer does not exist yet. See scheduleBackendMigrations().

  try {
    initializeZoomFactor(await ProcessConfig.get('ui.zoomFactor'));
    mark('initializeZoomFactor');
  } catch (error) {
    console.error('[OneWork] Failed to restore zoom factor:', error);
    initializeZoomFactor(undefined);
  }

  try {
    loadSavedWindowBounds(await ProcessConfig.get('window.bounds'));
    mark('restoreWindowBounds');
  } catch (error) {
    console.error('[OneWork] Failed to restore window bounds:', error);
    loadSavedWindowBounds(undefined);
  }

  if (isResetPasswordMode) {
    // Handle password reset without creating window
    try {
      const { resetPasswordCLI, resolveResetPasswordUsername } = await import('./process/utils/resetPasswordCLI');
      const username = resolveResetPasswordUsername(process.argv);

      await resetPasswordCLI(username);

      app.quit();
    } catch {
      app.exit(1);
    }
  } else if (isWebUIMode) {
    const userConfigInfo = loadUserWebUIConfig();
    if (userConfigInfo.exists && userConfigInfo.path) {
      // Config file loaded from user directory
    }
    const resolvedPort = resolveWebUIPort(userConfigInfo.config, getSwitchValue);
    const allowRemote = resolveRemoteAccess(userConfigInfo.config, isRemoteMode);
    try {
      // Inside Electron (`Dream UI --webui` or packaged `dream-web` mode that
      // launches via the Electron shell), reuse the desktop app's data-dir so
      // that conversations / cron jobs created in any path show up everywhere.
      // Matches the desktop IPC path at line 493 above.
      const { getDataPath } = await import('./process/utils/utils');
      const { getSystemDir } = await import('./process/utils/initStorage');
      const sysDirWebUI = getSystemDir();
      // M6: Switch to @dream/web-host
      const handle = await startWebHost({
        app: {
          version: app.getVersion(),
          isPackaged: app.isPackaged,
          resourcesPath: app.getAppPath(),
          // Same reason as dataDir below: webui.config.json must live next to
          // the DB under the CLI-safe symlink path, so every password-change
          // entry point (CLI --resetpass, settings-toggle IPC, browser login)
          // reads the same file.
          userDataPath: getDataPath(),
        },
        staticDir: path.join(__dirname, '../renderer'),
        // In dev, `electron-vite dev` refreshes only out/main and out/preload — the
        // renderer lives on its own dev server and out/renderer keeps whatever the
        // last full build wrote. Proxying to the dev server keeps the WebUI in step
        // with the desktop window; without it the WebUI silently served a stale
        // bundle (and 404'd in a fresh worktree that never ran a build).
        rendererDevServerUrl: process.env['ELECTRON_RENDERER_URL'],
        // These routes read local files and start paid generations, and they do
        // NOT pass through dreamcore, so its auth never sees them. Named here
        // rather than inferred by the host: gating on "this server has handlers"
        // instead of "this request is for one" also 401s the login page itself.
        sessionGuardedPrefixes: ['/media/'],
        // Generated media for browser clients: `one-media://` only resolves
        // inside the desktop window, so the WebUI needs an HTTP route. Fenced
        // to the media job store's workspaces — see mediaHttpRoute.ts.
        extraHandlers: [
          (req, res) =>
            handleMediaHttpRequest(req, res, createMediaRouteDeps(sysDirWebUI.workDir, mediaJobRouteDeps())),
        ],
        port: resolvedPort,
        allowRemote,
        dataDir: getDataPath(),
        logDir: sysDirWebUI.logDir,
        // Expose the same ONE_{CACHE,WORK,LOG}_DIR env the desktop IPC path
        // passes, so /api/system/info reports the symlink workDir instead of
        // the path-with-spaces userData root.
        dirs: {
          cacheDir: sysDirWebUI.cacheDir,
          workDir: sysDirWebUI.workDir,
          logDir: sysDirWebUI.logDir,
        },
        backend: {
          kind: 'useExistingBackend',
          port: (() => {
            // Reuse the backend already spawned by backendManager.start() above.
            // Spawning a second backend here would race the first on SQLite.
            const port = (globalThis as typeof globalThis & { __backendPort?: number }).__backendPort;
            if (!port) {
              throw new Error('[WebUI] Cannot start: dreamcore is not running (globalThis.__backendPort unset)');
            }
            return port;
          })(),
        },
      });
      console.log(`[WebUI] Headless server started (port=${handle.port}, backendPort=${handle.backendPort})`);
    } catch (err) {
      console.error(`[WebUI] Failed to start server on port ${resolvedPort}:`, err);
      app.exit(1);
      return;
    }

    // Keep the process alive in WebUI mode by preventing default quit behavior.
    // On Linux headless (systemd), Electron may attempt to quit when no windows exist.
    app.on('will-quit', (event) => {
      // Only prevent quit if this is an unexpected exit (server still running).
      // Explicit app.exit() calls bypass will-quit, so they are unaffected.
      if (!isExplicitQuit) {
        event.preventDefault();
        console.warn('[WebUI] Prevented unexpected quit — server is still running');
      }
    });
  } else {
    // 初始化关闭到托盘设置 / Initialize close-to-tray setting
    if (isE2ETestMode) {
      setCloseToTrayEnabled(false);
      destroyTray();
    } else {
      try {
        const savedCloseToTray = await readCloseToTraySetting();
        setCloseToTrayEnabled(savedCloseToTray);
        if (getCloseToTrayEnabled()) {
          createOrUpdateTray();
        }
      } catch {
        setCloseToTrayEnabled(true);
        createOrUpdateTray();
      }
    }

    const showMainWindowOnReady = !(wasLaunchedAtLogin() && getCloseToTrayEnabled());

    createWindow({ showOnReady: showMainWindowOnReady });
    appReadyDone = true;
    mark('createWindow');

    // 读取语言设置并初始化主进程 i18n，然后刷新托盘菜单
    // Read language setting and initialize main process i18n, then refresh tray menu
    try {
      const savedLanguage = await ProcessConfig.get('language');
      await setInitialLanguage(savedLanguage);
      // After language is set, refresh tray menu if it exists
      await refreshTrayMenu();
    } catch (error) {
      console.error('[index] Failed to initialize i18n language:', error);
    }

    // 监听语言变更，刷新托盘菜单文案 / Listen for language changes to refresh tray menu labels
    onLanguageChanged(() => {
      void refreshTrayMenu();
    });

    if (!isE2ETestMode) {
      // 窗口创建后异步恢复 WebUI，不阻塞 UI / Restore WebUI async after window creation, non-blocking
      restoreDesktopWebUIFromPreferences().catch((error) => {
        console.error('[WebUI] Failed to auto-restore:', error);
      });
    }

    // Flush pending deep-link URL (received before window was ready)
    const pendingUrl = getPendingDeepLinkUrl();
    if (pendingUrl) {
      clearPendingDeepLinkUrl();
      mainWindow.webContents.once('did-finish-load', () => {
        handleDeepLinkUrl(pendingUrl);
      });
    }
  }
};

// ============ Protocol Registration ============
// Each build owns only its One Work protocol, keeping development and installed apps separate.
for (const scheme of isPackagedTestMode ? [] : ACCEPTED_PROTOCOL_SCHEMES) {
  if (process.defaultApp) {
    // Dev mode: need to pass execPath explicitly
    app.setAsDefaultProtocolClient(scheme, process.execPath, [path.resolve(process.argv[1])]);
  } else {
    app.setAsDefaultProtocolClient(scheme);
  }
}

// A package this process was launched with. Harmless if the process is about
// to quit (lock lost): the queue dies with it, and the running instance got
// the path through `second-instance`.
if (securePackageFromArgv) {
  enqueueSecurePackageOpen(securePackageFromArgv);
}

// macOS delivers "Open With" / double-click on a `.owenc` file here, before or
// after `ready`.
app.on('open-file', (event, filePath) => {
  if (!isSecurePackagePath(filePath)) return;
  event.preventDefault();
  enqueueSecurePackageOpen(filePath);
  if (isWebUIMode || isResetPasswordMode || !app.isReady()) {
    return;
  }
  showOrCreateMainWindow({ mainWindow, createWindow });
});

// macOS: handle dream:// URLs via the open-url event
app.on('open-url', (event, url) => {
  event.preventDefault();
  handleDeepLinkUrl(url);
  if (isWebUIMode || isResetPasswordMode || !app.isReady()) {
    return;
  }
  // Focus existing window so user sees the result
  showOrCreateMainWindow({ mainWindow, createWindow });
});

// 监听 GPU 子进程崩溃，连续多次后下次启动自动关闭硬件加速（参见 ELECTRON-9A / ELECTRON-9D）。
installGpuCrashHandler();

// Register the backend startup flow only when this process owns the single
// instance lock. A lock-losing instance must NOT spawn a competing dreamcore
// backend — doing so races the first instance's dreamcore over the same data
// directory and produced the "local data repair failed" false alarm
// (Sentry 135525166). Gating here (rather than at the top-level second-instance
// block) keeps it after handleAppReady is declared.
if (shouldRegisterBackendStartup(gotTheLock)) {
  void app
    .whenReady()
    .then(handleAppReady)
    .catch((error) => {
      // App initialization failed
      console.error('[OneWork] App initialization failed:', error);
      app.quit();
    });
}

// Quit when all windows are closed, except on macOS. There, it's common
// for applications and their menu bar to stay active until the user quits
// explicitly with Cmd + Q.
app.on('window-all-closed', () => {
  // 当关闭到托盘启用时，不退出应用 / Don't quit when close-to-tray is enabled
  if (getCloseToTrayEnabled()) {
    return;
  }
  // In WebUI mode, don't quit when windows are closed since we're running a web server
  if (!isWebUIMode && process.platform !== 'darwin') {
    app.quit();
  }
});

app.on('activate', () => {
  // On OS X it's common to re-create a window in the app when the
  // dock icon is clicked and there are no other windows open.
  // Skip if handleAppReady hasn't finished — it will create the window itself.
  if (!appReadyDone) return;
  if (!isWebUIMode && app.isReady()) {
    if (mainWindow && !mainWindow.isDestroyed()) {
      // 从托盘恢复隐藏的窗口 / Restore hidden window from tray
      showAndFocusMainWindow(mainWindow);
      if (process.platform === 'darwin' && app.dock) {
        void app.dock.show();
      }
    } else {
      createWindow();
    }
  }
});

installQuitCleanup({
  onBeforeQuit: (handler) => app.on('before-quit', (event) => handler(event)),
  quitApp: () => app.quit(),
  setIsQuitting,
  markExplicitQuit: () => {
    isExplicitQuit = true;
  },
  destroyTray,
  disposeCronResumeListener: () => {
    disposeCronResumeListener?.();
    disposeCronResumeListener = null;
  },
  // Stop dreamcore subprocess — backend shutdown kills all agent children
  // transitively (no separate frontend workerTaskManager remains).
  stopBackend: () => backendManager.stop(),
  logInfo: console.log,
  logWarn: console.warn,
  logError: console.error,
});

app.on('will-quit', () => {
  console.log('[OneWork] will-quit — all cleanup should be complete');
});

app.on('quit', (_event, exitCode) => {
  console.log(`[OneWork] quit (exitCode=${exitCode})`);
});

// In this file you can include the rest of your app's specific main process
// code. You can also put them in separate files and import them here.
