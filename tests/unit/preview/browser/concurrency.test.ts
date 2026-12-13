import { EventEmitter, once } from 'node:events';
import { WebSocket } from 'ws';
import { afterEach, expect, it, vi } from 'vitest';
import { startCdpBridge, type CdpBridgeHandle } from '@process/resources/builtinMcp/cdpBridge';
import { buildMcpSpawnCommand } from '@process/resources/builtinMcp/browserServerPort';

const state = vi.hoisted(() => ({ enabled: true, limit: 5, pages: new Map<number, unknown>() }));
vi.mock('electron', () => ({ webContents: { fromId: (id: number) => state.pages.get(id) } }));
vi.mock('@process/utils/configureChromium', () => ({
  getBrowserConcurrency: () => state.limit,
  isAgentControlEnabled: () => state.enabled,
}));

let bridge: CdpBridgeHandle;
afterEach(async () => {
  await bridge?.close();
  state.pages.clear();
  state.limit = 5;
  state.enabled = true;
});

function register(id: number, owner: string, active = false) {
  const dbg = Object.assign(new EventEmitter(), {
    attach: vi.fn(),
    detach: vi.fn(),
    isAttached: () => false,
    sendCommand: async () => ({ page: id }),
  });
  state.pages.set(
    id,
    Object.assign(new EventEmitter(), {
      id,
      debugger: dbg,
      getType: () => 'webview',
      isDestroyed: () => false,
      getTitle: () => owner,
      getURL: () => 'about:blank',
    })
  );
  expect(bridge.attach(id, owner, active)).toEqual({ ok: true });
  return dbg;
}

async function connect(owner: string) {
  const plan = buildMcpSpawnCommand({
    nodePath: 'node',
    runtimePath: 'driver',
    browserUrl: 'http://127.0.0.1:' + bridge.port,
    bridgeToken: bridge.token,
    conversationId: owner,
  });
  const ws = new WebSocket(plan.args[2]);
  await once(ws, 'open');
  return ws;
}

async function page(ws: WebSocket) {
  ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression: '1' } }));
  for (;;) {
    const [data] = await once(ws, 'message');
    const response = JSON.parse(data.toString());
    if (response.id === 1) return response.result?.page;
  }
}

it('isolates command replies and events, including background navigations', async () => {
  bridge = await startCdpBridge();
  const a = register(1, 'a & b');
  register(2, 'b');
  const [left, right] = await Promise.all([connect('a & b'), connect('b')]);
  expect(await Promise.all([page(left), page(right)])).toEqual([1, 2]);
  const seen = vi.fn();
  right.on('message', seen);
  const event = once(left, 'message');
  a.emit('message', {}, 'Page.loadEventFired', {});
  await event;
  expect(seen).not.toHaveBeenCalled();
  register(3, 'b', true);
  register(2, 'b');
  expect(await Promise.all([page(left), page(right)])).toEqual([1, 3]);
});

it('admits five conversations, shares a slot per owner, and honors changes without eviction', async () => {
  bridge = await startCdpBridge();
  const clients = await Promise.all(['a', 'b', 'c', 'd', 'e', 'a'].map(connect));
  let opened = false;
  const sixth = connect('f').then((ws) => {
    opened = true;
    return ws;
  });
  await new Promise((resolve) => setTimeout(resolve, 300));
  expect(opened).toBe(false);
  state.limit = 6;
  await sixth;
  state.limit = 1;
  expect(clients.every((ws) => ws.readyState === WebSocket.OPEN)).toBe(true);
});

it('releases disconnected owners for waiting conversations', async () => {
  state.limit = 1;
  bridge = await startCdpBridge();
  const a = await connect('a');
  const b = connect('b');
  a.close();
  expect((await b).readyState).toBe(WebSocket.OPEN);
});

it('reclaims idle connections without allowing ownership changes', async () => {
  state.limit = 1;
  const idle = vi.fn();
  bridge = await startCdpBridge(undefined, idle);
  register(1, 'a');
  expect(bridge.attach(1, 'b', true).ok).toBe(false);
  const a = await connect('a');
  const closed = once(a, 'close');
  const now = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 121000);
  try {
    await connect('b');
    await closed;
    expect(idle).toHaveBeenCalledWith('a');
  } finally {
    now.mockRestore();
  }
});

it('does not discard the parked page when a short-lived reader reconnects', async () => {
  const idle = vi.fn();
  bridge = await startCdpBridge(undefined, idle);
  register(1, 'a');
  const reader = await connect('a');
  await page(reader);
  reader.close();
  await once(reader, 'close');
  const next = await connect('a');
  expect(await page(next)).toBe(1);
  expect(idle).not.toHaveBeenCalled();
});

it('wakes only the original screenshot guest without showing the window', async () => {
  bridge = await startCdpBridge();
  const dbg = register(1, 'a');
  register(2, 'b');
  const ws = await connect('a');
  await page(ws);
  let resume!: () => void;
  const frame = new Promise<void>((resolve) => {
    resume = resolve;
  });
  const capturePage = vi.fn(async () => resume());
  Object.assign(state.pages.get(1)!, { capturePage });
  const other = vi.fn();
  Object.assign(state.pages.get(2)!, { capturePage: other });
  dbg.sendCommand = async () => {
    await frame;
    return { page: 1 };
  };
  ws.send(JSON.stringify({ id: 9, method: 'Page.captureScreenshot' }));
  const [data] = await once(ws, 'message');
  expect(JSON.parse(data.toString())).toMatchObject({ id: 9, result: { page: 1 } });
  expect(capturePage).toHaveBeenCalledWith(undefined, { stayHidden: true });
  expect(other).not.toHaveBeenCalled();
});

it('handles a synchronous destruction error during screenshot wake-up', async () => {
  bridge = await startCdpBridge();
  const dbg = register(1, 'a');
  const ws = await connect('a');
  await page(ws);
  let finish!: () => void;
  const pending = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const capturePage = vi.fn(() => {
    finish();
    throw new Error('Object has been destroyed');
  });
  Object.assign(state.pages.get(1)!, { capturePage });
  dbg.sendCommand = async () => {
    await pending;
    throw new Error('Target closed');
  };
  ws.send(JSON.stringify({ id: 10, method: 'Page.captureScreenshot' }));
  const [data] = await once(ws, 'message');
  expect(JSON.parse(data.toString())).toMatchObject({ id: 10, error: { message: 'Target closed' } });
  expect(capturePage).toHaveBeenCalledOnce();
});

it('does not execute a queued command after browser control is disabled', async () => {
  const evaluate = vi.fn();
  bridge = await startCdpBridge(() => {
    if (!state.enabled) return;
    const dbg = register(1, 'a');
    dbg.sendCommand = evaluate;
    state.enabled = false;
  });
  const ws = await connect('a');
  ws.send(JSON.stringify({ id: 11, method: 'Runtime.evaluate', params: { expression: '1' } }));
  const [data] = await once(ws, 'message');
  expect(JSON.parse(data.toString()).error.message).toMatch(/turned off/);
  expect(evaluate).not.toHaveBeenCalledWith('Runtime.evaluate', expect.anything());
});
