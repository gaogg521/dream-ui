import { beforeEach, expect, it } from 'vitest';
import type { TMessage } from '@/common/chat/chatLib';
import {
  DELIVERY_MAX_ATTEMPTS,
  DELIVERY_RETRY_AFTER_MS,
  canProbeDelivery,
  deliveryPaths,
  deliveryParent,
  folderContains,
  isDeliveryProcessed,
  markDeliveryProcessed,
  recordDeliveryFailure,
  resetDeliveryLedger,
  sharedDeliveryAttempts,
  type DeliveryAttempts,
} from '@/renderer/pages/conversation/explorer/deliveryFolders';

beforeEach(() => resetDeliveryLedger());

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

const reply = (content: string): TMessage => ({ type: 'text', position: 'left', content: { content } }) as TMessage;

it('does not read a bare URL as a path, including the drive-letter tail of its scheme', () => {
  // `https://host/x` contains `s://host/x`, which reads as the drive `S:` — that is how a
  // login page URL reached `/api/fs/metadata` and could only come back 400.
  expect(deliveryPaths([reply('打开 https://api.amemv.com/ucenter_web/app/aweme/scan_login/index/ 扫码。')])).toEqual(
    []
  );
  expect(deliveryPaths([reply('见 [文档](https://dcnz2hh2qnp9.feishu.cn/docx/abc) 。')])).toEqual([]);
  expect(deliveryPaths([reply('`https://example.com/a/b.json`')])).toEqual([]);
  // A real drive path that merely follows a word is still collected.
  expect(deliveryPaths([reply('写到 D:/out/report.md 了。')])).toEqual(['D:/out/report.md']);
});

it('drops per-user scratch directories but keeps POSIX /tmp, which is also a real output dir', () => {
  expect(
    deliveryPaths([
      reply('`C:\\Users\\86178\\AppData\\Local\\Temp\\wb-t4.json`'),
      reply('`C:/Windows/Temp/x.json`'),
      reply('`/private/var/folders/ab/cd/T/scratch.json`'),
    ])
  ).toEqual([]);
  expect(deliveryPaths([reply('`/tmp/output/report.md`')])).toEqual(['/tmp/output/report.md']);
});

it('remembers probe verdicts across hook remounts, which is every conversation switch', () => {
  const key = 'project_1:C:/out/gone.md';
  expect(isDeliveryProcessed(key)).toBe(false);
  markDeliveryProcessed(key);
  expect(isDeliveryProcessed(key)).toBe(true);

  // The attempt ledger is shared too: a path retired after the cap stays retired rather
  // than getting a fresh set of attempts on the next mount.
  const other = 'project_1:C:/out/missing.md';
  let now = 0;
  for (let attempt = 0; attempt < DELIVERY_MAX_ATTEMPTS; attempt++) {
    recordDeliveryFailure(sharedDeliveryAttempts(), other, now);
    now += DELIVERY_RETRY_AFTER_MS;
  }
  expect(canProbeDelivery(sharedDeliveryAttempts(), other, now + DELIVERY_RETRY_AFTER_MS * 100)).toBe(false);
});

it('treats a folder on either side of an existing root as already covered', () => {
  const root = 'D:/Work/42/sub';
  // Inside a root: the backend focuses that root instead of attaching.
  expect(folderContains(root, 'D:/Work/42/sub/deep')).toBe(true);
  // Containing a root: the backend answers 409 overlap, permanently. The hook has to see
  // this direction too, or it re-posts the same attach forever.
  expect(folderContains('D:/Work/42', root)).toBe(true);
  expect(folderContains(root, 'D:/Work/42')).toBe(false);
});

it('caps the shared attempt ledger instead of growing for the life of the process', () => {
  const attempts: DeliveryAttempts = sharedDeliveryAttempts();
  for (let index = 0; index < 20_050; index++) recordDeliveryFailure(attempts, `project_1:C:/f/${index}.md`, 0);
  expect(attempts.size).toBe(20_000);
  // The oldest keys went, the newest stayed.
  expect(attempts.has('project_1:C:/f/0.md')).toBe(false);
  expect(attempts.has('project_1:C:/f/20049.md')).toBe(true);
});
