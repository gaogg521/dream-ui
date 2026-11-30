import { beforeEach, describe, expect, it, vi } from 'vitest';
import { projectFileRef } from '@/common/types/chatFile';

const mocks = vi.hoisted(() => ({
  load: vi.fn(),
  confirm: vi.fn(),
  record: vi.fn(),
  importShared: vi.fn(),
  emit: vi.fn(),
}));
vi.mock('@arco-design/web-react', () => ({ Modal: { confirm: mocks.confirm } }));
vi.mock('@/common', () => ({ ipcBridge: { conversation: { importShared: { invoke: mocks.importShared } } } }));
vi.mock('@/renderer/utils/emitter', () => ({ emitter: { emit: mocks.emit } }));
vi.mock('@/renderer/utils/enterprise/secureExport/gateway', () => ({ recordClipboardCopy: mocks.record }));
vi.mock('@/renderer/utils/enterprise/secureExport/openPackage', () => ({ loadSecurePackage: mocks.load }));

import {
  SECURE_ATTACHMENT_MAX_CHARS,
  expandSecureAttachments,
  importPackageAsConversations,
} from '@/renderer/utils/enterprise/secureExport/secureAttachments';
import { SECURE_ATTACHMENT_MARKER, toImportedConversation } from '@/renderer/utils/enterprise/secureExport/packageText';

const t = (key: string, values?: Record<string, unknown>) =>
  values ? `${key}:${Object.values(values).join(',')}` : key;
const sealed = projectFileRef('pe', 'in/record.owenc');
const plain = projectFileRef('pe', 'in/notes.txt');
const bytes = (text: string) => new TextEncoder().encode(text);
const opened = (files: Array<[string, string]>) => ({
  ok: true,
  value: { sourcePath: 'in/record.owenc', files: files.map(([name, text]) => ({ name, bytes: bytes(text) })) },
});

const answer = (ok: boolean) =>
  mocks.confirm.mockImplementation((options: { onOk: () => void; onCancel: () => void }) =>
    ok ? options.onOk() : options.onCancel()
  );

beforeEach(() => {
  vi.resetAllMocks();
  answer(true);
});

describe('attaching an encrypted package to a message', () => {
  it('leaves messages without a package untouched', async () => {
    const result = await expandSecureAttachments('hi', [plain], t);
    expect(result).toEqual({ ok: true, message: { input: 'hi', files: [plain] } });
    expect(mocks.load).not.toHaveBeenCalled();
    expect(mocks.confirm).not.toHaveBeenCalled();
  });

  it('replaces the package by its text after the member agrees, and records it', async () => {
    mocks.load.mockResolvedValue(
      opened([
        ['chat.md', '机密结论'],
        ['chart.png', 'PNG'],
      ])
    );
    const result = await expandSecureAttachments('总结一下', [sealed, plain], t);
    expect(result.ok).toBe(true);
    expect(result.message?.files).toEqual([plain]);
    expect(result.message?.input.startsWith(`总结一下\n\n${SECURE_ATTACHMENT_MARKER} `)).toBe(true);
    expect(result.message?.input).toContain('### chat.md\n\n机密结论');
    expect(result.message?.input).not.toContain('chart.png');
    expect(mocks.record).toHaveBeenCalledTimes(1);
  });

  it('sends nothing when the member declines', async () => {
    mocks.load.mockResolvedValue(opened([['chat.md', 'x']]));
    answer(false);
    expect(await expandSecureAttachments('q', [sealed], t)).toEqual({ ok: false });
    expect(mocks.record).not.toHaveBeenCalled();
  });

  it('keeps the server refusal and never asks to send', async () => {
    mocks.load.mockResolvedValue({ ok: false, message: 'revoked' });
    const result = await expandSecureAttachments('q', [sealed], t);
    expect(result).toEqual({ ok: false, reason: 'record.owenc：revoked' });
    expect(mocks.confirm).not.toHaveBeenCalled();
  });

  it('refuses a package with no text, or too much of it', async () => {
    mocks.load.mockResolvedValue(opened([['chart.png', 'PNG']]));
    expect((await expandSecureAttachments('', [sealed], t)).reason).toContain('attachmentNoText');
    mocks.load.mockResolvedValue(opened([['big.txt', 'a'.repeat(SECURE_ATTACHMENT_MAX_CHARS)]]));
    expect((await expandSecureAttachments('', [sealed], t)).reason).toContain('attachmentTooLarge');
    expect(mocks.confirm).not.toHaveBeenCalled();
  });
});

describe('importing a package as conversations', () => {
  const record = [
    '# 周会纪要',
    '',
    '---',
    '',
    '## 张三 · 2026-10-08 09:30',
    '',
    '本周进展？',
    '',
    '---',
    '',
    '## AI · 2026-10-08 09:30',
    '',
    '## 小节',
    '全部按期。',
    '',
    '---',
    '',
    '## 张三 · 回答提问 · 2026-10-08 09:31',
    '',
    '好的',
    '',
  ].join('\n');

  it('turns a chat record back into messages on the right sides, in order', () => {
    const conversation = toImportedConversation('周会.md', record.replace(/\n/g, '\r\n'));
    expect(conversation.name).toBe('周会纪要');
    expect(conversation.messages.map((m) => [m.position, JSON.parse(m.content).content])).toEqual([
      ['right', '本周进展？'],
      ['left', '## 小节\n全部按期。'],
      ['right', '好的'],
    ]);
    const stamps = conversation.messages.map((m) => m.createdAt ?? 0);
    expect(stamps[1]).toBeGreaterThan(stamps[0]);
    expect(stamps[2]).toBeGreaterThan(stamps[1]);
  });

  it('keeps any other text file as one message', () => {
    const conversation = toImportedConversation('data.csv', 'a,b\n1,2');
    expect(conversation.name).toBe('data');
    expect(conversation.messages).toHaveLength(1);
  });

  it('writes one conversation per readable file and records what was saved', async () => {
    mocks.importShared.mockResolvedValueOnce({ conversationId: 'c1' }).mockRejectedValueOnce(new Error('disk'));
    const files = [
      { name: 'a.md', bytes: bytes(record) },
      { name: 'skip.png', bytes: bytes('PNG') },
      { name: 'b.txt', bytes: bytes('second') },
    ];
    await expect(importPackageAsConversations(files)).rejects.toThrow('disk');
    expect(mocks.importShared).toHaveBeenCalledTimes(2);
    expect(mocks.record).toHaveBeenCalledWith(record.length);
    expect(mocks.emit).toHaveBeenCalledWith('chat.history.refresh');
  });
});
