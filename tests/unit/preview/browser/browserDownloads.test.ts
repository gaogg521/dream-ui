import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Session, WebContents } from 'electron';
import { afterEach, expect, it, vi } from 'vitest';
import { registerDownloadOwner, trackBrowserDownloads } from '@process/utils/browserDownloads';

const folders: string[] = [];
afterEach(() => {
  for (const dir of folders.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function setup() {
  const dir = mkdtempSync(path.join(tmpdir(), 'one-download-test-'));
  folders.push(dir);
  const file = path.join(dir, 'history.json');
  const session = new EventEmitter() as unknown as Session;
  const notify = vi.fn();
  const history = trackBrowserDownloads(session, file, notify);
  const start = (owner: string) => {
    const guest = { getType: () => 'webview' } as unknown as WebContents;
    registerDownloadOwner(guest, owner);
    const item = Object.assign(new EventEmitter(), {
      getFilename: () => 'example.txt',
      getSavePath: () => path.join(dir, owner + ' (1).txt'),
      getReceivedBytes: () => 40,
      getTotalBytes: () => 100,
    });
    session.emit('will-download', {}, item, guest);
    return item;
  };
  return { session, file, notify, history, start };
}

it('tracks concurrent downloads by source, persists the actual filename and never executes it', () => {
  const { session, file, history, start, notify } = setup();
  trackBrowserDownloads(session, file, notify);
  expect(session.listenerCount('will-download')).toBe(1);
  const a = start('a');
  const b = start('b');
  a.emit('updated', {}, 'progressing');
  expect(history.list()).toHaveLength(2);
  b.emit('done', {}, 'completed');
  a.emit('done', {}, 'cancelled');
  const reopened = trackBrowserDownloads(new EventEmitter() as unknown as Session, file, notify);
  const [cancelled, completed] = reopened.list();
  expect(cancelled).toMatchObject({ owner: 'a', state: 'cancelled' });
  expect(completed).toMatchObject({ owner: 'b', name: 'b (1).txt', state: 'completed' });
  expect(reopened.target(completed.id)).toBe(b.getSavePath());
  expect(reopened.target(cancelled.id)).toBeUndefined();
  expect(reopened.target('arbitrary')).toBeUndefined();
});

it('keeps interrupted downloads distinct from completed files', () => {
  const { start, history } = setup();
  const item = start('c');
  item.emit('done', {}, 'interrupted');
  expect(history.list()[0]).toMatchObject({ state: 'interrupted', owner: 'c', path: undefined });
});
