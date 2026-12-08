import path from 'node:path';
import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { app, BrowserWindow, ipcMain, session, type WebContents } from 'electron';
import { findAvailablePort, startStaticServer, type StaticServerHandle } from '@dream/web-host';
import {
  REMOTE_WORKSPACE_CANCEL,
  REMOTE_WORKSPACE_CHANNEL,
  REMOTE_WORKSPACE_DISCONNECT,
  REMOTE_WORKSPACE_DOCKER_CONTAINERS,
  REMOTE_WORKSPACE_DOCKER_ENGINES,
  REMOTE_WORKSPACE_WSL_DISTRIBUTIONS,
  REMOTE_WORKSPACE_WINDOWS_CHANGED,
  REMOTE_WORKSPACE_IDENTITY,
  REMOTE_WORKSPACE_PROGRESS,
  REMOTE_WORKSPACE_OPEN_WINDOWS,
  type RemoteWorkspaceIdentity,
  type RemoteWorkspaceProfile,
  type RemoteWorkspaceResult,
  type RemoteWorkspaceStage,
} from '@/common/types/remoteWorkspace';
import rootPackage from '../../../../../../package.json';
import { install, launch, probe } from './bootstrap';
import { listDockerContainers, listDockerEngines, listWslDistributions } from './docker';
import { createPasswordTarget, PasswordSshError, type PasswordTarget } from './password';
import {
  awaitForward,
  downloadCore,
  openForward,
  runTargetCommand,
  validateProfile,
  type WorkspaceForward,
} from './ssh';

type Workspace = { window: BrowserWindow; identity: RemoteWorkspaceIdentity };

const workspaces = new Map<string, Workspace>();
const connecting = new Set<string>();
const pending = new Map<number, AbortController>();
const version = rootPackage.dreamcoreVersion;

function parseLaunchOutput(output: string): { port: number; username: string; password: string } {
  const match = /^(\d{1,5})\r?\nPassword reset for user: ([^\r\n]+)\r?\nNew password: ([^\r\n]+)$/.exec(output);
  if (!match) throw new Error('Invalid remote service response');
  const port = Number(match[1]);
  if (port < 1 || port > 65535) throw new Error('Invalid remote service port');
  return { port, username: match[2], password: match[3] };
}

async function startForward(
  profile: RemoteWorkspaceProfile,
  localPort: number,
  remotePort: number,
  signal: AbortSignal,
  passwordTarget?: PasswordTarget
): Promise<WorkspaceForward> {
  signal.throwIfAborted();
  const tunnel = passwordTarget
    ? await passwordTarget.forward(localPort, remotePort, signal)
    : await openForward(profile, localPort, remotePort);
  try {
    await awaitForward(tunnel, localPort, version, signal);
    return tunnel;
  } catch (error) {
    tunnel.stop();
    throw error;
  }
}

