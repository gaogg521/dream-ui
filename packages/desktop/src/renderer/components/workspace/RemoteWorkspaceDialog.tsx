import { remoteCoreUpdate } from './remoteCoreUpdate';
import { ipcBridge } from '@/common';
import { normalizeDockerEndpoint } from '@/common/types/dockerEndpoint';
import type {
  RemoteDockerContainersResult,
  RemoteDockerEngine,
  RemoteWorkspaceFailure,
  RemoteWorkspaceProfile,
} from '@/common/types/remoteWorkspace';
import DreamModal from '@/renderer/components/base/DreamModal';
import { useLayoutContext } from '@/renderer/hooks/context/LayoutContext';
import { Button, Input, Modal, Radio, Select } from '@arco-design/web-react';
import type { RefInputType } from '@arco-design/web-react/es/Input';
import { ArrowRight, Attention, Plus, Server } from '@icon-park/react';
import React, { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation, useNavigate } from 'react-router-dom';
import { connectRemoteProject, useRemoteConnectionTask } from './remoteConnectionTask';
import styles from './RemoteWorkspaceDialog.module.css';

import RemoteConnectionProgress from './RemoteConnectionProgress';
import RemoteConnectionStatus, { connectionStatus } from './RemoteConnectionStatus';
import {
  readRemoteProfiles,
  remoteFailureMessage,
  remoteProfilesChanged,
  remoteStageKeys,
  saveRemoteProfiles,
  splitSshTarget,
} from './remoteWorkspaceProfiles';

const DEFAULT_SSH_DIRECTORY = '/home/onework';
const MANUAL_DOCKER_ENGINE = 'manual';

function engineKey(engine?: RemoteDockerEngine) {
  return engine ? engine.kind + ':' + engine.name : undefined;
}

