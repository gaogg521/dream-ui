import React, { useState, useEffect } from 'react';
import { Message, Popover, Popconfirm } from '@arco-design/web-react';
import { History, CloseSmall } from '@icon-park/react';
import { useTranslation } from 'react-i18next';
import { visits, removeVisits, watchVisits, type BrowserVisit } from './browserVisits';

export default function BrowserHistory({ owner, navigate }: { owner?: string; navigate: (url: string) => void }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState<BrowserVisit[]>([]);
  const [query, setQuery] = useState('');
  useEffect(() => {
    if (!open) return;
    const refresh = () => setRows(visits(owner));
    refresh();
    return watchVisits(owner, refresh);
  }, [open, owner]);
  const title = t('preview.browser.history.title');
  const filter = query.trim().toLowerCase();
  const visible = rows.filter((row) => (row.title + ' ' + row.url).toLowerCase().includes(filter));
  const remove = (url?: string) => {
    if (!removeVisits(owner, url)) Message.error(t('preview.browser.history.failed'));
  };
  const content = (
    <div style={{ width: 'min(360px, 75vw)' }}>
      <div className='flex items-center justify-between mb-8px'>
        <strong>{title}</strong>
        {rows.length > 0 && (
          <Popconfirm title={t('preview.browser.history.confirm')} onOk={() => remove()}>
            <button className='cursor-pointer text-primary text-12px'>{t('common.clear')}</button>
          </Popconfirm>
        )}
      </div>
      <input
        type='search'
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        placeholder={t('preview.browser.history.search')}
        aria-label={t('preview.browser.history.search')}
        className='w-full box-border rd-6px px-8px py-6px bg-2 text-t-primary'
      />
      <div style={{ maxHeight: 'min(360px, 50vh)', overflowY: 'auto' }}>
        {!visible.length && (
          <div className='py-12px text-12px text-t-tertiary'>{t('preview.browser.history.empty')}</div>
        )}
        {visible.map((row) => (
          <div key={row.url} className='flex items-center gap-6px py-8px'>
            <button
              type='button'
              className='flex-1 min-w-0 text-start cursor-pointer text-t-primary'
              title={row.url}
              onClick={() => {
                setOpen(false);
                navigate(row.url);
              }}
            >
              <div className='truncate'>{row.title}</div>
              <div className='truncate text-12px text-t-secondary'>{row.url}</div>
              <div className='text-12px text-t-tertiary'>{new Date(row.time).toLocaleString()}</div>
            </button>
            <button
              type='button'
              aria-label={t('common.delete') + ' ' + row.title}
              title={t('common.delete')}
              onClick={() => remove(row.url)}
              className='p-4px cursor-pointer text-t-secondary'
            >
              <CloseSmall size={16} />
            </button>
          </div>
        ))}
      </div>
    </div>
  );
  return (
    <Popover
      trigger='click'
      position='br'
      popupVisible={open}
      onVisibleChange={(value) => {
        setOpen(value);
        if (!value) setQuery('');
      }}
      content={content}
    >
      <button type='button' className='toolbar-btn icon-btn' aria-expanded={open} title={title} aria-label={title}>
        <History size={17} />
      </button>
    </Popover>
  );
}
