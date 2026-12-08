import { Button, Input } from '@arco-design/web-react';
import { Plus, Search, Server } from '@icon-park/react';
import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import RemoteWorkspaceDialog from './RemoteWorkspaceDialog';
import { readRemoteProfiles, remoteProfilesChanged } from './remoteWorkspaceProfiles';
import styles from './RemoteDevicesPanel.module.css';

const protocols = { ssh: 'SSH', wsl: 'WSL', docker: 'Docker' } as const;

export default function RemoteDevicesPanel() {
  const { t } = useTranslation();
  const [profiles, setProfiles] = useState(readRemoteProfiles);
  const [openIds, setOpenIds] = useState<string[]>();
  const [query, setQuery] = useState('');
  const [edit, setEdit] = useState<{ profileId?: string }>();

  useEffect(() => {
    const bridge = window.remoteWorkspace;
    if (!bridge) return;
    let active = true;
    let receivedUpdate = false;
    const unsubscribe = bridge.onWindowsChanged((ids) => {
      receivedUpdate = true;
      setOpenIds(ids);
    });
    void bridge.openWindows().then((ids) => {
      if (active && !receivedUpdate) setOpenIds(ids);
    });
    const refreshProfiles = () => setProfiles(readRemoteProfiles());
    window.addEventListener(remoteProfilesChanged, refreshProfiles);
    return () => {
      active = false;
      unsubscribe();
      window.removeEventListener(remoteProfilesChanged, refreshProfiles);
    };
  }, []);

  const filter = query.trim().toLowerCase();
  const matching = profiles.filter((profile) =>
    [profile.target, profile.directory, protocols[profile.kind ?? 'ssh'], profile.dockerEngine?.name].some((value) =>
      value?.toLowerCase().includes(filter)
    )
  );

  return (
    <section className={styles.panel} aria-label={t('guid.remoteWorkspace.title')}>
      <div className={styles.toolbar}>
        <Input
          allowClear
          className={styles.search}
          prefix={<Search theme='outline' size={15} aria-hidden />}
          aria-label={t('guid.remoteWorkspace.searchDevices')}
          placeholder={t('guid.remoteWorkspace.searchDevices')}
          value={query}
          onChange={setQuery}
        />
        <Button type='primary' icon={<Plus theme='outline' size={15} />} onClick={() => setEdit({})}>
          {t('guid.remoteWorkspace.newConnection')}
        </Button>
      </div>
      {openIds === undefined ? (
        <p className={styles.empty}>{t('common.loading')}</p>
      ) : (
        ([true, false] as const).map((connected) => {
          const devices = matching.filter((profile) => openIds.includes(profile.id) === connected);
          const label = t(
            connected ? 'guid.remoteWorkspace.connectedDevices' : 'guid.remoteWorkspace.disconnectedDevices'
          );
          return (
            <section key={String(connected)} className={styles.group} aria-label={label}>
              <h3 className={styles.heading}>
                {label} <span>{devices.length}</span>
              </h3>
              {devices.length ? (
                <ul className={styles.rows}>
                  {devices.map((profile) => {
                    const address = profile.port ? `${profile.target}:${profile.port}` : profile.target;
                    return (
                      <li className={styles.row} key={profile.id}>
                        <Server theme='outline' size={17} aria-hidden />
                        <div className={styles.details}>
                          <span className={styles.address} title={address}>
                            {address}
                          </span>
                          <span className={styles.directory} title={profile.directory}>
                            {profile.directory}
                          </span>
                        </div>
                        <span className={styles.protocol}>{protocols[profile.kind ?? 'ssh']}</span>
                        <Button
                          type='text'
                          onClick={() => {
                            if (connected) void window.remoteWorkspace?.disconnect(profile.id);
                            else setEdit({ profileId: profile.id });
                          }}
                        >
                          {t(connected ? 'guid.remoteWorkspace.disconnect' : 'guid.remoteWorkspace.connect')}
                        </Button>
                      </li>
                    );
                  })}
                </ul>
              ) : (
                <p className={styles.empty}>{t('guid.remoteWorkspace.noListedDevices')}</p>
              )}
            </section>
          );
        })
      )}
      {edit && <RemoteWorkspaceDialog profileId={edit.profileId} onClose={() => setEdit(undefined)} />}
    </section>
  );
}
