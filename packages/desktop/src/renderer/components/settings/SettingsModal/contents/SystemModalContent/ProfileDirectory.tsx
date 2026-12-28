import React from 'react';
import useSWR from 'swr';
import PreferenceRow from './PreferenceRow';
import { Button, Switch, Message } from '@arco-design/web-react';
import { FolderOpen } from '@icon-park/react';
import { useTranslation } from 'react-i18next';

declare global {
  interface Window {
    oneMaintenance?: (
      action: boolean | 'cleanup' | 'rollback' | 'status'
    ) => Promise<{ version: string; previous?: string; autoInstall: boolean; folder: string }>;
    oneProfileLocation?: (choose?: boolean) => Promise<string>;
  }
}

const normalize = (value: string) => value.replaceAll('\\', '/').replace(/\/+$/, '').toLowerCase();

export default function ProfileDirectory({
  children,
  workDir,
  logDir,
}: React.PropsWithChildren<{ workDir?: string; logDir?: string }>) {
  const { t } = useTranslation();
  const location = window.oneProfileLocation;
  const { data } = useSWR(location ? 'profile:location' : null, () => location?.());
  const { busy, run } = useMaintenance();
  if (!location) return <>{children}</>;
  const external = [workDir, logDir].filter(
    (path) => data && path && !normalize(path).startsWith(normalize(data) + '/')
  );
  return (
    <div className='mb-16px'>
      <div className='mb-8px text-13px text-t-secondary'>{t('settings.profileDirectory')}</div>
      <Button long className='flex items-center justify-between' onClick={() => void location(true)}>
        <span className='truncate flex-1 text-start' dir='ltr' title={data}>
          {data}
        </span>
        <FolderOpen size={18} />
      </Button>
      {window.oneMaintenance && (
        <Button className='mt-8px' size='small' loading={busy === 'cleanup'} onClick={() => void run('cleanup')}>
          {t(busy === 'cleanup' ? 'settings.checkingBackup' : 'settings.cleanupBackup')}
        </Button>
      )}
      <details className='mt-12px'>
        <summary className='cursor-pointer text-13px text-t-secondary'>
          {t('settings.advancedSettings')} · {t('settings.workDir')} / {t('settings.logDir')}
          {external.length > 0 && <span className='ms-8px text-primary'>{t('settings.separateStorage')}</span>}
        </summary>
        <div className='mt-12px'>{children}</div>
      </details>
    </div>
  );
}

function useMaintenance() {
  const { t } = useTranslation();
  const api = window.oneMaintenance;
  const { data, mutate } = useSWR(api ? 'profile:maintenance' : null, () => api?.('status'));
  const [busy, setBusy] = React.useState<string>();
  async function run(action: boolean | 'cleanup' | 'rollback') {
    if (!api || busy) return;
    setBusy(String(action));
    try {
      await mutate(await api(action), false);
    } catch {
      Message.error(t('settings.maintenanceFailed'));
    } finally {
      setBusy(undefined);
    }
  }
  return { data, busy, run };
}

export function WindowsUpdateSettings() {
  const { data, busy, run } = useMaintenance();
  const { t } = useTranslation();
  if (!data) return null;
  return (
    <>
      <PreferenceRow label={t('settings.installAtExit')} description={t('settings.installAtExitHint')}>
        <Switch
          aria-label={t('settings.installAtExit')}
          checked={data.autoInstall}
          disabled={!!busy}
          onChange={(value) => void run(value)}
        />
      </PreferenceRow>
      <PreferenceRow
        label={t('settings.rollbackVersion')}
        description={
          data.previous
            ? t('settings.rollbackHint', { version: data.version })
            : t('settings.noRollback', { version: data.version })
        }
      >
        <Button loading={busy === 'rollback'} disabled={!data.previous || !!busy} onClick={() => void run('rollback')}>
          {busy === 'rollback'
            ? t('settings.preparingRollback')
            : data.previous
              ? t('settings.rollbackButton') + ' ' + data.previous
              : t('settings.rollbackVersion')}
        </Button>
      </PreferenceRow>
      <div className='text-12px text-t-secondary break-all'>
        {t('settings.updateFolder')} · <bdi>{data.folder}</bdi>
      </div>
    </>
  );
}
