import React from 'react';
import { act, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Message } from '@arco-design/web-react';
import { BackendHttpError } from '@/common/adapter/httpBridge';
import DreamEngineSendBox from '@/renderer/pages/conversation/platforms/dreamEngine/DreamEngineSendBox';
import type { DreamEngineModelSelection } from '@/renderer/pages/conversation/platforms/dreamEngine/useDreamEngineModelSelection';
import type { TeamSendBoxRuntime } from '@/renderer/pages/team/components/teamSendRuntime';

const {
  ensureConversationRuntimeMock,
  sendMessageInvokeMock,
  translateMock,
  useTeamPermissionMock,
  setSendBoxHandlerMock,
  markSendFailedMock,
  markSendStartedMock,
  markSendAcceptedMock,
  sendBoxPropsSpy,
  enqueueMock,
  clearFilesMock,
  draftMutateMock,
  draftContentRef,
  runtimeViewIsProcessingRef,
  runtimeViewSupportsMidturnRef,
  setWaitingResponseMock,
  commandQueuePanelPropsSpy,
  removeMock,
  prioritizeMock,
} = vi.hoisted(() => ({
  commandQueuePanelPropsSpy: vi.fn(),
  removeMock: vi.fn(),
  prioritizeMock: vi.fn(),
  ensureConversationRuntimeMock: vi.fn().mockResolvedValue({ recovered: false, config_options: [], runtime: null }),
  sendMessageInvokeMock: vi.fn().mockResolvedValue(undefined),
  translateMock: (key: string, options?: { defaultValue?: string }) => options?.defaultValue ?? key,
  useTeamPermissionMock: vi.fn(),
  setSendBoxHandlerMock: vi.fn(),
  markSendFailedMock: vi.fn(),
  markSendStartedMock: vi.fn(),
  markSendAcceptedMock: vi.fn(),
  sendBoxPropsSpy: vi.fn(),
  enqueueMock: vi.fn(),
  clearFilesMock: vi.fn(),
  draftMutateMock: vi.fn(),
  draftContentRef: { current: '' },
  runtimeViewIsProcessingRef: { current: false },
  runtimeViewSupportsMidturnRef: { current: false },
  setWaitingResponseMock: vi.fn(),
}));

const sendWhileBusyRef = vi.hoisted(() => ({ current: undefined as 'interject' | 'queue' | undefined }));
const compactState = vi.hoisted(() => ({ available: false, usage: false, running: false }));
vi.mock('react-router-dom', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react-router-dom')>()),
  useNavigate: () => vi.fn(),
}));

vi.mock('@/renderer/hooks/config/useConfig', () => ({
  useConfig: () => [sendWhileBusyRef.current, vi.fn()],
}));

vi.mock('@/common', () => ({
  ipcBridge: {
    conversation: {
      sendMessage: {
        invoke: sendMessageInvokeMock,
      },
      stop: {
        invoke: vi.fn().mockResolvedValue(undefined),
      },
      approvalPending: { on: vi.fn(() => vi.fn()) },
      approvalResolved: { on: vi.fn(() => vi.fn()) },
    },
  },
}));

vi.mock('@/renderer/components/chat/SendBox', () => ({
  default: ({
    onSend,
    onChange,
    active,
    onFocused,
    disabled,
    sendDisabled,
    rightTools,
    sendButtonPrefix,
    topRightOverlay,
    onAddToDraft,
    addToDraftDisabled,
    placeholder,
  }: {
    onSend: (message: string) => Promise<void>;
    onChange?: (value: string) => void;
    active?: boolean;
    onFocused?: () => void;
    disabled?: boolean;
    sendDisabled?: boolean;
    rightTools?: React.ReactNode;
    sendButtonPrefix?: React.ReactNode;
    topRightOverlay?: React.ReactNode;
    onAddToDraft?: () => void;
    addToDraftDisabled?: boolean;
    placeholder?: string;
  }) => {
    sendBoxPropsSpy({ active, onFocused, disabled, sendDisabled, onAddToDraft, addToDraftDisabled, placeholder });
    return (
      <div>
        {rightTools}
        {sendButtonPrefix}
        {topRightOverlay}
        <button type='button' onClick={() => onChange?.('hello')}>
          change
        </button>
        <button
          type='button'
          onClick={() => {
            // Models the Enter-key submit path: in the real component Enter
            // reaches `onSend` regardless of the button's visual `sendDisabled`
            // state — the parent decides whether to block+toast.
            void onSend('Hello').catch(() => {});
          }}
        >
          send
        </button>
      </div>
    );
  },
}));

