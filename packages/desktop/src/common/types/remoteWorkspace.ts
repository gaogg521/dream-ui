export const REMOTE_WORKSPACE_CONVERSATIONS = 'remote-workspace:conversations';
export const REMOTE_WORKSPACE_OPEN_CONVERSATION = 'remote-workspace:open-conversation';
export const REMOTE_WORKSPACE_SSH_CREDENTIAL_STATUS = 'remote-workspace:ssh-credential-status';
export const REMOTE_WORKSPACE_DEFAULT_SSH_USER = 'remote-workspace:default-ssh-user';
export const REMOTE_WORKSPACE_SERVICE = 'remote-workspace:service';
export const REMOTE_WORKSPACE_SSH_CREDENTIAL_SAVE = 'remote-workspace:ssh-credential-save';
export const REMOTE_WORKSPACE_SSH_CREDENTIAL_FORGET = 'remote-workspace:ssh-credential-forget';
export const REMOTE_WORKSPACE_CHANNEL = 'remote-workspace:connect';
export const REMOTE_WORKSPACE_PROGRESS = 'remote-workspace:progress';
export const REMOTE_WORKSPACE_CANCEL = 'remote-workspace:cancel';
export const REMOTE_WORKSPACE_IDENTITY = 'remote-workspace:identity';
export const REMOTE_WORKSPACE_ENTER = 'remote-workspace:enter';
export const REMOTE_WORKSPACE_LEAVE = 'remote-workspace:leave';
export const REMOTE_WORKSPACE_ACTIVE = 'remote-workspace:active';
export const REMOTE_WORKSPACE_ACTIVE_CHANGED = 'remote-workspace:active-changed';
export const REMOTE_WORKSPACE_DISCONNECT = 'remote-workspace:disconnect';
export const REMOTE_WORKSPACE_OPEN_WINDOWS = 'remote-workspace:open-windows';
export const REMOTE_WORKSPACE_DOCKER_ENGINES = 'remote-workspace:docker-engines';
export const REMOTE_WORKSPACE_DOCKER_CONTAINERS = 'remote-workspace:docker-containers';
export const REMOTE_WORKSPACE_SSH_CONFIG_ALIASES = 'remote-workspace:ssh-config-aliases';
export const REMOTE_WORKSPACE_WSL_DISTRIBUTIONS = 'remote-workspace:wsl-distributions';
export const REMOTE_WORKSPACE_WINDOWS_CHANGED = 'remote-workspace:windows-changed';

export type RemoteDockerEngine = { kind: 'context' | 'wsl' | 'endpoint'; name: string; local?: boolean };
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
export type RemoteWorkspaceConversation = { id: string; title: string; updatedAt: number };
export type RemoteWorkspaceIdentity = Pick<RemoteWorkspaceProfile, 'target' | 'directory'>;
export type RemoteWorkspaceFailure =
  | 'credentialUnavailable'
  | 'passwordRequired'
  | 'passwordRejected'
  | 'untrustedHost'
  | 'incompatibleGlibc'
  | RemoteWorkspaceStage;
/** What the host reported about itself, for the device card. */
export type RemoteDeviceFacts = {
  hostname?: string;
  /** The account the connection actually logged in as, blank user field resolved. */
  user?: string;
  /** Core release running on the host, e.g. `v0.1.113-glibc-2.28`. */
  coreVersion?: string;
  /**
   * Stable id for the machine, derived on the host from its machine-id. systemd requires
   * that value be treated as confidential and never used directly, so the host hashes it
   * and the raw one never crosses the connection.
   */
  deviceId?: string;
};
export type RemoteWorkspaceResult =
  | { ok: true; credentialSaved?: boolean; device?: RemoteDeviceFacts }
  | { ok: false; reason: 'cancelled' | RemoteWorkspaceFailure };
/** What a remote-service action does to the Core running on the host. */
export type RemoteServiceAction = 'stop' | 'restart' | 'reinstall';

declare global {
  interface Window {
    remoteWorkspace?: {
      connect: (
        profile: RemoteWorkspaceProfile,
        password?: string,
        conversationId?: string
      ) => Promise<RemoteWorkspaceResult>;
      /** The saved secret masked to its first and last characters, or null when none is saved. */
      savedSshCredentialHint: (profile: RemoteWorkspaceProfile) => Promise<string | null>;
      defaultSshUser: () => Promise<string>;
      saveSshCredential: (profile: RemoteWorkspaceProfile, secret: string) => Promise<boolean>;
      forgetSshCredential: (profile: RemoteWorkspaceProfile) => Promise<void>;
      cancel: () => void;
      enter: (id: string, conversationId?: string) => Promise<boolean>;
      conversations: (id: string) => Promise<RemoteWorkspaceConversation[]>;
      leave: () => Promise<void>;
      active: () => Promise<RemoteWorkspaceIdentity | null>;
      onActiveChanged: (callback: (identity: RemoteWorkspaceIdentity | null) => void) => () => void;
      disconnect: (id: string) => Promise<void>;
      /** Act on the Core running on the host behind this workspace. */
      remoteService: (id: string, action: RemoteServiceAction) => Promise<boolean>;
      publishProjects?: (profiles: RemoteWorkspaceProfile[]) => void;
      openWindows: () => Promise<string[]>;
      dockerEngines: () => Promise<RemoteDockerEngine[]>;
      dockerContainers: (engine: RemoteDockerEngine) => Promise<RemoteDockerContainersResult>;
      sshConfigAliases: () => Promise<string[]>;
      wslDistributions: () => Promise<string[]>;
      onWindowsChanged: (callback: (ids: string[]) => void) => () => void;
      onProgress: (callback: (stage: RemoteWorkspaceStage) => void) => () => void;
    };
    remoteWorkspaceIdentity?: RemoteWorkspaceIdentity;
  }
}
