import { useSyncExternalStore } from 'react';
import type {
  RemoteWorkspaceProfile,
  RemoteWorkspaceResult,
  RemoteWorkspaceStage,
} from '@/common/types/remoteWorkspace';
import { readRemoteProfiles, saveRemoteProfiles, type RemoteConnectionLog } from './remoteWorkspaceProfiles';

type ConnectionTask = {
  id: string;
  stage: RemoteWorkspaceStage;
  logs: RemoteConnectionLog[];
};

let task: ConnectionTask | undefined;
const listeners = new Set<() => void>();

function publish(next?: ConnectionTask) {
  task = next;
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useRemoteConnectionTask() {
  return useSyncExternalStore(subscribe, () => task);
}

export async function connectRemoteProject(
  profile: RemoteWorkspaceProfile,
  password?: string,
  conversationId?: string
): Promise<RemoteWorkspaceResult> {
  const bridge = window.remoteWorkspace;
  if (!bridge || task) return { ok: false, reason: 'probe' };
  const previous = readRemoteProfiles().find((entry) => entry.id === profile.id);
  let running: ConnectionTask = {
    id: profile.id,
    stage: 'probe',
    logs: [{ at: Date.now(), stage: 'probe' }],
  };
  publish(running);
  const unsubscribe = bridge.onProgress((stage) => {
    if (running.stage === stage) return;
    running = { ...running, stage, logs: [...running.logs, { at: Date.now(), stage }] };
    publish(running);
  });
  let result: RemoteWorkspaceResult;
  try {
    saveRemoteProfiles([
      { ...previous, ...profile, lastResult: undefined },
      ...readRemoteProfiles().filter((entry) => entry.id !== profile.id),
    ]);
    result = await bridge.connect(profile, password, conversationId);
  } catch {
    result = { ok: false, reason: 'probe' };
  } finally {
    unsubscribe();
    publish();
  }
  const outcome = result.ok === true ? 'success' : result.reason;
  const lastResult = outcome === 'cancelled' ? previous?.lastResult : outcome;
  const recentLog: RemoteConnectionLog[] = [...running.logs, { at: Date.now(), result: outcome }];
  saveRemoteProfiles(
    readRemoteProfiles().map((entry) =>
      entry.id === profile.id
        ? {
            ...entry,
            identityFile: result.ok && result.credentialSaved ? undefined : entry.identityFile,
            // Kept from the last successful connection so the device card can name the
            // machine while it is offline, instead of falling back to a bare address.
            device: result.ok && result.device ? result.device : entry.device,
            lastResult,
            recentLog,
          }
        : entry
    )
  );
  return result;
}
