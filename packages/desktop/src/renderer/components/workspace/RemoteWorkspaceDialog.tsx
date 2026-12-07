import { ipcBridge } from '@/common';
import type {
  RemoteWorkspaceFailure,
  RemoteWorkspaceProfile,
  RemoteWorkspaceStage,
} from '@/common/types/remoteWorkspace';
import { Alert, Button, Input, Modal, Radio, Space } from '@arco-design/web-react';
import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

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

  return (
    <Modal
      visible
      title={t('guid.remoteWorkspace.title')}
      onCancel={cancel}
      onOk={() => void connect()}
      okText={t('guid.remoteWorkspace.connect')}
      cancelText={t('common.cancel')}
      okButtonProps={{ disabled: !valid, loading: Boolean(stage) }}
      maskClosable={false}
      unmountOnExit
    >
      <Space direction='vertical' className='w-full' size={14}>
        {profiles.length > 0 && (
          <div>
            <span id='remote-workspace-saved-label' className='block mb-4px'>
              {t('guid.remoteWorkspace.saved')}
            </span>
            <div
              role='group'
              aria-labelledby='remote-workspace-saved-label'
              className='flex flex-col gap-4px max-h-120px overflow-y-auto'
            >
              {profiles.map((item) => {
                const label = item.target + ' · ' + item.directory;
                return (
                  <Button
                    key={item.id}
                    type={selected === item.id ? 'secondary' : 'text'}
                    aria-pressed={selected === item.id}
                    disabled={Boolean(stage)}
                    className='w-full text-left'
                    title={label}
                    onClick={() => select(item.id)}
                  >
                    <span className='block truncate'>{label}</span>
                  </Button>
                );
              })}
            </div>
            <div className='flex flex-wrap gap-8px mt-4px'>
              <Button size='small' type='text' disabled={!selected || Boolean(stage)} onClick={() => select('')}>
                {t('guid.remoteWorkspace.newConnection')}
              </Button>
              {openWindows.includes(selected) && (
                <Button size='small' disabled={Boolean(stage)} onClick={() => void disconnect()}>
                  {t('guid.remoteWorkspace.disconnect')}
                </Button>
              )}
              <Button size='small' disabled={!selected || Boolean(stage)} onClick={remove}>
                {t('guid.remoteWorkspace.forget')}
              </Button>
            </div>
          </div>
        )}
        <div>
          <span id='remote-workspace-kind-label' className='block mb-4px'>
            {t('guid.remoteWorkspace.environment')}
          </span>
          <Radio.Group
            type='button'
            value={kind}
            disabled={Boolean(stage)}
            aria-labelledby='remote-workspace-kind-label'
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
        </div>
        <div className='flex items-start gap-8px'>
          <label className='min-w-0 flex-1'>
            <span className='block mb-4px'>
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
            <label className='w-100px'>
              <span className='block mb-4px'>{t('guid.remoteWorkspace.port')}</span>
              <Input value={port} disabled={Boolean(stage)} onChange={setPort} inputMode='numeric' placeholder='22' />
            </label>
          )}
        </div>
        <label className='block'>
          <span className='block mb-4px'>{t('guid.remoteWorkspace.directory')}</span>
          <Input value={directory} disabled={Boolean(stage)} onChange={setDirectory} placeholder='/home/user/project' />
        </label>
        {ssh && (
          <div>
            <span id='remote-ssh-auth-label' className='block mb-4px'>
              {t('guid.remoteWorkspace.authentication')}
            </span>
            <Radio.Group
              type='button'
              aria-labelledby='remote-ssh-auth-label'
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
          </div>
        )}
        {passwordMode && (
          <label className='block'>
            <span className='block mb-4px'>{t('guid.remoteWorkspace.password')}</span>
            <Input.Password autoComplete='off' value={password} disabled={Boolean(stage)} onChange={setPassword} />
          </label>
        )}
        {ssh && !passwordMode && (
          <div className='flex items-end gap-8px'>
            <label className='min-w-0 flex-1'>
              <span className='block mb-4px'>{t('guid.remoteWorkspace.key')}</span>
              <Input value={identityFile} disabled={Boolean(stage)} onChange={setIdentityFile} />
            </label>
            <Button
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
        {ssh && (
          <div className='text-t-secondary text-sm'>
            {t(passwordMode ? 'guid.remoteWorkspace.passwordHelp' : 'guid.remoteWorkspace.help')}
          </div>
        )}
        {stage && (
          <div role='status'>
            <Alert type='info' content={t(stageKeys[stage])} />
          </div>
        )}
        {error && (
          <Alert
            type='error'
            content={
              error === 'passwordRejected'
                ? t('guid.remoteWorkspace.passwordRejected')
                : error === 'untrustedHost'
                  ? t('guid.remoteWorkspace.untrustedHost')
                  : t('guid.remoteWorkspace.error', { step: t(stageKeys[error]) })
            }
          />
        )}
      </Space>
    </Modal>
  );
}
