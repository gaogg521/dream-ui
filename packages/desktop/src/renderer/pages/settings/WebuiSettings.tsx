/**
 * Copyright 2026 One Work
 */

import React, { useState } from 'react';
import { Button } from '@arco-design/web-react';
import { Server } from '@icon-park/react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router-dom';
import WebuiModalContent from '@/renderer/components/settings/SettingsModal/contents/WebuiModalContent';
import RemoteWorkspaceDialog from '@/renderer/components/workspace/RemoteWorkspaceDialog';
import SettingsPageWrapper from './components/SettingsPageWrapper';

const WebuiSettings: React.FC = () => {
  const [searchParams] = useSearchParams();
  const { t } = useTranslation();
  const [remoteOpen, setRemoteOpen] = useState(false);
  const initialTab = searchParams.get('tab') === 'channels' ? 'channels' : 'webui';
  return (
    <SettingsPageWrapper>
      {window.remoteWorkspace && (
        <div className='flex justify-end px-16px pt-12px'>
          <Button icon={<Server theme='outline' size={14} />} onClick={() => setRemoteOpen(true)}>
            {t('guid.remoteWorkspace.title')}
          </Button>
        </div>
      )}
      {remoteOpen && <RemoteWorkspaceDialog onClose={() => setRemoteOpen(false)} />}
      <WebuiModalContent initialTab={initialTab} />
    </SettingsPageWrapper>
  );
};

export default WebuiSettings;
