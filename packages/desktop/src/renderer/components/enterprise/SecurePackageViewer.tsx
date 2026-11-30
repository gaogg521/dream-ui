/**
 * Copyright 2026 One Work
 */

/**
 * Read-only view of a decrypted `.owenc` package. There is deliberately no
 * save, export or "open in system app": the content exists only in this
 * window's memory. Selecting and copying text still works — screens cannot be
 * protected, and pretending otherwise would only mislead — but the explicit
 * "copy all" button is recorded like any other export.
 */

import React, { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, Button, Empty, Message, Modal, Tabs } from '@arco-design/web-react';
import MarkdownView from '@renderer/components/Markdown';
import { copyText } from '@renderer/utils/ui/clipboard';
import type { OpenedPackage } from '@renderer/utils/enterprise/secureExport/openPackage';
import { recordClipboardCopy } from '@renderer/utils/enterprise/secureExport/gateway';
import { importPackageAsConversations } from '@renderer/utils/enterprise/secureExport/secureAttachments';
import {
  PACKAGE_TEXT_EXTENSIONS,
  extensionOf,
  readableFiles,
} from '@renderer/utils/enterprise/secureExport/packageText';
const IMAGE_MIME: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  svg: 'image/svg+xml',
};

function FileBody({ name, bytes }: { name: string; bytes: Uint8Array<ArrayBuffer> }) {
  const { t } = useTranslation();
  const ext = extensionOf(name);
  const text = useMemo(
    () => (PACKAGE_TEXT_EXTENSIONS.includes(ext) ? new TextDecoder().decode(bytes) : null),
    [bytes, ext]
  );
  const imageUrl = useMemo(
    () => (IMAGE_MIME[ext] ? URL.createObjectURL(new Blob([bytes], { type: IMAGE_MIME[ext] })) : null),
    [bytes, ext]
  );
  useEffect(() => () => (imageUrl ? URL.revokeObjectURL(imageUrl) : undefined), [imageUrl]);

  if (text !== null) {
    return (
      <div className='flex flex-col gap-8px'>
        <div className='flex justify-end'>
          <Button
            size='mini'
            data-testid='secure-viewer-copy'
            onClick={() => {
              void copyText(text)
                .then(() => {
                  void recordClipboardCopy(text.length);
                  Message.success(t('common.copySuccess'));
                })
                .catch(() => Message.error(t('common.copyFailed')));
            }}
          >
            {t('messages.secureExport.viewerCopyAll')}
          </Button>
        </div>
        {ext === 'md' || ext === 'markdown' ? (
          <MarkdownView>{text}</MarkdownView>
        ) : (
          <pre className='whitespace-pre-wrap break-all text-13px m-0'>{text}</pre>
        )}
      </div>
    );
  }
  if (imageUrl) {
    return <img src={imageUrl} alt={name} className='max-w-full' />;
  }
  return <Empty description={t('messages.secureExport.viewerUnsupported', { size: bytes.length })} />;
}

type Props = {
  opened: OpenedPackage | null;
  onClose: () => void;
  /** Called with the new conversation once its history has been written. */
  onImported: (conversationId: string) => void;
};

const SecurePackageViewer: React.FC<Props> = ({ opened, onClose, onImported }) => {
  const { t } = useTranslation();
  const [active, setActive] = useState('0');
  const [importing, setImporting] = useState(false);
  useEffect(() => setActive('0'), [opened]);
  if (!opened) return null;
  const { info, files } = opened;
  const importable = readableFiles(files).length > 0;

  const handleImport = () => {
    Modal.confirm({
      title: t('messages.secureExport.importConfirmTitle'),
      content: t('messages.secureExport.importConfirmBody'),
      okText: t('messages.secureExport.importAction'),
      cancelText: t('common.cancel'),
      onOk: async () => {
        setImporting(true);
        try {
          const ids = await importPackageAsConversations(files);
          Message.success(t('messages.secureExport.importDone', { count: ids.length }));
          onImported(ids[0]);
        } catch (error) {
          console.error('[SecurePackageViewer] import failed', error);
          Message.error(t('messages.secureExport.importFailed'));
        } finally {
          setImporting(false);
        }
      },
    });
  };

  return (
    <Modal
      visible
      title={t('messages.secureExport.viewerTitle')}
      footer={null}
      onCancel={onClose}
      style={{ width: 'min(960px, 92vw)' }}
      unmountOnExit
    >
      <div data-testid='secure-package-viewer' className='flex flex-col gap-12px'>
        <Alert
          type='info'
          content={t('messages.secureExport.viewerNotice', {
            sender: info.ownerName,
            createdAt: new Date(info.createdAt).toLocaleString(),
            expires: info.expiresAt
              ? new Date(info.expiresAt).toLocaleString()
              : t('messages.secureExport.expiryNever'),
          })}
        />
        {importable && (
          <div className='flex justify-end'>
            <Button
              type='primary'
              size='small'
              loading={importing}
              data-testid='secure-viewer-import'
              onClick={handleImport}
            >
              {t('messages.secureExport.importAction')}
            </Button>
          </div>
        )}
        {files.length === 1 ? (
          <div className='max-h-[65vh] overflow-auto'>
            <div className='mb-8px text-13px font-medium'>{files[0].name}</div>
            <FileBody name={files[0].name} bytes={files[0].bytes} />
          </div>
        ) : (
          <Tabs activeTab={active} onChange={setActive} type='card-gutter'>
            {files.map((file, index) => (
              <Tabs.TabPane key={String(index)} title={file.name}>
                <div className='max-h-[60vh] overflow-auto pt-8px'>
                  <FileBody name={file.name} bytes={file.bytes} />
                </div>
              </Tabs.TabPane>
            ))}
          </Tabs>
        )}
      </div>
    </Modal>
  );
};

export default SecurePackageViewer;