async function openWorkspace(
  profile: RemoteWorkspaceProfile,
  sender: WebContents,
  controller: AbortController,
  rendererDirectory: string,
  rendererDevServerUrl?: string,
  sshPassword?: string
): Promise<RemoteWorkspaceResult> {
  let stage: RemoteWorkspaceStage = 'probe';
  let forward: WorkspaceForward | undefined;
  let proxy: StaticServerHandle | undefined;
  let win: BrowserWindow | undefined;
  const lifetime = new AbortController();
  const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(10 * 60_000)]);
  const report = (next: RemoteWorkspaceStage) => {
    stage = next;
    if (!sender.isDestroyed()) sender.send(REMOTE_WORKSPACE_PROGRESS, next);
  };
  const cleanup = () => {
    lifetime.abort();
    forward?.stop();
    void proxy?.stop();
  };
  try {
    report('probe');
    const passwordTarget =
      sshPassword === undefined ? undefined : await createPasswordTarget(profile, sshPassword, signal);
    const run = (script: string, args: string[], archive?: Buffer) =>
      runTargetCommand(profile, script, args, signal, archive, passwordTarget);
    const args = [profile.id, version, profile.directory];
    const status = await run(probe, args);
    const [target, installed] = status.split(/\r?\n/);
    if (!/^(x86_64|aarch64)-unknown-linux-gnu$/.test(target)) throw new Error('Unsupported remote target');
    if (installed === 'incompatible-glibc') return { ok: false, reason: 'incompatibleGlibc' };
    if (installed !== 'installed') {
      report('download');
      const archive = await downloadCore(version, target, signal);
      report('install');
      const digest = createHash('sha256').update(archive).digest('hex');
      await run(install, [profile.id, version, digest], archive);
    }

    report('start');
    const { port, username, password } = parseLaunchOutput(
      await run(launch, [...args, app.getVersion(), version.slice(1)])
    );
    const localPort = await findAvailablePort();
    forward = await startForward(profile, localPort, port, signal, passwordTarget);

    report('open');
    proxy = await startStaticServer({
      staticDir: rendererDirectory,
      rendererDevServerUrl,
      backendPort: localPort,
      port: 0,
    });
    const origin = proxy.localUrl;
    const isolatedSession = session.fromPartition('remote-workspace-' + profile.id);
    const login = await isolatedSession.fetch(origin + '/login', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password, remember: false }),
      signal,
    });
    if (!login.ok) throw new Error('Remote workspace login failed');
    await login.body?.cancel();
    const user = await isolatedSession.fetch(origin + '/api/auth/user', { credentials: 'include', signal });
    const identity = (await user.json()) as { success?: boolean; user?: { username?: string } };
    if (!user.ok || !identity.success || identity.user?.username !== username) {
      throw new Error('Remote workspace login was not verified');
    }

    signal.throwIfAborted();
    const title = profile.target + ' · ' + profile.directory;
    win = new BrowserWindow({
      title,
      width: 1280,
      height: 860,
      show: false,
      autoHideMenuBar: true,
      webPreferences: {
        session: isolatedSession,
        preload: path.join(__dirname, '../preload/remoteWorkspace.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });
    const remoteWindow = win;
    const contents = remoteWindow.webContents;
    workspaces.set(profile.id, {
      window: remoteWindow,
      identity: { target: profile.target, directory: profile.directory },
    });
    remoteWindow.on('page-title-updated', (event) => event.preventDefault());
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    const keepLocal = (event: Electron.Event, url: string) => {
      if (new URL(url).origin !== origin) event.preventDefault();
    };
    contents.on('will-navigate', keepLocal);
    contents.on('will-redirect', keepLocal);
    remoteWindow.once('closed', () => {
      workspaces.delete(profile.id);
      if (!sender.isDestroyed()) sender.send(REMOTE_WORKSPACE_WINDOWS_CHANGED, [...workspaces.keys()]);
      cleanup();
    });

    const reconnect = async () => {
      if (lifetime.signal.aborted) return;
      for (let attempt = 0; attempt < 5; attempt++) {
        try {
          await delay((attempt + 1) * 1_500, undefined, { signal: lifetime.signal });
          const target =
            sshPassword === undefined ? undefined : await createPasswordTarget(profile, sshPassword, lifetime.signal);
          forward = await startForward(profile, localPort, port, lifetime.signal, target);
          forward.onClose(() => void reconnect());
          return;
        } catch {
          if (lifetime.signal.aborted) return;
        }
      }
      if (!remoteWindow.isDestroyed()) remoteWindow.close();
    };
    forward.onClose(() => void reconnect());
    await remoteWindow.loadURL(origin);
    signal.throwIfAborted();
    remoteWindow.show();
    if (!sender.isDestroyed()) sender.send(REMOTE_WORKSPACE_WINDOWS_CHANGED, [...workspaces.keys()]);
    return { ok: true };
  } catch (error) {
    win?.destroy();
    cleanup();
    if (controller.signal.aborted) return { ok: false, reason: 'cancelled' };
    if (error instanceof PasswordSshError) return { ok: false, reason: error.reason };
    console.warn('[remote-workspace] connection failed at %s', stage);
    return { ok: false, reason: stage };
  }
}

export function registerRemoteWorkspace(
  getMainWindow: () => BrowserWindow | null,
  rendererDirectory: string,
  rendererDevServerUrl?: string
): void {
  function isMainFrame(event: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent): boolean {
    return event.sender === getMainWindow()?.webContents && event.senderFrame === event.sender.mainFrame;
  }

  ipcMain.handle(
    REMOTE_WORKSPACE_CHANNEL,
    async (event, profile: RemoteWorkspaceProfile, password?: string): Promise<RemoteWorkspaceResult> => {
      if (!isMainFrame(event)) return { ok: false, reason: 'probe' };
      try {
        validateProfile(profile);
      } catch {
        return { ok: false, reason: 'probe' };
      }
      if (
        profile.authentication === 'password' &&
        (typeof password !== 'string' || password.length === 0 || password.length > 4096)
      ) {
        return { ok: false, reason: 'passwordRejected' };
      }
      const existing = workspaces.get(profile.id);
      if (existing) {
        existing.window.focus();
        return { ok: true };
      }
      const senderId = event.sender.id;
      if (connecting.has(profile.id) || pending.has(senderId)) return { ok: false, reason: 'probe' };
      const controller = new AbortController();
      const abort = () => controller.abort();
      event.sender.once('destroyed', abort);
      connecting.add(profile.id);
      pending.set(senderId, controller);
      try {
        return await openWorkspace(
          profile,
          event.sender,
          controller,
          rendererDirectory,
          rendererDevServerUrl,
          profile.authentication === 'password' ? password : undefined
        );
      } finally {
        event.sender.off('destroyed', abort);
        connecting.delete(profile.id);
        pending.delete(senderId);
      }
    }
  );
  ipcMain.on(REMOTE_WORKSPACE_CANCEL, (event) => {
    if (isMainFrame(event)) pending.get(event.sender.id)?.abort();
  });
  ipcMain.handle(REMOTE_WORKSPACE_OPEN_WINDOWS, (event) => (isMainFrame(event) ? [...workspaces.keys()] : []));
  ipcMain.handle(REMOTE_WORKSPACE_DOCKER_ENGINES, (event) => (isMainFrame(event) ? listDockerEngines() : []));
  ipcMain.handle(REMOTE_WORKSPACE_WSL_DISTRIBUTIONS, (event) => (isMainFrame(event) ? listWslDistributions() : []));
  ipcMain.handle(REMOTE_WORKSPACE_DOCKER_CONTAINERS, (event, engine: unknown) =>
    isMainFrame(event) ? listDockerContainers(engine) : { ok: false }
  );
  ipcMain.handle(REMOTE_WORKSPACE_DISCONNECT, (event, id: string) => {
    if (isMainFrame(event)) workspaces.get(id)?.window.close();
  });
  ipcMain.on(REMOTE_WORKSPACE_IDENTITY, (event) => {
    event.returnValue =
      [...workspaces.values()].find(({ window }) => window.webContents === event.sender)?.identity ?? null;
  });
  app.once('before-quit', () => {
    pending.forEach((controller) => controller.abort());
    workspaces.forEach(({ window }) => window.destroy());
  });
}
