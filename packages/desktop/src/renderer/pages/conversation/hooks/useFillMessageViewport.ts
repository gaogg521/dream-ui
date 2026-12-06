/**
 * Copyright 2026 One Work
 */

/**
 * Load older messages until there is something to read.
 *
 * A conversation opens on its latest page, and older pages load when the reader
 * scrolls to the top. A long task puts dozens of steps in that page, which fold
 * into one short row: nothing overflows, so no scroll event can ever fire and
 * the conversation looks empty — the question that started it included. Keep
 * paging back while the page does not fill the view or holds no message from the
 * user.
 */

import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import type { TMessage } from '@/common/chat/chatLib';
import type { MessagePaginationState } from '../Messages/hooks';

/**
 * Bounds the walk back through a conversation that never satisfies the rule.
 *
 * The list is not virtualized, so every page walked back is rows in the DOM and a
 * full re-render. Pages are therefore large (few round trips, few renders) and the
 * cap keeps the same reach as the earlier 20 pages of 50 messages.
 */
export const MAX_AUTO_PAGES = 5;
export const AUTO_PAGE_LIMIT = 200;

type Params = {
  conversationId: string | undefined;
  list: TMessage[];
  pagination: MessagePaginationState;
  loadPreviousPage: (options?: { limit?: number }) => Promise<boolean>;
  scrollerRef: RefObject<HTMLElement | null>;
  contentRef: RefObject<HTMLElement | null>;
};

const hasUserMessage = (list: TMessage[]): boolean =>
  list.some((message) => message.type === 'text' && message.position === 'right' && !message.hidden);

export function useFillMessageViewport({
  conversationId,
  list,
  pagination,
  loadPreviousPage,
  scrollerRef,
  contentRef,
}: Params): void {
  const progress = useRef({ conversationId, pages: 0 });
  if (progress.current.conversationId !== conversationId) {
    progress.current = { conversationId, pages: 0 };
  }

  // Folding a row can leave the view unfilled without changing the list. Only
  // watched while there is something older to load, and only a resize that ends
  // short of a full view re-renders: a streaming reply that overflows does not.
  const [resized, setResized] = useState(0);
  const content = pagination.hasMoreBefore ? contentRef.current : null;
  useEffect(() => {
    if (!content || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      const scroller = scrollerRef.current;
      if (scroller && content.scrollHeight <= scroller.clientHeight) setResized((value) => value + 1);
    });
    observer.observe(content);
    return () => observer.disconnect();
  }, [content, scrollerRef]);

  const loadOlder = useCallback(async () => {
    const scroller = scrollerRef.current;
    const before = contentRef.current?.scrollHeight ?? 0;
    if (!(await loadPreviousPage({ limit: AUTO_PAGE_LIMIT }))) {
      // A failed read must not turn into a retry loop.
      progress.current.pages = MAX_AUTO_PAGES;
      return;
    }
    requestAnimationFrame(() => {
      // Keep the reader on the same rows while older ones appear above.
      if (scroller && scrollerRef.current === scroller) {
        scroller.scrollTop += (contentRef.current?.scrollHeight ?? before) - before;
      }
    });
  }, [contentRef, loadPreviousPage, scrollerRef]);

  useEffect(() => {
    const scroller = scrollerRef.current;
    const body = contentRef.current;
    if (!conversationId || !pagination.hasMoreBefore || pagination.isLoadingBefore || pagination.isLoadingAnchor) {
      return;
    }
    // Not laid out yet (or hidden): nothing to measure.
    if (!scroller || !body || scroller.clientHeight === 0) return;
    if (progress.current.pages >= MAX_AUTO_PAGES) return;
    if (hasUserMessage(list) && body.scrollHeight > scroller.clientHeight) return;
    progress.current.pages += 1;
    void loadOlder();
  }, [conversationId, contentRef, list, loadOlder, pagination, resized, scrollerRef]);
}
