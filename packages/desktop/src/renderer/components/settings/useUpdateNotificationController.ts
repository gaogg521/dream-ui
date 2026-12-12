/**
 * Copyright 2026 One Work
 */

import { ipcBridge } from '@/common';
import type { AutoUpdateStatus, UpdateDownloadProgressEvent } from '@/common/update/updateTypes';
import { uuid } from '@/common/utils';
import { useCallback, useEffect, useMemo, useReducer, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { formatByteRate, formatByteSize } from '@/renderer/services/i18n/format';
import {
  initialUpdateNotificationState,
  updateNotificationReducer,
  type UpdateNotificationEvent,
  type UpdateNotificationActiveTask,
  type UpdateNotificationOpenSource,
  type UpdateNotificationProgress,
  type UpdateNotificationState,
} from './updateNotificationState';
import { getIncludePrerelease, runUpdateCheck, type CheckUpdateOutcome } from './checkForUpdatesShared';
import { setUpdateReadyState } from './updateReadyState';
import { IS_DISCONTINUED_BUILD } from '@/renderer/utils/discontinuedBuild';
import { OPEN_MIGRATION_DIALOG_EVENT } from './UpdateMigrationDialog';

type AvailableOutcome = Extract<CheckUpdateOutcome, { kind: 'available' }>;

export const UPDATE_AVAILABLE_EVENT = 'one-update-available';

declare const __APP_VERSION__: string;

export const formatUpdateSize = (bytes: number, language?: string) => formatByteSize(bytes, language);

const toAutoProgress = (evt: AutoUpdateStatus, language?: string): UpdateNotificationProgress | null => {
  if (!evt.progress) return null;
  return {
    percent: Math.round(evt.progress.percent),
    transferred: evt.progress.transferred,
    total: evt.progress.total,
    speed: formatByteRate(evt.progress.bytesPerSecond, language),
  };
};

const toManualProgress = (evt: UpdateDownloadProgressEvent, language?: string): UpdateNotificationProgress => ({
  percent: Math.round(evt.percent ?? 0),
  transferred: evt.receivedBytes ?? 0,
  total: evt.totalBytes ?? 0,
  speed: formatByteRate(evt.bytesPerSecond ?? 0, language),
});

const createInitialState = (): UpdateNotificationState => ({
  ...initialUpdateNotificationState,
  currentVersion: __APP_VERSION__,
});

const reduceNotificationState = (
  current: UpdateNotificationState,
  event: UpdateNotificationEvent
): UpdateNotificationState => updateNotificationReducer(current, event).state;

// Fallback release page shown when the manual check fails. Never point this at
// GitHub — gaogg521/1oneUI is a private repo (404 for end users) and the
// upstream iOfficeAI/Dream UI repo would send users to the wrong project's builds.
const RELEASES_PAGE_URL = 'https://1work.vip/';

const getVersionLabelFromState = (state: UpdateNotificationState): string =>
  state.updateInfo?.version || state.autoUpdateInfo?.version || '';

export const useUpdateNotificationController = () => {
  const { t, i18n } = useTranslation();
  const [state, dispatchState] = useReducer(reduceNotificationState, undefined, createInitialState);
  const stateRef = useRef(state);
  const restoreDownloadedPendingRef = useRef(true);
  const pendingAutoAvailableRef = useRef<AutoUpdateStatus | null>(null);
  const dispatch = useCallback((event: UpdateNotificationEvent) => {
    stateRef.current = reduceNotificationState(stateRef.current, event);
    dispatchState(event);
  }, []);

  useEffect(() => {
    stateRef.current = state;
  }, [state]);

  const loadManualReleaseInfoForDisplay = useCallback(async () => {
    try {
      const res = await ipcBridge.update.check.invoke({
        includePrerelease: getIncludePrerelease(),
      });
      if (res?.success && res.data?.latest) {
        dispatch({
          type: 'manualReleaseInfoLoaded',
          updateInfo: res.data.latest,
          releasePageUrl: res.data.latest.htmlUrl || '',
        });
      }
    } catch (error) {
      console.warn('Manual release info check error:', error);
      dispatch({
        type: 'manualReleaseInfoFailed',
        releasePageUrl: stateRef.current.releasePageUrl || RELEASES_PAGE_URL,
      });
    }
  }, []);

  const dispatchAutoAvailable = useCallback(
    (evt: AutoUpdateStatus) => {
      dispatch({
        type: 'autoStatusAvailable',
        version: evt.version || '',
        currentVersion: evt.currentVersion || __APP_VERSION__,
        releaseNotes: evt.releaseNotes,
      });
      void loadManualReleaseInfoForDisplay();
    },
    [loadManualReleaseInfoForDisplay]
  );

  const checkForUpdates = useCallback(async () => {
    dispatch({ type: 'checkStarted' });

    const outcome = await runUpdateCheck({
      includePrerelease: getIncludePrerelease(),
      fallbackVersion: __APP_VERSION__,
      checkFailedLabel: t('update.checkFailed'),
    });

    switch (outcome.kind) {
      case 'available':
        dispatch({
          type: 'checkAvailable',
          currentVersion: outcome.currentVersion,
          updateInfo: outcome.updateInfo,
          releasePageUrl: outcome.releasePageUrl,
          autoUpdateAvailable: outcome.autoUpdateAvailable,
          autoUpdateInfo: outcome.autoUpdateInfo,
        });
        return;
      case 'upToDate':
        dispatch({
          type: 'checkUpToDate',
          currentVersion: outcome.currentVersion,
          updateInfo: outcome.updateInfo,
          releasePageUrl: outcome.releasePageUrl,
        });
        return;
      case 'error':
        dispatch({ type: 'checkError', message: outcome.message });
        return;
    }
  }, [t]);

  // Present an already-fetched "available" outcome directly, with no checking
  // flash and no second IPC check. Respects an in-progress/ready download so a
  // background download is never clobbered by a fresh available result.
  const presentAvailableOutcome = useCallback((outcome: AvailableOutcome) => {
    const current = stateRef.current;
    if (current.status === 'downloading' || current.status === 'downloaded' || current.status === 'preparing-install') {
      dispatch({ type: 'openRequested', source: 'about', userInitiated: true });
      return;
    }
    dispatch({
      type: 'checkAvailable',
      currentVersion: outcome.currentVersion,
      updateInfo: outcome.updateInfo,
      releasePageUrl: outcome.releasePageUrl,
      autoUpdateAvailable: outcome.autoUpdateAvailable,
      autoUpdateInfo: outcome.autoUpdateInfo,
    });
  }, []);

  const restoreDownloadedUpdate = useCallback(async () => {
    try {
      const res = await ipcBridge.autoUpdate.restoreDownloaded.invoke();
      if (!res?.success || !res.data?.ready || !res.data.version) {
        restoreDownloadedPendingRef.current = false;
        const pendingAutoAvailable = pendingAutoAvailableRef.current;
        pendingAutoAvailableRef.current = null;
        if (pendingAutoAvailable) {
          dispatchAutoAvailable(pendingAutoAvailable);
        }
        return;
      }
      pendingAutoAvailableRef.current = null;
      dispatch({
        type: 'autoDownloadedRestored',
        version: res.data.version,
        currentVersion: res.data.currentVersion || __APP_VERSION__,
        releaseNotes: res.data.releaseNotes,
        size: res.data.size,
      });
    } catch (error) {
      console.warn('Restore downloaded auto-update error:', error);
      const pendingAutoAvailable = pendingAutoAvailableRef.current;
      pendingAutoAvailableRef.current = null;
      if (pendingAutoAvailable) {
        dispatchAutoAvailable(pendingAutoAvailable);
      }
    } finally {
      restoreDownloadedPendingRef.current = false;
    }
  }, [dispatchAutoAvailable]);

  useEffect(() => {
    void restoreDownloadedUpdate();
  }, [restoreDownloadedUpdate]);

  useEffect(() => {
    let cancelled = false;
    void ipcBridge.update.consumeInstallerLastFailure
      .invoke()
      .then((res) => {
        if (cancelled || !res?.success || !res.data) return;
        dispatch({ type: 'installerLastFailureConsumed', marker: res.data });
      })
      .catch((error) => {
        console.warn('Consume installer last failure marker error:', error);
      });
    return () => {
      cancelled = true;
    };
  }, [dispatch]);

  const openUpdateNotification = useCallback(
    (source: UpdateNotificationOpenSource, userInitiated: boolean) => {
      // Discontinued build: every manual entry point (tray / menu / IPC-open)
      // opens the migration card instead of checking. Flag is compile-time, so
      // this branch is stripped from normal builds.
      if (IS_DISCONTINUED_BUILD) {
        window.dispatchEvent(new CustomEvent(OPEN_MIGRATION_DIALOG_EVENT));
        return;
      }
      const current = stateRef.current;
      dispatch({ type: 'openRequested', source, userInitiated });
      if (
        current.status !== 'downloading' &&
        current.status !== 'downloaded' &&
        current.status !== 'preparing-install'
      ) {
        void checkForUpdates();
      }
    },
    [checkForUpdates]
  );

  useEffect(() => {
    const removeOpenListener = ipcBridge.update.open.on((evt) => {
      openUpdateNotification(evt?.source ?? 'menu', true);
    });
    const handleWindowOpen = (evt: Event) => {
      const source = (evt as CustomEvent<{ source?: UpdateNotificationOpenSource }>).detail?.source ?? 'about';
      openUpdateNotification(source, true);
    };
    window.addEventListener('one-open-update-modal', handleWindowOpen);

    // The About button runs its own check and only reveals the card when an
    // update is actually available, handing over the already-fetched outcome.
    const handleAvailable = (evt: Event) => {
      const outcome = (evt as CustomEvent<AvailableOutcome>).detail;
      if (outcome?.kind === 'available') {
        presentAvailableOutcome(outcome);
      }
    };
    window.addEventListener(UPDATE_AVAILABLE_EVENT, handleAvailable);

    return () => {
      removeOpenListener();
      window.removeEventListener('one-open-update-modal', handleWindowOpen);
      window.removeEventListener(UPDATE_AVAILABLE_EVENT, handleAvailable);
    };
  }, [openUpdateNotification, presentAvailableOutcome]);

  useEffect(() => {
    const removeListener = ipcBridge.autoUpdate.status.on((evt: AutoUpdateStatus) => {
      if (!evt) return;

      switch (evt.status) {
        case 'available':
          if (restoreDownloadedPendingRef.current) {
            pendingAutoAvailableRef.current = evt;
            break;
          }
          dispatchAutoAvailable(evt);
          break;
        case 'downloading': {
          const progress = toAutoProgress(evt, i18n.language);
          if (progress) {
            dispatch({ type: 'autoProgress', progress });
          }
          break;
        }
        case 'downloaded':
          dispatch({ type: 'autoDownloaded' });
          break;
        case 'preparing-install':
          dispatch({ type: 'autoPreparingInstall', version: evt.version });
          break;
        case 'error':
          dispatch({ type: 'autoError', message: evt.error || t('update.downloadFailed') });
          break;
        case 'checking':
        case 'not-available':
        case 'cancelled':
          break;
      }
    });

    return () => removeListener();
  }, [dispatchAutoAvailable, t, i18n.language]);

  useEffect(() => {
    const removeProgressListener = ipcBridge.update.downloadProgress.on((evt: UpdateDownloadProgressEvent) => {
      if (!evt) return;
      dispatch({
        type: 'manualProgress',
        downloadId: evt.downloadId,
        status: evt.status,
        progress: toManualProgress(evt, i18n.language),
        filePath: evt.file_path,
        error: evt.error || t('update.downloadFailed'),
      });
    });

    return () => removeProgressListener();
  }, [t, i18n.language]);

  const openReleasePage = useCallback(() => {
    // Fall back to the public landing page: a "前往查看" link that silently does
    // nothing is worse than one that lands on the downloads page.
    const target = state.releasePageUrl || RELEASES_PAGE_URL;
    void ipcBridge.shell.openExternal.invoke(target).catch((error) => {
      console.error('Failed to open release page:', error);
    });
  }, [state.releasePageUrl]);

  const startAutoDownload = useCallback(async () => {
    dispatch({ type: 'autoDownloadStarted' });
    const res = await ipcBridge.autoUpdate.download.invoke();
    if (!res?.success) {
      dispatch({ type: 'autoError', message: res?.msg || t('update.downloadStartFailed') });
    }
  }, [t]);

  const startManualInstallDownload = useCallback(async () => {
    const asset = state.updateInfo?.recommendedAsset;
    if (!asset) return;

    const callerDownloadId = uuid();
    dispatch({ type: 'manualDownloadStarted', downloadId: callerDownloadId });

    const res = await ipcBridge.update.download.invoke({
      downloadId: callerDownloadId,
      url: asset.url,
      fallbackUrl: asset.fallbackUrl,
      file_name: asset.name,
    });
    if (!res?.success || !res.data) {
      dispatch({ type: 'checkError', message: res?.msg || t('update.downloadStartFailed') });
      return;
    }
    dispatch({
      type: 'manualDownloadReady',
      downloadId: res.data.downloadId,
      filePath: res.data.file_path,
    });
  }, [state.updateInfo?.recommendedAsset, t]);

  const startDownload = useCallback(() => {
    if (state.autoUpdateAvailable) {
      void startAutoDownload();
      return;
    }
    void startManualInstallDownload();
  }, [startAutoDownload, startManualInstallDownload, state.autoUpdateAvailable]);

  // Fetch the update as soon as a check turns one up, instead of waiting for a
  // click: by the time the user decides to install, the bytes are already
  // there. Only for updates the bundled updater can install itself — a
  // manual-install build still needs the user to pick the asset.
  //
  // One attempt per version. Cancelling a download returns the card to
  // "available", and that must stay the user's decision: the manual download
  // button takes over from there rather than the fetch restarting on its own.
  const autoDownloadAttemptedForRef = useRef<string | null>(null);
  useEffect(() => {
    if (IS_DISCONTINUED_BUILD) return;
    if (state.status !== 'available' || !state.autoUpdateAvailable) return;
    const version = getVersionLabelFromState(state);
    if (autoDownloadAttemptedForRef.current === version) return;
    autoDownloadAttemptedForRef.current = version;
    void startAutoDownload();
  }, [state, startAutoDownload]);

  // With the download starting on its own, the "available" card — the one
  // carrying the release-note link — can come and go unread, so the finished
  // card offers the notes too. A download restored from a previous run arrives
  // with none attached, so fetch them when the panel is actually opened: doing
  // it on mount would put a metadata request on every launch that resumes a
  // cached download, for notes most of those launches never display.
  const releaseNotesRequestedForRef = useRef<string | null>(null);
  const ensureReleaseNotes = useCallback(() => {
    const current = stateRef.current;
    if (current.updateInfo?.body || current.autoUpdateInfo?.releaseNotes) return;
    if (current.releaseNotesStatus === 'loading') return;
    const version = getVersionLabelFromState(current);
    if (releaseNotesRequestedForRef.current === version) return;
    releaseNotesRequestedForRef.current = version;
    void loadManualReleaseInfoForDisplay();
  }, [loadManualReleaseInfoForDisplay]);

  const quitAndInstall = useCallback(() => {
    const current = stateRef.current;
    if (current.status === 'preparing-install') return;
    if (current.downloadPath) {
      void ipcBridge.shell.openFile.invoke(current.downloadPath);
      return;
    }
    const version = getVersionLabelFromState(current);
    dispatch({ type: 'autoPreparingInstall', version });
    setUpdateReadyState({
      ready: true,
      version,
      preparing: true,
    });
    void ipcBridge.autoUpdate.quitAndInstall.invoke().catch(() => {
      if (stateRef.current.status !== 'preparing-install') return;
      dispatch({
        type: 'autoError',
        message: t('update.errors.prepareInstallFailed'),
      });
    });
  }, [dispatch, t]);

  const openFile = useCallback(() => {
    if (!state.downloadPath) return;
    void ipcBridge.shell.openFile.invoke(state.downloadPath);
  }, [state.downloadPath]);

  const showInFolder = useCallback(() => {
    if (!state.downloadPath) return;
    void ipcBridge.shell.showItemInFolder.invoke(state.downloadPath);
  }, [state.downloadPath]);

  const viewInstallerLastFailureLog = useCallback(() => {
    const logPath = state.installerLastFailure?.logPath;
    if (!logPath) return;
    void ipcBridge.shell.showItemInFolder.invoke(logPath);
  }, [state.installerLastFailure?.logPath]);

  const dismiss = useCallback((reason: 'later' | 'close') => {
    dispatch({ type: 'dismissRequested', reason });
  }, []);

  const cancelTask = useCallback(async (task: UpdateNotificationActiveTask | null) => {
    if (!task) return;
    if (task.kind === 'manual') {
      await ipcBridge.update.cancelDownload.invoke({ downloadId: task.id });
      return;
    }
    await ipcBridge.autoUpdate.cancelDownload.invoke();
  }, []);

  const cancelDownload = useCallback(() => {
    const task = stateRef.current.activeTask;
    dispatch({ type: 'cancelDownloadRequested' });
    void cancelTask(task).catch((error) => {
      dispatch({
        type: 'autoError',
        message: error instanceof Error ? error.message : String(error),
      });
    });
  }, [cancelTask]);

  const minimize = useCallback(() => {
    dispatch({ type: 'minimizeRequested' });
  }, []);

  const restore = useCallback(() => {
    dispatch({ type: 'restoreRequested' });
  }, []);

  const versionLabel = useMemo(() => getVersionLabelFromState(state), [state]);
  const showManualInstallFallback = Boolean(state.autoUpdateAvailable && state.updateInfo?.recommendedAsset);

  useEffect(() => {
    if ((state.status === 'downloaded' || state.status === 'preparing-install') && versionLabel) {
      setUpdateReadyState({
        ready: true,
        available: true,
        version: versionLabel,
        filePath: state.downloadPath || undefined,
        preparing: state.status === 'preparing-install',
      });
      return;
    }
    // Found but not here yet. Surfaces that only act on a finished download
    // (the About button) still read `ready`, which stays false.
    if ((state.status === 'available' || state.status === 'downloading') && versionLabel) {
      setUpdateReadyState({
        ready: false,
        available: true,
        version: versionLabel,
      });
      return;
    }
    if (state.status === 'idle' || state.status === 'error' || state.status === 'upToDate') {
      setUpdateReadyState({
        ready: false,
        available: false,
        version: '',
      });
    }
  }, [state.downloadPath, state.status, versionLabel]);

  return {
    state,
    versionLabel,
    showManualInstallFallback,
    actions: {
      checkForUpdates,
      ensureReleaseNotes,
      openReleasePage,
      startManualInstallDownload,
      startDownload,
      quitAndInstall,
      openFile,
      showInFolder,
      viewInstallerLastFailureLog,
      dismiss,
      cancelDownload,
      minimize,
      restore,
    },
  };
};
