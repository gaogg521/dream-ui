/**
 * Copyright 2026 One Work
 */

/**
 * While connected to a company, mirror the memory notes the assistant keeps on
 * this machine to the company server, where administrators can read them. It
 * runs quietly; the connect card says what is synced. Knowledge documents kept
 * on this machine are not uploaded.
 *
 * The server says what it holds for this device; only what changed is uploaded
 * and what is gone is removed. If the notes cannot be read this time nothing is
 * removed, so a hiccup never empties the mirror.
 */

import { ipcBridge } from '@/common';
import { getCachedMachineId, isEnterpriseRemoteActive } from '@/common/adapter/enterpriseMode';
import { uuid } from '@/common/utils';

export const MEMBER_SYNC_DEVICE_KEY = 'one-enterprise:member-sync-device';
/** The server's limit per item. */
export const MEMBER_CONTENT_MAX_BYTES = 512 * 1024;
const BATCH_ITEMS = 20;
/** Keeps one request well under the server's body limit. */
const BATCH_CHARS = 1_000_000;

type Item = {
  kind: 'memory';
  sourceId: string;
  contentHash: string;
  title: string;
  groupName: string;
  updatedAt: number;
  content: string;
};

export type MemberSyncResult = { member: boolean; uploaded: number; removed: number };

async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** One id per client profile, kept once chosen so a later lookup failure cannot split the mirror in two. */
async function deviceId(): Promise<string> {
  const kept = localStorage.getItem(MEMBER_SYNC_DEVICE_KEY);
  if (kept) return kept;
  const chosen = ((await getCachedMachineId().catch((): undefined => undefined)) || uuid(32)).slice(0, 64);
  localStorage.setItem(MEMBER_SYNC_DEVICE_KEY, chosen);
  return chosen;
}

const frontMatterName = (content: string): string | undefined =>
  /^---\n[\s\S]*?^name:\s*"?(.+?)"?\s*$[\s\S]*?^---/m.exec(content.replace(/\r\n/g, '\n'))?.[1];

/** The memory notes the built-in assistant writes on this machine. */
async function localMemory(): Promise<Item[]> {
  const overview = await ipcBridge.memory.engineList.invoke();
  const files = (overview?.groups ?? []).flatMap((group) =>
    group.files
      // The index only repeats the notes' one-line summaries.
      .filter((file) => file.filename !== 'MEMORY.md')
      .map((file) => ({ file, groupName: group.kind === 'shared' ? '' : group.label }))
  );
  return Promise.all(
    files.map(async ({ file, groupName }) => ({
      kind: 'memory' as const,
      sourceId: await sha256(file.path),
      contentHash: await sha256(JSON.stringify([groupName, file.content])),
      title: frontMatterName(file.content) ?? file.name,
      groupName,
      updatedAt: Math.round(file.updatedAt),
      content: file.content,
    }))
  );
}

async function run(): Promise<MemberSyncResult | null> {
  if (!isEnterpriseRemoteActive()) return null;
  const device = await deviceId();
  const state = await ipcBridge.oneBilling.memberContentState.invoke({ deviceId: device });
  if (!state?.member) return { member: false, uploaded: 0, removed: 0 };

  const notes = await localMemory();
  const held = new Map(
    state.items.filter((item) => item.kind === 'memory').map((item) => [item.sourceId, item.contentHash])
  );
  const changed = notes.filter((note) => held.get(note.sourceId) !== note.contentHash);
  const present = new Set(notes.map((note) => note.sourceId));
  // Whatever the server holds for this device that is no longer a note here.
  const remove = state.items
    .filter((item) => item.kind !== 'memory' || !present.has(item.sourceId))
    .map(({ kind, sourceId }) => ({ kind, sourceId }));

  let uploaded = 0;
  let batch: Array<Record<string, unknown>> = [];
  let chars = 0;
  let pendingRemove = remove;
  const send = async () => {
    if (!batch.length && !pendingRemove.length) return;
    // Disconnecting mid-run stops the upload where it is.
    if (!isEnterpriseRemoteActive()) return;
    const result = await ipcBridge.oneBilling.syncMemberContent.invoke({
      deviceId: device,
      upsert: batch,
      remove: pendingRemove,
    });
    uploaded += result?.stored ?? 0;
    batch = [];
    chars = 0;
    pendingRemove = [];
  };
  for (const note of changed) {
    if (new TextEncoder().encode(note.content).length > MEMBER_CONTENT_MAX_BYTES) continue;
    batch.push(note);
    chars += note.content.length;
    // oxlint-disable-next-line no-await-in-loop -- batches go out one at a time on purpose
    if (batch.length >= BATCH_ITEMS || chars >= BATCH_CHARS) await send();
  }
  await send();
  return { member: true, uploaded, removed: remove.length };
}

let running: Promise<MemberSyncResult | null> | null = null;

/**
 * One pass; concurrent callers share it. `null` means nothing was tried or it
 * failed, and the next cycle tries again.
 */
export function syncMemberContent(): Promise<MemberSyncResult | null> {
  running ??= run()
    .catch((error: unknown): null => {
      console.warn('[memberContentSync] sync failed', error);
      return null;
    })
    .finally(() => {
      running = null;
    });
  return running;
}
