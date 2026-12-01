import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  active: vi.fn(),
  machine: vi.fn(),
  state: vi.fn(),
  sync: vi.fn(),
  documents: vi.fn(),
  libraries: vi.fn(),
  content: vi.fn(),
  memory: vi.fn(),
}));
vi.mock('@/common', () => ({
  ipcBridge: {
    oneBilling: { memberContentState: { invoke: mocks.state }, syncMemberContent: { invoke: mocks.sync } },
    oneDevops: {
      listLocalRagDocuments: { invoke: mocks.documents },
      listLocalRagLibraries: { invoke: mocks.libraries },
      getLocalRagContentState: { invoke: mocks.content },
    },
    memory: { engineList: { invoke: mocks.memory } },
  },
}));
vi.mock('@/common/adapter/enterpriseMode', () => ({
  isEnterpriseRemoteActive: mocks.active,
  getCachedMachineId: mocks.machine,
}));

import {
  MEMBER_CONTENT_MAX_BYTES,
  MEMBER_SYNC_DEVICE_KEY,
  syncMemberContent,
} from '@/renderer/utils/enterprise/memberContentSync';

type Upload = {
  deviceId: string;
  upsert: Array<{
    kind: string;
    sourceId: string;
    title: string;
    groupName: string;
    content: string;
    contentHash: string;
  }>;
  remove: Array<{ kind: string; sourceId: string }>;
};

const document = (id: string, updatedAt = 10) => ({
  id,
  title: `${id}.md`,
  libraryId: 'lib',
  createdAt: 1,
  updatedAt,
  fileSize: null,
  chunkCount: 0,
});
const note = (filename: string, content: string) => ({
  name: filename.replace('.md', ''),
  filename,
  path: `C:/memory/${filename}`,
  content,
  updatedAt: 20.5,
});

/** A server that remembers what it was sent, like the real one. */
function server() {
  const held = new Map<string, { kind: string; sourceId: string; contentHash: string }>();
  mocks.state.mockImplementation(async () => ({ member: true, items: [...held.values()] }));
  mocks.sync.mockImplementation(async (body: Upload) => {
    for (const key of body.remove) held.delete(`${key.kind}:${key.sourceId}`);
    for (const item of body.upsert) {
      held.set(`${item.kind}:${item.sourceId}`, {
        kind: item.kind,
        sourceId: item.sourceId,
        contentHash: item.contentHash,
      });
    }
    return { stored: body.upsert.length, removed: body.remove.length, skipped: 0 };
  });
  return held;
}
const uploads = (): Upload[] => mocks.sync.mock.calls.map(([body]) => body as Upload);

beforeEach(() => {
  localStorage.clear();
  vi.resetAllMocks();
  mocks.active.mockReturnValue(true);
  mocks.machine.mockResolvedValue('machine-1');
  mocks.libraries.mockResolvedValue([{ id: 'lib', name: '项目资料' }]);
  mocks.documents.mockResolvedValue([document('plan')]);
  mocks.content.mockResolvedValue({ content: '方案正文' });
  mocks.memory.mockResolvedValue({
    groups: [
      {
        kind: 'shared',
        label: 'shared',
        files: [note('MEMORY.md', '- index'), note('tea.md', '---\nname: 喜欢喝茶\n---\n绿茶')],
      },
    ],
  });
});

describe('mirroring personal knowledge and memory', () => {
  it('does nothing outside a company connection', async () => {
    mocks.active.mockReturnValue(false);
    expect(await syncMemberContent()).toBeNull();
    expect(mocks.state).not.toHaveBeenCalled();
    expect(mocks.documents).not.toHaveBeenCalled();
  });

  it('reads nothing when the caller is not a company member', async () => {
    mocks.state.mockResolvedValue({ member: false, items: [] });
    expect((await syncMemberContent())?.member).toBe(false);
    expect(mocks.documents).not.toHaveBeenCalled();
    expect(mocks.sync).not.toHaveBeenCalled();
  });

  it('uploads documents and memory notes once, then only what changed', async () => {
    server();
    expect((await syncMemberContent())?.uploaded).toBe(2);
    const [first] = uploads();
    expect(first.deviceId).toBe('machine-1');
    expect(first.upsert.map((item) => [item.kind, item.title, item.groupName, item.content])).toEqual([
      ['knowledge', 'plan.md', '项目资料', '方案正文'],
      ['memory', '喜欢喝茶', '', '---\nname: 喜欢喝茶\n---\n绿茶'],
    ]);

    mocks.sync.mockClear();
    mocks.content.mockClear();
    await syncMemberContent();
    expect(mocks.sync).not.toHaveBeenCalled();
    expect(mocks.content).not.toHaveBeenCalled();

    mocks.documents.mockResolvedValue([document('plan', 11)]);
    await syncMemberContent();
    expect(uploads()[0].upsert.map((item) => item.kind)).toEqual(['knowledge']);
  });

  it('removes what is gone, but nothing for a source that cannot be read', async () => {
    const held = server();
    await syncMemberContent();
    mocks.documents.mockRejectedValue(new Error('backend busy'));
    mocks.memory.mockResolvedValue({ groups: [] });
    mocks.sync.mockClear();
    expect((await syncMemberContent())?.removed).toBe(1);
    expect(uploads()[0].remove.map((key) => key.kind)).toEqual(['memory']);
    expect([...held.values()].map((item) => item.kind)).toEqual(['knowledge']);
  });

  it('skips an oversized document and keeps the device id', async () => {
    server();
    mocks.content.mockResolvedValue({ content: 'a'.repeat(MEMBER_CONTENT_MAX_BYTES + 1) });
    await syncMemberContent();
    expect(uploads()[0].upsert.map((item) => item.kind)).toEqual(['memory']);
    mocks.machine.mockResolvedValue('another');
    mocks.sync.mockClear();
    await syncMemberContent();
    expect(localStorage.getItem(MEMBER_SYNC_DEVICE_KEY)).toBe('machine-1');
  });

  it('splits a large library into several uploads', async () => {
    server();
    mocks.documents.mockResolvedValue(Array.from({ length: 45 }, (_, index) => document(`d${index}`)));
    expect((await syncMemberContent())?.uploaded).toBe(46);
    expect(uploads().map((body) => body.upsert.length)).toEqual([20, 20, 6]);
  });

  it('reports a failure as nothing done', async () => {
    mocks.state.mockRejectedValue(new Error('offline'));
    expect(await syncMemberContent()).toBeNull();
  });
});
