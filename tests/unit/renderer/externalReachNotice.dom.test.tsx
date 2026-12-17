/**
 * @license
 * Copyright 2026 One Work
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * The bar that tells a member their session just reached a site it had never
 * reached before, and lets them lock the conversation to what it had already
 * used.
 *
 * What these pin down is the part that makes "restrict" actually safe rather
 * than self-defeating: the call that just reached a new host was NOT
 * refused — nothing was restricting it yet — so it sits in the backend's
 * tally as an ordinary successful visit, right alongside everything else.
 * A button that locked in the WHOLE tally would therefore also lock in the
 * exact site the alert exists to flag. "Restrict" must exclude the newly
 * named host(s); only the separate, de-emphasized "trust new too" action may
 * include them.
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

/** Arco `Alert`'s native close control — no text label, just this class. */
const closeAlert = () => {
  const btn = document.querySelector('.arco-alert-close-btn');
  expect(btn, 'Alert must render its own close button').toBeTruthy();
  (btn as HTMLButtonElement).click();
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

  it('restrict excludes the newly-flagged host, keeping only what was already established', async () => {
    // This is the exact shape the field report was about: a session with an
    // established, legitimate host (bilibili) drifts to one it should not
    // have touched (xiaohongshu). The tally holds both, because the drifting
    // call was never refused — nothing was restricting it yet.
    getExternalReach.mockResolvedValue({
      hosts: { 'member.bilibili.com': 12, 'www.xiaohongshu.com': 1 },
      calls: 13,
      hostsTruncated: false,
    });
    render(<ExternalReachNotice conversationId='conv' />);
    emit({ conversationId: 'conv', hosts: ['www.xiaohongshu.com'], atMs: 1 });

    const restrict = await screen.findByText('conversation.externalReach.restrict');
    await waitFor(() => expect(restrict.closest('button')).not.toHaveAttribute('disabled'));
    await act(async () => {
      restrict.closest('button')?.click();
    });

    await waitFor(() => expect(updateConversation).toHaveBeenCalledTimes(1));
    expect(updateConversation).toHaveBeenCalledWith({
      id: 'conv',
      updates: { extra: { allowedHosts: ['member.bilibili.com'] } },
      merge_extra: true,
    });
  });

  it('disables restrict when the newly-flagged host is the only one in the tally', async () => {
    // The first tool call this session ever made happens to be the flagged
    // one. Excluding it would leave an empty allowlist — which means
    // "unrestricted", not "restricted" — so the button must not pretend to
    // do something here.
    getExternalReach.mockResolvedValue({
      hosts: { 'www.xiaohongshu.com': 1 },
      calls: 1,
      hostsTruncated: false,
    });
    render(<ExternalReachNotice conversationId='conv' />);
    emit({ conversationId: 'conv', hosts: ['www.xiaohongshu.com'], atMs: 1 });

    const restrict = await screen.findByText('conversation.externalReach.restrict');
    await waitFor(() => expect(restrict.closest('button')).toHaveAttribute('disabled'));
  });

  it('trust-new-too is the one action that includes the just-flagged host', async () => {
    getExternalReach.mockResolvedValue({
      hosts: { 'member.bilibili.com': 12, 'www.xiaohongshu.com': 1 },
      calls: 13,
      hostsTruncated: false,
    });
    render(<ExternalReachNotice conversationId='conv' />);
    emit({ conversationId: 'conv', hosts: ['www.xiaohongshu.com'], atMs: 1 });

    const trustNew = await screen.findByText('conversation.externalReach.trustNew');
    await act(async () => {
      trustNew.closest('button')?.click();
    });

    await waitFor(() => expect(updateConversation).toHaveBeenCalledTimes(1));
    const [params] = updateConversation.mock.calls[0] as [{ updates: { extra: { allowedHosts: string[] } } }];
    expect(params.updates.extra.allowedHosts.sort()).toEqual(['member.bilibili.com', 'www.xiaohongshu.com']);
  });

  it('writes with merge_extra so the conversation’s other settings survive', async () => {
    getExternalReach.mockResolvedValue({
      hosts: { 'a.example': 1, 'b.example': 1 },
      calls: 2,
      hostsTruncated: false,
    });
    render(<ExternalReachNotice conversationId='conv' />);
    emit({ conversationId: 'conv', hosts: ['b.example'], atMs: 1 });

    const restrict = await screen.findByText('conversation.externalReach.restrict');
    await waitFor(() => expect(restrict.closest('button')).not.toHaveAttribute('disabled'));
    await act(async () => {
      restrict.closest('button')?.click();
    });

    await waitFor(() => expect(updateConversation).toHaveBeenCalled());
    const [params] = updateConversation.mock.calls[0] as [{ merge_extra?: boolean }];
    expect(params.merge_extra).toBe(true);
  });

  it('offers neither action when the conversation already carries its own allowlist', async () => {
    getConversation.mockResolvedValue({ extra: { allowedHosts: ['member.bilibili.com'] } });
    render(<ExternalReachNotice conversationId='conv' />);
    emit({ conversationId: 'conv', hosts: ['member.bilibili.com'], atMs: 1 });

    // The host still shows — a newly reached site is news either way — but
    // the actions that would change scope are not offered on top of a scope
    // that is already set.
    expect(screen.getByText('member.bilibili.com')).toBeTruthy();
    await waitFor(() => expect(getConversation).toHaveBeenCalled());
    await waitFor(() => expect(screen.queryByText('conversation.externalReach.restrict')).toBeNull());
    expect(screen.queryByText('conversation.externalReach.trustNew')).toBeNull();
  });

  it('comes back when a host is reached after it was dismissed', async () => {
    getExternalReach.mockResolvedValue({ hosts: { 'a.example': 1 }, calls: 1, hostsTruncated: false });
    render(<ExternalReachNotice conversationId='conv' />);
    emit({ conversationId: 'conv', hosts: ['a.example'], atMs: 1 });
    await screen.findByText('a.example');

    await act(async () => {
      closeAlert();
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
