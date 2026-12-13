import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  messages: [] as any[],
  get: vi.fn(),
  project: vi.fn(),
  metadata: vi.fn(),
  attach: vi.fn(),
  mutate: vi.fn(),
  reveal: vi.fn(),
}));
vi.mock('@/common', () => ({
  ipcBridge: {
    conversation: { get: { invoke: mocks.get } },
    project: { get: { invoke: mocks.project }, attachFolder: { invoke: mocks.attach } },
    fs: { getFileMetadata: { invoke: mocks.metadata } },
  },
}));
vi.mock('@/renderer/pages/conversation/Messages/hooks', () => ({ useMessageList: () => mocks.messages }));
vi.mock('swr', () => ({ useSWRConfig: () => ({ mutate: mocks.mutate }) }));
vi.mock('@/renderer/pages/conversation/explorer/currentProjectStore', () => ({ getCurrentProject: () => 'project-a' }));
vi.mock('@/renderer/pages/conversation/explorer/explorerStore', () => ({ reveal: mocks.reveal }));
import { useDeliveryFolders } from '@/renderer/pages/conversation/explorer/useDeliveryFolders';
import { resetDeliveryLedger } from '@/renderer/pages/conversation/explorer/deliveryFolders';

// The probe ledger is deliberately process-wide — a verdict has to outlive the hook, or
// every conversation switch re-probes the paths this conversation already failed on. That
// makes it shared state between these cases, which all reuse `project-a` and the same
// `C:/gone/...` paths, so each one starts from a clean ledger.
beforeEach(resetDeliveryLedger);

it('attaches verified external output once to its owning project and refreshes and expands the tree', async () => {
  mocks.messages = [
    { type: 'tool_call', content: { name: 'Write', status: 'completed', args: { file_path: 'C:/deliver/report.md' } } },
  ];
  mocks.get.mockResolvedValue({ project_id: 'project-a' });
  mocks.project.mockResolvedValue({ explorer: { entries: [{ display_path: 'C:/session' }] } });
  mocks.metadata.mockResolvedValue({ isDirectory: false });
  mocks.attach.mockResolvedValue({ pe_id: 'delivery-root', display_path: 'C:/deliver' });
  const { rerender } = renderHook(() => useDeliveryFolders('chat-a'));
  await waitFor(
    () => expect(mocks.attach).toHaveBeenCalledWith({ project_id: 'project-a', uri: 'file:///C:/deliver' }),
    { timeout: 2500 }
  );
  expect(mocks.mutate).toHaveBeenCalledWith('explorer-project/project-a');
  expect(mocks.reveal).toHaveBeenCalledWith({ pe_id: 'delivery-root', relative_path: '' });
  mocks.messages = [...mocks.messages];
  rerender();
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 900));
  });
  expect(mocks.attach).toHaveBeenCalledTimes(1);
});

const assistantPaths = (count: number) =>
  Array.from({ length: count }, (_, i) => ({
    id: `m${i}`,
    type: 'text',
    position: 'left',
    content: { content: `see C:/gone/file-${i}.md` },
  }));

const settle = (ms = 900) =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });

const resetMocks = () => {
  for (const mock of [mocks.get, mocks.project, mocks.metadata, mocks.attach, mocks.mutate, mocks.reveal]) {
    mock.mockReset();
  }
  mocks.get.mockResolvedValue({ project_id: 'project-a' });
  mocks.project.mockResolvedValue({ explorer: { entries: [{ display_path: 'C:/session' }] } });
  mocks.metadata.mockRejectedValue(new Error('cannot resolve path'));
};

beforeEach(resetMocks);
afterEach(() => vi.restoreAllMocks());

it('does not re-probe a path that failed just because the message list changed', async () => {
  mocks.messages = assistantPaths(3);
  const { rerender } = renderHook(() => useDeliveryFolders('chat-a'));
  await settle();
  expect(mocks.metadata).toHaveBeenCalledTimes(3);

  // Every page of older history replaces the list; none of that may re-ask about the same dead paths.
  for (let page = 0; page < 5; page++) {
    mocks.messages = [...mocks.messages];
    rerender();
    await settle();
  }
  expect(mocks.metadata).toHaveBeenCalledTimes(3);
  expect(mocks.attach).not.toHaveBeenCalled();
});

it('spends a bounded number of probes per pass, newest replies first, and reaches older ones on later passes', async () => {
  mocks.messages = assistantPaths(30);
  const { rerender } = renderHook(() => useDeliveryFolders('chat-a'));
  await settle();
  expect(mocks.metadata).toHaveBeenCalledTimes(8);
  const firstPass = mocks.metadata.mock.calls.map(([arg]) => arg.path);
  expect(firstPass[0]).toBe('C:/gone/file-29.md');

  mocks.messages = [...mocks.messages];
  rerender();
  await settle();
  const all = mocks.metadata.mock.calls.map(([arg]) => arg.path);
  expect(all).toHaveLength(16);
  expect(new Set(all).size).toBe(16);
});

it('retries a failed path a few times, spaced out, then gives up', async () => {
  mocks.messages = assistantPaths(1);
  let now = 1_000_000;
  vi.spyOn(Date, 'now').mockImplementation(() => now);
  const { rerender } = renderHook(() => useDeliveryFolders('chat-a'));
  await settle();
  expect(mocks.metadata).toHaveBeenCalledTimes(1);

  const change = async () => {
    mocks.messages = [...mocks.messages];
    rerender();
    await settle();
  };
  now += 5_000;
  await change();
  expect(mocks.metadata).toHaveBeenCalledTimes(1); // too soon
  now += 31_000;
  await change();
  expect(mocks.metadata).toHaveBeenCalledTimes(2);
  now += 31_000;
  await change();
  expect(mocks.metadata).toHaveBeenCalledTimes(3);
  now += 31_000;
  await change();
  expect(mocks.metadata).toHaveBeenCalledTimes(3); // gave up
});

it('keeps a verdict across unmount and remount, not just across rerenders', async () => {
  mocks.messages = assistantPaths(1);
  const first = renderHook(() => useDeliveryFolders('chat-a'));
  await settle();
  expect(mocks.metadata).toHaveBeenCalledTimes(1);

  // A conversation switch unmounts the hook. The attempt caps above only ever bounded one
  // mount's worth of traffic, so when the ledger lived in a `useRef` the next mount began
  // with an empty one and spent the whole budget again on the same dead paths.
  first.unmount();
  renderHook(() => useDeliveryFolders('chat-a'));
  await settle();
  expect(mocks.metadata).toHaveBeenCalledTimes(1);
});
