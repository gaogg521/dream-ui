import path from 'node:path';
import { userInfo } from 'node:os';
import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { app, ipcMain, session, WebContentsView, type BrowserWindow, type WebContents } from 'electron';
import { findAvailablePort, resolveTrialBrokerUrl, startStaticServer, type StaticServerHandle } from '@dream/web-host';
import {
  REMOTE_WORKSPACE_ACTIVE,
  REMOTE_WORKSPACE_ACTIVE_CHANGED,
  REMOTE_WORKSPACE_ENTER,
  REMOTE_WORKSPACE_CONVERSATIONS,
  REMOTE_WORKSPACE_OPEN_CONVERSATION,
  REMOTE_WORKSPACE_LEAVE,
  REMOTE_WORKSPACE_CANCEL,
  REMOTE_WORKSPACE_CHANNEL,
  REMOTE_WORKSPACE_DEFAULT_SSH_USER,
  REMOTE_WORKSPACE_DISCONNECT,
  REMOTE_WORKSPACE_SERVICE,
  REMOTE_WORKSPACE_DOCKER_CONTAINERS,
  REMOTE_WORKSPACE_DOCKER_ENGINES,
  REMOTE_WORKSPACE_SSH_CONFIG_ALIASES,
  REMOTE_WORKSPACE_SSH_CREDENTIAL_STATUS,
  REMOTE_WORKSPACE_SSH_CREDENTIAL_SAVE,
  REMOTE_WORKSPACE_SSH_CREDENTIAL_FORGET,
  REMOTE_WORKSPACE_WSL_DISTRIBUTIONS,
  REMOTE_WORKSPACE_WINDOWS_CHANGED,
  REMOTE_WORKSPACE_IDENTITY,
  REMOTE_WORKSPACE_PROGRESS,
  REMOTE_WORKSPACE_OPEN_WINDOWS,
  type RemoteWorkspaceIdentity,
  type RemoteServiceAction,
  type RemoteWorkspaceProfile,
  type RemoteWorkspaceResult,
  type RemoteWorkspaceStage,
} from '@/common/types/remoteWorkspace';
import rootPackage from '../../../../../../package.json';
import { install, launch, probe, stop, uninstall } from './bootstrap';
import { forgetSshCredential, loadSshCredential, maskSecret, saveSshCredential } from './credentials';
import { listProjectConversations } from './conversations';
import { syncModelProviders } from './models';
import { listSshConfigAliases } from './sshConfig';
import { newestBaseline, parseRuntime, standardGlibc, suitableGlibc, selectCompatibilityBuild } from './compatibility';
import { listDockerContainers, listDockerEngines, listWslDistributions } from './docker';
import { createPasswordTarget, PasswordSshError, type PasswordTarget } from './password';
import {
  awaitForward,
  downloadCore,
  downloadCompatibilityCatalog,
  openForward,
  runTargetCommand,
  validateProfile,
  type WorkspaceForward,
} from './ssh';

type Workspace = {
  view: WebContentsView;
  origin: string;
  localPort: number;
  identity: RemoteWorkspaceIdentity;
  ready: boolean;
  service: (action: RemoteServiceAction) => Promise<boolean>;
};

const workspaces = new Map<string, Workspace>();
const connecting = new Set<string>();
const pending = new Map<number, AbortController>();
const version = rootPackage.dreamcoreVersion;

