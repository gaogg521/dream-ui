/**
 * @license
 * Copyright 2026 One Work
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * Reconcile wiring: `reconcileGeneratingFromRuntime` lets an authoritative
 * runtime summary (hydrate / send-accepted) relight the sidebar spinner when a
 * WS stream frame was missed (window reload/reconnect race). It must only
 * ever turn the flag ON — clearing stays exclusively with terminal stream
 * frames / turn.completed. Which is why a summary for a turn that already
 * completed must be ignored: a fast reply finishes before the response carrying
 * that summary arrives, and nothing would ever clear the spinner again.
 */

import type { TConversationRuntimeSummary } from '@/common/config/storage';
import { act, renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

const bus = vi.hoisted(() => {
  const emitter = () => {
    const handlers = new Set<(event: unknown) => void>();
    return {
      on: (handler: (event: unknown) => void) => {
        handlers.add(handler);
        return () => {
          handlers.delete(handler);
        };
      },
      emit: (event: unknown) => handlers.forEach((handler) => handler(event)),
    };
  };
  return { listChanged: emitter(), responseStream: emitter(), turnCompleted: emitter() };
});
const cache = vi.hoisted(() => ({ get: vi.fn() }));

vi.mock('@/common', () => ({
  ipcBridge: {
    database: {
      getUserConversations: { invoke: vi.fn(() => new Promise(() => {})) },
    },
    conversation: {
      listChanged: bus.listChanged,
      responseStream: bus.responseStream,
      turnCompleted: bus.turnCompleted,
      confirmation: { remove: { on: () => () => {} } },
    },
    application: {
      writeRendererLog: { invoke: vi.fn().mockResolvedValue(undefined) },
    },
  },
}));

vi.mock('@/renderer/pages/conversation/utils/conversationCache', () => ({
  getConversationOrNull: cache.get,
  getConversationOrNullWithRetry: cache.get,
}));

vi.mock('@/renderer/utils/emitter', () => ({ addEventListener: () => () => {} }));

import {
  reconcileGeneratingFromRuntime,
  useConversationListSync,
} from '@/renderer/pages/conversation/GroupedHistory/hooks/useConversationListSync';
import { useConversationRuntimeView } from '@/renderer/pages/conversation/runtime/useConversationRuntimeView';

const processing = (turn_id: string | null): TConversationRuntimeSummary => ({
  state: 'running',
  can_send_message: false,
  has_task: true,
  task_status: 'running',
  is_processing: true,
  pending_confirmations: 0,
  turn_id,
});

const frame = (conversation_id: string, type: string, turn_id: string) =>
  bus.responseStream.emit({ conversation_id, type, turn_id, data: {} });

const completeTurn = (conversation_id: string, turn_id: string) =>
  bus.turnCompleted.emit({ session_id: conversation_id, turn_id, state: 'ai_waiting_input', runtime: null });

/** A whole reply delivered over the socket, from first frame to turn.completed. */
const replyInFull = (conversation_id: string, turn_id: string) => {
  frame(conversation_id, 'start', turn_id);
  frame(conversation_id, 'content', turn_id);
  frame(conversation_id, 'finish', turn_id);
  completeTurn(conversation_id, turn_id);
};

describe('reconcileGeneratingFromRuntime', () => {
  // Each test uses a distinct conversation id since the stores backing these
  // hooks are module-level and persist across tests in this file.

  it('marks a conversation generating when isProcessing is true', () => {
    const { result } = renderHook(() => useConversationListSync());

    act(() => {
      reconcileGeneratingFromRuntime('conv-a', true);
    });

    expect(result.current.isConversationGenerating('conv-a')).toBe(true);
  });

  it('does not touch other conversations when reconciling one id', () => {
    const { result } = renderHook(() => useConversationListSync());

    act(() => {
      reconcileGeneratingFromRuntime('conv-b', true);
    });

    expect(result.current.isConversationGenerating('conv-b')).toBe(true);
    expect(result.current.isConversationGenerating('conv-c')).toBe(false);
  });

  it('leaves the generating state unchanged when isProcessing is false', () => {
    const { result } = renderHook(() => useConversationListSync());

    act(() => {
      reconcileGeneratingFromRuntime('conv-d', false);
    });

    expect(result.current.isConversationGenerating('conv-d')).toBe(false);
  });
});

describe('reconcileGeneratingFromRuntime with a summary that arrives late', () => {
  it('stays dark when the summary describes a turn that already completed', () => {
    const { result } = renderHook(() => useConversationListSync());

    act(() => {
      replyInFull('fast', 'turn-1');
      reconcileGeneratingFromRuntime('fast', true, 'turn-1');
    });

    expect(result.current.isConversationGenerating('fast')).toBe(false);
  });

  it('still lights the next turn of the same conversation until it completes', () => {
    const { result } = renderHook(() => useConversationListSync());

    act(() => {
      replyInFull('next', 'turn-1');
      reconcileGeneratingFromRuntime('next', true, 'turn-2');
    });
    expect(result.current.isConversationGenerating('next')).toBe(true);

    act(() => {
      completeTurn('next', 'turn-2');
    });
    expect(result.current.isConversationGenerating('next')).toBe(false);
  });

  it('remembers a finished turn after newer turns have started and finished', () => {
    const { result } = renderHook(() => useConversationListSync());

    act(() => {
      replyInFull('queued', 'turn-1');
      replyInFull('queued', 'turn-2');
      reconcileGeneratingFromRuntime('queued', true, 'turn-1');
    });

    expect(result.current.isConversationGenerating('queued')).toBe(false);
  });

  it('leaves a running turn spinning when an older summary shows up', () => {
    const { result } = renderHook(() => useConversationListSync());

    act(() => {
      replyInFull('busy', 'turn-1');
      frame('busy', 'start', 'turn-2');
      reconcileGeneratingFromRuntime('busy', true, 'turn-1');
    });

    expect(result.current.isConversationGenerating('busy')).toBe(true);
  });

  it('scopes finished turns to their own conversation', () => {
    const { result } = renderHook(() => useConversationListSync());

    act(() => {
      replyInFull('owner', 'turn-shared');
      reconcileGeneratingFromRuntime('bystander', true, 'turn-shared');
    });

    expect(result.current.isConversationGenerating('bystander')).toBe(true);
  });

  it('forgets a deleted conversation', () => {
    const { result } = renderHook(() => useConversationListSync());

    act(() => {
      replyInFull('gone', 'turn-1');
      bus.listChanged.emit({ conversation_id: 'gone', action: 'deleted' });
      reconcileGeneratingFromRuntime('gone', true, 'turn-1');
    });

    expect(result.current.isConversationGenerating('gone')).toBe(true);
  });
});

describe('useConversationRuntimeView feeding the sidebar spinner', () => {
  const renderBoth = async (conversation_id: string) => {
    cache.get.mockResolvedValue(null);
    const rendered = renderHook(() => ({
      sidebar: useConversationListSync(),
      runtime: useConversationRuntimeView(conversation_id),
    }));
    await waitFor(() => expect(rendered.result.current.runtime.hydrated).toBe(true));
    return rendered;
  };

  it.each([
    ['names the turn', 'turn-1'],
    ['names no turn', null],
  ])('ignores a send response that %s and arrives after completion', async (_label, summaryTurnId) => {
    const id = `send-${summaryTurnId}`;
    const { result } = await renderBoth(id);

    act(() => {
      result.current.runtime.markSendStarted();
      replyInFull(id, 'turn-1');
      result.current.runtime.markSendAccepted('turn-1', processing(summaryTurnId));
    });

    expect(result.current.sidebar.isConversationGenerating(id)).toBe(false);
  });

  it('lights the row for a send response that beats the reply', async () => {
    const { result } = await renderBoth('send-slow');

    act(() => {
      result.current.runtime.markSendStarted();
      result.current.runtime.markSendAccepted('turn-1', processing('turn-1'));
    });
    expect(result.current.sidebar.isConversationGenerating('send-slow')).toBe(true);

    act(() => {
      replyInFull('send-slow', 'turn-1');
    });
    expect(result.current.sidebar.isConversationGenerating('send-slow')).toBe(false);
  });

  it('ignores a hydrate answer that arrives after the turn completed', async () => {
    let answer: (conversation: unknown) => void = () => {};
    cache.get.mockReturnValue(
      new Promise((resolve) => {
        answer = resolve;
      })
    );
    const { result } = renderHook(() => ({
      sidebar: useConversationListSync(),
      runtime: useConversationRuntimeView('hydrate-late'),
    }));

    await act(async () => {
      replyInFull('hydrate-late', 'turn-1');
      answer({ id: 'hydrate-late', runtime: processing('turn-1') });
      await Promise.resolve();
    });

    expect(result.current.sidebar.isConversationGenerating('hydrate-late')).toBe(false);
  });
});
