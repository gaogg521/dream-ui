import { Button } from '@arco-design/web-react';
import { ArrowLeft } from '@icon-park/react';
import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { RemoteWorkspaceIdentity } from '@/common/types/remoteWorkspace';
import { isMacOS } from '@/renderer/utils/platform';
import styles from './RemoteWorkspaceBar.module.css';

export default function RemoteWorkspaceBar() {
  const { t } = useTranslation();
  const [workspace, setWorkspace] = useState<RemoteWorkspaceIdentity | null>(null);

  useEffect(() => {
    const bridge = window.remoteWorkspace;
    if (!bridge?.onActiveChanged) return;
    let current = true;
    const unsubscribe = bridge.onActiveChanged((identity) => {
      current = false;
      setWorkspace(identity);
    });
    void bridge.active().then((identity) => {
      if (current) setWorkspace(identity);
    });
    return () => {
      current = false;
      unsubscribe();
    };
  }, []);

  if (!workspace) return null;
  const label = workspace.target + ' · ' + workspace.directory;
  return (
    <div className={isMacOS() ? styles.bar + ' ' + styles.mac : styles.bar}>
      <Button
        type='text'
        size='small'
        icon={<ArrowLeft size={15} aria-hidden />}
        onClick={() => void window.remoteWorkspace?.leave()}
      >
        {t('guid.remoteWorkspace.returnToDevices')}
      </Button>
      <span className={styles.identity} title={label}>
        {label}
      </span>
    </div>
  );
}
