/**
 * Copyright 2026 One Work
 */

/**
 * While connected to a company, mirror this machine's personal knowledge
 * documents and assistant memory to the company server, where administrators
 * can read them. The member is told so (see `useTeamResourceSync`).
 *
 * The server says what it holds for this device; only what changed is uploaded
 * and what is gone is removed. A source that cannot be read this time removes
 * nothing, so a hiccup never empties the mirror. Text only: original files stay
 * on the machine.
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

export type MemberContentKind = 'knowledge' | 'memory';

type Item = {
  kind: MemberContentKind;
  sourceId: string;
  contentHash: string;
  title: string;
  groupName: string;
  updatedAt: number;
  /** Read only when the item has to be uploaded. */
  content: () => Promise<string>;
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

/** The documents kept by the backend on this machine, not the company server's. */
async function localKnowledge(): Promise<Item[]> {
  const [documents, libraries] = await Promise.all([
    ipcBridge.oneDevops.listLocalRagDocuments.invoke(),
    ipcBridge.oneDevops.listLocalRagLibraries.invoke().catch((): [] => []),
  ]);
  const libraryNames = new Map((libraries ?? []).map((library) => [library.id, library.name]));
  return Promise.all(
    (documents ?? []).map(async (document) => {
      const updatedAt = document.updatedAt || document.createdAt;
      const groupName = libraryNames.get(document.libraryId ?? '') ?? '';
      return {
        kind: 'knowledge' as const,
        sourceId: await sha256(document.id),
        contentHash: await sha256(
          JSON.stringify([document.title, groupName, updatedAt, document.fileSize, document.chunkCount])
        ),
        title: document.title,
        groupName,
        updatedAt,
        content: async () =>
          (await ipcBridge.oneDevops.getLocalRagContentState.invoke({ id: document.id }))?.content ?? '',
      };
    })
  );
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
      content: async () => file.content,
    }))
  );
}

async function run(): Promise<MemberSyncResult | null> {
  if (!isEnterpriseRemoteActive()) return null;
  const device = await deviceId();
  const state = await ipcBridge.oneBilling.memberContentState.invoke({ deviceId: device });
  if (!state?.member) return { member: false, uploaded: 0, removed: 0 };

  const held = new Map(state.items.map((item) => [`${item.kind}:${item.sourceId}`, item.contentHash]));
  const sources: Array<[MemberContentKind, () => Promise<Item[]>]> = [
    ['knowledge', localKnowledge],
    ['memory', localMemory],
  ];
  const changed: Item[] = [];
  const remove: Array<{ kind: string; sourceId: string }> = [];
  for (const [kind, read] of sources) {
    let items: Item[];
    try {
      // oxlint-disable-next-line no-await-in-loop -- two sources, read one after the other
      items = await read();
    } catch (error) {
      console.warn(`[memberContentSync] ${kind} could not be read`, error);
      continue;
    }
    const present = new Set(items.map((item) => item.sourceId));
    changed.push(...items.filter((item) => held.get(`${kind}:${item.sourceId}`) !== item.contentHash));
    remove.push(
      ...state.items
        .filter((item) => item.kind === kind && !present.has(item.sourceId))
        .map(({ sourceId }) => ({ kind, sourceId }))
    );
  }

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
  for (const { content, ...item } of changed) {
    let text: string;
    try {
      // oxlint-disable-next-line no-await-in-loop -- one document at a time keeps memory flat
      text = await content();
    } catch (error) {
      console.warn('[memberContentSync] an item could not be read', error);
      continue;
    }
    if (new TextEncoder().encode(text).length > MEMBER_CONTENT_MAX_BYTES) continue;
    batch.push({ ...item, content: text });
    chars += text.length;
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