export default function RemoteWorkspaceDialog({
  onClose,
  profileId,
  editOnly = false,
  conversationId,
}: {
  onClose: () => void;
  profileId?: string;
  editOnly?: boolean;
  conversationId?: string;
}) {
  const { t } = useTranslation();
  const headingId = useId();
  const errorRef = useRef<HTMLDivElement>(null);
  const hostRef = useRef<RefInputType>(null);
  const location = useLocation();
  const layout = useLayoutContext();
  const navigate = useNavigate();
  const mounted = useRef(false);
  const hiddenInBackground = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const [profiles, setProfiles] = useState(readRemoteProfiles);
  const initial = profiles.find((item) => item.id === profileId);
  const [selected, setSelected] = useState(initial?.id ?? '');
  const [kind, setKind] = useState<NonNullable<RemoteWorkspaceProfile['kind']>>(initial?.kind ?? 'ssh');
  const initialAddress = splitSshTarget(initial?.target ?? '', initial?.kind);
  const [target, setTarget] = useState(initialAddress.host);
  const [username, setUsername] = useState(initialAddress.username);

  const setSshAddress = (value: string) => {
    const address = splitSshTarget(value);
    if (address.username) setUsername(address.username);
    setTarget(address.host);
  };
  const initialIsSsh = (initial?.kind ?? 'ssh') === 'ssh';
  const [sshDirectory, setSshDirectory] = useState(
    initialIsSsh ? (initial?.directory ?? DEFAULT_SSH_DIRECTORY) : DEFAULT_SSH_DIRECTORY
  );
  const [otherDirectory, setOtherDirectory] = useState(initialIsSsh ? '' : (initial?.directory ?? ''));
  const [port, setPort] = useState(String(initial?.port ?? ''));
  const [identityFile, setIdentityFile] = useState(initial?.identityFile ?? '');
  const [authentication, setAuthentication] = useState<NonNullable<RemoteWorkspaceProfile['authentication']>>(
    initial?.authentication ?? 'key'
  );
  const [password, setPassword] = useState('');
  const task = useRemoteConnectionTask();
  const stage = task && task.id === selected ? task.stage : undefined;
  const [error, setError] = useState<RemoteWorkspaceFailure>(
    editOnly || initial?.lastResult === 'success' ? undefined : initial?.lastResult
  );
  const [openWindows, setOpenWindows] = useState<string[]>([]);
  const [sshAliases, setSshAliases] = useState<string[]>();
  const [loadingAliases, setLoadingAliases] = useState(false);
  const readSshAliases = async () => {
    if (loadingAliases) return;
    setLoadingAliases(true);
    try {
      setSshAliases((await window.remoteWorkspace?.sshConfigAliases?.()) ?? []);
    } catch {
      setSshAliases([]);
    } finally {
      setLoadingAliases(false);
    }
  };
  const importSshAlias = (alias: string) => {
    setTarget(alias);
    setUsername('');
    setPort('');
    if (alias !== target) {
      setIdentityFile('');
      setPassword('');
    }
    setError(undefined);
  };
  const [engines, setEngines] = useState<RemoteDockerEngine[]>();
  const [selectedEngine, setEngine] = useState(initial?.dockerEngine);
  const [dockerAddress, setDockerAddress] = useState(
    initial?.dockerEngine?.kind === 'endpoint' ? initial.dockerEngine.name : ''
  );
  const [distributions, setDistributions] = useState<string[]>();
  const [discovery, setDiscovery] = useState(0);
  const [containerResult, setContainerResult] = useState<{
    engine: RemoteDockerEngine;
    discovery: number;
    result: RemoteDockerContainersResult;
  }>();
  const manualDocker = selectedEngine?.kind === 'endpoint';
  const dockerEndpoint = normalizeDockerEndpoint(dockerAddress);
  const engine = manualDocker
    ? selectedEngine.name === dockerEndpoint
      ? selectedEngine
      : undefined
    : (selectedEngine ?? engines?.find((item) => item.local));

  const loadDockerEndpoint = () => {
    if (!dockerEndpoint || stage) return;
    if (selectedEngine?.name !== dockerEndpoint) setTarget('');
    setEngine({ kind: 'endpoint', name: dockerEndpoint });
    setDiscovery((current) => current + 1);
    setError(undefined);
  };

  useEffect(() => {
    const refresh = () => setProfiles(readRemoteProfiles());
    window.addEventListener(remoteProfilesChanged, refresh);
    return () => window.removeEventListener(remoteProfilesChanged, refresh);
  }, []);
  useEffect(() => {
    if (error) errorRef.current?.scrollIntoView({ block: 'nearest' });
  }, [error]);
  useEffect(() => {
    void window.remoteWorkspace?.openWindows().then(setOpenWindows);
    return window.remoteWorkspace?.onWindowsChanged(setOpenWindows);
  }, []);
  useEffect(() => {
    if (kind !== 'docker' || manualDocker) return;
    let active = true;
    const update = (available: RemoteDockerEngine[]) => {
      if (!active) return;
      setEngines(available);
    };
    void window.remoteWorkspace?.dockerEngines().then(update, () => update([]));
    return () => {
      active = false;
    };
  }, [kind, discovery, manualDocker]);
  useEffect(() => {
    if (kind !== 'wsl') return;
    let active = true;
    const update = (available: string[]) => {
      if (!active) return;
      setDistributions(available);
      if (available.length === 1) setTarget((current) => current || available[0]);
    };
    void window.remoteWorkspace?.wslDistributions().then(update, () => update([]));
    return () => {
      active = false;
    };
  }, [kind, discovery]);
  useEffect(() => {
    if (kind !== 'docker' || !engine) return;
    let active = true;
    const update = (result: RemoteDockerContainersResult) => {
      if (active) setContainerResult({ engine, discovery, result });
    };
    void window.remoteWorkspace?.dockerContainers(engine).then(update, () => update({ ok: false }));
    return () => {
      active = false;
    };
  }, [kind, engine, discovery]);

  const docker = kind === 'docker';
  const availableContainers =
    containerResult?.engine === engine && containerResult?.discovery === discovery ? containerResult.result : undefined;
  const containerOptions = availableContainers?.ok ? availableContainers.containers : [];
  const currentEngineKey = engineKey(engine);
  const engineOptions =
    engine && !manualDocker && !engines?.some((item) => engineKey(item) === currentEngineKey)
      ? [engine, ...(engines ?? [])]
      : engines;

  const select = (id: string) => {
    const profile = profiles.find((item) => item.id === id);
    setSelected(id);
    setKind(profile?.kind ?? 'ssh');
    setEngine(profile?.dockerEngine);
    setDockerAddress(profile?.dockerEngine?.kind === 'endpoint' ? profile.dockerEngine.name : '');
    const address = splitSshTarget(profile?.target ?? '', profile?.kind);
    setTarget(address.host);
    setUsername(address.username);
    const savedSsh = (profile?.kind ?? 'ssh') === 'ssh';
    setSshDirectory(savedSsh ? (profile?.directory ?? DEFAULT_SSH_DIRECTORY) : DEFAULT_SSH_DIRECTORY);
    setOtherDirectory(savedSsh ? '' : (profile?.directory ?? ''));
    setPort(String(profile?.port ?? ''));
    setIdentityFile(profile?.identityFile ?? '');
    setAuthentication(profile?.authentication ?? 'key');
    setPassword('');
    setError(profile?.lastResult === 'success' ? undefined : profile?.lastResult);
  };

  const ssh = kind === 'ssh';
  const passwordMode = ssh && authentication === 'password';
  const numericPort = ssh && port !== '' ? Number(port) : undefined;
  const sshUser = username.trim();
  const directory = ssh ? sshDirectory : otherDirectory;
  const host = (ssh && sshUser ? sshUser + '@' : '') + target.trim();
  const sameDestination = (item: RemoteWorkspaceProfile) =>
    (item.kind ?? 'ssh') === kind &&
    item.target === host &&
    item.directory === directory &&
    item.port === numericPort &&
    (engineKey(item.dockerEngine) === (docker ? currentEngineKey : undefined) ||
      (docker && !item.dockerEngine && item.id === selected));
  const previous = profiles.find(sameDestination);
  const update =
    previous && !editOnly && !openWindows.includes(previous.id) && remoteCoreUpdate(previous.device?.coreVersion);
  const [defaultUser, setDefaultUser] = useState('');
  useEffect(() => {
    let active = true;
    void window.remoteWorkspace?.defaultSshUser().then(
      (name) => {
        if (active) setDefaultUser(name);
      },
      () => {}
    );
    return () => {
      active = false;
    };
  }, []);
  const [credentialProfile, setCredentialProfile] = useState<RemoteWorkspaceProfile>();
  const [credentialHint, setCredentialHint] = useState<string>();
  useEffect(() => {
    setCredentialProfile(undefined);
    setCredentialHint(undefined);
    if (!ssh || !previous || (previous.authentication ?? 'key') !== authentication) return;
    let active = true;
    void window.remoteWorkspace?.savedSshCredentialHint(previous).then(
      (saved) => {
        if (!active || !saved) return;
        setCredentialProfile(previous);
        setCredentialHint(saved);
      },
      () => {}
    );
    return () => {
      active = false;
    };
  }, [ssh, previous, authentication]);
  const credentialSaved = Boolean(
    previous && credentialProfile === previous && (previous.authentication ?? 'key') === authentication
  );
  const valid =
    (!ssh || (!target.includes('@') && /^[a-z\d_.-]*$/i.test(sshUser))) &&
    target.trim().length > 0 &&
    (kind !== 'wsl' || distributions?.includes(target)) &&
    (!docker || containerOptions.some((item) => item.name === target)) &&
    directory.startsWith('/') &&
    (!passwordMode ||
      (password.length <= 4096 &&
        (password.length > 0 ||
          editOnly ||
          (credentialSaved && error !== 'passwordRejected' && error !== 'passwordRequired')))) &&
    (numericPort === undefined || (Number.isInteger(numericPort) && numericPort >= 1 && numericPort <= 65_535));

  const connect = async () => {
    const bridge = window.remoteWorkspace;
    if (!bridge || !valid || task) return;
    const editedDestinationUnchanged = Boolean(initial && sameDestination(initial));
    const existingId = editOnly ? (editedDestinationUnchanged ? initial?.id : undefined) : previous?.id;
    const profile: RemoteWorkspaceProfile = {
      id: existingId ?? crypto.randomUUID(),
      kind,
      target: host,
      directory,
      port: numericPort,
      authentication: ssh ? authentication : undefined,
      identityFile: ssh && !passwordMode ? identityFile || undefined : undefined,
      dockerEngine: docker ? engine : undefined,
    };
    if (editOnly && initial) {
      const secret = passwordMode ? password : profile.identityFile;
      if (ssh && secret && !(await bridge.saveSshCredential(profile, secret))) {
        setError('credentialUnavailable');
        return;
      }
      if (ssh && secret) profile.identityFile = undefined;
      if (initial.id !== profile.id || (!secret && initial.authentication !== profile.authentication)) {
        await bridge.forgetSshCredential(initial);
      }
      const sameConfig =
        !secret &&
        editedDestinationUnchanged &&
        initial.authentication === profile.authentication &&
        initial.identityFile === profile.identityFile;
      const next = readRemoteProfiles().map((item) =>
        item.id === initial.id ? { ...(sameConfig ? item : {}), ...profile } : item
      );
      saveRemoteProfiles(next);
      onClose();
      return;
    }
    setError(undefined);
    setSelected(profile.id);
    const result = await connectRemoteProject(profile, passwordMode ? password : undefined, conversationId);
    if (!mounted.current || hiddenInBackground.current) return;
    if (result.ok && result.credentialSaved === false) setError('credentialUnavailable');
    else if (result.ok === true) {
      if (conversationId) await bridge.enter(profile.id, conversationId);
      onClose();
    } else if (result.reason !== 'cancelled') setError(result.reason);
  };
  const keepInBackground = () => {
    hiddenInBackground.current = true;
    layout?.setSiderCollapsed(false);
    onClose();
    if (location.pathname.startsWith('/settings/')) void navigate('/guid');
  };
  const cancel = () => {
    if (stage) window.remoteWorkspace?.cancel();
    else onClose();
  };
  const remove = () => {
    const removed = profiles.find((profile) => profile.id === selected);
    if (!removed) return;
    Modal.confirm({
      title: t('guid.remoteWorkspace.forget'),
      // Name the destination and what forgetting costs: the workspace on the host keeps
      // its conversations, but it is addressed by this record's id, so without it the app
      // cannot find them again and the next connection starts an empty one.
      content: (
        <>
          <div>{removed.target + ' · ' + removed.directory}</div>
          <div>{t('guid.remoteWorkspace.forgetWarning')}</div>
        </>
      ),
      okButtonProps: { status: 'danger' },
      onOk: () => {
        void window.remoteWorkspace?.forgetSshCredential(removed);
        // Re-read rather than writing back this dialog's own snapshot: it was taken when
        // the dialog opened, so saving it would undo anything saved in the meantime.
        const next = readRemoteProfiles().filter((profile) => profile.id !== removed.id);
        saveRemoteProfiles(next);
        setProfiles(next);
        select('');
      },
    });
  };
  const disconnect = async () => {
    await window.remoteWorkspace?.disconnect(selected);
    setOpenWindows((current) => current.filter((id) => id !== selected));
  };

  const errorMessage = error ? remoteFailureMessage(t, error) : undefined;
  const attemptLogs = stage ? task?.logs : previous?.recentLog;
  // Otherwise the dialog's own autofocus lands on the first focusable thing, the run-time
  // tabs, which is neither where anyone types nor somewhere a focus ring belongs.
  useEffect(() => {
    if (stage) return;
    const timer = setTimeout(() => hostRef.current?.focus(), 0);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const reopenedTask = useRef(task?.id === profileId && Boolean(task));
  useEffect(() => {
    if (!reopenedTask.current || stage) return;
    reopenedTask.current = false;
    const record = readRemoteProfiles().find((entry) => entry.id === profileId);
    if (record?.lastResult === 'success') {
      if (conversationId) void window.remoteWorkspace?.enter(record.id, conversationId);
      onClose();
    } else if (record?.lastResult) setError(record.lastResult);
  }, [stage, profileId, onClose, conversationId]);

  return (
    <DreamModal
      visible
      variant='standard'
      alignCenter
      className={styles.dialog}
      style={{
        width: profiles.length && !editOnly ? 'min(680px, calc(100vw - 24px))' : 'min(520px, calc(100vw - 24px))',
      }}
      contentStyle={{ padding: '14px 20px' }}
      header={{
        title: (
          <span id={headingId} className={styles.heading}>
            <Server theme='outline' size={16} strokeWidth={1.7} aria-hidden />
            {t(stage ? 'guid.remoteWorkspace.connectionProgress' : 'guid.remoteWorkspace.title')}
          </span>
        ),
      }}
      modalRender={(element) =>
        React.isValidElement<React.HTMLAttributes<HTMLElement>>(element)
          ? React.cloneElement(element, { 'aria-labelledby': headingId })
          : element
      }
      onCancel={cancel}
      maskClosable={false}
      unmountOnExit
      footer={{
        render: () => (
          <div className={styles.footer}>
            {stage && (
              <Button type='text' className={styles.textButton} onClick={keepInBackground}>
                {t('guid.remoteWorkspace.keepInBackground')}
              </Button>
            )}
            <Button className={styles.secondaryButton} onClick={cancel}>
              {t(stage ? 'guid.remoteWorkspace.cancelConnection' : 'common.cancel')}
            </Button>
            {!stage && (
              <Button
                type='primary'
                className={styles.primaryButton}
                htmlType='submit'
                form='remote-workspace-form'
                disabled={!valid || Boolean(task)}
              >
                {t(
                  editOnly
                    ? 'common.save'
                    : error
                      ? 'common.retry'
                      : update
                        ? 'guid.remoteWorkspace.updateConnect'
                        : 'guid.remoteWorkspace.connect'
                )}
                {!editOnly && <ArrowRight theme='outline' size={16} strokeWidth={1.7} aria-hidden />}
              </Button>
            )}
          </div>
        ),
      }}
    >
      {stage && (
        <RemoteConnectionProgress stage={stage} logs={attemptLogs ?? []} address={host} directory={directory} />
      )}
      <div
        hidden={Boolean(stage)}
        className={profiles.length > 0 && !editOnly ? styles.layoutWithSaved : styles.layout}
      >
        <form
          id='remote-workspace-form'
          className={styles.form}
          aria-busy={Boolean(stage)}
          onFocusCapture={(event) => {
            if (event.target instanceof HTMLInputElement && event.target.classList.contains('arco-select-view-input')) {
              event.target.spellcheck = false;
            }
          }}
          onSubmit={(event) => {
            event.preventDefault();
            void connect();
          }}
        >
          {update && (
            <div role='status' style={{ color: 'rgb(var(--warning-6))' }}>
              {t('guid.remoteWorkspace.coreUpdateHint', update)}
            </div>
          )}
          <fieldset className={styles.fieldset}>
            <legend className={styles.sectionLabel}>{t('guid.remoteWorkspace.environment')}</legend>
            <div className={styles.environmentControls}>
              <Radio.Group
                type='button'
                className={styles.choices}
                value={kind}
                disabled={Boolean(stage)}
                onChange={(value: NonNullable<RemoteWorkspaceProfile['kind']>) => {
                  setKind(value);
                  setTarget('');
                  setUsername('');
                  setPassword('');
                  setError(undefined);
                }}
              >
                <Radio value='ssh'>SSH</Radio>
                {navigator.platform.startsWith('Win') && <Radio value='wsl'>WSL</Radio>}
                <Radio value='docker'>Docker</Radio>
              </Radio.Group>
              {ssh && (
                <Select
                  className={styles.sshConfigImport}
                  aria-label={t('guid.remoteWorkspace.importSshConfig')}
                  placeholder={t('guid.remoteWorkspace.importSshConfig')}
                  showSearch
                  value={sshAliases?.includes(target) ? target : undefined}
                  loading={loadingAliases}
                  disabled={Boolean(stage)}
                  onVisibleChange={(open) => {
                    if (open) void readSshAliases();
                  }}
                  onChange={importSshAlias}
                  notFoundContent={t('guid.remoteWorkspace.sshConfigEmpty')}
                >
                  {sshAliases?.map((alias) => (
                    <Select.Option key={alias} value={alias}>
                      {alias}
                    </Select.Option>
                  ))}
                </Select>
              )}
            </div>
          </fieldset>
          {docker ? (
            <div className={styles.dockerFields}>
              <div className={styles.keyFields}>
                <div className={styles.field}>
                  <span id={headingId + '-engine'}>{t('guid.remoteWorkspace.dockerEngine')}</span>
                  <Select
                    aria-labelledby={headingId + '-engine'}
                    showSearch
                    value={manualDocker ? MANUAL_DOCKER_ENGINE : currentEngineKey}
                    loading={!engines && !manualDocker}
                    disabled={Boolean(stage)}
                    notFoundContent={<span className={styles.selectEmpty}>{t('guid.remoteWorkspace.noOptions')}</span>}
                    placeholder={t('guid.remoteWorkspace.dockerEngine')}
                    onChange={(value) => {
                      setEngine(
                        value === MANUAL_DOCKER_ENGINE
                          ? { kind: 'endpoint', name: '' }
                          : engineOptions?.find((item) => engineKey(item) === value)
                      );
                      setTarget('');
                      setError(undefined);
                    }}
                    options={[
                      ...(engineOptions ?? []).map((item) => ({
                        value: engineKey(item)!,
                        label:
                          item.kind === 'wsl'
                            ? t('guid.remoteWorkspace.dockerWslEngine', { name: item.name })
                            : item.name,
                      })),
                      { value: MANUAL_DOCKER_ENGINE, label: t('guid.remoteWorkspace.dockerManualEngine') },
                    ]}
                  />
                </div>
                {!manualDocker && (
                  <Button
                    className={styles.secondaryButton}
                    disabled={Boolean(stage)}
                    onClick={() => {
                      setEngines(undefined);
                      setDiscovery((current) => current + 1);
                    }}
                  >
                    {t('common.refresh')}
                  </Button>
                )}
              </div>
              {manualDocker && (
                <div className={styles.keyFields}>
                  <label className={styles.field}>
                    <span>{t('guid.remoteWorkspace.dockerEndpoint')}</span>
                    <Input
                      value={dockerAddress}
                      onChange={setDockerAddress}
                      disabled={Boolean(stage)}
                      placeholder='ssh://user@host'
                    />
                  </label>
                  <Button
                    className={styles.secondaryButton}
                    disabled={!dockerEndpoint || Boolean(stage)}
                    onClick={loadDockerEndpoint}
                  >
                    {t('guid.remoteWorkspace.dockerLoadContainers')}
                  </Button>
                </div>
              )}
              <div className={styles.field}>
                <span id={headingId + '-container'}>{t('guid.remoteWorkspace.container')}</span>
                <Select
                  aria-labelledby={headingId + '-container'}
                  showSearch
                  value={target || undefined}
                  loading={Boolean(engine && !availableContainers)}
                  disabled={Boolean(stage) || !availableContainers?.ok}
                  notFoundContent={<span className={styles.selectEmpty}>{t('guid.remoteWorkspace.noOptions')}</span>}
                  placeholder={t('guid.remoteWorkspace.container')}
                  onChange={setTarget}
                  options={containerOptions.map(({ name, image }) => ({
                    value: name,
                    label: image ? `${name} · ${image}` : name,
                  }))}
                />
              </div>
              {((!manualDocker && engines?.length === 0 && !engine) ||
                availableContainers?.ok === false ||
                (availableContainers?.ok === true && containerOptions.length === 0)) && (
                <p className={styles.help} role='status'>
                  {engines?.length === 0 && !engine
                    ? t('guid.remoteWorkspace.dockerNoEngines')
                    : availableContainers?.ok === false
                      ? t('guid.remoteWorkspace.dockerUnavailable')
                      : t('guid.remoteWorkspace.dockerEmpty')}
                </p>
              )}
            </div>
          ) : kind === 'wsl' ? (
            <div className={styles.keyFields}>
              <div className={styles.field}>
                <span id={headingId + '-distribution'}>{t('guid.remoteWorkspace.distribution')}</span>
                <Select
                  aria-labelledby={headingId + '-distribution'}
                  showSearch
                  value={target || undefined}
                  loading={!distributions}
                  disabled={Boolean(stage) || !distributions}
                  notFoundContent={<span className={styles.selectEmpty}>{t('guid.remoteWorkspace.noOptions')}</span>}
                  placeholder={t('guid.remoteWorkspace.distribution')}
                  onChange={setTarget}
                  options={distributions?.map((name) => ({ label: name, value: name }))}
                />
              </div>
              <Button
                className={styles.secondaryButton}
                disabled={Boolean(stage)}
                onClick={() => {
                  setDistributions(undefined);
                  setDiscovery((current) => current + 1);
                }}
              >
                {t('common.refresh')}
              </Button>
              {distributions?.length === 0 && (
                <p className={styles.help} role='status'>
                  {t('guid.remoteWorkspace.wslEmpty')}
                </p>
              )}
            </div>
          ) : (
            <div className={styles.targetFields}>
              <label className={styles.field}>
                <span>{t('guid.remoteWorkspace.host')}</span>
                <Input
                  ref={hostRef}
                  value={target}
                  disabled={Boolean(stage)}
                  onChange={setSshAddress}
                  placeholder='192.0.2.10'
                />
              </label>
              <label className={styles.field}>
                <span>{t('guid.remoteWorkspace.username')}</span>
                <Input
                  value={username}
                  disabled={Boolean(stage)}
                  onChange={setUsername}
                  // When editing a saved connection, the account it actually logged in
                  // as beats this computer's login name: that is the thing someone needs
                  // to recognise, and it is what a blank field resolved to last time.
                  placeholder={previous?.device?.user || defaultUser || undefined}
                />
              </label>
              <label className={styles.field}>
                <span>{t('guid.remoteWorkspace.port')}</span>
                <Input value={port} disabled={Boolean(stage)} onChange={setPort} inputMode='numeric' placeholder='22' />
              </label>
            </div>
          )}
          <label className={styles.field}>
            <span>{t('guid.remoteWorkspace.directory')}</span>
            <Input
              value={directory}
              disabled={Boolean(stage)}
              onChange={ssh ? setSshDirectory : setOtherDirectory}
              placeholder='/home/user/project'
            />
          </label>
          {ssh && (
            <div className={styles.auth}>
              <fieldset className={styles.fieldset}>
                <legend className={styles.sectionLabel}>{t('guid.remoteWorkspace.authentication')}</legend>
                <Radio.Group
                  type='button'
                  className={styles.choices}
                  value={authentication}
                  disabled={Boolean(stage)}
                  onChange={(method: NonNullable<RemoteWorkspaceProfile['authentication']>) => {
                    setAuthentication(method);
                    setPassword('');
                    setError(undefined);
                  }}
                >
                  <Radio value='password'>{t('guid.remoteWorkspace.password')}</Radio>
                  <Radio value='key'>{t('guid.remoteWorkspace.privateKey')}</Radio>
                </Radio.Group>
              </fieldset>
              {passwordMode ? (
                <label className={styles.field}>
                  <span>{t('guid.remoteWorkspace.password')}</span>
                  <Input.Password
                    autoComplete='off'
                    value={password}
                    placeholder={
                      credentialSaved && error !== 'passwordRejected' && error !== 'passwordRequired'
                        ? // The masked saved password, so a mistyped one is recognisable before
                          // another rejected attempt. Falls back to the plain "saved" wording.
                          (credentialHint ?? t('guid.remoteWorkspace.credentialSaved'))
                        : undefined
                    }
                    disabled={Boolean(stage)}
                    onChange={setPassword}
                    aria-invalid={error === 'passwordRejected' || undefined}
                    aria-describedby={error === 'passwordRejected' ? 'remote-workspace-error' : 'remote-workspace-help'}
                  />
                </label>
              ) : (
                <div className={styles.keyFields}>
                  <label className={styles.field}>
                    <span>{t('guid.remoteWorkspace.key')}</span>
                    <Input
                      value={identityFile}
                      disabled={Boolean(stage)}
                      onChange={setIdentityFile}
                      placeholder={
                        credentialSaved ? (credentialHint ?? t('guid.remoteWorkspace.credentialSaved')) : undefined
                      }
                    />
                  </label>
                  <Button
                    className={styles.secondaryButton}
                    disabled={Boolean(stage)}
                    onClick={async () => {
                      const selectedFile = await ipcBridge.dialog.showOpen.invoke({ properties: ['openFile'] });
                      if (selectedFile?.[0]) setIdentityFile(selectedFile[0]);
                    }}
                  >
                    {t('guid.remoteWorkspace.browse')}
                  </Button>
                </div>
              )}
              <p id='remote-workspace-help' className={styles.help}>
                {t(passwordMode ? 'guid.remoteWorkspace.passwordHelp' : 'guid.remoteWorkspace.help')}
              </p>
            </div>
          )}
          {errorMessage && (
            <div ref={errorRef} id='remote-workspace-error' className={styles.error} role='alert'>
              <Attention theme='outline' size={17} strokeWidth={1.7} aria-hidden />
              <span>{errorMessage}</span>
            </div>
          )}
          {error && attemptLogs?.length ? <RemoteConnectionProgress logs={attemptLogs} /> : null}
        </form>
        {profiles.length > 0 && !editOnly && (
          <aside className={styles.saved} aria-labelledby='remote-workspace-saved-label'>
            <div className={styles.savedHeader}>
              <h3 id='remote-workspace-saved-label' className={styles.sectionLabel}>
                {t('guid.remoteWorkspace.saved')}
              </h3>
              <Button
                type='text'
                icon={<Plus theme='outline' size={16} strokeWidth={1.7} />}
                className={styles.iconButton}
                title={t('guid.remoteWorkspace.newConnection')}
                aria-label={t('guid.remoteWorkspace.newConnection')}
                disabled={!selected || Boolean(stage)}
                onClick={() => select('')}
              />
            </div>
            <div className={styles.savedList}>
              {profiles.map((item) => (
                <button
                  key={item.id}
                  type='button'
                  aria-pressed={selected === item.id}
                  disabled={Boolean(stage)}
                  className={styles.savedItem}
                  title={item.target + ' · ' + item.directory}
                  onClick={() => select(item.id)}
                >
                  <Server theme='outline' size={16} strokeWidth={1.7} aria-hidden />
                  <span className={styles.savedDetails}>
                    <span>
                      {item.target.split('@').at(-1)}
                      {item.port && item.port !== 22 ? ':' + item.port : ''}
                    </span>
                    <small>{item.directory.split('/').filter(Boolean).at(-1) ?? '/'}</small>
                  </span>
                  <RemoteConnectionStatus status={connectionStatus(item, openWindows.includes(item.id))} compact />
                </button>
              ))}
            </div>
            {selected && (
              <div className={styles.savedActions}>
                {openWindows.includes(selected) && (
                  <Button
                    type='text'
                    className={styles.textButton}
                    disabled={Boolean(stage)}
                    onClick={() => void disconnect()}
                  >
                    {t('guid.remoteWorkspace.disconnect')}
                  </Button>
                )}
                <Button type='text' className={styles.textButton} disabled={Boolean(stage)} onClick={remove}>
                  {t('guid.remoteWorkspace.forget')}
                </Button>
              </div>
            )}
          </aside>
        )}
      </div>
    </DreamModal>
  );
}
