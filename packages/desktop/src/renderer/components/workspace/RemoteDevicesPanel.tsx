import { remoteCoreUpdate } from './remoteCoreUpdate';
import { Button, Dropdown, Input, Menu, Message, Modal, Switch } from '@arco-design/web-react';
import { Down, FolderOpen, MoreOne, Plus, Search, Server } from '@icon-park/react';
import React, { useEffect, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import RemoteWorkspaceDialog from './RemoteWorkspaceDialog';
import RemoteConnectionStatus, { connectionStatus } from './RemoteConnectionStatus';
import { connectRemoteProject } from './remoteConnectionTask';
import {
  connectionKey,
  deviceKey,
  readRemoteProfiles,
  readRemotePreferences,
  remoteFailureMessage,
  remoteProfilesChanged,
  remoteStageKeys,
  remotePreferencesChanged,
  saveRemoteProfiles,
  saveRemotePreferences,
  type SavedRemoteWorkspaceProfile,
} from './remoteWorkspaceProfiles';
import type { RemoteDeviceFacts, RemoteServiceAction } from '@/common/types/remoteWorkspace';
import styles from './RemoteDevicesPanel.module.css';

const protocols = { ssh: 'SSH', wsl: 'WSL', docker: 'Docker' } as const;

const serviceLabels = {
  restart: 'guid.remoteWorkspace.restartService',
  reinstall: 'guid.remoteWorkspace.reinstallService',
  stop: 'guid.remoteWorkspace.stopService',
} as const;

function groupByDevice(profiles: SavedRemoteWorkspaceProfile[]) {
  const groups = new Map<string, SavedRemoteWorkspaceProfile[]>();
  for (const profile of profiles) {
    const key = deviceKey(profile);
    const group = groups.get(key);
    if (group) group.push(profile);
    else groups.set(key, [profile]);
  }
  return [...groups].map(([key, projects]) => ({ key, projects }));
}

/**
 * Splits a device's saved profiles into the connection in play and the rest.
 *
 * `current` is the connection an open workspace is using, otherwise the one marked
 * default, otherwise the most recently attempted — the same order a person reads the card
 * in. The others collapse out of the way instead of sitting among the projects.
 */
function splitConnections(projects: SavedRemoteWorkspaceProfile[], openIds: string[]) {
  const byConnection = new Map<string, SavedRemoteWorkspaceProfile[]>();
  for (const profile of projects) {
    const key = connectionKey(profile);
    byConnection.set(key, [...(byConnection.get(key) ?? []), profile]);
  }
  const connections = [...byConnection].map(([key, members]) => ({
    key,
    members,
    open: members.some((profile) => openIds.includes(profile.id)),
    isDefault: members.some((profile) => profile.isDefault),
    lastAttempt: Math.max(...members.map((profile) => profile.recentLog?.at(-1)?.at ?? 0)),
  }));
  const current =
    connections.find((connection) => connection.open) ??
    connections.find((connection) => connection.isDefault) ??
    [...connections].sort((a, b) => b.lastAttempt - a.lastAttempt)[0];
  return { current, others: connections.filter((connection) => connection !== current) };
}

function RemoteDeviceRow({
  deviceId,
  projects,
  openIds,
  onConfigure,
}: {
  deviceId: string;
  projects: SavedRemoteWorkspaceProfile[];
  openIds: string[];
  onConfigure: (profileId: string, editOnly?: boolean) => void;
}) {
  const { t, i18n } = useTranslation();
  const id = useId();
  const connected = projects.some((profile) => openIds.includes(profile.id));
  // A connected device opens by default — that is the one being worked in — and a card
  // the person opened or closed by hand keeps that choice across visits.
  const stored = readRemotePreferences().expandedDevices[deviceId];
  const [expanded, setExpanded] = useState(stored ?? connected);
  const remember = (open: boolean) => {
    const preferences = readRemotePreferences();
    saveRemotePreferences({ ...preferences, expandedDevices: { ...preferences.expandedDevices, [deviceId]: open } });
  };
  const [showLogs, setShowLogs] = useState(false);
  const [device] = projects;
  const address = device.port ? `${device.target}:${device.port}` : device.target;
  const lastAttempt = projects.reduce<SavedRemoteWorkspaceProfile | undefined>(
    (latest, profile) =>
      (profile.recentLog?.at(-1)?.at ?? 0) > (latest?.recentLog?.at(-1)?.at ?? 0) ? profile : latest,
    undefined
  );
  const logs = lastAttempt?.recentLog ?? [];
  const date = new Intl.DateTimeFormat(i18n.language, { dateStyle: 'short' });
  const clock = new Intl.DateTimeFormat(i18n.language, { timeStyle: 'medium' });
  const runService = (profile: SavedRemoteWorkspaceProfile, action: RemoteServiceAction) => {
    const confirmed = action === 'restart';
    const act = async () => {
      const ok = await window.remoteWorkspace?.remoteService(profile.id, action);
      if (!ok) {
        Message.error(t('guid.remoteWorkspace.serviceActionFailed'));
        return;
      }
      // Restarting and reinstalling close the window along with the Core they replace,
      // so bring the workspace back rather than leaving the person to reopen it by hand.
      if (action !== 'stop') await connectRemoteProject(profile);
    };
    // Stopping and reinstalling close the open window and end work running on the host,
    // so they ask first; restarting is recoverable on its own.
    if (confirmed) void act();
    else
      Modal.confirm({
        title: t(serviceLabels[action]),
        content: t(
          action === 'stop' ? 'guid.remoteWorkspace.stopServiceHint' : 'guid.remoteWorkspace.reinstallServiceHint'
        ),
        okButtonProps: { status: 'danger' },
        onOk: act,
      });
  };

  // Prefer what the host called itself over the address it was reached at: two hosts
  // behind the same jump box share an address, and the account a blank user field
  // resolved to is exactly what people get wrong when a connection is refused.
  const facts = projects.reduce<RemoteDeviceFacts | undefined>((best, profile) => best ?? profile.device, undefined);
  const title = facts?.hostname ? (facts.user ? `${facts.hostname} · ${facts.user}` : facts.hostname) : address;
  // The release slot carries the baseline it was built for (`v0.1.113-glibc-2.28`),
  // which says nothing to someone reading a device card; the full value stays on hover.
  const coreVersion = facts?.coreVersion?.replace(/-glibc-[\d.]+$/, '');
  const { current, others } = splitConnections(projects, openIds);
  // One connection per device is the default; marking a new one clears the old mark on
  // this device only, so two devices never fight over a single flag.
  const makeDefault = (members: SavedRemoteWorkspaceProfile[]) => {
    const chosen = new Set(members.map((profile) => profile.id));
    const within = new Set(projects.map((profile) => profile.id));
    saveRemoteProfiles(
      readRemoteProfiles().map((profile) =>
        within.has(profile.id) ? { ...profile, isDefault: chosen.has(profile.id) } : profile
      )
    );
  };
  const currentConnection = current?.members[0] ?? device;
  const currentAddress = currentConnection.port
    ? `${currentConnection.target}:${currentConnection.port}`
    : currentConnection.target;
  const shownProjects = current?.members ?? projects;
  const header = (
    <>
      <Server theme='outline' size={17} aria-hidden />
      <span className={styles.details}>
        <span className={styles.address} title={title}>
          {title}
        </span>
        <span className={styles.directory} title={facts?.coreVersion}>
          {protocols[device.kind ?? 'ssh']}
          {facts?.hostname ? ` · ${address}` : ''}
          {device.dockerEngine?.name ? ` · ${device.dockerEngine.name}` : ''}
          {coreVersion ? ` · ${coreVersion}` : ''}
        </span>
      </span>
      <span className={styles.projectCount} title={t('guid.remoteWorkspace.recentProjects')}>
        <FolderOpen theme='outline' size={13} aria-hidden />
        {projects.length}
      </span>
      <RemoteConnectionStatus status={connectionStatus(device, connected)} />
    </>
  );

  return (
    <li className={styles.device}>
      <Button
        type='text'
        className={styles.deviceToggle}
        aria-expanded={expanded}
        aria-controls={id}
        onClick={() => {
          setExpanded(!expanded);
          remember(!expanded);
          if (expanded) setShowLogs(false);
        }}
      >
        {header}
        <Down className={styles.chevron} theme='outline' size={13} aria-hidden />
      </Button>
      {expanded && (
        <div className={styles.deviceContent} id={id}>
          <p className={styles.connectionLine}>
            <span className={styles.protocolBadge}>{protocols[device.kind ?? 'ssh']}</span>
            <span className={styles.connectionAddress}>{currentAddress}</span>
            {current?.open && <span className={styles.tag}>{t('guid.remoteWorkspace.currentConnection')}</span>}
            {current?.isDefault && <span className={styles.tag}>{t('guid.remoteWorkspace.defaultConnection')}</span>}
            {facts?.deviceId && (
              <Button
                size='mini'
                type='text'
                className={styles.copyId}
                onClick={() =>
                  void navigator.clipboard.writeText(facts.deviceId ?? '').then(
                    () => Message.success(t('common.copySuccess')),
                    () => Message.error(t('common.copyFailed'))
                  )
                }
              >
                {t('guid.remoteWorkspace.copyDeviceId')}
              </Button>
            )}
          </p>
          {connected && <h4 className={styles.subheading}>{t('guid.remoteWorkspace.recentProjects')}</h4>}
          <ul className={styles.rows}>
            {shownProjects.map((profile) => {
              const projectOpen = openIds.includes(profile.id);
              const update = !projectOpen && remoteCoreUpdate(profile.device?.coreVersion);
              const failure = profile.lastResult && profile.lastResult !== 'success' ? profile.lastResult : undefined;
              return (
                <li className={styles.project} key={profile.id}>
                  <FolderOpen theme='outline' size={15} aria-hidden />
                  <span className={styles.projectPath} title={profile.directory}>
                    {profile.directory}
                  </span>
                  <div className={styles.projectActions}>
                    {projects.length > 1 && <RemoteConnectionStatus status={connectionStatus(profile, projectOpen)} />}
                    <Button
                      title={update ? t('guid.remoteWorkspace.coreUpdateHint', update) : undefined}
                      size='small'
                      type='primary'
                      onClick={() => {
                        if (projectOpen) void window.remoteWorkspace?.enter(profile.id);
                        else onConfigure(profile.id);
                      }}
                    >
                      {t(
                        projectOpen
                          ? 'guid.remoteWorkspace.enter'
                          : update
                            ? 'guid.remoteWorkspace.updateConnect'
                            : 'guid.remoteWorkspace.connect'
                      )}
                    </Button>
                    <Dropdown
                      trigger='click'
                      // Opens upward. The list also runs inside a dialog, and a menu long
                      // enough to reach past the dialog's edge still painted but could not
                      // be clicked: the dialog's full-screen wrapper took those clicks, so
                      // the last item was dead (measured — elementFromPoint landed on
                      // `arco-modal-wrapper`). Raising the popup's z-index did not help;
                      // growing away from the edge keeps every item inside the dialog.
                      position='tr'
                      droplist={
                        <Menu>
                          {projectOpen && (
                            <Menu.Item
                              key='disconnect'
                              onClick={() => void window.remoteWorkspace?.disconnect(profile.id)}
                            >
                              {t('guid.remoteWorkspace.disconnect')}
                              <span className={styles.menuHint}>{t('guid.remoteWorkspace.disconnectHint')}</span>
                            </Menu.Item>
                          )}
                          {projectOpen &&
                            (['restart', 'reinstall', 'stop'] as const).map((action) => (
                              <Menu.Item
                                key={action}
                                className={action === 'stop' ? styles.removeAction : undefined}
                                onClick={() => runService(profile, action)}
                              >
                                {t(serviceLabels[action])}
                                {action === 'reinstall' && (
                                  <span className={styles.menuHint}>
                                    {t('guid.remoteWorkspace.reinstallServiceHint')}
                                  </span>
                                )}
                              </Menu.Item>
                            ))}
                          {!projectOpen && (
                            <Menu.Item key='edit' onClick={() => onConfigure(profile.id, true)}>
                              {t('common.edit')}
                            </Menu.Item>
                          )}
                          {!projectOpen && (
                            <Menu.Item
                              key='remove'
                              className={styles.removeAction}
                              onClick={() =>
                                Modal.confirm({
                                  title: t('guid.remoteWorkspace.forget'),
                                  // Same warning as the dialog's own forget button: the
                                  // workspace on the host keeps its conversations, but it is
                                  // addressed by this record's id, so without it they are lost.
                                  content: (
                                    <>
                                      <div>{profile.target + ' · ' + profile.directory}</div>
                                      <div>{t('guid.remoteWorkspace.forgetWarning')}</div>
                                    </>
                                  ),
                                  okButtonProps: { status: 'danger' },
                                  onOk: async () => {
                                    await window.remoteWorkspace?.forgetSshCredential(profile);
                                    saveRemoteProfiles(readRemoteProfiles().filter((item) => item.id !== profile.id));
                                  },
                                })
                              }
                            >
                              {t('common.remove')}
                            </Menu.Item>
                          )}
                        </Menu>
                      }
                    >
                      <Button
                        type='text'
                        className={styles.moreButton}
                        icon={<MoreOne theme='outline' size={16} fill='currentColor' aria-hidden />}
                        aria-label={t('common.more')}
                        title={t('common.more')}
                      />
                    </Dropdown>
                  </div>
                  {failure && !projectOpen && <p className={styles.failure}>{remoteFailureMessage(t, failure)}</p>}
                </li>
              );
            })}
          </ul>
          {others.length > 0 && (
            <details className={styles.otherConnections}>
              <summary>
                {t('guid.remoteWorkspace.otherConnections')} <span>{others.length}</span>
              </summary>
              <ul className={styles.rows}>
                {others.map((connection) => {
                  const [first] = connection.members;
                  const otherAddress = first.port ? `${first.target}:${first.port}` : first.target;
                  const lastSuccess = connection.members
                    .flatMap((profile) => profile.recentLog ?? [])
                    .filter((entry) => 'result' in entry && entry.result === 'success')
                    .map((entry) => entry.at)
                    .sort((a, b) => b - a)[0];
                  return (
                    <li className={styles.project} key={connection.key}>
                      <span className={styles.protocolBadge}>{protocols[first.kind ?? 'ssh']}</span>
                      <span className={styles.projectPath} title={otherAddress}>
                        {otherAddress}
                      </span>
                      {lastSuccess !== undefined && (
                        <span className={styles.lastSuccess}>
                          {t('guid.remoteWorkspace.lastSucceeded', { date: date.format(lastSuccess) })}
                        </span>
                      )}
                      <div className={styles.projectActions}>
                        <Button size='small' onClick={() => onConfigure(first.id)}>
                          {t('guid.remoteWorkspace.connect')}
                        </Button>
                        <Button size='small' type='text' onClick={() => onConfigure(first.id, true)}>
                          {t('common.edit')}
                        </Button>
                        {!connection.isDefault && (
                          <Button size='small' type='text' onClick={() => makeDefault(connection.members)}>
                            {t('guid.remoteWorkspace.makeDefault')}
                          </Button>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
            </details>
          )}
          <Button
            type='text'
            className={styles.logToggle}
            aria-expanded={showLogs}
            aria-controls={id + '-logs'}
            onClick={() => setShowLogs((current) => !current)}
          >
            <Down className={styles.chevron} theme='outline' size={12} aria-hidden />
            {t('guid.remoteWorkspace.viewRecentLogs')}
          </Button>
          {showLogs && (
            <div id={id + '-logs'} className={styles.log}>
              {logs.length ? (
                <>
                  <div className={styles.logDate}>{date.format(logs[0].at)}</div>
                  <ol className={styles.rows}>
                    {logs.map((entry, index) => (
                      <li key={index}>
                        <time dateTime={new Date(entry.at).toISOString()} title={date.format(entry.at)}>
                          {clock.format(entry.at)}
                        </time>
                        <span>
                          {'stage' in entry
                            ? t(remoteStageKeys[entry.stage])
                            : entry.result === 'success'
                              ? t('guid.remoteWorkspace.connectedDevices')
                              : entry.result === 'cancelled'
                                ? t('common.cancel')
                                : remoteFailureMessage(t, entry.result)}
                        </span>
                      </li>
                    ))}
                  </ol>
                </>
              ) : (
                <p className={styles.empty}>{t('guid.remoteWorkspace.noRecentLogs')}</p>
              )}
            </div>
          )}
        </div>
      )}
    </li>
  );
}

export default function RemoteDevicesPanel({ onFormOpenChange }: { onFormOpenChange?: (open: boolean) => void } = {}) {
  const { t } = useTranslation();
  const [profiles, setProfiles] = useState(readRemoteProfiles);
  const [openIds, setOpenIds] = useState<string[]>();
  const [query, setQuery] = useState('');
  const [edit, setEdit] = useState<{ profileId?: string; editOnly?: boolean }>();
  const [preferences, setPreferences] = useState(readRemotePreferences);
  // Lets a host dialog step aside while the connection form is up, rather than stacking
  // two dimmed layers with the same saved-workspace list showing through from behind.
  useEffect(() => onFormOpenChange?.(Boolean(edit)), [edit, onFormOpenChange]);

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
  const matching = groupByDevice(profiles).filter(({ projects }) =>
    projects.some((profile) =>
      [profile.target, profile.directory, protocols[profile.kind ?? 'ssh'], profile.dockerEngine?.name].some((value) =>
        value?.toLowerCase().includes(filter)
      )
    )
  );

  return (
    <section className={styles.panel} aria-label={t('guid.remoteWorkspace.title')}>
      <div className={styles.toolbar}>
        <p className={styles.description}>{t('guid.remoteWorkspace.devicesDescription')}</p>
        <Button
          className={styles.addButton}
          type='primary'
          icon={<Plus theme='outline' size={14} fill='currentColor' aria-hidden />}
          onClick={() => setEdit({})}
        >
          {t('guid.remoteWorkspace.newConnection')}
        </Button>
      </div>
      <div className={styles.findRow}>
        <Input
          allowClear
          className={styles.search}
          prefix={<Search theme='outline' size={15} aria-hidden />}
          aria-label={t('guid.remoteWorkspace.searchDevices')}
          placeholder={t('guid.remoteWorkspace.searchDevices')}
          value={query}
          onChange={setQuery}
        />
      </div>
      {openIds === undefined ? (
        <p className={styles.empty}>{t('common.loading')}</p>
      ) : (
        ([true, false] as const).map((connected) => {
          const devices = matching.filter(
            ({ projects }) => projects.some((item) => openIds.includes(item.id)) === connected
          );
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
                  {devices.map(({ key, projects }) => (
                    <RemoteDeviceRow
                      key={key}
                      deviceId={key}
                      projects={projects}
                      openIds={openIds}
                      onConfigure={(profileId, editOnly) => setEdit({ profileId, editOnly })}
                    />
                  ))}
                </ul>
              ) : (
                <p className={styles.empty}>{t('guid.remoteWorkspace.noListedDevices')}</p>
              )}
            </section>
          );
        })
      )}
      <section className={styles.group} aria-label={t('guid.remoteWorkspace.preferences')}>
        <h3 className={styles.heading}>{t('guid.remoteWorkspace.preferences')}</h3>
        {(
          [
            ['hideDeviceNameOnProjects', 'hideDeviceName', 'hideDeviceNameHint'],
            ['reconnectOnStart', 'reconnectOnStart', 'reconnectOnStartHint'],
          ] as const
        ).map(([key, label, hint]) => (
          <label className={styles.preference} key={key}>
            <span className={styles.preferenceText}>
              <span>{t(`guid.remoteWorkspace.${label}`)}</span>
              <span className={styles.preferenceHint}>{t(`guid.remoteWorkspace.${hint}`)}</span>
            </span>
            <Switch
              checked={preferences[key]}
              onChange={(checked) => {
                const next = { ...preferences, [key]: checked };
                setPreferences(next);
                saveRemotePreferences(next);
              }}
            />
          </label>
        ))}
      </section>
      {edit && (
        <RemoteWorkspaceDialog profileId={edit.profileId} editOnly={edit.editOnly} onClose={() => setEdit(undefined)} />
      )}
    </section>
  );
}
