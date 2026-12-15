import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Session, WebContents } from 'electron';
import type { BrowserDownload } from '@/common/browserDownload';

const MAX_HISTORY = 100;
const owners = new WeakMap<WebContents, string>();

export function registerDownloadOwner(guest: WebContents, owner?: string) {
  if (owner && guest.getType() === 'webview' && !owners.has(guest)) owners.set(guest, owner);
}

// One listener per persistent partition, independent of CDP and window recreation.
const trackers = new WeakMap<Session, ReturnType<typeof createDownloadHistory>>();
export function trackBrowserDownloads(session: Session, file: string, notify: (entry: BrowserDownload) => void) {
  const existing = trackers.get(session);
  if (existing) return existing;
  const history = createDownloadHistory(session, file, notify);
  trackers.set(session, history);
  return history;
}

function createDownloadHistory(session: Session, file: string, notify: (entry: BrowserDownload) => void) {
  const active = new Map<string, BrowserDownload>();
  let finished: BrowserDownload[] = [];
  if (existsSync(file)) {
    try {
      const rows = JSON.parse(readFileSync(file, 'utf8'));
      if (Array.isArray(rows))
        finished = rows
          .filter(
            (row) =>
              typeof row?.id === 'string' &&
              typeof row.name === 'string' &&
              typeof row.startedAt === 'number' &&
              ['completed', 'cancelled', 'interrupted'].includes(row.state)
          )
          .slice(0, MAX_HISTORY);
    } catch (error) {
      console.warn('[browser] Cannot read download history', error);
    }
  }
  session.on('will-download', (_event, item, guest) => {
    // Capture the source now. A different conversation may be visible at completion.
    const id = randomUUID();
    const startedAt = Date.now();
    let lastUpdate = 0;
    let owner = owners.get(guest);
    const publish = (state: BrowserDownload['state']) => {
      owner ??= owners.get(guest);
      const target = state === 'completed' ? item.getSavePath() : '';
      const row: BrowserDownload = {
        id,
        owner,
        startedAt,
        state,
        name: target ? path.basename(target) : item.getFilename(),
        path: target || undefined,
        received: item.getReceivedBytes(),
        total: item.getTotalBytes(),
      };
      if (state === 'progressing') {
        active.set(id, row);
      } else {
        active.delete(id);
        finished = [row, ...finished].slice(0, MAX_HISTORY);
        try {
          writeFileSync(file + '.tmp', JSON.stringify(finished), { mode: 0o600 });
          renameSync(file + '.tmp', file);
        } catch (error) {
          console.warn('[browser] Cannot save download history', error);
        }
      }
      try {
        notify(row);
      } catch (error) {
        // The renderer may have closed while Chromium finished writing the file.
        console.warn('[browser] Cannot deliver download notification', error);
      }
    };
    item.on('updated', () => {
      const now = Date.now();
      if (now - lastUpdate < 300) return;
      lastUpdate = now;
      publish('progressing');
    });
    item.once('done', (_done, state) => publish(state));
    publish('progressing');
  });
  return {
    list: () => [...active.values(), ...finished],
    target: (id: string) => finished.find((row) => row.id === id && row.state === 'completed')?.path,
  };
}
