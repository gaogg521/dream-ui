import type { TMessage } from '@/common/chat/chatLib';
import { resolveLocalFileLinkPath } from '@/renderer/components/Markdown/markdownUtils';

/** Only assistant references and successful file writes can identify deliveries. */
export function deliveryPaths(messages: TMessage[]): string[] {
  const paths = new Set<string>();
  for (const message of messages) {
    if (
      message.type === 'tool_call' &&
      message.content.status === 'completed' &&
      /^(write|edit|write_file|edit_file)$/i.test(message.content.name)
    ) {
      const args = message.content.input ?? message.content.args;
      const path = args?.file_path ?? args?.path;
      if (typeof path === 'string') {
        const resolved = resolveLocalFileLinkPath(path);
        if (resolved) paths.add(resolved);
      }
    }
    if (message.type !== 'text' || message.position !== 'left') continue;
    const text = message.content.content;
    if (typeof text !== 'string') continue;
    // Quoted paths preserve spaces. Bare paths stop at prose/Markdown boundaries.
    //
    // The drive-letter branch carries a lookbehind because a Windows drive letter is
    // exactly one character: without it the pattern also matches starting at the `s`
    // of `https://`, turning every bare URL in a reply into the "path" `s://host/…`
    // and sending it to `/api/fs/metadata`, which can only answer 400.
    const candidates = text.matchAll(
      /`([^`\r\n]+)`|\]\(([^\r\n]+?)\)|((?:(?<![A-Za-z0-9])[A-Za-z]:[\\/]|\/(?:Users|home|tmp|private|var|mnt|Volumes)\/)[^\s`<>"'，。；）)]+)/gu
    );
    for (const match of candidates) {
      const path = resolveLocalFileLinkPath((match[1] ?? match[2] ?? match[3]).trim());
      if (path) paths.add(path);
    }
  }
  return [...paths].filter(
    (path) => !/(?:^|[\\/])(?:memory|memories|\.dream|\.claude|\.codex)(?:[\\/]|$)/i.test(path) && !isScratchPath(path)
  );
}

/**
 * Paths under a per-user scratch directory are never a delivery.
 *
 * A reply that mentions a scratch file the tool already deleted is the common case —
 * agents write `…/AppData/Local/Temp/wb-t4.json`, read it back and unlink it inside one
 * turn — so the probe can only ever come back "not found", and the parent is not a folder
 * anyone would want attached to a project even while the file is still there.
 *
 * Deliberately excludes POSIX `/tmp`: unlike these, it is also used as an ordinary output
 * directory, and a delivery written there is a real one.
 */
function isScratchPath(path: string): boolean {
  const normalized = path.replace(/\\/g, '/');
  return (
    /(?:^|\/)AppData\/Local\/Temp\//i.test(normalized) ||
    /(?:^|\/)Windows\/Temp\//i.test(normalized) ||
    /^\/(?:private\/)?var\/folders\//i.test(normalized)
  );
}

/**
 * Probe budget for delivery paths.
 *
 * A path that cannot be verified (the file was moved or deleted since an old reply, or the
 * reply was still streaming) must not be probed again on every message-list change: each
 * page of older history changes the list, so an old conversation re-probed every path it
 * had ever failed on after every page, which grows with the square of the pages read and
 * left the main thread (and the request queue the conversation switch waits in) saturated.
 */
export const DELIVERY_MAX_ATTEMPTS = 3;
export const DELIVERY_RETRY_AFTER_MS = 30_000;
/** Real probes per pass; older history gets its turn on later passes instead of all at once. */
export const DELIVERY_MAX_PROBES_PER_PASS = 8;

export type DeliveryAttempts = Map<string, { count: number; at: number }>;

/**
 * How many `project:path` verdicts are remembered process-wide before the oldest go.
 *
 * Generous enough that a day of normal use never evicts a path still being probed, and
 * small enough to stay a few hundred KB of strings in a desktop session that stays open
 * for weeks.
 */
const DELIVERY_LEDGER_MAX = 20_000;

/**
 * Probe verdicts, kept outside the component tree on purpose.
 *
 * These used to be `useRef`s, so every remount — which is every conversation switch —
 * started with an empty ledger and re-probed every path the conversation had ever failed
 * on, up to the attempt cap, again. The caps only ever bounded one mount's worth of
 * traffic; the real multiplier was how often the hook remounts. The keys already carry
 * the project id, so one store across mounts is unambiguous.
 */
const processedDeliveries = new Set<string>();
const deliveryAttempts: DeliveryAttempts = new Map();

/** Evict in insertion order once over the cap — both maps iterate oldest-first. */
function evictOldest<K>(keys: { size: number; keys: () => IterableIterator<K>; delete: (key: K) => unknown }): void {
  while (keys.size > DELIVERY_LEDGER_MAX) {
    const oldest = keys.keys().next();
    if (oldest.done) return;
    keys.delete(oldest.value);
  }
}

export function markDeliveryProcessed(key: string): void {
  processedDeliveries.add(key);
  evictOldest(processedDeliveries);
}

export const isDeliveryProcessed = (key: string): boolean => processedDeliveries.has(key);

/** The shared attempt ledger. Exposed so the hook does not keep a per-mount copy. */
export const sharedDeliveryAttempts = (): DeliveryAttempts => deliveryAttempts;

/** Test seam: drop every remembered verdict. */
export function resetDeliveryLedger(): void {
  processedDeliveries.clear();
  deliveryAttempts.clear();
}

/** A failed path is retried a few times, spaced out, so a file written just after the reply is still found. */
export function canProbeDelivery(attempts: DeliveryAttempts, key: string, now: number): boolean {
  const previous = attempts.get(key);
  if (!previous) return true;
  return previous.count < DELIVERY_MAX_ATTEMPTS && now - previous.at >= DELIVERY_RETRY_AFTER_MS;
}

export function recordDeliveryFailure(attempts: DeliveryAttempts, key: string, now: number): void {
  attempts.set(key, { count: (attempts.get(key)?.count ?? 0) + 1, at: now });
  evictOldest(attempts);
}

export const deliveryParent = (path: string): string =>
  path
    .replace(/\\/g, '/')
    .replace(/\/+$/, '')
    .replace(/\/[^/]+$/, '');

export function folderContains(folder: string, path: string): boolean {
  const normalize = (value: string) => {
    const normalized = value.replace(/\\/g, '/').replace(/\/+$/, '');
    return /^[A-Za-z]:\//.test(normalized) ? normalized.toLowerCase() : normalized;
  };
  const root = normalize(folder);
  const candidate = normalize(path);
  return candidate === root || candidate.startsWith(root + '/');
}
