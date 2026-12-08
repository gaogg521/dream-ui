import React from 'react';
import { useTranslation } from 'react-i18next';
import type { SavedRemoteWorkspaceProfile } from './remoteWorkspaceProfiles';
import styles from './RemoteConnectionStatus.module.css';

const labels = {
  connected: 'guid.remoteWorkspace.connectedDevices',
  failed: 'guid.remoteWorkspace.failedConnection',
  incomplete: 'guid.remoteWorkspace.incompleteConnection',
  disconnected: 'guid.remoteWorkspace.disconnectedDevices',
} as const;

export function connectionStatus(profile: SavedRemoteWorkspaceProfile, connected: boolean) {
  if (connected) return 'connected';
  if (profile.lastResult === 'success') return 'disconnected';
  return profile.lastResult ? 'failed' : 'incomplete';
}

export default function RemoteConnectionStatus({
  status,
  compact = false,
}: {
  status: keyof typeof labels;
  compact?: boolean;
}) {
  const { t } = useTranslation();
  const label = t(labels[status]);
  return (
    <span className={styles.status} data-compact={compact || undefined} data-connection-status={status} title={label}>
      <span className={styles.dot} aria-hidden />
      <span className={compact ? 'sr-only' : undefined}>{label}</span>
    </span>
  );
}
