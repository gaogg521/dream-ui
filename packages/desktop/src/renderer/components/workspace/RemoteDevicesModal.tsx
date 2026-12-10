import { Server } from '@icon-park/react';
import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import DreamModal from '@/renderer/components/base/DreamModal';
import RemoteDevicesPanel from './RemoteDevicesPanel';
import styles from './RemoteDevicesModal.module.css';

/**
 * The device list as a modal, so the composer's "remote device" entry and Settings open
 * the same thing. The entry used to go straight to the connection form, which meant the
 * device cards — status, recent projects, logs, the service actions — only existed in
 * Settings, where nobody connecting to a machine would look for them. Creating and
 * editing a connection still happens in the form, opened from inside the list.
 */
export default function RemoteDevicesModal({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  // Kept mounted, only hidden: unmounting would throw away the list's state -- which card
  // is open, what was searched -- every time someone edits a connection.
  const [formOpen, setFormOpen] = useState(false);
  return (
    <DreamModal
      visible
      variant='standard'
      alignCenter
      className={`${styles.modal} ${formOpen ? styles.behindForm : ''}`}
      style={{ width: 'min(880px, calc(100vw - 24px))' }}
      contentStyle={{ padding: '14px 20px' }}
      header={{
        title: (
          <span className={styles.heading}>
            <Server theme='outline' size={16} strokeWidth={1.7} aria-hidden />
            {t('guid.remoteWorkspace.title')}
          </span>
        ),
      }}
      onCancel={onClose}
      footer={null}
    >
      <RemoteDevicesPanel onFormOpenChange={setFormOpen} />
    </DreamModal>
  );
}
