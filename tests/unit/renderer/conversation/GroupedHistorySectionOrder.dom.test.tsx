import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { DragEndEvent } from '@dnd-kit/core';
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TChatConversation } from '@/common/config/storage';
import WorkspaceGroupedHistory from '@/renderer/pages/conversation/GroupedHistory';

// Regression: the section labels used to be stacked above the scroll area, so
// loose conversations ran straight on from an expanded project and read as part
// of it. Each label must now sit directly above its own rows.

const projectConversation = { id: 'in-project', name: 'Inside project' } as TChatConversation;
const looseConversation = { id: 'loose', name: 'Loose conversation' } as TChatConversation;
const pinnedConversation = { id: 'pinned', name: 'Pinned conversation' } as TChatConversation;

const state = vi.hoisted(() => ({
  pinned: [] as unknown[],
  collapsedSections: new Set<string>(),
  onDragEnd: undefined as ((event: DragEndEvent) => void) | undefined,
  update: vi.fn(),
  expandWorkspace: vi.fn(),
  showError: vi.fn(),
}));

vi.mock('@dnd-kit/core', async (importOriginal) => {
  const original = await importOriginal<typeof import('@dnd-kit/core')>();
  return {
    ...original,
    DndContext: (props: React.ComponentProps<typeof original.DndContext>) => {
      state.onDragEnd = props.onDragEnd;
      return <original.DndContext {...props} />;
    },
  };
});
vi.mock('@/common', () => ({ ipcBridge: { conversation: { update: { invoke: state.update } } } }));
vi.mock('@arco-design/web-react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@arco-design/web-react')>()),
  Message: { error: state.showError },
}));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('react-router-dom', () => ({ useNavigate: () => vi.fn(), useParams: () => ({}) }));
vi.mock('@/renderer/hooks/context/LayoutContext', () => ({ useLayoutContext: () => ({ isMobile: false }) }));
// Modals are closed in every case here; their theme plumbing is not under test.
vi.mock('@/renderer/components/base/DreamModal', () => ({ default: () => null }));
vi.mock('@/renderer/components/settings/DirectorySelectionModal', () => ({ default: () => null }));
vi.mock('@/renderer/pages/conversation/GroupedHistory/SharedInboxModal', () => ({ default: () => null }));
vi.mock('@/renderer/pages/cron', () => ({
  useCronJobsMap: () => ({ getJobStatus: vi.fn(), markAsRead: vi.fn(), setActiveConversation: vi.fn() }),
}));
vi.mock('@renderer/pages/enterprise/hooks/useOrgContext', () => ({ useOrgContext: () => ({ context: null }) }));
vi.mock('@renderer/utils/enterprise/conversationShare', () => ({
  shareConversationToOrg: vi.fn(),
  shareConversationToMySession: vi.fn(),
}));
vi.mock('@/renderer/pages/conversation/GroupedHistory/ConversationRow', () => ({
  default: ({
    conversation,
    onOrganize,
  }: {
    conversation: TChatConversation;
    onOrganize?: (conversation: TChatConversation) => void;
  }) => (
    <div data-testid={`row-${conversation.id}`}>
      {conversation.name}
      <button type='button' onClick={() => onOrganize?.(conversation)}>
        Organize {conversation.name}
      </button>
    </div>
  ),
}));
vi.mock('@/renderer/pages/conversation/GroupedHistory/hooks/useConversations', () => ({
  useConversations: () => ({
    conversations: [projectConversation, looseConversation],
    isConversationGenerating: () => false,
    isConversationWaitingConfirmation: () => false,
    hasCompletionUnread: () => false,
    isManualUnread: () => false,
    markManualUnread: vi.fn(),
    clearManualUnread: vi.fn(),
    expandedWorkspaces: ['/ws/project'],
    pinnedConversations: state.pinned,
    timelineSections: [{ key: 'today', items: [] }],
    projectGroups: [{ workspace: '/ws/project', displayName: 'Project A', conversations: [projectConversation] }],
    conversationOnlySections: [{ key: 'today', items: [{ type: 'conversation', conversation: looseConversation }] }],
    handleToggleWorkspace: vi.fn(),
    expandWorkspace: state.expandWorkspace,
    collapsedSections: state.collapsedSections,
    toggleSection: vi.fn(),
  }),
}));
vi.mock('@/renderer/pages/conversation/GroupedHistory/hooks/useBatchSelection', () => ({
  useBatchSelection: () => ({
    selectedConversationIds: new Set<string>(),
    setSelectedConversationIds: vi.fn(),
    selectedCount: 0,
    allSelected: false,
    toggleSelectedConversation: vi.fn(),
    handleToggleSelectAll: vi.fn(),
  }),
}));
vi.mock('@/renderer/pages/conversation/GroupedHistory/hooks/useConversationActions', () => ({
  useConversationActions: () => ({
    renameModalVisible: false,
    renameModalName: '',
    setRenameModalName: vi.fn(),
    renameLoading: false,
    dropdownVisibleId: null,
    handleConversationClick: vi.fn(),
    handleDeleteClick: vi.fn(),
    handleBatchDelete: vi.fn(),
    handleEditStart: vi.fn(),
    handleRenameConfirm: vi.fn(),
    handleRenameCancel: vi.fn(),
    handleTogglePin: vi.fn(),
    handleMenuVisibleChange: vi.fn(),
    handleOpenMenu: vi.fn(),
    handleToggleManualUnread: vi.fn(),
    handleCreateCronTask: vi.fn(),
    handleRemoveProject: vi.fn(),
    removeProjectTarget: null,
    removeProjectLoading: false,
    handleRemoveProjectCancel: vi.fn(),
    handleRemoveProjectConfirm: vi.fn(),
  }),
}));
vi.mock('@/renderer/pages/conversation/GroupedHistory/hooks/useExport', () => ({
  useExport: () => ({
    exportTask: null,
    exportModalVisible: false,
    exportTargetPath: '',
    exportModalLoading: false,
    showExportDirectorySelector: false,
    setShowExportDirectorySelector: vi.fn(),
    closeExportModal: vi.fn(),
    handleSelectExportDirectoryFromModal: vi.fn(),
    handleSelectExportFolder: vi.fn(),
    handleExportConversation: vi.fn(),
    handleBatchExport: vi.fn(),
    handleExportAll: vi.fn(),
    handleConfirmExport: vi.fn(),
  }),
}));
const precedes = (a: HTMLElement, b: HTMLElement) =>
  Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);

