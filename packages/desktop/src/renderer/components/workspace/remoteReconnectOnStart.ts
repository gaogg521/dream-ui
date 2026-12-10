import { connectRemoteProject } from './remoteConnectionTask';
import { readRemotePreferences, readRemoteProfiles, type SavedRemoteWorkspaceProfile } from './remoteWorkspaceProfiles';

const recentWindowMs = 7 * 24 * 60 * 60 * 1000;

function lastSuccess(profile: SavedRemoteWorkspaceProfile): number {
  return (profile.recentLog ?? [])
    .filter((entry): entry is { at: number; result: 'success' } => 'result' in entry && entry.result === 'success')
    .reduce((latest, entry) => Math.max(latest, entry.at), 0);
}

/**
 * Connections worth reopening without being asked.
 *
 * Only ones that actually worked within the window: a device that has been refusing for a
 * month should not be dialled on every launch. Password connections are left out unless
 * the secret is already saved — reconnecting must never put a password prompt in front of
 * someone who only opened the app, and one that cannot authenticate would just burn a
 * failed attempt against the server on every start.
 */
export function reconnectable(
  profiles: SavedRemoteWorkspaceProfile[],
  savedCredential: (profile: SavedRemoteWorkspaceProfile) => boolean,
  now: number
): SavedRemoteWorkspaceProfile[] {
  const best = new Map<string, { profile: SavedRemoteWorkspaceProfile; at: number }>();
  for (const profile of profiles) {
    const at = lastSuccess(profile);
    if (at === 0 || now - at > recentWindowMs) continue;
    const ssh = !profile.kind || profile.kind === 'ssh';
    if (ssh && profile.authentication === 'password' && !savedCredential(profile)) continue;
    // One project per device: reopening every project someone ever used on a machine
    // would start a window apiece.
    const key = JSON.stringify([profile.kind ?? 'ssh', profile.target, profile.port ?? null]);
    const previous = best.get(key);
    if (!previous || at > previous.at) best.set(key, { profile, at });
  }
  return [...best.values()].sort((a, b) => b.at - a.at).map((entry) => entry.profile);
}

let attempted = false;

/** Lets a test run the pass again; nothing else should need it. */
export function resetReconnectOnStart(): void {
  attempted = false;
}

/**
 * Reopen recently used remote workspaces once, in the background, when the app starts.
 *
 * Off unless turned on. Failures stay silent: the device cards already show each
 * connection's state, and a popup about a machine nobody asked to reach would be noise.
 */
export async function reconnectOnStart(): Promise<number> {
  // Once per app start, not once per mount: the caller lives inside the sidebar, which is
  // unmounted whenever it is collapsed, so without this a person who collapses and
  // reopens the sidebar sets off another round of SSH connections every time.
  if (attempted) return 0;
  attempted = true;
  if (!readRemotePreferences().reconnectOnStart || !window.remoteWorkspace) return 0;
  const bridge = window.remoteWorkspace;
  const profiles = readRemoteProfiles();
  const saved = await Promise.all(
    profiles.map((profile) => bridge.savedSshCredentialHint(profile).then(Boolean, () => false))
  );
  const hasCredential = new Map(profiles.map((profile, index) => [profile.id, saved[index]]));
  const pending = reconnectable(profiles, (profile) => hasCredential.get(profile.id) === true, Date.now());
  let opened = 0;
  for (const profile of pending) {
    // One at a time: each connection may install and start a Core on its host, and doing
    // several at once competes for this machine's network and the user's attention.
    const result = await connectRemoteProject(profile);
    if (result.ok) opened += 1;
  }
  return opened;
}
