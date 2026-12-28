/**
 * Copyright 2026 One Work
 */

// Hook Sentry IPC so the renderer SDK uses ipcRenderer.send instead of falling
// back to fetch('sentry-ipc://...'), which floods the DevTools Network panel.
// Bundled into this preload via `externalizeDepsPlugin({ exclude: [...] })` so
// Electron's sandbox-mode preload doesn't try to resolve it from node_modules.
import '@sentry/electron/preload';
import { contextBridge, ipcRenderer, webUtils } from 'electron';
import { ADAPTER_BRIDGE_EVENT_KEY } from '../common/adapter/constant';
import type { OfflineOfficeApi, OfficeEvent } from '../common/types/offlineOffice';
import type { FeedbackSubmission } from '../common/types/feedbackDiagnostics';
import {
  REMOTE_WORKSPACE_ACTIVE,
  REMOTE_WORKSPACE_ACTIVE_CHANGED,
  REMOTE_WORKSPACE_ENTER,
  REMOTE_WORKSPACE_CONVERSATIONS,
  REMOTE_WORKSPACE_LEAVE,
  REMOTE_WORKSPACE_CANCEL,
  REMOTE_WORKSPACE_CHANNEL,
  REMOTE_WORKSPACE_DISCONNECT,
  REMOTE_WORKSPACE_DOCKER_CONTAINERS,
  REMOTE_WORKSPACE_DOCKER_ENGINES,
  REMOTE_WORKSPACE_SSH_CONFIG_ALIASES,
  REMOTE_WORKSPACE_DEFAULT_SSH_USER,
  REMOTE_WORKSPACE_SERVICE,
  REMOTE_WORKSPACE_SSH_CREDENTIAL_STATUS,
  REMOTE_WORKSPACE_SSH_CREDENTIAL_SAVE,
  REMOTE_WORKSPACE_SSH_CREDENTIAL_FORGET,
  REMOTE_WORKSPACE_WSL_DISTRIBUTIONS,
  REMOTE_WORKSPACE_WINDOWS_CHANGED,
  REMOTE_WORKSPACE_OPEN_WINDOWS,
  REMOTE_WORKSPACE_PROGRESS,
  type RemoteDockerEngine,
  type RemoteWorkspaceIdentity,
  type RemoteServiceAction,
  type RemoteWorkspaceProfile,
  type RemoteWorkspaceStage,
} from '../common/types/remoteWorkspace';

