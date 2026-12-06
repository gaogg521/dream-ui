import { expect, it } from 'vitest';
import type { TMessage } from '@/common/chat/chatLib';
import {
  DELIVERY_MAX_ATTEMPTS,
  DELIVERY_RETRY_AFTER_MS,
  canProbeDelivery,
  deliveryPaths,
  deliveryParent,
  folderContains,
  recordDeliveryFailure,
  type DeliveryAttempts,
} from '@/renderer/pages/conversation/explorer/deliveryFolders';

it('collects assistant delivery references and successful writes, excluding user requests and reads', () => {
  const messages = [
    { type: 'text', position: 'right', content: { content: '`C:\\private\\source.txt`' } },
    {
      type: 'text',
      position: 'left',
      content: { content: '交付目录 `C:\\My Reports\\复核版\\`，文件 [报告](/tmp/output/report.md)。' },
    },
    { type: 'tool_call', content: { name: 'Write', status: 'completed', args: { file_path: 'C:\\out\\report.md' } } },
    { type: 'tool_call', content: { name: 'Read', status: 'completed', args: { file_path: 'C:\\private\\read.md' } } },
    { type: 'tool_call', content: { name: 'Write', status: 'error', args: { file_path: 'C:\\out\\failed.md' } } },
  ] as TMessage[];
  expect(deliveryPaths(messages)).toEqual(['C:\\My Reports\\复核版\\', '/tmp/output/report.md', 'C:\\out\\report.md']);
});

it('respects directory boundaries and Windows case while preserving POSIX case', () => {
  expect(folderContains('C:\\Out', 'c:/out/a.md')).toBe(true);
  expect(folderContains('C:\\Out', 'C:/outside/a.md')).toBe(false);
  expect(folderContains('/tmp/Out', '/tmp/out/a.md')).toBe(false);
  expect(deliveryParent('C:\\My Reports\\report.md')).toBe('C:/My Reports');
});

it('does not associate internal memory or agent configuration directories', () => {
  expect(
    deliveryPaths([
      {
        type: 'text',
        position: 'left',
        content: {
          content: '`C:/Users/test/.dream/memory/project.md` and `/home/test/.claude/settings.json`',
        },
      } as TMessage,
    ])
  ).toEqual([]);
});

it('probes a path never tried, waits out the retry window, and stops after the attempt cap', () => {
  const attempts: DeliveryAttempts = new Map();
  expect(canProbeDelivery(attempts, 'p:/a', 0)).toBe(true);

  recordDeliveryFailure(attempts, 'p:/a', 0);
  expect(canProbeDelivery(attempts, 'p:/a', DELIVERY_RETRY_AFTER_MS - 1)).toBe(false);
  expect(canProbeDelivery(attempts, 'p:/a', DELIVERY_RETRY_AFTER_MS)).toBe(true);
  // Another path is unaffected by this one's history.
  expect(canProbeDelivery(attempts, 'p:/b', 1)).toBe(true);

  let now = DELIVERY_RETRY_AFTER_MS;
  for (let attempt = 1; attempt < DELIVERY_MAX_ATTEMPTS; attempt++) {
    recordDeliveryFailure(attempts, 'p:/a', now);
    now += DELIVERY_RETRY_AFTER_MS;
  }
  expect(attempts.get('p:/a')?.count).toBe(DELIVERY_MAX_ATTEMPTS);
  expect(canProbeDelivery(attempts, 'p:/a', now + DELIVERY_RETRY_AFTER_MS * 10)).toBe(false);
});
