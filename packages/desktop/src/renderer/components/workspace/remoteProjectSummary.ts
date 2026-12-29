import { remoteCoreUpdate } from './remoteCoreUpdate';
import type { RemoteProjectSummary } from '@/common/config/clientSettings';
import type { SavedRemoteWorkspaceProfile } from './remoteWorkspaceProfiles';

// Do not send connection profiles, full paths or credentials to a browser.
export function summarizeRemoteProjects(
  profiles: SavedRemoteWorkspaceProfile[],
  hideDevice: boolean
): RemoteProjectSummary[] {
  return profiles.map(({ id, directory, target, kind, conversations, device }) => ({
    id,
    ...(remoteCoreUpdate(device?.coreVersion) ? { coreUpdate: true } : {}),
    sessions: conversations?.map((c) => c.id) ?? [],
    name: directory.split('/').findLast(Boolean) ?? '/',
    device: hideDevice ? '' : (target.split('@').at(-1) ?? ''),
    protocol: kind === 'docker' ? 'Docker' : kind === 'wsl' ? 'WSL' : 'SSH',
    titles: (conversations ?? []).map(({ title }) => title),
  }));
}

export function isRemoteProjectSummary(value: unknown): value is RemoteProjectSummary {
  if (!value || typeof value !== 'object') return false;
  const item = value as Partial<RemoteProjectSummary>;
  return (
    (item.coreUpdate === undefined || typeof item.coreUpdate === 'boolean') &&
    typeof item.id === 'string' &&
    Array.isArray(item.sessions) &&
    item.sessions.every((id) => typeof id === 'string') &&
    typeof item.name === 'string' &&
    typeof item.device === 'string' &&
    typeof item.protocol === 'string' &&
    Array.isArray(item.titles) &&
    item.titles.every((title) => typeof title === 'string')
  );
}
