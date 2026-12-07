import { ipcBridge } from '@/common';
import type {
  RemoteWorkspaceFailure,
  RemoteWorkspaceProfile,
  RemoteWorkspaceStage,
} from '@/common/types/remoteWorkspace';
import DreamModal from '@/renderer/components/base/DreamModal';
import { Button, Input, Radio, Spin } from '@arco-design/web-react';
import { ArrowRight, Attention, Plus, Server } from '@icon-park/react';
import React, { useEffect, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import styles from './RemoteWorkspaceDialog.module.css';

const storageKey = 'onework.remoteWorkspaces';

function readProfiles(): RemoteWorkspaceProfile[] {
  try {
    const profiles: unknown = JSON.parse(localStorage.getItem(storageKey) ?? '[]');
    if (Array.isArray(profiles)) {
      return profiles.filter(
        (profile: RemoteWorkspaceProfile) =>
          profile &&
          typeof profile.id === 'string' &&
          typeof profile.target === 'string' &&
          typeof profile.directory === 'string'
      );
    }
  } catch {
    // The connection dialog can still be used with fresh settings.
  }
  return [];
}

function saveProfiles(profiles: RemoteWorkspaceProfile[]): void {
  localStorage.setItem(storageKey, JSON.stringify(profiles));
}

const stageKeys = {
  probe: 'guid.remoteWorkspace.probe',
  download: 'guid.remoteWorkspace.download',
  install: 'guid.remoteWorkspace.install',
  start: 'guid.remoteWorkspace.start',
  open: 'guid.remoteWorkspace.open',
} as const satisfies Record<RemoteWorkspaceStage, string>;

export default function RemoteWorkspaceDialog({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const headingId = useId();
  const [profiles, setProfiles] = useState(readProfiles);
  const [selected, setSelected] = useState('');
  const [kind, setKind] = useState<NonNullable<RemoteWorkspaceProfile['kind']>>('ssh');
  const [target, setTarget] = useState('');
  const [directory, setDirectory] = useState('');
  const [port, setPort] = useState('');
  const [identityFile, setIdentityFile] = useState('');
  const [authentication, setAuthentication] = useState<NonNullable<RemoteWorkspaceProfile['authentication']>>('key');
  const [password, setPassword] = useState('');
  const [stage, setStage] = useState<RemoteWorkspaceStage>();
  const [error, setError] = useState<RemoteWorkspaceFailure>();
  const [openWindows, setOpenWindows] = useState<string[]>([]);

  useEffect(() => window.remoteWorkspace?.onProgress(setStage), []);
  useEffect(() => {
    void window.remoteWorkspace?.openWindows().then(setOpenWindows);
  }, []);
  const select = (id: string) => {
    const profile = profiles.find((item) => item.id === id);
    setSelected(id);
    setKind(profile?.kind ?? 'ssh');
    setTarget(profile?.target ?? '');
    setDirectory(profile?.directory ?? '');
    setPort(String(profile?.port ?? ''));
    setIdentityFile(profile?.identityFile ?? '');
    setAuthentication(profile?.authentication ?? 'key');
    setPassword('');
    setError(undefined);
  };

  const ssh = kind === 'ssh';
  const passwordMode = ssh && authentication === 'password';
  const numericPort = ssh && port !== '' ? Number(port) : undefined;
  const valid =
    target.trim().length > 0 &&
    directory.startsWith('/') &&
    (!passwordMode || (password.length > 0 && password.length <= 4096)) &&
    (numericPort === undefined || (Number.isInteger(numericPort) && numericPort >= 1 && numericPort <= 65_535));

  const connect = async () => {
    const bridge = window.remoteWorkspace;
    if (!bridge || !valid || stage) return;
    const host = target.trim();
    const sameDestination = (item: RemoteWorkspaceProfile) =>
      (item.kind ?? 'ssh') === kind &&
      item.target === host &&
      item.directory === directory &&
      item.port === numericPort;
    const previous = profiles.find(sameDestination);
    const profile: RemoteWorkspaceProfile = {
      id: previous?.id ?? crypto.randomUUID(),
      kind,
      target: host,
      directory,
      port: numericPort,
      authentication: ssh ? authentication : undefined,
      identityFile: ssh && !passwordMode ? identityFile || undefined : undefined,
    };
    setError(undefined);
    setStage('probe');
    try {
      const next = [profile, ...profiles.filter((item) => !sameDestination(item))];
      saveProfiles(next);
      setProfiles(next);
      setSelected(profile.id);
      const result = await bridge.connect(profile, passwordMode ? password : undefined);
      if (result.ok === true) {
        onClose();
      } else if (result.reason !== 'cancelled') {
        setError(result.reason);
      }
    } catch {
      setError('probe');
    } finally {
      setStage(undefined);
    }
  };
  const cancel = () => {
    if (stage) window.remoteWorkspace?.cancel();
    else onClose();
  };
  const remove = () => {
    const next = profiles.filter((profile) => profile.id !== selected);
    saveProfiles(next);
    setProfiles(next);
    select('');
  };
  const disconnect = async () => {
    await window.remoteWorkspace?.disconnect(selected);
    setOpenWindows((current) => current.filter((id) => id !== selected));
  };

  const errorMessage =
    error === 'passwordRejected'
      ? t('guid.remoteWorkspace.passwordRejected')
      : error === 'untrustedHost'
        ? t('guid.remoteWorkspace.untrustedHost')
        : error
          ? t('guid.remoteWorkspace.error', { step: t(stageKeys[error]) })
          : undefined;

  return (
    <DreamModal
      visible
      variant='standard'
      size='large'
      className={styles.dialog}
      style={{ width: profiles.length ? 'min(720px, calc(100vw - 24px))' : 'min(560px, calc(100vw - 24px))' }}
      header={{
        title: (
          <span id={headingId} className={styles.heading}>
            <Server theme='outline' size={19} strokeWidth={1.7} aria-hidden />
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
              {t('guid.remoteWorkspace.connect')}
              <ArrowRight theme='outline' size={16} strokeWidth={1.7} aria-hidden />
            </Button>
          </div>
        ),
      }}
    >
      <div className={profiles.length > 0 ? styles.layoutWithSaved : styles.layout}>
        {profiles.length > 0 && (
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
                <Button
                  key={item.id}
                  type='text'
                  aria-pressed={selected === item.id}
                  aria-label={item.target + ' · ' + item.directory}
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
                  {openWindows.includes(item.id) && (
                    <span className={styles.connectedDot} title={t('guid.remoteWorkspace.disconnect')} />
                  )}
                </Button>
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
        <form
          id='remote-workspace-form'
          className={styles.form}
          aria-busy={Boolean(stage)}
          onSubmit={(event) => {
            event.preventDefault();
            void connect();
          }}
        >
          <fieldset className={styles.fieldset}>
            <legend className={styles.sectionLabel}>{t('guid.remoteWorkspace.environment')}</legend>
            <Radio.Group
              type='button'
              className={styles.segments}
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
          <div className={styles.targetFields}>
            <label className={styles.field}>
              <span>
                {t(
                  ssh
                    ? 'guid.remoteWorkspace.host'
                    : kind === 'wsl'
                      ? 'guid.remoteWorkspace.distribution'
                      : 'guid.remoteWorkspace.container'
                )}
              </span>
              <Input
                value={target}
                disabled={Boolean(stage)}
                onChange={setTarget}
                placeholder={ssh ? 'user@host' : undefined}
              />
            </label>
            {ssh && (
              <label className={styles.field}>
                <span>{t('guid.remoteWorkspace.port')}</span>
                <Input value={port} disabled={Boolean(stage)} onChange={setPort} inputMode='numeric' placeholder='22' />
              </label>
            )}
          </div>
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
                  className={styles.segments}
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
              {t(stageKeys[stage])}
            </div>
          )}
          {errorMessage && (
            <div id='remote-workspace-error' className={styles.error} role='alert'>
              <Attention theme='outline' size={17} strokeWidth={1.7} aria-hidden />
              <span>{errorMessage}</span>
            </div>
          )}
        </form>
      </div>
    </DreamModal>
  );
}
