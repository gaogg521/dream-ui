import { act, renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { TMessage } from '@/common/chat/chatLib';
import {
  AUTO_PAGE_LIMIT,
  MAX_AUTO_PAGES,
  useFillMessageViewport,
} from '@/renderer/pages/conversation/hooks/useFillMessageViewport';

const element = (sizes: { clientHeight?: number; scrollHeight?: number }) => {
  const node = document.createElement('div');
  Object.defineProperty(node, 'clientHeight', { get: () => sizes.clientHeight ?? 0 });
  Object.defineProperty(node, 'scrollHeight', { get: () => sizes.scrollHeight ?? 0 });
  return node;
};
const message = (id: string, position: 'left' | 'right') =>
  ({ id, type: 'text', position, content: { content: id } }) as unknown as TMessage;
const state = (hasMoreBefore: boolean) => ({ hasMoreBefore, isLoadingBefore: false, isLoadingAnchor: false }) as never;

function setup(options: {
  list: TMessage[];
  contentHeight: number;
  viewHeight?: number;
  hasMore?: boolean;
  load?: () => Promise<boolean>;
}) {
  const load = vi.fn(options.load ?? (async () => true));
  const scrollerRef = { current: element({ clientHeight: options.viewHeight ?? 600 }) };
  const contentRef = { current: element({ scrollHeight: options.contentHeight }) };
  const hook = renderHook(
    ({ list, conversationId }) =>
      useFillMessageViewport({
        conversationId,
        list,
        pagination: state(options.hasMore ?? true),
        loadPreviousPage: load,
        scrollerRef,
        contentRef,
      }),
    { initialProps: { list: options.list, conversationId: 'c1' } }
  );
  return { load, ...hook };
}

describe('useFillMessageViewport', () => {
  it('loads older messages when a folded long task does not fill the view', () => {
    const { load } = setup({ list: [message('a', 'left')], contentHeight: 80 });
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('asks for big pages: the list is not virtualized, so every page costs a full render', () => {
    const { load } = setup({ list: [message('a', 'left')], contentHeight: 80 });
    expect(load).toHaveBeenCalledWith({ limit: AUTO_PAGE_LIMIT });
  });

  it('keeps loading while the question is not on the page, even if it overflows', () => {
    const { load } = setup({ list: [message('a', 'left')], contentHeight: 2000 });
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('stops once the question is there and the view is full', () => {
    const { load } = setup({ list: [message('q', 'right'), message('a', 'left')], contentHeight: 2000 });
    expect(load).not.toHaveBeenCalled();
  });

  it('does nothing without older messages, or before the view is laid out', () => {
    expect(setup({ list: [], contentHeight: 0, hasMore: false }).load).not.toHaveBeenCalled();
    expect(setup({ list: [], contentHeight: 0, viewHeight: 0 }).load).not.toHaveBeenCalled();
  });

  it('does not retry after a failed read', async () => {
    const { load, rerender } = setup({ list: [], contentHeight: 0, load: async () => false });
    await waitFor(() => expect(load).toHaveBeenCalledTimes(1));
    rerender({ list: [message('a', 'left')], conversationId: 'c1' });
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('walks back a bounded number of pages, and starts over in another conversation', () => {
    const { load, rerender } = setup({ list: [], contentHeight: 0 });
    for (let index = 0; index < MAX_AUTO_PAGES + 5; index += 1) {
      rerender({ list: [message(String(index), 'left')], conversationId: 'c1' });
    }
    expect(load).toHaveBeenCalledTimes(MAX_AUTO_PAGES);
    rerender({ list: [], conversationId: 'c2' });
    expect(load).toHaveBeenCalledTimes(MAX_AUTO_PAGES + 1);
  });
});

describe('useFillMessageViewport after a row folds', () => {
  it('loads again when the content shrinks below the view without the list changing', () => {
    let notify = () => {};
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(callback: () => void) {
          notify = callback;
        }
        observe() {}
        disconnect() {}
      }
    );
    const sizes = { scrollHeight: 2000 };
    const load = vi.fn(async () => true);
    const scrollerRef = { current: element({ clientHeight: 600 }) };
    const contentRef = { current: element(sizes) };
    const list = [message('q', 'right')];
    const pagination = state(true);
    renderHook(() =>
      useFillMessageViewport({
        conversationId: 'c1',
        list,
        pagination,
        loadPreviousPage: load,
        scrollerRef,
        contentRef,
      })
    );
    act(() => notify());
    expect(load).not.toHaveBeenCalled();
    sizes.scrollHeight = 90;
    act(() => notify());
    expect(load).toHaveBeenCalledTimes(1);
    vi.unstubAllGlobals();
  });
});
