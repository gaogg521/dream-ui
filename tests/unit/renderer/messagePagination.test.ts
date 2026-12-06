/**
 * @license
 * Copyright 2026 One Work
 * SPDX-License-Identifier: Apache-2.0
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ipcBridge } from '@/common';
import {
  loadAllConversationMessagesPaged,
  loadConversationAnchorWindow,
  MessageWalkAbortedError,
  loadLatestConversationMessages,
  loadNewerConversationMessagesPaged,
} from '@/renderer/utils/chat/messagePagination';

vi.mock('@/common', () => ({
  ipcBridge: {
    database: {
      getConversationMessages: {
        invoke: vi.fn(),
      },
    },
  },
}));

const invoke = vi.mocked(ipcBridge.database.getConversationMessages.invoke);

describe('message pagination helpers', () => {
  beforeEach(() => {
    invoke.mockReset();
  });

  it('loads the latest compact page with cursor params', async () => {
    invoke.mockResolvedValue({
      items: [],
      oldest_cursor: null,
      newest_cursor: null,
      has_more_before: false,
      has_more_after: false,
    });

    await loadLatestConversationMessages('conversation-1', { limit: 25, contentMode: 'compact' });

    expect(invoke).toHaveBeenCalledWith({
      conversation_id: 'conversation-1',
      limit: 25,
      content_mode: 'compact',
    });
  });

  it('sends the type filter on every page of a walk, and omits it when not asked for', async () => {
    invoke
      .mockResolvedValueOnce({
        items: [{ id: 'm2' }],
        oldest_cursor: 'c2',
        newest_cursor: 'c2',
        has_more_before: true,
        has_more_after: false,
      })
      .mockResolvedValueOnce({
        items: [{ id: 'm1' }],
        oldest_cursor: 'c1',
        newest_cursor: 'c1',
        has_more_before: false,
        has_more_after: true,
      });

    await loadAllConversationMessagesPaged('conversation-1', { limit: 1, types: ['text'] });

    expect(invoke).toHaveBeenNthCalledWith(1, expect.objectContaining({ types: ['text'] }));
    expect(invoke).toHaveBeenNthCalledWith(2, expect.objectContaining({ types: ['text'], before: 'c2' }));

    invoke.mockReset();
    invoke.mockResolvedValue({
      items: [],
      oldest_cursor: null,
      newest_cursor: null,
      has_more_before: false,
      has_more_after: false,
    });
    await loadAllConversationMessagesPaged('conversation-1', { limit: 1 });
    expect(invoke.mock.calls[0][0]).not.toHaveProperty('types');
  });

  it('walks older pages and returns all messages in display order', async () => {
    invoke
      .mockResolvedValueOnce({
        items: [{ id: 'm3' }, { id: 'm4' }],
        oldest_cursor: 'c3',
        newest_cursor: 'c4',
        has_more_before: true,
        has_more_after: false,
      })
      .mockResolvedValueOnce({
        items: [{ id: 'm1' }, { id: 'm2' }],
        oldest_cursor: 'c1',
        newest_cursor: 'c2',
        has_more_before: false,
        has_more_after: true,
      });

    const messages = await loadAllConversationMessagesPaged('conversation-1', { limit: 2 });

    expect(messages.map((message) => message.id)).toEqual(['m1', 'm2', 'm3', 'm4']);
    expect(invoke).toHaveBeenNthCalledWith(1, {
      conversation_id: 'conversation-1',
      limit: 2,
      content_mode: 'full',
    });
    expect(invoke).toHaveBeenNthCalledWith(2, {
      conversation_id: 'conversation-1',
      limit: 2,
      before: 'c3',
      content_mode: 'full',
    });
  });

  it('stops walking history once the caller aborts, instead of finishing the crawl', async () => {
    const controller = new AbortController();
    invoke.mockImplementation(async () => {
      controller.abort();
      return {
        items: [{ id: 'm' }],
        oldest_cursor: 'c',
        newest_cursor: 'c',
        has_more_before: true,
        has_more_after: false,
      } as never;
    });

    await expect(
      loadAllConversationMessagesPaged('conversation-1', { limit: 1, signal: controller.signal })
    ).rejects.toBeInstanceOf(MessageWalkAbortedError);
    // The first page was already in flight; no page after the abort is requested.
    expect(invoke).toHaveBeenCalledTimes(1);
  });

  it('does not start walking when already aborted', async () => {
    const controller = new AbortController();
    controller.abort();

    await expect(
      loadAllConversationMessagesPaged('conversation-1', { signal: controller.signal })
    ).rejects.toBeInstanceOf(MessageWalkAbortedError);
    expect(invoke).not.toHaveBeenCalled();
  });

  it('loads an anchor window by message id', async () => {
    invoke.mockResolvedValue({
      items: [{ id: 'target' }],
      oldest_cursor: 'c1',
      newest_cursor: 'c1',
      has_more_before: true,
      has_more_after: true,
    });

    const page = await loadConversationAnchorWindow('conversation-1', 'target', { limit: 31 });

    expect(page.items).toEqual([{ id: 'target' }]);
    expect(invoke).toHaveBeenCalledWith({
      conversation_id: 'conversation-1',
      limit: 31,
      anchor_message_id: 'target',
      content_mode: 'compact',
    });
  });

  it('loads every newer page after a reconnect cursor', async () => {
    invoke
      .mockResolvedValueOnce({
        items: [{ id: 'm3' }, { id: 'm4' }],
        oldest_cursor: 'c3',
        newest_cursor: 'c4',
        has_more_before: true,
        has_more_after: true,
      })
      .mockResolvedValueOnce({
        items: [{ id: 'm5' }],
        oldest_cursor: 'c5',
        newest_cursor: 'c5',
        has_more_before: true,
        has_more_after: false,
      });

    const page = await loadNewerConversationMessagesPaged('conversation-1', 'c2', { limit: 2 });

    expect(page.items.map((message) => message.id)).toEqual(['m3', 'm4', 'm5']);
    expect(invoke).toHaveBeenNthCalledWith(1, {
      conversation_id: 'conversation-1',
      limit: 2,
      after: 'c2',
      content_mode: 'compact',
    });
    expect(invoke).toHaveBeenNthCalledWith(2, {
      conversation_id: 'conversation-1',
      limit: 2,
      after: 'c4',
      content_mode: 'compact',
    });
  });

  it('stops when a malformed newer page repeats its cursor', async () => {
    invoke.mockResolvedValue({
      items: [],
      oldest_cursor: 'c2',
      newest_cursor: 'c2',
      has_more_before: true,
      has_more_after: true,
    });

    const page = await loadNewerConversationMessagesPaged('conversation-1', 'c2');

    expect(invoke).toHaveBeenCalledTimes(1);
    expect(page.has_more_after).toBe(true);
  });
});
