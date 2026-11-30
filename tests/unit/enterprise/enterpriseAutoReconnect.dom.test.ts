import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('@renderer/utils/platform', () => ({ isElectronDesktop: () => true }));
const toast = vi.hoisted(() => vi.fn());
vi.mock('@arco-design/web-react', () => ({ Message: { success: toast } }));

import {
  ENTERPRISE_OFFLINE_GRACE_MS,
  clearEnterpriseRemotePointer,
  getEnterpriseReconnectTarget,
  getEnterpriseSession,
  isEnterpriseModeEnabled,
  recordEnterpriseReachability,
  setEnterpriseModeEnabled,
  setEnterpriseServerUrl,
  setEnterpriseSession,
} from '@/common/adapter/enterpriseMode';
import {
  ENTERPRISE_RECONNECT_INTERVAL_MS,
  useEnterpriseAutoReconnect,
} from '@/renderer/hooks/enterprise/useEnterpriseAutoReconnect';
import { probeEnterpriseRecovery } from '@/renderer/utils/enterprise/probeEnterpriseServer';

const SERVER = 'https://company.example';

const reply = (status: number, body: unknown) =>
  new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });
const serverBack = () => reply(200, { success: true, data: { isEnterprise: true } });
const serverDown = () => Promise.reject(new TypeError('Failed to fetch'));

function connect(): void {
  setEnterpriseServerUrl(SERVER);
  setEnterpriseModeEnabled(true);
  setEnterpriseSession({ token: 'member-token', userId: 'u', username: 'member' });
}

/** Fifteen minutes of transport failures, the way `useOrgContext` records them. */
function fallBackOffline(): void {
  recordEnterpriseReachability(false, 1000);
  expect(recordEnterpriseReachability(false, 1000 + ENTERPRISE_OFFLINE_GRACE_MS)).toBe(true);
}

const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  localStorage.clear();
  toast.mockReset();
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
  vi.useFakeTimers();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('pending reconnect after the offline fallback', () => {
  it('is set by the automatic fallback and keeps the session', () => {
    connect();
    expect(getEnterpriseReconnectTarget()).toBeNull();
    fallBackOffline();
    expect(isEnterpriseModeEnabled()).toBe(false);
    expect(getEnterpriseReconnectTarget()).toBe(SERVER);
    expect(getEnterpriseSession()?.token).toBe('member-token');
  });

  it.each([
    ['disconnects', () => setEnterpriseModeEnabled(false)],
    ['signs out', () => setEnterpriseSession(null)],
    ['switches server', () => setEnterpriseServerUrl('https://other.example')],
    ['clears the server', () => clearEnterpriseRemotePointer()],
  ])('is dropped once the member %s', (_, decide) => {
    connect();
    fallBackOffline();
    decide();
    expect(getEnterpriseReconnectTarget()).toBeNull();
  });

  it('is never set by a manual disconnect', () => {
    connect();
    setEnterpriseModeEnabled(false);
    expect(getEnterpriseReconnectTarget()).toBeNull();
  });
});

describe('probeEnterpriseRecovery', () => {
  it.each([
    ['an enterprise answer', () => serverBack(), true],
    ['a refused session', () => reply(401, { success: false, code: 'UNAUTHORIZED' }), true],
    ['a gateway error', () => reply(502, '<html>Bad Gateway</html>'), false],
    ['a server without the enterprise API', () => reply(404, { success: false }), false],
    ['a maintenance page', () => reply(200, '<html>maintenance</html>'), false],
    ['somebody else’s JSON', () => reply(200, { status: 'ok' }), false],
  ])('treats %s correctly', async (_, answer, expected) => {
    fetchMock.mockImplementation(async () => answer());
    await expect(probeEnterpriseRecovery(SERVER, 'member-token')).resolves.toBe(expected);
    expect(fetchMock.mock.calls[0][0]).toBe(`${SERVER}/api/one/org/context`);
  });

  it('treats a transport failure as still offline', async () => {
    fetchMock.mockImplementation(serverDown);
    await expect(probeEnterpriseRecovery(SERVER)).resolves.toBe(false);
  });
});

describe('useEnterpriseAutoReconnect', () => {
  const tick = () => act(() => vi.advanceTimersByTimeAsync(ENTERPRISE_RECONNECT_INTERVAL_MS));

  it('rejoins once the server answers again, while the app is running', async () => {
    connect();
    fetchMock.mockImplementation(serverDown);
    renderHook(() => useEnterpriseAutoReconnect());
    fallBackOffline();

    await tick();
    expect(isEnterpriseModeEnabled()).toBe(false);

    fetchMock.mockImplementation(async () => serverBack());
    await tick();
    expect(isEnterpriseModeEnabled()).toBe(true);
    expect(getEnterpriseReconnectTarget()).toBeNull();
    expect(toast).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls.at(-1)?.[1]?.headers).toEqual({ Authorization: 'Bearer member-token' });

    const probes = fetchMock.mock.calls.length;
    await tick();
    expect(fetchMock.mock.calls.length).toBe(probes);
  });

  it('rejoins on start-up when the previous run had fallen back', async () => {
    connect();
    fallBackOffline();
    fetchMock.mockImplementation(async () => serverBack());

    renderHook(() => useEnterpriseAutoReconnect());
    await act(() => vi.advanceTimersByTimeAsync(0));

    expect(isEnterpriseModeEnabled()).toBe(true);
  });

  it('never contacts the server after a manual disconnect', async () => {
    connect();
    setEnterpriseModeEnabled(false);
    fetchMock.mockImplementation(async () => serverBack());

    renderHook(() => useEnterpriseAutoReconnect());
    await tick();

    expect(fetchMock).not.toHaveBeenCalled();
    expect(isEnterpriseModeEnabled()).toBe(false);
  });

  it('respects a disconnect made while the probe was in flight', async () => {
    connect();
    fallBackOffline();
    let answer: (response: Response) => void = () => {};
    fetchMock.mockImplementation(() => new Promise<Response>((resolve) => (answer = resolve)));
    renderHook(() => useEnterpriseAutoReconnect());

    setEnterpriseModeEnabled(false);
    await act(async () => {
      answer(serverBack());
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(isEnterpriseModeEnabled()).toBe(false);
    expect(toast).not.toHaveBeenCalled();
  });
});
