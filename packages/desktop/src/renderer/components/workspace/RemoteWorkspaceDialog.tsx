import { ipcBridge } from '@/common';
import type {
  RemoteDockerContainersResult,
  RemoteDockerEngine,
  RemoteWorkspaceFailure,
  RemoteWorkspaceProfile,
  RemoteWorkspaceResult,
  RemoteWorkspaceStage,
} from '@/common/types/remoteWorkspace';
import DreamModal from '@/renderer/components/base/DreamModal';
import { Button, Input, Radio, Select, Spin } from '@arco-design/web-react';
import { ArrowRight, Attention, Plus, Server } from '@icon-park/react';
import React, { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import styles from './RemoteWorkspaceDialog.module.css';

import RemoteConnectionStatus, { connectionStatus } from './RemoteConnectionStatus';
import {
  readRemoteProfiles,
  remoteFailureMessage,
  remoteStageKeys,
  saveRemoteProfiles,
  type RemoteConnectionLog,
} from './remoteWorkspaceProfiles';

function engineKey(engine?: RemoteDockerEngine) {
  return engine ? engine.kind + ':' + engine.name : undefined;
}

export default function RemoteWorkspaceDialog({
  onClose,
  profileId,
  editOnly = false,
}: {
  onClose: () => void;
  profileId?: string;
  editOnly?: boolean;
}) {
  const { t } = useTranslation();
  const headingId = useId();
  const errorRef = useRef<HTMLDivElement>(null);
  const connectionLog = useRef<RemoteConnectionLog[]>([]);
  const [profiles, setProfiles] = useState(readRemoteProfiles);
  const initial = profiles.find((item) => item.id === profileId);
  const [selected, setSelected] = useState(initial?.id ?? '');
  const [kind, setKind] = useState<NonNullable<RemoteWorkspaceProfile['kind']>>(initial?.kind ?? 'ssh');
  const [target, setTarget] = useState(initial?.target ?? '');
  const [directory, setDirectory] = useState(initial?.directory ?? '');
  const [port, setPort] = useState(String(initial?.port ?? ''));
  const [identityFile, setIdentityFile] = useState(initial?.identityFile ?? '');
  const [authentication, setAuthentication] = useState<NonNullable<RemoteWorkspaceProfile['authentication']>>(
    initial?.authentication ?? 'key'
  );
  const [password, setPassword] = useState('');
  const [stage, setStage] = useState<RemoteWorkspaceStage>();
  const [error, setError] = useState<RemoteWorkspaceFailure>(
    editOnly || initial?.lastResult === 'success' ? undefined : initial?.lastResult
  );
  const [openWindows, setOpenWindows] = useState<string[]>([]);
  const [engines, setEngines] = useState<RemoteDockerEngine[]>();
  const [selectedEngine, setEngine] = useState(initial?.dockerEngine);
  const [distributions, setDistributions] = useState<string[]>();
  const [discovery, setDiscovery] = useState(0);
  const [containerResult, setContainerResult] = useState<{
    engine: RemoteDockerEngine;
    discovery: number;
    result: RemoteDockerContainersResult;
  }>();
  const engine = selectedEngine ?? engines?.find((item) => item.local);

  useEffect(
    () =>
      window.remoteWorkspace?.onProgress((currentStage) => {
        connectionLog.current.push({ at: Date.now(), stage: currentStage });
        setStage(currentStage);
      }),
    []
  );
  useEffect(() => {
    if (error) errorRef.current?.scrollIntoView({ block: 'nearest' });
  }, [error]);
  useEffect(() => {
    void window.remoteWorkspace?.openWindows().then(setOpenWindows);
    return window.remoteWorkspace?.onWindowsChanged(setOpenWindows);
  }, []);
  useEffect(() => {
    if (kind !== 'docker') return;
    let active = true;
    const update = (available: RemoteDockerEngine[]) => {
      if (!active) return;
      setEngines(available);
    };
    void window.remoteWorkspace?.dockerEngines().then(update, () => update([]));
    return () => {
      active = false;
    };
  }, [kind, discovery]);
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
    engine && !engines?.some((item) => engineKey(item) === currentEngineKey) ? [engine, ...(engines ?? [])] : engines;

  const select = (id: string) => {
    const profile = profiles.find((item) => item.id === id);
    setSelected(id);
    setKind(profile?.kind ?? 'ssh');
    setEngine(profile?.dockerEngine);
    setTarget(profile?.target ?? '');
    setDirectory(profile?.directory ?? '');
    setPort(String(profile?.port ?? ''));
    setIdentityFile(profile?.identityFile ?? '');
    setAuthentication(profile?.authentication ?? 'key');
    setPassword('');
    setError(profile?.lastResult === 'success' ? undefined : profile?.lastResult);
  };

  const ssh = kind === 'ssh';
  const passwordMode = ssh && authentication === 'password';
  const numericPort = ssh && port !== '' ? Number(port) : undefined;
  const valid =
    target.trim().length > 0 &&
    (kind !== 'wsl' || distributions?.includes(target)) &&
    (!docker || containerOptions.some((item) => item.name === target)) &&
    directory.startsWith('/') &&
    (!passwordMode || editOnly || (password.length > 0 && password.length <= 4096)) &&
    (numericPort === undefined || (Number.isInteger(numericPort) && numericPort >= 1 && numericPort <= 65_535));

  const connect = async () => {
    const bridge = window.remoteWorkspace;
    if (!bridge || !valid || stage) return;
    const host = target.trim();
    const sameDestination = (item: RemoteWorkspaceProfile) =>
      (item.kind ?? 'ssh') === kind &&
      item.target === host &&
      item.directory === directory &&
      item.port === numericPort &&
      (engineKey(item.dockerEngine) === (docker ? currentEngineKey : undefined) ||
        (docker && !item.dockerEngine && item.id === selected));
    const previous = profiles.find(sameDestination);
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
      const sameConfig =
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
    setStage('probe');
    connectionLog.current = [];
    let result: RemoteWorkspaceResult;
    try {
      const next = [
        { ...profile, recentLog: previous?.recentLog },
        ...profiles.filter((item) => !sameDestination(item)),
      ];
      saveRemoteProfiles(next);
      setProfiles(next);
      setSelected(profile.id);
      result = await bridge.connect(profile, passwordMode ? password : undefined);
    } catch {
      result = { ok: false, reason: 'probe' };
    } finally {
      setStage(undefined);
    }
    const outcome = result.ok === true ? 'success' : result.reason;
    const lastResult: 'success' | RemoteWorkspaceFailure | undefined = outcome === 'cancelled' ? undefined : outcome;
    const recentLog: RemoteConnectionLog[] = [...connectionLog.current, { at: Date.now(), result: outcome }];
    const next = readRemoteProfiles().map((item) =>
      item.id === profile.id ? { ...item, lastResult, recentLog } : item
    );
    saveRemoteProfiles(next);
    setProfiles(next);
    if (outcome === 'success') onClose();
    else if (outcome !== 'cancelled') setError(outcome);
  };
  const cancel = () => {
    if (stage) window.remoteWorkspace?.cancel();
    else onClose();
  };
  const remove = () => {
    const next = profiles.filter((profile) => profile.id !== selected);
    saveRemoteProfiles(next);
    setProfiles(next);
    select('');
  };
  const disconnect = async () => {
    await window.remoteWorkspace?.disconnect(selected);
    setOpenWindows((current) => current.filter((id) => id !== selected));
  };

  const errorMessage = error ? remoteFailureMessage(t, error) : undefined;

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
            {t('guid.remoteWorkspace.title')}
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
            <Button className={styles.secondaryButton} onClick={cancel}>
              {t('common.cancel')}
            </Button>
            <Button
              type='primary'
              className={styles.primaryButton}
              htmlType='submit'
              form='remote-workspace-form'
              disabled={!valid || Boolean(stage)}
            >
              {t(editOnly ? 'common.save' : 'guid.remoteWorkspace.connect')}
              {!editOnly && <ArrowRight theme='outline' size={16} strokeWidth={1.7} aria-hidden />}
            </Button>
          </div>
        ),
      }}
    >
      <div className={profiles.length > 0 && !editOnly ? styles.layoutWithSaved : styles.layout}>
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
          <fieldset className={styles.fieldset}>
            <legend className={styles.sectionLabel}>{t('guid.remoteWorkspace.environment')}</legend>
            <Radio.Group
              type='button'
              className={styles.choices}
              value={kind}
              disabled={Boolean(stage)}
              onChange={(value: NonNullable<RemoteWorkspaceProfile['kind']>) => {
                setKind(value);
                setTarget('');
                setPassword('');
                setError(undefined);
              }}
            >
              <Radio value='ssh'>SSH</Radio>
              {navigator.platform.startsWith('Win') && <Radio value='wsl'>WSL</Radio>}
              <Radio value='docker'>Docker</Radio>
            </Radio.Group>
          </fieldset>
          {docker ? (
            <div className={styles.dockerFields}>
              <div className={styles.keyFields}>
                <div className={styles.field}>
                  <span id={headingId + '-engine'}>{t('guid.remoteWorkspace.dockerEngine')}</span>
                  <Select
                    aria-labelledby={headingId + '-engine'}
                    showSearch
                    value={currentEngineKey}
                    loading={!engines}
                    disabled={Boolean(stage) || !engines}
                    notFoundContent={<span className={styles.selectEmpty}>{t('guid.remoteWorkspace.noOptions')}</span>}
                    placeholder={t('guid.remoteWorkspace.dockerEngine')}
                    onChange={(value) => {
                      setEngine(engineOptions?.find((item) => engineKey(item) === value));
                      setTarget('');
                      setError(undefined);
                    }}
                    options={engineOptions?.map((item) => ({
                      value: engineKey(item)!,
                      label:
                        item.kind === 'wsl'
                          ? t('guid.remoteWorkspace.dockerWslEngine', { name: item.name })
                          : item.name,
                    }))}
                  />
                </div>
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
              </div>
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
              {((engines?.length === 0 && !engine) ||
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
                <Input value={target} disabled={Boolean(stage)} onChange={setTarget} placeholder='user@host' />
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
              onChange={setDirectory}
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
                !editOnly && (
                  <label className={styles.field}>
                    <span>{t('guid.remoteWorkspace.password')}</span>
                    <Input.Password
                      autoComplete='off'
                      value={password}
                      disabled={Boolean(stage)}
                      onChange={setPassword}
                      aria-invalid={error === 'passwordRejected' || undefined}
                      aria-describedby={
                        error === 'passwordRejected' ? 'remote-workspace-error' : 'remote-workspace-help'
                      }
                    />
                  </label>
                )
              ) : (
                <div className={styles.keyFields}>
                  <label className={styles.field}>
                    <span>{t('guid.remoteWorkspace.key')}</span>
                    <Input value={identityFile} disabled={Boolean(stage)} onChange={setIdentityFile} />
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
          {stage && (
            <div className={styles.status} role='status'>
              <Spin size={15} />
              {t(remoteStageKeys[stage])}
            </div>
          )}
          {errorMessage && (
            <div ref={errorRef} id='remote-workspace-error' className={styles.error} role='alert'>
              <Attention theme='outline' size={17} strokeWidth={1.7} aria-hidden />
              <span>{errorMessage}</span>
            </div>
          )}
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
