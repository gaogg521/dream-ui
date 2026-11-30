/**
 * Copyright 2026 One Work
 */

import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from 'react';

/** ConversationRow is h-34px with ~2px gap between siblings. */
export const SIDEBAR_HISTORY_ROW_HEIGHT_PX = 36;
/**
 * Floor for the preview, whatever the layout measures. The list lives in a
 * scrolling area, so a small or not-yet-laid-out viewport is a reason to scroll,
 * never a reason to hide history.
 */
export const SIDEBAR_HISTORY_PREVIEW_MIN = 20;
export const SIDEBAR_HISTORY_PREVIEW_MAX = 40;
/**
 * Load this many times what visually fits, so the scroll area (already
 * `overflow-y-auto`) has extra rows to reveal on scroll instead of clipping
 * exactly at the fold — the user can see more history in place, without
 * jumping to Session Center for anything beyond the first screenful.
 */
const SIDEBAR_HISTORY_LOAD_MULTIPLIER = 2;

/** Preview size for a sidebar scroll area of the given height. */
export function resolveSidebarHistoryPreviewLimit(scrollAreaHeight: number): number {
  const fittingRows = Math.floor(scrollAreaHeight / SIDEBAR_HISTORY_ROW_HEIGHT_PX);
  const rows = (Number.isFinite(fittingRows) ? fittingRows : 0) * SIDEBAR_HISTORY_LOAD_MULTIPLIER;
  return Math.min(SIDEBAR_HISTORY_PREVIEW_MAX, Math.max(SIDEBAR_HISTORY_PREVIEW_MIN, rows));
}

/**
 * How many recent history rows the sidebar loads: more on tall screens, never
 * fewer than the floor.
 *
 * Deliberately ignores the pinned and project blocks that share the scroll area.
 * Subtracting their height used to leave "no room" as soon as a few project
 * folders were expanded, and the history silently shrank to three rows — which
 * after a restart looked like the rest of it had been lost.
 */
export function useSidebarHistoryPreviewLimit(): {
  previewLimit: number;
  scrollAreaRef: RefObject<HTMLDivElement | null>;
} {
  const scrollAreaRef = useRef<HTMLDivElement | null>(null);
  const [previewLimit, setPreviewLimit] = useState(SIDEBAR_HISTORY_PREVIEW_MIN);

  const recalculate = useCallback(() => {
    setPreviewLimit(resolveSidebarHistoryPreviewLimit(scrollAreaRef.current?.clientHeight ?? 0));
  }, []);

  useLayoutEffect(() => {
    recalculate();

    let observer: ResizeObserver | undefined;
    if (typeof ResizeObserver !== 'undefined' && scrollAreaRef.current) {
      observer = new ResizeObserver(() => {
        recalculate();
      });
      observer.observe(scrollAreaRef.current);
    }

    window.addEventListener('resize', recalculate);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', recalculate);
    };
  }, [recalculate]);

  return { previewLimit, scrollAreaRef };
}
