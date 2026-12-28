import React from 'react';
import useSWR from 'swr';
import { Button } from '@arco-design/web-react';
import { FolderOpen } from '@icon-park/react';
import { useTranslation } from 'react-i18next';

declare global {
  interface Window {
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
