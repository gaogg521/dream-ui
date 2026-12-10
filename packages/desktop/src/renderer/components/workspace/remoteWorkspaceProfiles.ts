import type {
  RemoteDeviceFacts,
  RemoteWorkspaceConversation,
  RemoteWorkspaceFailure,
  RemoteWorkspaceProfile,
  RemoteWorkspaceStage,
} from '@/common/types/remoteWorkspace';
import type { TFunction } from 'i18next';

const storageKey = 'onework.remoteWorkspaces';

export const remoteProfilesChanged = 'onework:remote-profiles-changed';

export type SavedRemoteWorkspaceProfile = RemoteWorkspaceProfile & {
  lastResult?: 'success' | RemoteWorkspaceFailure;
  recentLog?: RemoteConnectionLog[];
  conversations?: RemoteWorkspaceConversation[];
  device?: RemoteDeviceFacts;
  /** The connection this device opens by default when more than one is saved for it. */
  isDefault?: boolean;
};

const preferencesKey = 'onework.remoteWorkspacePreferences';

export const remotePreferencesChanged = 'onework:remote-preferences-changed';

export type RemoteWorkspacePreferences = {
  /** Leave the device name off project rows in the sidebar; hovering still shows it. */
  hideDeviceNameOnProjects: boolean;
  /** Reconnect devices seen online recently when the app starts. */
  reconnectOnStart: boolean;
  /**
   * Devices whose card the user opened or closed by hand, by {@link deviceKey}. Only
   * explicit choices are stored, so a device left alone still follows the default of
   * being open while it is connected. A key for a device that is gone is simply unused.
   */
  expandedDevices: Record<string, boolean>;
};

/**
 * Off by default, deliberately. Reconnecting reaches out over SSH and starts a Core on
 * someone else's machine; doing that unasked the first time an existing install launches
 * would be a surprise, so it stays something a person turns on.
 */
const preferenceDefaults: RemoteWorkspacePreferences = {
  hideDeviceNameOnProjects: false,
  reconnectOnStart: false,
  expandedDevices: {},
};

export function readRemotePreferences(): RemoteWorkspacePreferences {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(preferencesKey) ?? '{}');
    if (!stored || typeof stored !== 'object') return preferenceDefaults;
    const saved = stored as Partial<RemoteWorkspacePreferences>;
    return {
      hideDeviceNameOnProjects:
        typeof saved.hideDeviceNameOnProjects === 'boolean'
          ? saved.hideDeviceNameOnProjects
          : preferenceDefaults.hideDeviceNameOnProjects,
      reconnectOnStart:
        typeof saved.reconnectOnStart === 'boolean' ? saved.reconnectOnStart : preferenceDefaults.reconnectOnStart,
      expandedDevices:
        saved.expandedDevices && typeof saved.expandedDevices === 'object'
          ? Object.fromEntries(Object.entries(saved.expandedDevices).filter(([, open]) => typeof open === 'boolean'))
          : {},
    };
  } catch {
    return preferenceDefaults;
  }
}

export function saveRemotePreferences(preferences: RemoteWorkspacePreferences): void {
  localStorage.setItem(preferencesKey, JSON.stringify(preferences));
  window.dispatchEvent(new Event(remotePreferencesChanged));
}

/**
 * Key that decides which saved connections belong to the same machine.
 *
 * The id the host derives for itself is the only one that holds when the same machine is
 * saved twice under different spellings -- an SSH config alias and the address it resolves
 * to are one device, and were two cards before. Everything else falls back to the address.
 */
export function deviceKey(profile: SavedRemoteWorkspaceProfile): string {
  // SSH only. A WSL distro and a Docker container are already addressed by a name that is
  // unique on this machine, and a container's machine-id usually comes from its image or
  // is minted per container -- grouping on it would split one card in two every rebuild
  // and orphan the old one.
  const ssh = !profile.kind || profile.kind === 'ssh';
  if (ssh && profile.device?.deviceId) return 'id:' + profile.device.deviceId;
  return JSON.stringify([
    profile.kind ?? 'ssh',
    profile.target,
    profile.port ?? (profile.kind === undefined || profile.kind === 'ssh' ? 22 : null),
    profile.dockerEngine?.kind,
    profile.dockerEngine?.name,
  ]);
}

/** Saved connections to one device, told apart by how the host is addressed. */
export function connectionKey(profile: SavedRemoteWorkspaceProfile): string {
  return JSON.stringify([profile.kind ?? 'ssh', profile.target, profile.port ?? null, profile.dockerEngine?.name]);
}

export type RemoteConnectionLog =
  | { at: number; stage: RemoteWorkspaceStage }
  | { at: number; result: 'success' | 'cancelled' | RemoteWorkspaceFailure };

export const remoteStageKeys = {
  probe: 'guid.remoteWorkspace.probe',
  download: 'guid.remoteWorkspace.download',
  install: 'guid.remoteWorkspace.install',
  start: 'guid.remoteWorkspace.start',
  open: 'guid.remoteWorkspace.open',
} as const satisfies Record<RemoteWorkspaceStage, string>;

export function remoteFailureMessage(t: TFunction, reason: RemoteWorkspaceFailure): string {
  if (reason === 'credentialUnavailable') return t('guid.remoteWorkspace.credentialUnavailable');
  if (reason === 'passwordRequired') return t('guid.remoteWorkspace.passwordRequired');
  if (reason === 'passwordRejected') return t('guid.remoteWorkspace.passwordRejected');
  if (reason === 'untrustedHost') return t('guid.remoteWorkspace.untrustedHost');
  if (reason === 'incompatibleGlibc') return t('guid.remoteWorkspace.incompatibleGlibc');
  return t('guid.remoteWorkspace.error', { step: t(remoteStageKeys[reason]) });
}

export function readRemoteProfiles(): SavedRemoteWorkspaceProfile[] {
  try {
    const profiles: unknown = JSON.parse(localStorage.getItem(storageKey) ?? '[]');
    if (Array.isArray(profiles)) {
      return profiles.filter(
        (profile: RemoteWorkspaceProfile) =>
          profile &&
          typeof profile.id === 'string' &&
          typeof profile.target === 'string' &&
          typeof profile.directory === 'string'
      );
    }
  } catch {
    // Discovery and new connections remain available if local storage is unavailable.
  }
  return [];
}

export function saveRemoteProfiles(profiles: SavedRemoteWorkspaceProfile[]): void {
  localStorage.setItem(storageKey, JSON.stringify(profiles));
  window.dispatchEvent(new Event(remoteProfilesChanged));
}

export function splitSshTarget(target: string, kind: RemoteWorkspaceProfile['kind'] = 'ssh') {
  const separator = kind === 'ssh' ? target.indexOf('@') : -1;
  return separator > 0
    ? { username: target.slice(0, separator), host: target.slice(separator + 1) }
    : { username: '', host: target };
}
