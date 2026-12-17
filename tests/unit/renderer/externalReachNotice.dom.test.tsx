/**
 * @license
 * Copyright 2026 One Work
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * The bar that tells a member their session just reached a site it had never
 * reached before, and pins the session to what it has already used.
 *
 * What these pin down is the part that makes it a guardrail rather than a
 * toast: the pin must write the conversation's own allowlist with the WHOLE
 * tally the backend holds, not with the hosts the bar happens to be showing.
 * A member who dismissed the bar earlier and pins later would otherwise lock
 * the session out of sites it is actively using.
 */

import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Reached = { conversationId: string; hosts: string[]; atMs: number };
type Handler = (event: Reached) => void;

let handlers: Handler[] = [];
const getExternalReach = vi.fn();
const updateConversation = vi.fn();
const getConversation = vi.fn();

vi.mock('@/common', () => ({
  ipcBridge: {
    conversation: {
      externalHostReached: {
        on: (handler: Handler) => {
          handlers.push(handler);
          return () => {
            handlers = handlers.filter((h) => h !== handler);
          };
        },
      },
      get: { invoke: (params: { id: string }) => getConversation(params) },
      update: { invoke: (params: unknown) => updateConversation(params) },
    },
    mode: {
      getExternalReach: { invoke: (params: { conversationId: string }) => getExternalReach(params) },
    },
  },
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
// Arco's `Message` reaches for `ReactDOM.render`, which React 19 removed; it
// works in the app (which has a real root) but throws in jsdom. Replaced here
// so the toast does not show up as an unhandled error in the suite's totals —
// the component keeps the repo's dominant pattern.
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock('@arco-design/web-react', async () => {
  const actual = await vi.importActual('@arco-design/web-react');
  return { ...actual, Message: toast };
});

import ExternalReachNotice from '@/renderer/pages/conversation/components/ExternalReachNotice';

const emit = (event: Reached) => {
  act(() => {
    for (const handler of handlers) handler(event);
  });
};

describe('ExternalReachNotice', () => {
  beforeEach(() => {
    handlers = [];
    getExternalReach.mockReset();
    updateConversation.mockReset();
    getConversation.mockReset();
    getConversation.mockResolvedValue({ extra: {} });
    toast.success.mockReset();
    toast.error.mockReset();
    updateConversation.mockResolvedValue(true);
  });

  afterEach(() => {
    cleanup();
  });

  it('shows nothing until a host is actually reached', () => {
    const { container } = render(<ExternalReachNotice conversationId='conv' />);
    expect(container.textContent).toBe('');
  });

  it('names the host that was reached', () => {
    render(<ExternalReachNotice conversationId='conv' />);
    emit({ conversationId: 'conv', hosts: ['www.xiaohongshu.com'], atMs: 1 });
    expect(screen.getByText('www.xiaohongshu.com')).toBeTruthy();
  });

  it('ignores another conversation’s hosts', () => {
    const { container } = render(<ExternalReachNotice conversationId='conv' />);
    emit({ conversationId: 'other-conv', hosts: ['www.xiaohongshu.com'], atMs: 1 });
    expect(container.textContent).toBe('');
  });

  it('pins the conversation to the backend’s whole tally, not to what the bar shows', async () => {
    // The bar is showing one host; the tally holds two because an earlier one
    // was dismissed. Pinning to the bar's view would cut the session off from
    // a site it is actively using.
    getExternalReach.mockResolvedValue({
      hosts: { 'member.bilibili.com': 12, 'www.xiaohongshu.com': 1 },
      calls: 13,
      hostsTruncated: false,
    });
    render(<ExternalReachNotice conversationId='conv' />);
    emit({ conversationId: 'conv', hosts: ['www.xiaohongshu.com'], atMs: 1 });

    const pin = await screen.findByText('conversation.externalReach.pin');
    await act(async () => {
      pin.closest('button')?.click();
    });

    await waitFor(() => expect(updateConversation).toHaveBeenCalledTimes(1));
    expect(updateConversation).toHaveBeenCalledWith({
      id: 'conv',
      updates: { extra: { allowedHosts: ['member.bilibili.com', 'www.xiaohongshu.com'] } },
      merge_extra: true,
    });
  });

  it('writes with merge_extra so the conversation’s other settings survive', async () => {
    getExternalReach.mockResolvedValue({ hosts: { 'a.example': 1 }, calls: 1, hostsTruncated: false });
    render(<ExternalReachNotice conversationId='conv' />);
    emit({ conversationId: 'conv', hosts: ['a.example'], atMs: 1 });

    const pin = await screen.findByText('conversation.externalReach.pin');
    await act(async () => {
      pin.closest('button')?.click();
    });

    await waitFor(() => expect(updateConversation).toHaveBeenCalled());
    const [params] = updateConversation.mock.calls[0] as [{ merge_extra?: boolean }];
    expect(params.merge_extra).toBe(true);
  });

  it('offers no pin when the conversation already carries its own allowlist', async () => {
    getConversation.mockResolvedValue({ extra: { allowedHosts: ['member.bilibili.com'] } });
    render(<ExternalReachNotice conversationId='conv' />);
    emit({ conversationId: 'conv', hosts: ['member.bilibili.com'], atMs: 1 });

    // The host still shows — a newly reached site is news either way — but the
    // action that is already taken is not offered again.
    expect(screen.getByText('member.bilibili.com')).toBeTruthy();
    await waitFor(() => expect(getConversation).toHaveBeenCalled());
    await waitFor(() => expect(screen.queryByText('conversation.externalReach.pin')).toBeNull());
  });

  it('comes back when a host is reached after it was dismissed', async () => {
    render(<ExternalReachNotice conversationId='conv' />);
    emit({ conversationId: 'conv', hosts: ['a.example'], atMs: 1 });

    const dismiss = screen.getByText('conversation.externalReach.dismiss');
    await act(async () => {
      dismiss.closest('button')?.click();
    });
    expect(screen.queryByText('a.example')).toBeNull();

    emit({ conversationId: 'conv', hosts: ['b.example'], atMs: 2 });
    expect(screen.getByText('b.example')).toBeTruthy();
    expect(
      screen.getByText('a.example'),
      'dismiss silences what the bar was showing, it does not forget the session'
    ).toBeTruthy();
  });
});
