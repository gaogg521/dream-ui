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
    const candidates = text.matchAll(
      /`([^`\r\n]+)`|\]\(([^\r\n]+?)\)|((?:[A-Za-z]:[\\/]|\/(?:Users|home|tmp|private|var|mnt|Volumes)\/)[^\s`<>"'，。；）)]+)/gu
    );
    for (const match of candidates) {
      const path = resolveLocalFileLinkPath((match[1] ?? match[2] ?? match[3]).trim());
      if (path) paths.add(path);
    }
  }
  return [...paths].filter((path) => !/(?:^|[\\/])(?:memory|memories|\.dream|\.claude|\.codex)(?:[\\/]|$)/i.test(path));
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

/** A failed path is retried a few times, spaced out, so a file written just after the reply is still found. */
export function canProbeDelivery(attempts: DeliveryAttempts, key: string, now: number): boolean {
  const previous = attempts.get(key);
  if (!previous) return true;
  return previous.count < DELIVERY_MAX_ATTEMPTS && now - previous.at >= DELIVERY_RETRY_AFTER_MS;
}

export function recordDeliveryFailure(attempts: DeliveryAttempts, key: string, now: number): void {
  attempts.set(key, { count: (attempts.get(key)?.count ?? 0) + 1, at: now });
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
