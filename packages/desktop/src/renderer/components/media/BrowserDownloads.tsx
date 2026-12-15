import React, { useEffect, useRef, useState } from 'react';
import { Message, Popover } from '@arco-design/web-react';
import { Download, FolderOpen } from '@icon-park/react';
import { useTranslation } from 'react-i18next';
import { ipcBridge } from '@/common';
import type { BrowserDownload } from '@/common/browserDownload';
import { isElectronDesktop } from '@/renderer/utils/platform';

function size(bytes: number) {
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1048576) return (bytes / 1024).toFixed(1) + ' KB';
  return (bytes / 1048576).toFixed(1) + ' MB';
}

export default function BrowserDownloads({ owner, toolbar = false }: { owner?: string; toolbar?: boolean }) {
  const { t } = useTranslation();
  const translate = useRef(t);
  translate.current = t;
  const [items, setItems] = useState<BrowserDownload[]>([]);
  const [open, setOpen] = useState(false);
  const desktop = isElectronDesktop();
  useEffect(() => {
    if (!desktop || !ipcBridge.application?.browserDownloadChanged) return;
    let alive = true;
    const matches = (row: BrowserDownload) => row.owner === owner || (toolbar && !row.owner);
    const received = new Map<string, BrowserDownload>();
    const update = () => {
      const sorted = [...received.values()].sort(
        (a, b) => Number(b.state === 'progressing') - Number(a.state === 'progressing') || b.startedAt - a.startedAt
      );
      for (const row of sorted.slice(100)) received.delete(row.id);
      setItems(sorted.slice(0, 100));
    };
    setOpen(false);
    setItems([]);
    const off = ipcBridge.application.browserDownloadChanged.on((row) => {
      if (!matches(row)) return;
      const previous = received.get(row.id);
      received.set(row.id, row);
      update();
      if (!toolbar && previous?.state !== row.state) {
        const label = translate.current(`preview.browser.downloads.${row.state}`) + ' · ' + row.name;
        if (row.state === 'completed') Message.success(label);
        else if (row.state === 'interrupted') Message.error(label);
        else Message.info(label);
      }
    });
    void ipcBridge.application.browserDownloads
      .invoke()
      .then((rows) => {
        if (!alive) return;
        for (const row of rows) if (matches(row) && !received.has(row.id)) received.set(row.id, row);
        update();
      })
      .catch((error) => console.warn('[browser] download history unavailable', error));
    return () => {
      alive = false;
      off();
    };
  }, [desktop, owner, toolbar]);

  const visible = items.filter((row) => row.owner === owner || (toolbar && !row.owner));
  const latest = visible[0];
  if (!desktop || (!toolbar && !latest)) return null;
  const reveal = async (id: string) => {
    try {
      if (await ipcBridge.application.revealBrowserDownload.invoke(id)) return;
    } catch {
      /* show the same error for a missing or inaccessible file */
    }
    Message.error(t('preview.browser.downloads.missing'));
  };
  const status = (row: BrowserDownload) => {
    const label = t(`preview.browser.downloads.${row.state}`);
    if (row.state === 'progressing' && row.total > 0)
      return label + ' ' + Math.min(99, Math.floor((row.received * 100) / row.total)) + '%';
    return label;
  };
  const title = t('preview.browser.downloads.title');
  const folder = t('preview.browser.downloads.folder');
  const content = (
    <div style={{ width: 'min(360px, 75vw)' }}>
      <div className='flex items-center justify-between mb-8px'>
        <strong>{title}</strong>
        <button className='text-primary cursor-pointer text-12px' onClick={() => void reveal('')}>
          {t('preview.browser.downloads.directory')}
        </button>
      </div>
      <div style={{ maxHeight: 'min(360px, 55vh)', overflowY: 'auto' }}>
        {!latest && <div className='text-t-tertiary py-12px'>{t('preview.browser.downloads.empty')}</div>}
        {visible.map((row) => (
          <div key={row.id} className='flex items-center gap-8px py-8px'>
            <div className='flex-1 min-w-0' title={row.path || row.name}>
              <div className='truncate text-t-primary'>{row.name}</div>
              <div className='text-12px text-t-secondary'>
                {status(row)} · {size(row.received)} · {new Date(row.startedAt).toLocaleString()}
              </div>
              {row.path && <div className='truncate text-12px text-t-tertiary'>{row.path}</div>}
            </div>
            {row.path && (
              <button
                title={folder}
                aria-label={folder}
                className='cursor-pointer text-primary p-4px'
                onClick={() => void reveal(row.id)}
              >
                <FolderOpen size={17} />
              </button>
            )}
          </div>
        ))}
      </div>
    </div>
  );
  const trigger = (
    <Popover
      trigger='click'
      position={toolbar ? 'br' : 'bl'}
      content={content}
      popupVisible={open}
      onVisibleChange={setOpen}
    >
      <button
        type='button'
        aria-label={title}
        aria-expanded={open}
        title={title}
        className={
          toolbar
            ? 'toolbar-btn icon-btn relative'
            : 'min-w-0 flex items-center gap-6px cursor-pointer text-t-secondary text-12px'
        }
      >
        <Download size={toolbar ? 17 : 15} />
        {toolbar && latest && (
          <span
            className='absolute top-2px right-2px rd-full'
            style={{
              width: 6,
              height: 6,
              background:
                latest.state === 'progressing' ? '#3478f6' : latest.state === 'completed' ? '#16a34a' : '#d97706',
            }}
          />
        )}
        {!toolbar && latest && (
          <span className='truncate'>
            {title} ({visible.length}) · {status(latest)} · {latest.name} · {size(latest.received)}
          </span>
        )}
      </button>
    </Popover>
  );
  if (toolbar) return trigger;
  return (
    <div className='flex items-center gap-8px px-16px py-6px bg-2 shrink-0' role='status'>
      {trigger}
      {latest?.path && (
        <button
          className='cursor-pointer text-primary text-12px shrink-0'
          title={latest.path}
          onClick={() => void reveal(latest.id)}
        >
          {folder}
        </button>
      )}
    </div>
  );
}
