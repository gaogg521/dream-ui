import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import type { BrowserDownload } from '@/common/browserDownload';
import WebviewHost from '@/renderer/components/media/WebviewHost';
import BrowserDownloads from '@/renderer/components/media/BrowserDownloads';

const api = vi.hoisted(() => ({
  register: vi.fn(async () => ({ success: true })),
  listeners: new Set<(d: BrowserDownload) => void>(),
  list: vi.fn(async (): Promise<BrowserDownload[]> => []),
  reveal: vi.fn(async () => true),
  t: (key: string) => key.split('.').pop(),
}));
vi.mock('@/common', () => ({
  ipcBridge: {
    application: {
      reportBrowserWebContentsId: { invoke: api.register },
      browserDownloads: { invoke: api.list },
      revealBrowserDownload: { invoke: api.reveal },
      browserDownloadChanged: {
        on: (fn: (d: BrowserDownload) => void) => {
          api.listeners.add(fn);
          return () => api.listeners.delete(fn);
        },
      },
    },
  },
}));
vi.mock('@/renderer/utils/platform', () => ({ isElectronDesktop: () => true }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: api.t }) }));
vi.mock('@arco-design/web-react', () => ({
  Message: { info: vi.fn(), success: vi.fn(), error: vi.fn() },
  Popover: ({ children, content, onVisibleChange, popupVisible }: any) => (
    <>
      <span onClick={() => onVisibleChange(true)}>{children}</span>
      {popupVisible && content}
    </>
  ),
}));
const row: BrowserDownload = {
  id: 'test',
  owner: 'a',
  name: 'report.txt',
  received: 50,
  total: 100,
  state: 'progressing',
  startedAt: 1,
};

it('shows progress only in the source conversation and reveals the completed file by id', async () => {
  const { rerender } = render(<BrowserDownloads owner='a' />);
  const emit = (d: BrowserDownload) => act(() => api.listeners.forEach((fn) => fn(d)));
  emit({ ...row, owner: 'b' });
  expect(screen.queryByRole('status')).toBeNull();
  emit(row);
  expect(screen.getByRole('status').textContent).toContain('50%');
  emit({ ...row, state: 'completed', path: '/tmp/report.txt' });
  fireEvent.click(screen.getByText('folder'));
  expect(api.reveal).toHaveBeenCalledWith('test');
  rerender(<BrowserDownloads owner='b' />);
  expect(screen.queryByRole('status')).toBeNull();
});
it('shows persisted files from the browser toolbar and opens the downloads directory', async () => {
  api.list.mockResolvedValueOnce([{ ...row, state: 'completed', path: '/tmp/report.txt' }]);
  render(<BrowserDownloads owner='a' toolbar />);
  fireEvent.click(screen.getByRole('button', { name: 'title' }));
  await waitFor(() => expect(screen.getByText('report.txt')).toBeTruthy());
  fireEvent.click(screen.getByText('directory'));
  expect(api.reveal).toHaveBeenCalledWith('');
});

it('registers the conversation before navigating a fresh webview to a direct download', async () => {
  const url = 'https://example.com/download.txt';
  const { container } = render(<WebviewHost url={url} browserOwner='a' browserActive={false} />);
  const guest = container.querySelector('webview')!;
  expect(guest.getAttribute('src')).toBe('about:blank');
  Object.assign(guest, { getWebContentsId: () => 42 });
  fireEvent(guest, new Event('dom-ready'));
  await waitFor(() => expect(guest.getAttribute('src')).toBe(url));
  expect(api.register).toHaveBeenCalledWith({ webContentsId: 42, owner: 'a', active: false });
});