function connectedIds(): string[] {
  return [...workspaces].filter(([, workspace]) => workspace.ready).map(([id]) => id);
}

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
  rendererDevServerUrl: string | undefined,
  onClosed: (view: WebContentsView) => void,
  sshPassword?: string,
  conversationId?: string
): Promise<RemoteWorkspaceResult> {
  let stage: RemoteWorkspaceStage = 'probe';
  let forward: WorkspaceForward | undefined;
  let proxy: StaticServerHandle | undefined;
  let contents: WebContents | undefined;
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
    const runtime = parseRuntime(await run(probe, [profile.id, version, profile.directory]));
    if (!runtime.glibc) return { ok: false, reason: 'incompatibleGlibc' };
    const { target, glibc, installed } = runtime;
    let slot = version;
    let build: ReturnType<typeof selectCompatibilityBuild>;
    if (!suitableGlibc(glibc, standardGlibc[target])) {
      const prefix = version + '-glibc-';
      const cached = newestBaseline(
        installed.filter((name) => name.startsWith(prefix)).map((name) => name.slice(prefix.length)),
        glibc
      );
      if (cached) {
        slot = prefix + cached;
      } else {
        const catalog = await downloadCompatibilityCatalog(version, signal);
        build = selectCompatibilityBuild(catalog, version, target, glibc);
        if (!build) return { ok: false, reason: 'incompatibleGlibc' };
        slot = prefix + build.glibc;
      }
    }
    console.info(
      '[remote-workspace] runtime %s %s glibc %s, selected %s',
      runtime.distribution ?? 'linux',
      target,
      glibc,
      slot
    );
    if (!installed.includes(slot)) {
      report('download');
      const archive = await downloadCore(version, target, signal, build);
      report('install');
      const digest = createHash('sha256').update(archive).digest('hex');
      await run(install, [profile.id, slot, digest], archive);
    }

    report('start');
    const { port, username, password } = parseLaunchOutput(
      await run(launch, [
        profile.id,
        slot,
        profile.directory,
        app.getVersion(),
        version.slice(1),
        resolveTrialBrokerUrl(app.isPackaged) ?? '',
      ])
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

    // Before the window loads: a remote Core is a bare install, so without this the
    // remote window opens on "no model configured" while the same person has models
    // set up right here.
    const [csrfCookie] = await isolatedSession.cookies.get({ url: origin, name: 'dream-csrf-token' });
    const synced = await syncModelProviders(
      (url, options) => isolatedSession.fetch(url, options),
      origin,
      signal,
      csrfCookie && decodeURIComponent(csrfCookie.value)
    );
    if (synced.copied > 0) {
      console.info('[remote-workspace] copied %d model provider(s) to the remote Core', synced.copied);
    }

    signal.throwIfAborted();
    const view = new WebContentsView({
      webPreferences: {
        session: isolatedSession,
        preload: path.join(__dirname, '../preload/remoteWorkspace.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });
    const remoteContents = view.webContents;
    contents = remoteContents;
    const service = async (action: RemoteServiceAction): Promise<boolean> => {
      try {
        // A fresh signal and password target: the connection's own ones are tied to the
        // ten-minute connect budget and are long gone by the time a user acts on the card.
        const signal = AbortSignal.timeout(5 * 60_000);
        const target = sshPassword === undefined ? undefined : await createPasswordTarget(profile, sshPassword, signal);
        const run = (script: string, args: string[]) =>
          runTargetCommand(profile, script, args, signal, undefined, target);
        // Stop first in every case. `launch` decides whether a Core is already running by
        // comparing the recorded pid's /proc/<pid>/exe with the release binary, so a
        // reinstall that replaced that file behind a live process would no longer match it
        // and would start a second Core on the same SQLite data directory.
        await run(stop, [profile.id, slot]);
        if (action === 'reinstall') await run(uninstall, [profile.id, slot]);
        if (action !== 'stop') {
          const brokerUrl = resolveTrialBrokerUrl(app.isPackaged) ?? '';
          await run(launch, [profile.id, slot, profile.directory, app.getVersion(), version.slice(1), brokerUrl]);
        }
        return true;
      } catch (error) {
        console.warn('[remote-workspace] remote service action %s failed:', action, error);
        return false;
      }
    };
    const workspace = {
      view,
      localPort,
      origin,
      identity: { target: profile.target, directory: profile.directory },
      ready: false,
      service,
    };
    workspaces.set(profile.id, workspace);
    remoteContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    const keepLocal = (event: Electron.Event, url: string) => {
      if (new URL(url).origin !== origin) event.preventDefault();
    };
    remoteContents.on('will-navigate', keepLocal);
    remoteContents.on('will-redirect', keepLocal);
    remoteContents.once('destroyed', () => {
      workspaces.delete(profile.id);
      onClosed(view);
      if (!sender.isDestroyed()) sender.send(REMOTE_WORKSPACE_WINDOWS_CHANGED, connectedIds());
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
      if (!remoteContents.isDestroyed()) remoteContents.close();
    };
    forward.onClose(() => void reconnect());
    await remoteContents.loadURL(
      conversationId ? origin + '/#/conversation/' + encodeURIComponent(conversationId) : origin
    );
    signal.throwIfAborted();
    workspace.ready = true;
    if (!sender.isDestroyed()) sender.send(REMOTE_WORKSPACE_WINDOWS_CHANGED, connectedIds());
    return {
      ok: true,
      device: { hostname: runtime.hostname, user: runtime.user, deviceId: runtime.deviceId, coreVersion: slot },
    };
  } catch (error) {
    if (contents && !contents.isDestroyed()) contents.close();
    cleanup();
    if (controller.signal.aborted) return { ok: false, reason: 'cancelled' };
    if (error instanceof PasswordSshError) return { ok: false, reason: error.reason };
    console.warn('[remote-workspace] connection failed at %s', stage);
    return { ok: false, reason: stage };
  }
}

const webProfiles = new Map<string, RemoteWorkspaceProfile>();
let connectSaved: ((profile: RemoteWorkspaceProfile) => Promise<boolean>) | undefined;

export async function openWebProject(id: string) {
  const profile = webProfiles.get(id);
  if (!profile || (!workspaces.get(id)?.ready && !(await connectSaved?.(profile)))) return;
  const workspace = workspaces.get(id);
  if (!workspace?.ready) return;
  return {
    directory: workspace.identity.directory,
    target: workspace.identity.target.split('@').at(-1) ?? '',
    async resolve() {
      if (!webProfiles.has(id) || workspaces.get(id) !== workspace || workspace.view.webContents.isDestroyed()) return;
      const cookies = await workspace.view.webContents.session.cookies.get({ url: workspace.origin });
      const sessionCookie = cookies.find((c) => c.name === 'dream-session');
      const csrf = cookies.find((c) => c.name === 'dream-csrf-token');
      if (!sessionCookie || !csrf) return;
      return {
        port: workspace.localPort,
        cookie: 'dream-session=' + sessionCookie.value + '; dream-csrf-token=' + csrf.value,
        csrf: decodeURIComponent(csrf.value),
      };
    },
  };
}

export function registerRemoteWorkspace(
  getMainWindow: () => BrowserWindow | null,
  rendererDirectory: string,
  rendererDevServerUrl?: string
): void {
  function isMainFrame(event: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent): boolean {
    return event.sender === getMainWindow()?.webContents && event.senderFrame === event.sender.mainFrame;
  }

  let active: { host: BrowserWindow; workspace: Workspace; resize: () => void } | undefined;

  function leave() {
    if (!active) return;
    const { host, workspace, resize } = active;
    active = undefined;
    host.off('resize', resize);
    if (!host.isDestroyed()) {
      host.contentView.removeChildView(workspace.view);
      if (!host.webContents.isDestroyed()) {
        host.webContents.send(REMOTE_WORKSPACE_ACTIVE_CHANGED, null);
        host.webContents.focus();
      }
    }
  }

  ipcMain.handle(REMOTE_WORKSPACE_CONVERSATIONS, (event, id: string) => {
    if (!isMainFrame(event)) return [];
    const workspace = workspaces.get(id);
    if (!workspace?.ready || workspace.view.webContents.isDestroyed())
      throw new Error('Remote workspace is disconnected');
    return listProjectConversations(
      (url, options) => workspace.view.webContents.session.fetch(url, options),
      workspace.origin,
      workspace.identity.directory
    );
  });
  ipcMain.handle(REMOTE_WORKSPACE_ENTER, (event, id: string, conversationId?: string) => {
    const host = getMainWindow();
    const workspace = workspaces.get(id);
    if (!host || !isMainFrame(event) || !workspace?.ready || workspace.view.webContents.isDestroyed()) return false;
    if (conversationId !== undefined) {
      if (typeof conversationId !== 'string' || !conversationId || conversationId.length > 256) return false;
      workspace.view.webContents.send(REMOTE_WORKSPACE_OPEN_CONVERSATION, conversationId);
    }
    if (active?.workspace === workspace) return true;
    leave();
    const resize = () => {
      const { width, height } = host.getContentBounds();
      const zoom = host.webContents.getZoomFactor();
      // Leave the host title bar, including its return control, accessible.
      const top = Math.round((process.platform === 'darwin' ? 45 : 36) * zoom);
      workspace.view.setBounds({ x: 0, y: top, width, height: Math.max(0, height - top) });
    };
    active = { host, workspace, resize };
    resize();
    host.on('resize', resize);
    host.contentView.addChildView(workspace.view);
    host.webContents.send(REMOTE_WORKSPACE_ACTIVE_CHANGED, workspace.identity);
    workspace.view.webContents.focus();
    return true;
  });

  ipcMain.handle(REMOTE_WORKSPACE_ACTIVE, (event) =>
    isMainFrame(event) ? (active?.workspace.identity ?? null) : null
  );
  ipcMain.handle(REMOTE_WORKSPACE_LEAVE, (event) => {
    if (isMainFrame(event)) leave();
  });

  ipcMain.on('remote-workspace:web-profiles', (event, profiles: RemoteWorkspaceProfile[]) => {
    if (!isMainFrame(event) || !Array.isArray(profiles)) return;
    webProfiles.clear();
    for (const profile of profiles) {
      try {
        validateProfile(profile);
        webProfiles.set(profile.id, profile);
      } catch {
        continue;
      }
    }
  });
  connectSaved = async (profile) => {
    const sender = getMainWindow()?.webContents;
    if (!sender || sender.isDestroyed() || connecting.has(profile.id)) return false;
    connecting.add(profile.id);
    const controller = new AbortController();
    const close = () => controller.abort();
    sender.once('destroyed', close);
    try {
      const ssh = !profile.kind || profile.kind === 'ssh';
      const password = ssh && profile.authentication === 'password';
      const saved = ssh && !profile.identityFile ? await loadSshCredential(profile) : undefined;
      if (password && !saved) return false;
      const resolved = ssh && !password && saved ? { ...profile, identityFile: saved } : profile;
      const result = await openWorkspace(
        resolved,
        sender,
        controller,
        rendererDirectory,
        rendererDevServerUrl,
        (view) => {
          if (active?.workspace.view === view) leave();
        },
        password ? saved : undefined
      );
      return result.ok;
    } finally {
      sender.off('destroyed', close);
      connecting.delete(profile.id);
    }
  };
  const watchedHosts = new WeakSet<WebContents>();
  ipcMain.handle(
    REMOTE_WORKSPACE_CHANNEL,
    async (
      event,
      profile: RemoteWorkspaceProfile,
      password?: string,
      conversationId?: string
    ): Promise<RemoteWorkspaceResult> => {
      if (
        !isMainFrame(event) ||
        (conversationId !== undefined &&
          (typeof conversationId !== 'string' || !conversationId || conversationId.length > 256))
      ) {
        return { ok: false, reason: 'probe' };
      }
      try {
        validateProfile(profile);
      } catch {
        return { ok: false, reason: 'probe' };
      }
      if (workspaces.get(profile.id)?.ready) return { ok: true };
      if (!watchedHosts.has(event.sender)) {
        watchedHosts.add(event.sender);
        event.sender.once('destroyed', () => {
          for (const { view } of workspaces.values()) {
            if (!view.webContents.isDestroyed()) view.webContents.close();
          }
        });
      }
      const senderId = event.sender.id;
      if (connecting.has(profile.id) || pending.has(senderId)) return { ok: false, reason: 'probe' };
      const controller = new AbortController();
      const abort = () => controller.abort();
      event.sender.once('destroyed', abort);
      connecting.add(profile.id);
      pending.set(senderId, controller);
      try {
        const ssh = !profile.kind || profile.kind === 'ssh';
        const passwordMode = ssh && profile.authentication === 'password';
        const supplied = ssh ? (passwordMode ? password : profile.identityFile) : undefined;
        const stored = ssh && !supplied ? await loadSshCredential(profile) : undefined;
        if (passwordMode && !supplied && !stored) return { ok: false, reason: 'passwordRequired' };
        if (passwordMode && supplied && (typeof supplied !== 'string' || supplied.length > 4096)) {
          return { ok: false, reason: 'passwordRejected' };
        }
        const resolved = ssh && !passwordMode && stored ? { ...profile, identityFile: stored } : profile;
        const result = await openWorkspace(
          resolved,
          event.sender,
          controller,
          rendererDirectory,
          rendererDevServerUrl,
          (view) => {
            if (active?.workspace.view === view) leave();
          },
          passwordMode ? supplied || stored : undefined,
          conversationId
        );
        if (result.ok && supplied) {
          // Keep the device facts: the caller stores them on the saved profile, and
          // dropping them here would leave the card blank whenever a secret was supplied.
          return { ...result, credentialSaved: await saveSshCredential(profile, supplied) };
        }
        return result;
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
  ipcMain.handle(REMOTE_WORKSPACE_SSH_CREDENTIAL_STATUS, async (event, profile: RemoteWorkspaceProfile) => {
    if (!isMainFrame(event)) return null;
    // Masked here rather than in the renderer: the secret itself never leaves this process.
    const secret = await loadSshCredential(profile);
    if (!secret) return null;
    // A key path is not a secret and is the only way to tell which key is on file, so it
    // comes back as it is; a password is masked to its ends.
    return profile.authentication === 'password' ? maskSecret(secret) : secret;
  });
  // An empty user field does not mean root: OpenSSH falls back to this account's own login
  // name, so the field has to say which name a blank will actually connect as.
  ipcMain.handle(REMOTE_WORKSPACE_DEFAULT_SSH_USER, (event) => (isMainFrame(event) ? userInfo().username : ''));
  ipcMain.handle(REMOTE_WORKSPACE_SSH_CREDENTIAL_SAVE, (event, profile: RemoteWorkspaceProfile, secret: string) =>
    isMainFrame(event) ? saveSshCredential(profile, secret) : false
  );
  ipcMain.handle(REMOTE_WORKSPACE_SSH_CREDENTIAL_FORGET, (event, profile: RemoteWorkspaceProfile) =>
    isMainFrame(event) ? forgetSshCredential(profile) : undefined
  );
  ipcMain.handle(REMOTE_WORKSPACE_OPEN_WINDOWS, (event) => (isMainFrame(event) ? connectedIds() : []));
  ipcMain.handle(REMOTE_WORKSPACE_DOCKER_ENGINES, (event) => (isMainFrame(event) ? listDockerEngines() : []));
  ipcMain.handle(REMOTE_WORKSPACE_SSH_CONFIG_ALIASES, (event) => (isMainFrame(event) ? listSshConfigAliases() : []));
  ipcMain.handle(REMOTE_WORKSPACE_WSL_DISTRIBUTIONS, (event) => (isMainFrame(event) ? listWslDistributions() : []));
  ipcMain.handle(REMOTE_WORKSPACE_DOCKER_CONTAINERS, (event, engine: unknown) =>
    isMainFrame(event) ? listDockerContainers(engine) : { ok: false }
  );
  // Disconnecting tears down this side only: the Core keeps running on the host, so work
  // started there continues and the next connection reuses it instead of starting cold.
  // Ending it is a separate, explicit action on the device card.
  ipcMain.handle(REMOTE_WORKSPACE_DISCONNECT, (event, id: string) => {
    if (isMainFrame(event)) workspaces.get(id)?.view.webContents.close();
  });
  ipcMain.handle(REMOTE_WORKSPACE_SERVICE, async (event, id: string, action: RemoteServiceAction) => {
    if (!isMainFrame(event) || (action !== 'stop' && action !== 'restart' && action !== 'reinstall')) return false;
    const workspace = workspaces.get(id);
    if (!workspace) return false;
    const { service } = workspace;
    // Every action pulls the Core out from under the open window. A restart is no
    // exception: the Core binds an ephemeral port, so the one that comes back is not the
    // one this window's SSH forward points at (measured: 34325 -> 39791). Close the view
    // rather than leave it aimed at a dead port; the caller reconnects afterwards.
    workspace.view.webContents.close();
    return service(action);
  });
  ipcMain.on(REMOTE_WORKSPACE_IDENTITY, (event) => {
    event.returnValue =
      [...workspaces.values()].find(({ view }) => view.webContents === event.sender)?.identity ?? null;
  });
  app.once('before-quit', () => {
    pending.forEach((controller) => controller.abort());
    leave();
    // Only the local side is torn down here. The remote Core is left running on purpose:
    // quitting is not "I am done with this host", and reusing the live Core is what makes
    // the next connection immediate. Electron does not wait for async work in this event
    // anyway, so an SSH round trip here could not be relied on. Users end a remote Core
    // through "disconnect".
    workspaces.forEach(({ view }) => view.webContents.close());
  });
}
