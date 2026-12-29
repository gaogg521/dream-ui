import { remoteCoreUpdate } from './remoteCoreUpdate';
import { Button, Dropdown, Menu, Message, Spin } from '@arco-design/web-react';
import { Down, MoreOne, Server } from '@icon-park/react';
import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import WebRemoteProjects from './WebRemoteProjects';
import RemoteWorkspaceDialog from './RemoteWorkspaceDialog';
import RemoteConnectionStatus, { connectionStatus } from './RemoteConnectionStatus';
import { useRemoteConnectionTask } from './remoteConnectionTask';
import RemoteProjectConversations from './RemoteProjectConversations';
import { reconnectOnStart } from './remoteReconnectOnStart';
import {
  readRemotePreferences,
  readRemoteProfiles,
  remotePreferencesChanged,
  remoteProfilesChanged,
  remoteStageKeys,
} from './remoteWorkspaceProfiles';
import styles from './RemoteSidebarProjects.module.css';

export default function RemoteSidebarProjects() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const bridge = window.remoteWorkspace;
  const [preferences, setPreferences] = useState(readRemotePreferences);
  useEffect(() => {
    const refresh = () => setPreferences(readRemotePreferences());
    window.addEventListener(remotePreferencesChanged, refresh);
    return () => window.removeEventListener(remotePreferencesChanged, refresh);
  }, []);
  // Once per app start, from the one component that is always mounted alongside the
  // remote projects it reopens. Deliberately not awaited: startup must not wait on SSH.
  useEffect(() => {
    void reconnectOnStart();
  }, []);
  const [profiles, setProfiles] = useState(readRemoteProfiles);
  const [openIds, setOpenIds] = useState<string[]>([]);
  const [dialog, setDialog] = useState<{ profileId: string; editOnly?: boolean; conversationId?: string }>();
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const task = useRemoteConnectionTask();
  useEffect(() => {
    if (!bridge) return;
    const reload = () => setProfiles(readRemoteProfiles());
    window.addEventListener(remoteProfilesChanged, reload);
    void bridge
      .openWindows()
      .then(setOpenIds)
      .catch(() => {});
    const unsubscribe = bridge.onWindowsChanged(setOpenIds);
    return () => {
      window.removeEventListener(remoteProfilesChanged, reload);
      unsubscribe();
    };
  }, [bridge]);

  if (!bridge)
    return window.remoteWorkspaceIdentity ? (
      window.location.search.startsWith('?project=') ? (
        <a href='/#/guid' className={styles.project}>
          ← {t('guid.remoteWorkspace.remoteProjects')}
        </a>
      ) : null
    ) : (
      <WebRemoteProjects />
    );
  if (!profiles.length) return null;
  return (
    <section className={styles.section} aria-label={t('guid.remoteWorkspace.remoteProjects')}>
      <details open>
        <summary className={styles.heading}>{t('guid.remoteWorkspace.remoteProjects')}</summary>
        <ul className={styles.projects}>
          {profiles.map((profile) => {
            const connected = openIds.includes(profile.id);
            const update = !connected && remoteCoreUpdate(profile.device?.coreVersion);
            const directory = profile.directory.split('/').filter(Boolean).at(-1) ?? '/';
            const address = profile.port ? profile.target + ':' + profile.port : profile.target;
            const protocol = profile.kind === 'docker' ? 'Docker' : profile.kind === 'wsl' ? 'WSL' : 'SSH';
            const running = task?.id === profile.id ? task : undefined;
            const showSessions = expanded[profile.id] ?? (connected || Boolean(profile.conversations?.length));
            const open = (conversationId?: string) => {
              if (connected && !running) {
                void bridge.enter(profile.id, conversationId);
              } else setDialog({ profileId: profile.id, conversationId });
            };
            const historyLabel = t('guid.remoteWorkspace.projectConversations', { project: directory });
            return (
              <li key={profile.id}>
                <div className={styles.row}>
                  <Button
                    type='text'
                    className={styles.expand}
                    aria-label={historyLabel}
                    aria-expanded={showSessions}
                    aria-controls={showSessions ? 'remote-conversations-' + profile.id : undefined}
                    onClick={() => setExpanded((current) => ({ ...current, [profile.id]: !showSessions }))}
                    icon={<Down size={13} />}
                  />
                  <button
                    type='button'
                    className={styles.project}
                    onClick={() => open()}
                    title={address + ' · ' + profile.directory}
                  >
                    <Server size={15} aria-hidden />
                    <span className={styles.label}>
                      <strong>{directory}</strong>
                      {/* The device name is still on the row's title, so hiding it here
                          trades a glance for a hover rather than losing the information. */}
                      {!preferences.hideDeviceNameOnProjects && <span>{address}</span>}
                    </span>
                    {running ? (
                      <Spin size={13} />
                    ) : update ? (
                      <span className={styles.update} title={t('guid.remoteWorkspace.coreUpdateHint', update)}>
                        {t('guid.remoteWorkspace.coreUpdate')}
                      </span>
                    ) : (
                      <RemoteConnectionStatus status={connectionStatus(profile, connected)} compact />
                    )}
                  </button>
                  <Dropdown
                    trigger='click'
                    position='br'
                    droplist={
                      <Menu>
                        <Menu.Item key='open' onClick={() => open()}>
                          {t(
                            running
                              ? 'guid.remoteWorkspace.connectionProgress'
                              : update
                                ? 'guid.remoteWorkspace.updateConnect'
                                : connected
                                  ? 'guid.remoteWorkspace.enter'
                                  : 'guid.remoteWorkspace.connect'
                          )}
                        </Menu.Item>
                        <Menu.Item
                          key='copy'
                          onClick={() =>
                            void navigator.clipboard.writeText(profile.directory).then(
                              () => Message.success(t('common.copySuccess')),
                              () => Message.error(t('common.copyFailed'))
                            )
                          }
                        >
                          {t('guid.remoteWorkspace.copyDirectory')}
                        </Menu.Item>
                        {running ? (
                          <Menu.Item key='cancel' onClick={() => bridge.cancel()}>
                            {t('guid.remoteWorkspace.cancelConnection')}
                          </Menu.Item>
                        ) : connected ? (
                          <Menu.Item key='disconnect' onClick={() => void bridge.disconnect(profile.id)}>
                            {t('guid.remoteWorkspace.disconnect')}
                          </Menu.Item>
                        ) : (
                          <Menu.Item key='edit' onClick={() => setDialog({ profileId: profile.id, editOnly: true })}>
                            {t('common.edit')}
                          </Menu.Item>
                        )}
                        <Menu.Item key='devices' onClick={() => navigate('/settings/webui?tab=devices')}>
                          {t('guid.remoteWorkspace.title')}
                        </Menu.Item>
                        <div className={styles.metadata}>
                          <strong>
                            {protocol} · {address}
                          </strong>
                          <span>{profile.directory}</span>
                          {update && (
                            <span className={styles.update}>{t('guid.remoteWorkspace.coreUpdateHint', update)}</span>
                          )}
                        </div>
                      </Menu>
                    }
                  >
                    <Button
                      type='text'
                      className={styles.more}
                      aria-label={t('common.more')}
                      icon={<MoreOne size={15} />}
                    />
                  </Dropdown>
                </div>
                {running && (
                  <div role='status'>
                    <button type='button' className={styles.task} onClick={() => open()}>
                      {t(remoteStageKeys[running.stage])}
                    </button>
                  </div>
                )}
                {showSessions && <RemoteProjectConversations profile={profile} connected={connected} onOpen={open} />}
              </li>
            );
          })}
        </ul>
      </details>
      {dialog && <RemoteWorkspaceDialog {...dialog} onClose={() => setDialog(undefined)} />}
    </section>
  );
}