vi.mock('@/renderer/components/agent/AgentModeSelector', () => ({ default: () => null }));
vi.mock('@/renderer/components/chat/CommandQueuePanel', () => ({
  default: (props: { onSendNow: (item: unknown) => void }) => {
    commandQueuePanelPropsSpy(props);
    return null;
  },
}));
vi.mock('@/renderer/components/chat/MobileActionSheet', () => ({
  default: () => null,
  useAttachEntry: () => ({ entries: [], hiddenFileInput: null }),
}));
vi.mock('@/renderer/components/chat/ThoughtDisplay', () => ({
  default: ({ statusText }: { statusText?: string }) => <div data-testid='thought-status'>{statusText}</div>,
}));
vi.mock('@/renderer/components/media/FileAttachButton', () => ({ default: () => null }));
vi.mock('@/renderer/components/media/FilePreview', () => ({ default: () => null }));
vi.mock('@/renderer/components/media/HorizontalFileList', () => ({
  default: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
}));
vi.mock('@/renderer/hooks/agent/useAcpConfigOptions', () => ({
  classifyConfigSetError: () => 'unknown',
  useAcpConfigOptions: () => ({
    setStatus: { state: 'idle' },
    mode: null,
    model: null,
    thoughtLevel: null,
    reload: vi.fn(),
    setConfigOption: vi.fn(),
  }),
}));
vi.mock('@/renderer/hooks/context/ConversationContext', () => ({
  useConversationContextSafe: () => ({
    loadedSkills: [],
    loadedMcpStatuses: [],
  }),
}));
vi.mock('@/renderer/hooks/context/LayoutContext', () => ({
  useLayoutContext: () => ({ isMobile: false }),
}));
vi.mock('@/renderer/hooks/chat/useAutoTitle', () => ({
  useAutoTitle: () => ({
    checkAndUpdateTitle: vi.fn(),
  }),
}));
vi.mock('@/renderer/hooks/chat/useSendBoxDraft', () => ({
  getSendBoxDraftHook: () => () => ({
    data: {
      atPath: [],
      uploadFile: [],
      content: draftContentRef.current,
    },
    mutate: draftMutateMock,
  }),
}));
vi.mock('@/renderer/hooks/chat/useSendBoxFiles', () => ({
  useSendBoxFiles: () => ({
    handleFilesAdded: vi.fn(),
    clearFiles: clearFilesMock,
  }),
  createSetUploadFile: () => vi.fn(),
}));
vi.mock('@/renderer/hooks/chat/useSlashCommands', () => ({
  useSlashCommands: () =>
    compactState.available ? [{ name: 'compact', description: 'Compact', source: 'acp', kind: 'template' }] : [],
}));
vi.mock('@/renderer/hooks/file/useOpenFileSelector', () => ({
  useOpenFileSelector: () => ({
    openFileSelector: vi.fn(),
    onSlashBuiltinCommand: vi.fn(),
  }),
}));
vi.mock('@/renderer/hooks/ui/useLatestRef', () => ({
  useLatestRef: <T,>(value: T) => ({ current: value }),
}));
vi.mock('@/renderer/pages/conversation/platforms/useConversationCommandQueue', () => ({
  useConversationCommandQueue: () => ({
    items: [],
    isPaused: false,
    isInteractionLocked: false,
    hasPendingCommands: false,
    enqueue: enqueueMock,
    remove: removeMock,
    prioritize: prioritizeMock,
    clear: vi.fn(),
    reorder: vi.fn(),
    pause: vi.fn(),
    resume: vi.fn(),
    lockInteraction: vi.fn(),
    unlockInteraction: vi.fn(),
    resetActiveExecution: vi.fn(),
  }),
}));
vi.mock('@/renderer/pages/conversation/runtime/useConversationRuntimeView', () => ({
  useConversationRuntimeView: () => ({
    hydrated: true,
    canSendMessage: true,
    get isProcessing() {
      return runtimeViewIsProcessingRef.current;
    },
    get supportsMidturnDelivery() {
      return runtimeViewSupportsMidturnRef.current;
    },
    state: 'idle',
    markSendStarted: markSendStartedMock,
    markSendAccepted: markSendAcceptedMock,
    markSendFailed: markSendFailedMock,
  }),
}));
vi.mock('@/renderer/pages/conversation/utils/conversationCache', () => ({
  getConversationOrNull: vi.fn().mockResolvedValue({
    extra: {
      workspace: '/tmp/workspace',
    },
  }),
}));
vi.mock('@/renderer/pages/conversation/utils/conversationCreateError', () => ({
  getConversationRuntimeWorkspaceErrorMessage: () => 'workspace failed',
}));
vi.mock('@/renderer/pages/conversation/utils/ensureConversationRuntime', () => ({
  ensureConversationRuntime: ensureConversationRuntimeMock,
}));
vi.mock('@/renderer/pages/conversation/Preview', () => ({
  usePreviewContext: () => ({
    setSendBoxHandler: setSendBoxHandlerMock,
  }),
}));
vi.mock('@/renderer/pages/team/hooks/TeamPermissionContext', () => ({
  useTeamPermission: useTeamPermissionMock,
}));
vi.mock('@/renderer/services/FileService', () => ({
  allSupportedExts: [],
}));
vi.mock('@/renderer/utils/emitter', () => ({
  emitter: {
    emit: vi.fn(),
  },
  useAddEventListener: vi.fn(),
}));
vi.mock('@/renderer/utils/file/fileSelection', () => ({
  mergeFileSelectionItems: vi.fn((items: unknown[]) => items),
}));
vi.mock('@/renderer/utils/file/messageFiles', () => ({
  collectChatFileRefs: () => [],
  splitChatFileRefs: () => ({ uploadFiles: [], atPath: [] }),
}));
vi.mock('@arco-design/web-react', () => ({
  Popover: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
  Tooltip: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
  Message: {
    warning: vi.fn(),
    error: vi.fn(),
    success: vi.fn(),
  },
  Tag: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
  Button: ({
    children,
    onClick,
    disabled,
  }: {
    children?: React.ReactNode;
    onClick?: () => void;
    disabled?: boolean;
  }) => (
    <button type='button' onClick={onClick} disabled={disabled}>
      {children}
    </button>
  ),
}));
vi.mock('@icon-park/react', () => ({
  Brain: () => null,
  MagicHat: () => null,
  Peoples: () => null,
  Lightning: () => null,
  Shield: () => null,
}));
vi.mock('react-i18next', () => ({
  // `i18n` is not optional: the send box reads `i18n.language` to pick the
  // backend's localised product name. Omitting it threw on render and took all
  // five cases in this file down at once — including the guard against warming
  // up a team session on every keystroke.
  useTranslation: () => ({ t: translateMock, i18n: { language: 'en' } }),
}));
vi.mock('@/renderer/pages/conversation/platforms/dreamEngine/useDreamEngineMessage', () => ({
  useDreamEngineMessage: () => ({
    tokenUsage: compactState.usage ? { total_tokens: 850_000 } : null,
    context_limit: 1_000_000,
    thought: { subject: '', description: '' },
    running: compactState.running,
    setActiveMsgId: vi.fn(),
    setWaitingResponse: setWaitingResponseMock,
    resetState: vi.fn(),
  }),
}));

