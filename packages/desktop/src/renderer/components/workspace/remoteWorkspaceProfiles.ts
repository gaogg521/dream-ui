import type { RemoteWorkspaceProfile } from '@/common/types/remoteWorkspace';

const storageKey = 'onework.remoteWorkspaces';

export const remoteProfilesChanged = 'onework:remote-profiles-changed';

export function readRemoteProfiles(): RemoteWorkspaceProfile[] {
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

export function saveRemoteProfiles(profiles: RemoteWorkspaceProfile[]): void {
  localStorage.setItem(storageKey, JSON.stringify(profiles));
  window.dispatchEvent(new Event(remoteProfilesChanged));
}
