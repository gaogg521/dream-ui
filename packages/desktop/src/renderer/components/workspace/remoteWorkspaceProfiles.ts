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
};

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
