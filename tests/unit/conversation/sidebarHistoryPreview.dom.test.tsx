import { act, renderHook } from '@testing-library/react';
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const context = vi.hoisted(() => ({
  timelineSections: [] as unknown[],
}));

vi.mock('@/renderer/hooks/context/ConversationHistoryContext', () => ({
  useConversationHistoryContext: () => ({
    conversations: [],
    listLoadError: null,
    isConversationGenerating: () => false,
    isConversationWaitingConfirmation: () => false,
    hasCompletionUnread: () => false,
    clearCompletionUnread: () => {},
    isManualUnread: () => false,
    markManualUnread: () => {},
    clearManualUnread: () => {},
    setActiveConversation: () => {},
    groupedHistory: { pinnedConversations: [], timelineSections: context.timelineSections },
  }),
}));

vi.mock('react-router-dom', () => ({ useParams: () => ({}) }));

import { useConversations } from '@/renderer/pages/conversation/GroupedHistory/hooks/useConversations';
import {
  SIDEBAR_HISTORY_PREVIEW_MAX,
  SIDEBAR_HISTORY_PREVIEW_MIN,
  resolveSidebarHistoryPreviewLimit,
  useSidebarHistoryPreviewLimit,
} from '@/renderer/pages/conversation/GroupedHistory/hooks/useSidebarHistoryPreviewLimit';
import { WORKSPACE_EXPANSION_STORAGE_KEY } from '@/renderer/pages/conversation/GroupedHistory/hooks/useWorkspaceExpansionState';

const workspaceSection = (workspace: string) => ({
  timeline: 'recents',
  items: [{ type: 'workspace', time: 1, workspaceGroup: { workspace, display_name: workspace, conversations: [] } }],
});

describe('sidebar history preview size', () => {
  it('never drops to a handful of rows when the scroll area measures small or not at all', () => {
    expect(SIDEBAR_HISTORY_PREVIEW_MIN).toBeGreaterThanOrEqual(20);
    for (const height of [0, 36, 120, Number.NaN]) {
      expect(resolveSidebarHistoryPreviewLimit(height)).toBe(SIDEBAR_HISTORY_PREVIEW_MIN);
    }
  });

  it('loads more on tall screens, up to the cap', () => {
    expect(resolveSidebarHistoryPreviewLimit(36 * 15)).toBe(30);
    expect(resolveSidebarHistoryPreviewLimit(5000)).toBe(SIDEBAR_HISTORY_PREVIEW_MAX);
  });

  it('starts at the floor before anything is mounted', () => {
    const { result } = renderHook(() => useSidebarHistoryPreviewLimit());
    expect(result.current.previewLimit).toBe(SIDEBAR_HISTORY_PREVIEW_MIN);
  });
});

describe('workspace folder expansion across restarts', () => {
  beforeEach(() => {
    localStorage.clear();
    context.timelineSections = [];
  });
  afterEach(() => localStorage.clear());

  const wrapper = ({ children }: { children: React.ReactNode }) => <>{children}</>;

  it('expands every folder on a genuine first run', () => {
    const { result, rerender } = renderHook(() => useConversations(), { wrapper });
    // Nothing is saved while the list is still loading, so closing the app now
    // leaves the next start a first run too.
    expect(localStorage.getItem(WORKSPACE_EXPANSION_STORAGE_KEY)).toBeNull();

    context.timelineSections = [workspaceSection('D:/a')];
    act(() => rerender());

    expect(result.current.expandedWorkspaces).toEqual(['D:/a']);
    expect(JSON.parse(localStorage.getItem(WORKSPACE_EXPANSION_STORAGE_KEY)!)).toEqual(['D:/a']);
  });

  it('keeps every folder collapsed when that is what was saved', () => {
    localStorage.setItem(WORKSPACE_EXPANSION_STORAGE_KEY, '[]');
    const { result, rerender } = renderHook(() => useConversations(), { wrapper });

    context.timelineSections = [workspaceSection('D:/a')];
    act(() => rerender());

    expect(result.current.expandedWorkspaces).toEqual([]);
  });
});