describe('WorkspaceGroupedHistory section order', () => {
  beforeEach(() => {
    localStorage.clear();
    state.pinned = [];
    state.collapsedSections = new Set();
    state.update.mockReset().mockResolvedValue(true);
    state.expandWorkspace.mockClear();
    state.showError.mockClear();
  });
  afterEach(() => cleanup());

  const dropHistoryConversation = async (workspace?: string) => {
    const event = {
      active: { id: 'history:loose', data: { current: { type: 'history', conversation: looseConversation } } },
      over: workspace ? { id: `project:${workspace}`, data: { current: { type: 'project', workspace } } } : null,
    } as DragEndEvent;
    await act(async () => state.onDragEnd?.(event));
  };

  it('files a conversation under the project folder and opens the destination', async () => {
    render(<WorkspaceGroupedHistory />);
    await dropHistoryConversation('/ws/project');

    expect(state.update).toHaveBeenCalledWith({
      id: 'loose',
      updates: { extra: { sidebar_project_workspace: '/ws/project' } },
      merge_extra: true,
    });
    expect(state.expandWorkspace).toHaveBeenCalledWith('/ws/project');
  });

  it('leaves history alone when released outside a project folder', async () => {
    render(<WorkspaceGroupedHistory />);
    await dropHistoryConversation();
    expect(state.update).not.toHaveBeenCalled();
  });

  it('does not expand the project or hide the row when saving fails', async () => {
    state.update.mockResolvedValue(false);
    render(<WorkspaceGroupedHistory />);
    await dropHistoryConversation('/ws/project');
    expect(state.expandWorkspace).not.toHaveBeenCalled();
    expect(screen.getByTestId('row-loose')).toBeTruthy();
    expect(state.showError).toHaveBeenCalledWith('common.saveFailed');
  });

  it('keeps the visible order after moving the first unranked pin below the second', async () => {
    state.pinned = [pinnedConversation, { ...pinnedConversation, id: 'second-pin' }];
    render(<WorkspaceGroupedHistory />);
    const event = { active: { id: pinnedConversation.id }, over: { id: 'second-pin' } };
    const dragEnd = {
      active: { ...event.active, data: { current: { type: 'conversation' } } },
      over: { ...event.over, data: { current: { type: 'conversation' } } },
    } as DragEndEvent;
    await act(async () => state.onDragEnd?.(dragEnd));
    expect(state.update.mock.calls.map(([update]) => [update.id, update.updates.extra.sortOrder])).toEqual([
      ['second-pin', 1000],
      [pinnedConversation.id, 2000],
    ]);
  });

  it('puts the history label between the project rows and the loose conversations', () => {
    render(<WorkspaceGroupedHistory />);

    const projectsLabel = screen.getByText('conversation.history.projectsSection');
    const projectName = screen.getByText('Project A');
    const projectRow = screen.getByTestId('row-in-project');
    const historyLabel = screen.getByText('conversation.history.conversationsSection');
    const looseRow = screen.getByTestId('row-loose');

    expect(precedes(projectsLabel, projectName)).toBe(true);
    expect(precedes(projectRow, historyLabel)).toBe(true);
    expect(precedes(historyLabel, looseRow)).toBe(true);
  });

  it('keeps a collapsed section label so it can be expanded again', () => {
    state.collapsedSections = new Set(['projects']);
    render(<WorkspaceGroupedHistory />);

    expect(screen.getByText('conversation.history.projectsSection')).toBeTruthy();
    expect(screen.queryByText('Project A')).toBeNull();
    expect(screen.getByTestId('row-loose')).toBeTruthy();
  });

  it('places the pinned label above the pinned rows', () => {
    state.pinned = [pinnedConversation];
    render(<WorkspaceGroupedHistory />);

    const pinnedLabel = screen.getByText('conversation.history.pinnedSection');
    const pinnedRow = screen.getByTestId('row-pinned');
    const projectsLabel = screen.getByText('conversation.history.projectsSection');

    expect(precedes(pinnedLabel, pinnedRow)).toBe(true);
    expect(precedes(pinnedRow, projectsLabel)).toBe(true);
  });
  it('creates a history group without a workspace and restores it after remounting', async () => {
    const { unmount } = render(<WorkspaceGroupedHistory />);
    fireEvent.click(screen.getByRole('button', { name: 'conversation.history.newGroup' }));
    fireEvent.change(await screen.findByRole('textbox', { name: 'conversation.history.groupName' }), {
      target: { value: 'Important' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'conversation.history.saveName' }));

    expect(await screen.findByText('Important')).toBeTruthy();
    unmount();
    render(<WorkspaceGroupedHistory />);
    expect(screen.getByText('Important')).toBeTruthy();
  });

  const dragHistoryTo = async (target: Record<string, unknown>) => {
    const event = {
      active: { id: 'history:loose', data: { current: { type: 'history', conversation: looseConversation } } },
      over: { id: 'target', data: { current: target } },
    } as unknown as DragEndEvent;
    await act(async () => state.onDragEnd?.(event));
  };
  const storedGroups = () =>
    (JSON.parse(localStorage.getItem('one:sidebar-history-groups')!) as Array<{ conversationIds: string[] }>).map(
      (group) => group.conversationIds
    );

  it('drags a history conversation into a folder, between folders and back out', async () => {
    localStorage.setItem(
      'one:sidebar-history-groups',
      JSON.stringify([
        { id: 'a', name: 'Folder A', conversationIds: [] },
        { id: 'b', name: 'Folder B', conversationIds: [] },
      ])
    );
    render(<WorkspaceGroupedHistory />);
    expect(screen.getByTestId('history-drop-a')).toBeTruthy();

    await dragHistoryTo({ type: 'history-group', groupId: 'a' });
    expect(storedGroups()).toEqual([['loose'], []]);
    expect(screen.getByTestId('history-drop-a').contains(screen.getByTestId('row-loose'))).toBe(true);
    expect(screen.getAllByTestId('row-loose')).toHaveLength(1);

    await dragHistoryTo({ type: 'history-group', groupId: 'b' });
    expect(storedGroups()).toEqual([[], ['loose']]);

    await dragHistoryTo({ type: 'history-ungrouped' });
    expect(storedGroups()).toEqual([[], []]);
    expect(screen.getByTestId('history-drop-ungrouped').contains(screen.getByTestId('row-loose'))).toBe(true);
    // Folders are local to this profile: nothing is written to the conversation.
    expect(state.update).not.toHaveBeenCalled();
  });

  it('moves a loose conversation into a group and shows it only once', async () => {
    localStorage.setItem(
      'one:sidebar-history-groups',
      JSON.stringify([{ id: 'important', name: 'Important', conversationIds: [] }])
    );
    render(<WorkspaceGroupedHistory />);
    fireEvent.click(screen.getByRole('button', { name: 'Organize Loose conversation' }));
    fireEvent.click(await screen.findByRole('button', { name: 'conversation.history.saveName' }));
    expect(JSON.parse(localStorage.getItem('one:sidebar-history-groups')!)[0].conversationIds).toEqual(['loose']);
    expect(screen.getAllByTestId('row-loose')).toHaveLength(1);
    expect(precedes(screen.getByText('Important'), screen.getByTestId('row-loose'))).toBe(true);
  });
});