if (process.platform === 'win32') {
  contextBridge.exposeInMainWorld('oneMaintenance', (action: unknown) =>
    ipcRenderer.invoke('profile:maintenance', action)
  );
  contextBridge.exposeInMainWorld('oneProfileLocation', (choose = false) =>
    ipcRenderer.invoke('profile:location', choose)
  );
}
contextBridge.exposeInMainWorld('remoteWorkspace', {
  publishProjects: (profiles: RemoteWorkspaceProfile[]) => ipcRenderer.send('remote-workspace:web-profiles', profiles),
  connect: (profile: RemoteWorkspaceProfile, password?: string, conversationId?: string) =>
    ipcRenderer.invoke(REMOTE_WORKSPACE_CHANNEL, profile, password, conversationId),
  savedSshCredentialHint: (profile: RemoteWorkspaceProfile) =>
    ipcRenderer.invoke(REMOTE_WORKSPACE_SSH_CREDENTIAL_STATUS, profile),
  defaultSshUser: () => ipcRenderer.invoke(REMOTE_WORKSPACE_DEFAULT_SSH_USER),
  remoteService: (id: string, action: RemoteServiceAction) => ipcRenderer.invoke(REMOTE_WORKSPACE_SERVICE, id, action),
  saveSshCredential: (profile: RemoteWorkspaceProfile, secret: string) =>
    ipcRenderer.invoke(REMOTE_WORKSPACE_SSH_CREDENTIAL_SAVE, profile, secret),
  forgetSshCredential: (profile: RemoteWorkspaceProfile) =>
    ipcRenderer.invoke(REMOTE_WORKSPACE_SSH_CREDENTIAL_FORGET, profile),
  cancel: () => ipcRenderer.send(REMOTE_WORKSPACE_CANCEL),
  enter: (id: string, conversationId?: string) => ipcRenderer.invoke(REMOTE_WORKSPACE_ENTER, id, conversationId),
  conversations: (id: string) => ipcRenderer.invoke(REMOTE_WORKSPACE_CONVERSATIONS, id),
  leave: () => ipcRenderer.invoke(REMOTE_WORKSPACE_LEAVE),
  active: () => ipcRenderer.invoke(REMOTE_WORKSPACE_ACTIVE),
  onActiveChanged: (callback: (identity: RemoteWorkspaceIdentity | null) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, identity: RemoteWorkspaceIdentity | null) =>
      callback(identity);
    ipcRenderer.on(REMOTE_WORKSPACE_ACTIVE_CHANGED, listener);
    return () => ipcRenderer.removeListener(REMOTE_WORKSPACE_ACTIVE_CHANGED, listener);
  },
  disconnect: (id: string) => ipcRenderer.invoke(REMOTE_WORKSPACE_DISCONNECT, id),
  openWindows: () => ipcRenderer.invoke(REMOTE_WORKSPACE_OPEN_WINDOWS),
  dockerEngines: () => ipcRenderer.invoke(REMOTE_WORKSPACE_DOCKER_ENGINES),
  sshConfigAliases: () => ipcRenderer.invoke(REMOTE_WORKSPACE_SSH_CONFIG_ALIASES),
  wslDistributions: () => ipcRenderer.invoke(REMOTE_WORKSPACE_WSL_DISTRIBUTIONS),
  onWindowsChanged: (callback: (ids: string[]) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, ids: string[]) => callback(ids);
    ipcRenderer.on(REMOTE_WORKSPACE_WINDOWS_CHANGED, listener);
    return () => ipcRenderer.removeListener(REMOTE_WORKSPACE_WINDOWS_CHANGED, listener);
  },
  dockerContainers: (engine: RemoteDockerEngine) => ipcRenderer.invoke(REMOTE_WORKSPACE_DOCKER_CONTAINERS, engine),
  onProgress: (callback: (stage: RemoteWorkspaceStage) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, stage: RemoteWorkspaceStage) => callback(stage);
    ipcRenderer.on(REMOTE_WORKSPACE_PROGRESS, listener);
    return () => ipcRenderer.removeListener(REMOTE_WORKSPACE_PROGRESS, listener);
  },
});
const offlineOffice: OfflineOfficeApi = {
  open: (request) => ipcRenderer.invoke('offline-office:open', request),
  unlock: (id) => ipcRenderer.invoke('offline-office:unlock', id),
  dispatch: (id, command) => ipcRenderer.invoke('offline-office:dispatch', id, command),
  bounds: (id, bounds) => ipcRenderer.invoke('offline-office:bounds', id, bounds),
  visibility: (id, visible) => ipcRenderer.invoke('offline-office:visibility', id, visible),
  flush: (id) => ipcRenderer.invoke('offline-office:flush', id),
  close: (id) => ipcRenderer.invoke('offline-office:close', id),
  acknowledge: (id, revision, error) => ipcRenderer.invoke('offline-office:acknowledge', id, revision, error),
  prewarm: () => ipcRenderer.invoke('offline-office:prewarm'),
  releasePrewarm: () => ipcRenderer.invoke('offline-office:release-prewarm'),
  subscribe: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, event: OfficeEvent) => callback(event);
    ipcRenderer.on('offline-office:event', listener);
    return () => ipcRenderer.removeListener('offline-office:event', listener);
  },
};
contextBridge.exposeInMainWorld('__offlineOffice', offlineOffice);

/**
 * @description 注入到renderer进程中, 用于与main进程通信
 * */
