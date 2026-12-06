/**
 * Copyright 2026 One Work
 */

import type { TMessage } from '@/common/chat/chatLib';
import { loadAllConversationMessagesPaged } from '@/renderer/utils/chat/messagePagination';
import { useEffect, useMemo, useRef, useState } from 'react';
import { buildMessageAnchors, type MessageAnchorItem } from './anchors';

/** How long the reader must stay on a conversation before its history is walked. */
export const HISTORY_WALK_DELAY_MS = 1500;

/** The only message types an anchor is built from (see `buildMessageAnchors`). */
export const ANCHOR_MESSAGE_TYPES = ['text'];

/**
 * Anchors for a conversation's *whole* history, not just the pages currently held
 * in memory.
 *
 * The chat area loads messages lazily, so reopening an old conversation starts
 * with only the newest page. Deriving ticks from that alone made the rail claim a
 * long conversation was short: earlier turns simply had no anchor until the user
 * scrolled up far enough to page them in — which defeats the point of a jump
 * target. So the rail reads the full turn list once, the same way the search
 * panel and conversation export do.
 *
 * The fetched list seeds the rail; the in-memory list then takes over whenever it
 * covers more turns, which is what keeps new messages appearing live without
 * re-reading history on every send.
 */
export const useConversationAnchors = (
  conversationId: string | undefined,
  liveMessages: TMessage[]
): MessageAnchorItem[] => {
  const [historyAnchors, setHistoryAnchors] = useState<MessageAnchorItem[]>([]);
  // Guards against a stale conversation's response landing after a switch.
  const requestedIdRef = useRef<string | undefined>(undefined);

  useEffect(() => {
    requestedIdRef.current = conversationId;
    if (!conversationId) {
      setHistoryAnchors([]);
      return;
    }

    let cancelled = false;
    const walk = new AbortController();
    // Drop the previous conversation's ticks immediately, so the rail never shows
    // one conversation's anchors while another is open.
    setHistoryAnchors([]);

    // Reading the whole history is hundreds of requests for a heavy conversation,
    // so it starts only once the reader has stayed put, and it stops the moment
    // they leave: flicking through old conversations must not queue up a walk for
    // each. Ticks only need the text turns (question and first answer), so only
    // those are requested: tool calls and thinking are most of a long conversation
    // and are never drawn. `compact` keeps the text previews small too.
    const timer = setTimeout(() => {
      loadAllConversationMessagesPaged(conversationId, {
        contentMode: 'compact',
        types: ANCHOR_MESSAGE_TYPES,
        signal: walk.signal,
      })
        .then((messages) => {
          if (cancelled || requestedIdRef.current !== conversationId) return;
          setHistoryAnchors(buildMessageAnchors(messages));
        })
        .catch(() => {
          // Best-effort: the rail still works off the in-memory list, it just starts
          // at whatever the chat area has paged in.
          if (cancelled || requestedIdRef.current !== conversationId) return;
          setHistoryAnchors([]);
        });
    }, HISTORY_WALK_DELAY_MS);

    return () => {
      cancelled = true;
      clearTimeout(timer);
      walk.abort();
    };
  }, [conversationId]);

  const liveAnchors = useMemo(() => buildMessageAnchors(liveMessages), [liveMessages]);

  return useMemo(
    () => (liveAnchors.length >= historyAnchors.length ? liveAnchors : historyAnchors),
    [liveAnchors, historyAnchors]
  );
};
