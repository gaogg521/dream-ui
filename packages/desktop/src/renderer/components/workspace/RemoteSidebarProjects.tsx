import { Button, Dropdown, Menu, Message } from '@arco-design/web-react';
import { MoreOne, Server } from '@icon-park/react';
import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import RemoteWorkspaceDialog from './RemoteWorkspaceDialog';
import RemoteConnectionStatus, { connectionStatus } from './RemoteConnectionStatus';
import { readRemoteProfiles, remoteProfilesChanged } from './remoteWorkspaceProfiles';
import styles from './RemoteSidebarProjects.module.css';

export default function RemoteSidebarProjects() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const bridge = window.remoteWorkspace;
  const [profiles, setProfiles] = useState(readRemoteProfiles);
  const [openIds, setOpenIds] = useState<string[]>([]);
  const [dialog, setDialog] = useState<{ profileId: string; editOnly?: boolean }>();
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

  if (!bridge || !profiles.length) return null;
  return (
    <section className={styles.section} aria-label={t('guid.remoteWorkspace.remoteProjects')}>
      <details open>
        <summary className={styles.heading}>{t('guid.remoteWorkspace.remoteProjects')}</summary>
        <ul className={styles.projects}>
          {profiles.map((profile) => {
            const connected = openIds.includes(profile.id);
            const directory = profile.directory.split('/').filter(Boolean).at(-1) ?? '/';
            const address = profile.port ? profile.target + ':' + profile.port : profile.target;
            const protocol = profile.kind === 'docker' ? 'Docker' : profile.kind === 'wsl' ? 'WSL' : 'SSH';
            const open = () => {
              if (connected) void bridge.enter(profile.id);
              else setDialog({ profileId: profile.id });
            };
            return (
              <li className={styles.row} key={profile.id}>
                <button
                  type='button'
                  className={styles.project}
                  onClick={open}
                  title={address + ' · ' + profile.directory}
                >
                  <Server size={15} aria-hidden />
                  <span className={styles.label}>
                    <strong>{directory}</strong>
                    <span>{address}</span>
                  </span>
                  <RemoteConnectionStatus status={connectionStatus(profile, connected)} compact />
                </button>
                <Dropdown
                  trigger='click'
                  position='br'
                  droplist={
                    <Menu>
                      <Menu.Item key='open' onClick={open}>
                        {t(connected ? 'guid.remoteWorkspace.enter' : 'guid.remoteWorkspace.connect')}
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
                      {connected ? (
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
              </li>
            );
          })}
        </ul>
      </details>
      {dialog && <RemoteWorkspaceDialog {...dialog} onClose={() => setDialog(undefined)} />}
    </section>
  );
}