const modelSelection = {
  current_model: {
    provider_id: 'openai',
    model: 'gpt-4.1',
    use_model: 'openai/gpt-4.1',
  },
} as DreamEngineModelSelection;

const recordQuestionMock = vi.hoisted(() => vi.fn());
vi.mock('@/renderer/utils/enterprise/questionSync', () => ({ recordUserQuestion: recordQuestionMock }));

describe('DreamEngineSendBox', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    compactState.available = false;
    compactState.usage = false;
    compactState.running = false;
    ensureConversationRuntimeMock.mockResolvedValue({ recovered: false, config_options: [], runtime: null });
    useTeamPermissionMock.mockReturnValue(null);
    draftContentRef.current = '';
    runtimeViewIsProcessingRef.current = false;
    runtimeViewSupportsMidturnRef.current = false;
  });

  it('executes the advertised compact command without clearing the draft or attached files', async () => {
    compactState.available = true;
    compactState.usage = true;
    draftContentRef.current = 'keep this draft';
    sendMessageInvokeMock.mockResolvedValue({ msg_id: 'compact-msg', turn_id: 'compact-turn', runtime: null });
    const { rerender } = render(<DreamEngineSendBox conversation_id='conv-1' modelSelection={modelSelection} />);
    await act(async () => {
      screen.getByRole('button', { name: 'conversation.contextUsage.compactAction' }).click();
    });
    await waitFor(() =>
      expect(sendMessageInvokeMock).toHaveBeenCalledWith(expect.objectContaining({ input: '/compact', files: [] }))
    );
    expect(clearFilesMock).not.toHaveBeenCalled();
    expect(draftMutateMock).not.toHaveBeenCalled();
    compactState.running = true;
    rerender(<DreamEngineSendBox conversation_id='conv-1' modelSelection={modelSelection} />);
    expect(screen.getByTestId('thought-status')).toHaveTextContent('conversation.chat.compacting');
    compactState.running = false;
    rerender(<DreamEngineSendBox conversation_id='conv-1' modelSelection={modelSelection} />);
    expect(screen.getByTestId('thought-status')).toBeEmptyDOMElement();
  });

  it('does not warm up team session when draft content changes', async () => {
    const warmupSession = vi.fn().mockResolvedValue(undefined);
    useTeamPermissionMock.mockReturnValue({
      isTeamMode: true,
      isLeaderAgent: true,
      leaderConversationId: 'conv-1',
      allConversationIds: ['conv-1'],
      propagateMode: vi.fn(),
      warmupSession,
    });

    render(<DreamEngineSendBox conversation_id='conv-1' modelSelection={modelSelection} />);
    await waitFor(() => {
      expect(warmupSession).toHaveBeenCalled();
    });
    warmupSession.mockClear();

    await act(async () => {
      screen.getByRole('button', { name: 'change' }).click();
    });

    expect(warmupSession).not.toHaveBeenCalled();
  });

  it('still warms up team session before sending', async () => {
    const warmupSession = vi.fn().mockResolvedValue(undefined);
    useTeamPermissionMock.mockReturnValue({
      isTeamMode: true,
      isLeaderAgent: true,
      leaderConversationId: 'conv-1',
      allConversationIds: ['conv-1'],
      propagateMode: vi.fn(),
      warmupSession,
    });

    render(<DreamEngineSendBox conversation_id='conv-1' modelSelection={modelSelection} />);
    await waitFor(() => {
      expect(warmupSession).toHaveBeenCalled();
    });
    warmupSession.mockClear();

    await act(async () => {
      screen.getByRole('button', { name: 'send' }).click();
    });

    await waitFor(() => {
      expect(warmupSession).toHaveBeenCalledTimes(1);
    });
  });

  it('does not start standalone runtime while preparing a team conversation', async () => {
    const warmupSession = vi.fn().mockResolvedValue(undefined);
    useTeamPermissionMock.mockReturnValue({
      isTeamMode: true,
      isLeaderAgent: true,
      leaderConversationId: 'conv-1',
      allConversationIds: ['conv-1'],
      propagateMode: vi.fn(),
      warmupSession,
    });

    render(<DreamEngineSendBox conversation_id='conv-1' modelSelection={modelSelection} />);

    await waitFor(() => {
      expect(warmupSession).toHaveBeenCalled();
    });
    expect(ensureConversationRuntimeMock).not.toHaveBeenCalled();
  });

  it('uses runtime ensure instead of legacy warmup for standalone runtime preparation', async () => {
    render(<DreamEngineSendBox conversation_id='conv-1' modelSelection={modelSelection} />);

    await waitFor(() => {
      expect(ensureConversationRuntimeMock).toHaveBeenCalledWith('conv-1');
    });
  });

  it('suppresses visible error and preserves runtime gate for active-turn busy conflicts', async () => {
    sendMessageInvokeMock.mockRejectedValue(
      new BackendHttpError({
        method: 'POST',
        path: '/api/conversations/conv-1/messages',
        status: 409,
        body: { success: false, code: 'CONFLICT', error: 'conversation conv-1 is already running' },
      })
    );

    render(<DreamEngineSendBox conversation_id='conv-1' modelSelection={modelSelection} />);
    await waitFor(() => expect(ensureConversationRuntimeMock).toHaveBeenCalledWith('conv-1'));

    await act(async () => {
      screen.getByRole('button', { name: 'send' }).click();
    });

    await waitFor(() => {
      expect(sendMessageInvokeMock).toHaveBeenCalledTimes(1);
    });
    expect(markSendFailedMock).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'busy_conflict', busyKind: 'active_turn' })
    );
    expect(Message.error).not.toHaveBeenCalled();
  });

  /**
   * A send the backend refuses never opens a stream, and the stream events are
   * the only thing that clears `waitingResponse` while the member stays in this
   * conversation. Before this was fixed, a company content-policy refusal left
   * the turn clock running: the toast naming the rule faded after ten seconds
   * and the conversation sat on "正在处理中……" counting up indefinitely — nine
   * minutes, in the report that found it — until the member happened to switch
   * conversations, which is the one path that rehydrates the flag.
   *
   * Asserted for the plain-refusal branch and the busy-conflict branch, since
   * the latter returns early and would slip past a single check.
   */
  it('clears the turn clock when the backend refuses the send', async () => {
    recordQuestionMock.mockClear();
    sendMessageInvokeMock.mockRejectedValue(
      new BackendHttpError({
        method: 'POST',
        path: '/api/conversations/conv-1/messages',
        status: 403,
        body: {
          success: false,
          code: 'CONTENT_BLOCKED',
          error: "Blocked by your company's content policy (rule: Secrets).",
          details: { ruleName: 'Secrets' },
        },
      })
    );

    render(<DreamEngineSendBox conversation_id='conv-1' modelSelection={modelSelection} />);
    await waitFor(() => expect(ensureConversationRuntimeMock).toHaveBeenCalledWith('conv-1'));

    await act(async () => {
      screen.getByRole('button', { name: 'send' }).click();
    });

    await waitFor(() => expect(markSendFailedMock).toHaveBeenCalled());
    expect(setWaitingResponseMock).toHaveBeenLastCalledWith(false);
    expect(recordQuestionMock).not.toHaveBeenCalled();
  });

  it('clears the turn clock on a busy conflict too', async () => {
    sendMessageInvokeMock.mockRejectedValue(
      new BackendHttpError({
        method: 'POST',
        path: '/api/conversations/conv-1/messages',
        status: 409,
        body: { success: false, code: 'CONFLICT', error: 'conversation conv-1 is already running' },
      })
    );

    render(<DreamEngineSendBox conversation_id='conv-1' modelSelection={modelSelection} />);
    await waitFor(() => expect(ensureConversationRuntimeMock).toHaveBeenCalledWith('conv-1'));

    await act(async () => {
      screen.getByRole('button', { name: 'send' }).click();
    });

    await waitFor(() => expect(markSendFailedMock).toHaveBeenCalled());
    expect(setWaitingResponseMock).toHaveBeenLastCalledWith(false);
  });

  it('passes teamRuntime.isActive and onFocus down to SendBox as active/onFocused', () => {
    const onFocus = vi.fn();
    render(
      <DreamEngineSendBox
        conversation_id='conv-1'
        modelSelection={modelSelection}
        teamRuntime={{ loading: false, startedAtMs: null, isActive: true, onFocus } as unknown as TeamSendBoxRuntime}
      />
    );
    const props = sendBoxPropsSpy.mock.calls.at(-1)?.[0] as { active?: boolean; onFocused?: () => void };
    expect(props.active).toBe(true);
    props.onFocused?.();
    expect(onFocus).toHaveBeenCalledTimes(1);
  });

  describe('send now on a queued message', () => {
    const queuedItem = { id: 'q1', input: 'queued draft', files: [], created_at: 1 };
    const getOnSendNow = () => {
      const props = commandQueuePanelPropsSpy.mock.calls.at(-1)?.[0] as {
        onSendNow: (item: typeof queuedItem) => Promise<void>;
      };
      return props.onSendNow;
    };

    it('hands it to the running turn instead of stopping the reply', async () => {
      runtimeViewIsProcessingRef.current = true;
      runtimeViewSupportsMidturnRef.current = true;

      render(<DreamEngineSendBox conversation_id='conv-1' modelSelection={modelSelection} />);
      await waitFor(() => expect(ensureConversationRuntimeMock).toHaveBeenCalledWith('conv-1'));

      await act(async () => {
        await getOnSendNow()(queuedItem);
      });

      expect(removeMock).toHaveBeenCalledWith('q1');
      expect(sendMessageInvokeMock).toHaveBeenCalledWith(expect.objectContaining({ input: 'queued draft', files: [] }));
      expect(prioritizeMock).not.toHaveBeenCalled();
    });
  });

  describe('sending while the agent is replying', () => {
    const clickSend = async () => {
      await act(async () => {
        screen.getByRole('button', { name: 'send' }).click();
      });
    };

    afterEach(() => {
      sendWhileBusyRef.current = undefined;
    });

    it('interjects by default when the engine can take it', async () => {
      runtimeViewIsProcessingRef.current = true;
      runtimeViewSupportsMidturnRef.current = true;

      render(<DreamEngineSendBox conversation_id='conv-1' modelSelection={modelSelection} />);
      await waitFor(() => expect(ensureConversationRuntimeMock).toHaveBeenCalledWith('conv-1'));
      await clickSend();

      await waitFor(() => expect(sendMessageInvokeMock).toHaveBeenCalledTimes(1));
      expect(enqueueMock).not.toHaveBeenCalled();
      const props = sendBoxPropsSpy.mock.calls.at(-1)?.[0] as { placeholder?: string };
      expect(props.placeholder).toBe('Add something — it reaches the agent right away');
    });

    it.each([
      ['the user chose to queue', 'queue' as const, true],
      ['the backend cannot take it', undefined, false],
    ])('queues when %s', async (_label, setting, supports) => {
      runtimeViewIsProcessingRef.current = true;
      runtimeViewSupportsMidturnRef.current = supports;
      sendWhileBusyRef.current = setting;
      draftContentRef.current = 'hello world';

      render(<DreamEngineSendBox conversation_id='conv-1' modelSelection={modelSelection} />);
      await waitFor(() => expect(ensureConversationRuntimeMock).toHaveBeenCalledWith('conv-1'));
      await clickSend();

      expect(enqueueMock).toHaveBeenCalledWith({ input: 'Hello', files: [] });
      expect(sendMessageInvokeMock).not.toHaveBeenCalled();
      expect(clearFilesMock).toHaveBeenCalled();
      expect(Message.warning).not.toHaveBeenCalled();
      const props = sendBoxPropsSpy.mock.calls.at(-1)?.[0] as { placeholder?: string; onAddToDraft?: () => void };
      expect(props.placeholder).toBe('Keep typing to queue a follow-up');
      expect(props.onAddToDraft).toBeUndefined();
    });

    // Team mode steers a busy teammate the same way: the send goes out at once
    // and the team routes it into the member's running turn.
    it('interjects for a team member by sending through the team', async () => {
      runtimeViewIsProcessingRef.current = true;
      runtimeViewSupportsMidturnRef.current = true;
      const teamSendMessage = vi.fn().mockResolvedValue(undefined);

      render(
        <DreamEngineSendBox
          conversation_id='conv-1'
          modelSelection={modelSelection}
          teamSendMessage={teamSendMessage}
          teamRuntime={
            {
              loading: true,
              startedAtMs: null,
              runtimeGate: { hydrated: true, canSendMessage: false, isProcessing: true },
            } as unknown as TeamSendBoxRuntime
          }
        />
      );
      await clickSend();

      await waitFor(() => expect(teamSendMessage).toHaveBeenCalledWith({ input: 'Hello', files: [] }));
      await waitFor(() => expect(recordQuestionMock).toHaveBeenLastCalledWith('conv-1', 'Hello'));
      expect(enqueueMock).not.toHaveBeenCalled();
    });

    it('sends normally while idle', async () => {
      runtimeViewIsProcessingRef.current = false;
      sendMessageInvokeMock.mockResolvedValueOnce({ msg_id: 'm', turn_id: 't', runtime: null });
      recordQuestionMock.mockClear();

      render(<DreamEngineSendBox conversation_id='conv-1' modelSelection={modelSelection} />);
      await waitFor(() => expect(ensureConversationRuntimeMock).toHaveBeenCalledWith('conv-1'));
      await clickSend();

      await waitFor(() => {
        expect(sendMessageInvokeMock).toHaveBeenCalledTimes(1);
      });
      expect(enqueueMock).not.toHaveBeenCalled();
      expect(Message.warning).not.toHaveBeenCalled();
      await waitFor(() => expect(recordQuestionMock).toHaveBeenCalledWith('conv-1', 'Hello'));
    });
  });
});
