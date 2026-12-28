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

export default function ProfileDirectory() {
  const { t } = useTranslation();
  const location = window.oneProfileLocation;
  const { data } = useSWR(location ? 'profile:location' : null, () => location?.());
  if (!location) return null;
  return (
    <div className='mb-16px'>
      <div className='mb-8px text-14px'>{t('settings.profileDirectory')}</div>
      <Button long className='flex items-center justify-between' onClick={() => void location(true)}>
        <span className='truncate flex-1 text-start' dir='ltr' title={data}>
          {data}
        </span>
        <FolderOpen size={18} />
      </Button>
    </div>
  );
}
