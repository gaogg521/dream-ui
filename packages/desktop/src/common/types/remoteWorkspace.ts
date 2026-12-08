export const REMOTE_WORKSPACE_CHANNEL = 'remote-workspace:connect';
export const REMOTE_WORKSPACE_PROGRESS = 'remote-workspace:progress';
export const REMOTE_WORKSPACE_CANCEL = 'remote-workspace:cancel';
export const REMOTE_WORKSPACE_IDENTITY = 'remote-workspace:identity';
export const REMOTE_WORKSPACE_DISCONNECT = 'remote-workspace:disconnect';
export const REMOTE_WORKSPACE_OPEN_WINDOWS = 'remote-workspace:open-windows';
export const REMOTE_WORKSPACE_DOCKER_ENGINES = 'remote-workspace:docker-engines';
export const REMOTE_WORKSPACE_DOCKER_CONTAINERS = 'remote-workspace:docker-containers';
export const REMOTE_WORKSPACE_WSL_DISTRIBUTIONS = 'remote-workspace:wsl-distributions';
export const REMOTE_WORKSPACE_WINDOWS_CHANGED = 'remote-workspace:windows-changed';

export type RemoteDockerEngine = { kind: 'context' | 'wsl'; name: string; local?: boolean };
export type RemoteDockerContainer = { name: string; image: string };
export type RemoteDockerContainersResult = { ok: true; containers: RemoteDockerContainer[] } | { ok: false };

export type RemoteWorkspaceProfile = {
  id: string;
  kind?: 'ssh' | 'wsl' | 'docker';
  target: string;
  directory: string;
  port?: number;
  identityFile?: string;
  authentication?: 'key' | 'password';
  dockerEngine?: RemoteDockerEngine;
};

export type RemoteWorkspaceStage = 'probe' | 'download' | 'install' | 'start' | 'open';
export type RemoteWorkspaceIdentity = Pick<RemoteWorkspaceProfile, 'target' | 'directory'>;
export type RemoteWorkspaceFailure = 'passwordRejected' | 'untrustedHost' | 'incompatibleGlibc' | RemoteWorkspaceStage;
export type RemoteWorkspaceResult = { ok: true } | { ok: false; reason: 'cancelled' | RemoteWorkspaceFailure };

declare global {
  interface Window {
    remoteWorkspace?: {
      connect: (profile: RemoteWorkspaceProfile, password?: string) => Promise<RemoteWorkspaceResult>;
      cancel: () => void;
      disconnect: (id: string) => Promise<void>;
      openWindows: () => Promise<string[]>;
      dockerEngines: () => Promise<RemoteDockerEngine[]>;
      dockerContainers: (engine: RemoteDockerEngine) => Promise<RemoteDockerContainersResult>;
      wslDistributions: () => Promise<string[]>;
      onWindowsChanged: (callback: (ids: string[]) => void) => () => void;
      onProgress: (callback: (stage: RemoteWorkspaceStage) => void) => () => void;
    };
    remoteWorkspaceIdentity?: RemoteWorkspaceIdentity;
  }
}
