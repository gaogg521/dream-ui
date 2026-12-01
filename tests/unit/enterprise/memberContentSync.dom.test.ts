import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  active: vi.fn(),
  machine: vi.fn(),
  state: vi.fn(),
  sync: vi.fn(),
  memory: vi.fn(),
  documents: vi.fn(),
}));
vi.mock('@/common', () => ({
  ipcBridge: {
    oneBilling: { memberContentState: { invoke: mocks.state }, syncMemberContent: { invoke: mocks.sync } },
    oneDevops: { listRagDocuments: { invoke: mocks.documents } },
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

type Held = { kind: string; sourceId: string; contentHash: string };
type Upload = {
  deviceId: string;
  upsert: Array<Held & { title: string; groupName: string; content: string }>;
  remove: Array<{ kind: string; sourceId: string }>;
};

const note = (filename: string, content: string) => ({
  name: filename.replace('.md', ''),
  filename,
  path: `C:/memory/${filename}`,
  content,
  updatedAt: 20.5,
});
const memory = (...files: ReturnType<typeof note>[]) => ({ groups: [{ kind: 'shared', label: 'shared', files }] });
const tea = note('tea.md', '---\nname: 喜欢喝茶\n---\n绿茶');

/** A server that remembers what it was sent, like the real one. */
function server(initial: Held[] = []) {
  const held = new Map<string, Held>(initial.map((item) => [`${item.kind}:${item.sourceId}`, item]));
  mocks.state.mockImplementation(async () => ({ member: true, items: [...held.values()] }));
  mocks.sync.mockImplementation(async (body: Upload) => {
    for (const key of body.remove) held.delete(`${key.kind}:${key.sourceId}`);
    for (const { kind, sourceId, contentHash } of body.upsert) {
      held.set(`${kind}:${sourceId}`, { kind, sourceId, contentHash });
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
  mocks.memory.mockResolvedValue(memory(note('MEMORY.md', '- index'), tea));
});

describe('mirroring assistant memory', () => {
  it('does nothing outside a company connection', async () => {
    mocks.active.mockReturnValue(false);
    expect(await syncMemberContent()).toBeNull();
    expect(mocks.state).not.toHaveBeenCalled();
    expect(mocks.memory).not.toHaveBeenCalled();
  });

  it('reads nothing when the caller is not a company member', async () => {
    mocks.state.mockResolvedValue({ member: false, items: [] });
    expect((await syncMemberContent())?.member).toBe(false);
    expect(mocks.memory).not.toHaveBeenCalled();
    expect(mocks.sync).not.toHaveBeenCalled();
  });

  it('uploads memory notes once, then only what changed, and never knowledge documents', async () => {
    server();
    expect((await syncMemberContent())?.uploaded).toBe(1);
    const [first] = uploads();
    expect(first.deviceId).toBe('machine-1');
    expect(first.upsert.map((item) => [item.kind, item.title, item.groupName, item.content])).toEqual([
      ['memory', '喜欢喝茶', '', '---\nname: 喜欢喝茶\n---\n绿茶'],
    ]);
    expect(mocks.documents).not.toHaveBeenCalled();

    mocks.sync.mockClear();
    await syncMemberContent();
    expect(mocks.sync).not.toHaveBeenCalled();

    mocks.memory.mockResolvedValue(memory(note('tea.md', '红茶')));
    await syncMemberContent();
    expect(uploads()[0].upsert.map((item) => item.content)).toEqual(['红茶']);
  });

  it('removes notes that are gone and anything else held for this device', async () => {
    const held = server([{ kind: 'knowledge', sourceId: 'old-document', contentHash: 'h' }]);
    await syncMemberContent();
    expect([...held.values()].map((item) => item.kind)).toEqual(['memory']);
    mocks.memory.mockResolvedValue(memory());
    await syncMemberContent();
    expect(held.size).toBe(0);
  });

  it('removes nothing when the notes cannot be read', async () => {
    const held = server();
    await syncMemberContent();
    mocks.memory.mockRejectedValue(new Error('busy'));
    mocks.sync.mockClear();
    expect(await syncMemberContent()).toBeNull();
    expect(mocks.sync).not.toHaveBeenCalled();
    expect(held.size).toBe(1);
  });

  it('skips an oversized note and keeps the device id', async () => {
    server();
    mocks.memory.mockResolvedValue(memory(note('big.md', 'a'.repeat(MEMBER_CONTENT_MAX_BYTES + 1)), tea));
    await syncMemberContent();
    expect(uploads()[0].upsert.map((item) => item.title)).toEqual(['喜欢喝茶']);
    mocks.machine.mockResolvedValue('another');
    await syncMemberContent();
    expect(localStorage.getItem(MEMBER_SYNC_DEVICE_KEY)).toBe('machine-1');
  });

  it('splits many notes into several uploads', async () => {
    server();
    mocks.memory.mockResolvedValue(memory(...Array.from({ length: 45 }, (_, index) => note(`n${index}.md`, 'x'))));
    expect((await syncMemberContent())?.uploaded).toBe(45);
    expect(uploads().map((body) => body.upsert.length)).toEqual([20, 20, 5]);
  });

  it('reports a failure as nothing done', async () => {
    mocks.state.mockRejectedValue(new Error('offline'));
    expect(await syncMemberContent()).toBeNull();
  });
});