contextBridge.exposeInMainWorld('electronAPI', {
  emit: (name: string, data: unknown) => {
    return ipcRenderer
      .invoke(
        ADAPTER_BRIDGE_EVENT_KEY,
        JSON.stringify({
          name: name,
          data: data,
        })
      )
      .catch((error) => {
        console.error('IPC invoke error:', error);
        throw error;
      });
  },
  on: (callback: (payload: { event: unknown; value: unknown }) => void) => {
    const handler = (event: unknown, value: unknown) => {
      callback({ event, value });
    };
    ipcRenderer.on(ADAPTER_BRIDGE_EVENT_KEY, handler);
    return () => {
      ipcRenderer.off(ADAPTER_BRIDGE_EVENT_KEY, handler);
    };
  },
  // 获取拖拽文件/目录的绝对路径 / Get absolute path for dragged file/directory
  getPathForFile: (file: File) => webUtils.getPathForFile(file),
  // Feedback: collect and compress recent log files
  collectFeedbackLogs: () => ipcRenderer.invoke('feedback:collect-logs'),
  submitFeedbackReport: (payload: FeedbackSubmission) => ipcRenderer.invoke('feedback:submit-report', payload),
  // Feedback: capture a screenshot of the current window
  captureFeedbackScreenshot: () => ipcRenderer.invoke('feedback:capture-screenshot'),
  // Feedback: forward diagnostics logs to the main process console
  logFeedbackEvent: (payload: { details?: unknown; level: 'info' | 'warn' | 'error'; message: string }) =>
    ipcRenderer.send('feedback:renderer-log', payload),
  recoverCorruptedDatabase: () => ipcRenderer.invoke('backend:recover-corrupted-database'),
  openDownloadLatest: () => ipcRenderer.invoke('app:open-download-latest'),
  quitFromRecovery: () => ipcRenderer.send('app:quit-from-recovery'),
});

// Synchronously fetch the dreamcore port and expose it to the renderer
// via contextBridge (direct window assignment is invisible under contextIsolation).
const backendPort = ipcRenderer.sendSync('get-backend-port') as number;
const initialLanguage = ipcRenderer.sendSync('get-initial-language') as string | null;
const backendStartupFailed = ipcRenderer.sendSync('get-backend-startup-failed') as boolean;
const backendStartupFailure = ipcRenderer.sendSync('get-backend-startup-failure') as unknown;
const deepLinkScheme = ipcRenderer.sendSync('get-deep-link-scheme') as string;
const browserPartition = ipcRenderer.sendSync('get-browser-partition') as string;
contextBridge.exposeInMainWorld('__backendPort', backendPort > 0 ? backendPort : 0);
contextBridge.exposeInMainWorld('__initialLanguage', initialLanguage ?? null);
contextBridge.exposeInMainWorld('__oneE2ETest', process.env.DREAM_E2E_TEST === '1');
contextBridge.exposeInMainWorld('__backendStartupFailed', backendStartupFailed === true);
contextBridge.exposeInMainWorld('__backendStartupFailure', backendStartupFailure ?? null);
contextBridge.exposeInMainWorld('__deepLinkScheme', deepLinkScheme || 'dream');
contextBridge.exposeInMainWorld('__browserPartition', browserPartition || 'persist:one-browser');

// Backend startup state bridge: `getState` re-reads the current failure info on
// mount (resolves the "READY arrived before the renderer subscribed" race), and
// `subscribe` receives subsequent ready/exit pushes on the backend-startup-state
// channel. All communication stays behind the preload contextBridge.
contextBridge.exposeInMainWorld('__backendStartupBridge', {
  getState: () => ipcRenderer.sendSync('get-backend-startup-failure'),
  subscribe: (callback: (state: unknown) => void) => {
    const handler = (_event: unknown, value: unknown) => callback(value);
    ipcRenderer.on('backend-startup-state', handler);
    return () => {
      ipcRenderer.off('backend-startup-state', handler);
    };
  },
});

// 托盘事件监听 - 将 IPC 事件转换为 DOM 事件
// Tray event listeners - convert IPC events to DOM events
const trayEvents = [
  'tray:navigate-to-guid',
  'tray:navigate-to-conversation',
  'tray:open-about',
  'tray:pause-all-tasks',
  'tray:check-update',
];

for (const channel of trayEvents) {
  ipcRenderer.on(channel, (_event, ...args) => {
    window.dispatchEvent(new CustomEvent(channel, { detail: args[0] }));
  });
}
