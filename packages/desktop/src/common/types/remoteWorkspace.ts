export const REMOTE_WORKSPACE_CHANNEL = 'remote-workspace:connect';
export const REMOTE_WORKSPACE_PROGRESS = 'remote-workspace:progress';
export const REMOTE_WORKSPACE_CANCEL = 'remote-workspace:cancel';
export const REMOTE_WORKSPACE_IDENTITY = 'remote-workspace:identity';
export const REMOTE_WORKSPACE_DISCONNECT = 'remote-workspace:disconnect';
export const REMOTE_WORKSPACE_OPEN_WINDOWS = 'remote-workspace:open-windows';

export type RemoteWorkspaceProfile = {
  id: string;
  kind?: 'ssh' | 'wsl' | 'docker';
  target: string;
  directory: string;
  port?: number;
  identityFile?: string;
  authentication?: 'key' | 'password';
};

export type RemoteWorkspaceStage = 'probe' | 'download' | 'install' | 'start' | 'open';
export type RemoteWorkspaceIdentity = Pick<RemoteWorkspaceProfile, 'target' | 'directory'>;
export type RemoteWorkspaceFailure = 'passwordRejected' | 'untrustedHost' | RemoteWorkspaceStage;
export type RemoteWorkspaceResult = { ok: true } | { ok: false; reason: 'cancelled' | RemoteWorkspaceFailure };

declare global {
  interface Window {
    remoteWorkspace?: {
      connect: (profile: RemoteWorkspaceProfile, password?: string) => Promise<RemoteWorkspaceResult>;
      cancel: () => void;
      disconnect: (id: string) => Promise<void>;
      openWindows: () => Promise<string[]>;
      onProgress: (callback: (stage: RemoteWorkspaceStage) => void) => () => void;
    };
    remoteWorkspaceIdentity?: RemoteWorkspaceIdentity;
  }
}
