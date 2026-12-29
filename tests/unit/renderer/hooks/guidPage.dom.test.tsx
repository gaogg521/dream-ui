/**
 * @license
 * Copyright 2026 One Work
 * SPDX-License-Identifier: Apache-2.0
 */

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import React from 'react';
import { Message, Modal } from '@arco-design/web-react';
import commonZh from '@/renderer/services/i18n/locales/zh-CN/common.json';
import { SceneDependencyUnavailableError } from '@/renderer/utils/scenes/sceneChat';
import type { SceneItem } from '@/renderer/utils/scenes/sceneItem';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { LayoutContext } from '@/renderer/hooks/context/LayoutContext';
import { PROVIDERS_SWR_KEY } from '@/renderer/hooks/agent/useModelProviderList';

const {
  modelSelectionMock,
  agentSelectionMock,
  locationMock,
  guidInputMock,
  capturedGuidActionRowProps,
  capturedAssistantSelectionAreaProps,
  capturedGuidInputCardProps,
  capturedGuidSendDeps,
  resolveGuidAssistantDefaultsMock,
  sendMock,
  navigateMock,
  sceneStartMock,
  sceneEnableMock,
  capturedSceneGridProps,
} = vi.hoisted(() => ({
  modelSelectionMock: {
    modelList: [],
    isGoogleAuth: false,
    current_model: undefined as import('@/common/config/storage').TProviderWithModel | undefined,
    setCurrentModel: vi.fn(),
    resetCurrentModel: vi.fn(),
  },
  agentSelectionMock: {
    selectedAssistantId: 'bare-dream-engine',
    selectedAssistant: {
      id: 'bare-dream-engine',
      source: 'generated',
      name: 'Aion CLI',
      name_i18n: {},
      description_i18n: {},
      enabled: true,
      sort_order: 10,
      preset_agent_type: 'dream',
      enabled_skills: [],
      custom_skill_names: [],
      disabled_builtin_skills: [],
      context_i18n: {},
      prompts: [],
      prompts_i18n: {},
      models: [],
      agent_status: 'online',
      team_selectable: true,
      deletable: false,
    },
    assistants: [
      {
        id: 'bare-dream-engine',
        source: 'generated',
        name: 'Aion CLI',
        name_i18n: {},
        description_i18n: {},
        enabled: true,
        sort_order: 10,
        preset_agent_type: 'dream',
        enabled_skills: [],
        custom_skill_names: [],
        disabled_builtin_skills: [],
        context_i18n: {},
        prompts: [],
        prompts_i18n: {},
        models: [],
        agent_status: 'online',
        team_selectable: true,
        deletable: false,
      },
    ],
    selectedAssistantBackend: 'dream',
    selectedAssistantAvailable: true,
    selectedMode: 'default',
    setSelectedMode: vi.fn(),
    selectedAcpModel: null,
    setSelectedAcpModel: vi.fn(),
    currentAcpCachedModelInfo: null,
    defaultAssistantId: 'bare-dream-engine',
    setSelectedAssistantId: vi.fn(),
  },
  guidInputMock: {
    input: '',
    setInput: vi.fn(),
    files: [],
    setFiles: vi.fn(),
    dir: '',
    setDir: vi.fn(),
    loading: false,
    setLoading: vi.fn(),
    isInputFocused: false,
    isFileDragging: false,
    dragHandlers: {},
    onPaste: vi.fn(),
    handleTextareaFocus: vi.fn(),
    handleTextareaBlur: vi.fn(),
    handleFilesUploaded: vi.fn(),
    handleRemoveFile: vi.fn(),
  },
  locationMock: {
    state: null as unknown,
    key: 'guid-location',
    pathname: '/guid',
    search: '',
    hash: '',
  },
  capturedGuidActionRowProps: [] as Array<Record<string, unknown>>,
  capturedAssistantSelectionAreaProps: [] as Array<Record<string, unknown>>,
  capturedGuidInputCardProps: [] as Array<Record<string, unknown>>,
  capturedGuidSendDeps: [] as Array<Record<string, unknown>>,
  resolveGuidAssistantDefaultsMock: vi.fn(() => ({
    disabledBuiltinSkillIds: [],
    skillIds: [],
    mcpIds: [],
  })),
  sendMock: {
    handleSend: vi.fn(),
    sendMessageHandler: vi.fn(),
    isButtonDisabled: false,
  },
  navigateMock: vi.fn(),
  sceneStartMock: vi.fn(),
  sceneEnableMock: vi.fn(),
  capturedSceneGridProps: [] as Array<Record<string, unknown>>,
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: { defaultValue?: string; [key: string]: unknown }) => {
      const messages: Record<string, string> = {
        'common.scenes.dependenciesTitle': commonZh.scenes.dependenciesTitle,
        'common.scenes.enableAndOpen': commonZh.scenes.enableAndOpen,
        'common.scenes.enableToolsPrompt': commonZh.scenes.enableToolsPrompt,
        'common.scenes.missingDependencies': commonZh.scenes.missingDependencies,
      };
      return messages[key]?.replace('{{names}}', String(options?.names ?? '')) || options?.defaultValue || key;
    },
    i18n: { language: 'en-US' },
  }),
}));

vi.mock('react-router-dom', () => ({
  useNavigate: () => navigateMock,
  useLocation: () => locationMock,
}));

vi.mock('@/common', () => ({
  ipcBridge: {
    fs: {
      listAvailableSkills: { invoke: vi.fn().mockResolvedValue([]) },
    },
  },
}));

vi.mock('@/renderer/components/scenes/SceneGrid', () => ({
  default: (props: Record<string, unknown>) => {
    capturedSceneGridProps.push(props);
    return null;
  },
}));
vi.mock('@/renderer/utils/scenes/sceneChat', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/renderer/utils/scenes/sceneChat')>()),
  startSceneConversation: sceneStartMock,
  enableSceneTools: sceneEnableMock,
}));

vi.mock('@/renderer/hooks/mcp/catalog', () => ({
  ensureBackendMcpCatalog: vi.fn().mockResolvedValue({ allServers: [] }),
}));

vi.mock('@/renderer/hooks/chat/useInputFocusRing', () => ({
  useInputFocusRing: () => ({
    activeBorderColor: '#000',
    inactiveBorderColor: '#ccc',
    activeShadow: 'none',
  }),
}));

vi.mock('@/renderer/pages/guid/hooks/useGuidModelSelection', () => ({
  useGuidModelSelection: () => modelSelectionMock,
}));

const useGuidAssistantSelectionMock = vi.fn(() => agentSelectionMock);

vi.mock('@/renderer/pages/guid/hooks/useGuidAssistantSelection', () => ({
  useGuidAssistantSelection: (...args: unknown[]) => useGuidAssistantSelectionMock(...args),
  resolveAssistantSelectionKey: vi.fn(),
  pickDefaultAssistantSelectionKey: vi.fn(),
}));

vi.mock('@/renderer/pages/guid/hooks/useGuidInput', () => ({
  useGuidInput: () => guidInputMock,
}));

vi.mock('@/renderer/pages/guid/hooks/useGuidSend', () => ({
  useGuidSend: (deps: Record<string, unknown>) => {
    capturedGuidSendDeps.push(deps);
    return sendMock;
  },
}));

vi.mock('@/renderer/pages/guid/hooks/useTypewriterPlaceholder', () => ({
  useTypewriterPlaceholder: () => '',
}));

// This fork replaced AssistantSelectionArea with BackendSelectionArea when it
// split 'pick a backend' from 'pick a persona' (07-28); GuidPage renders the
// latter, so mock that one or the capture array stays empty.
vi.mock('@/renderer/pages/guid/components/BackendSelectionArea', () => ({
  default: (props: Record<string, unknown>) => {
    capturedAssistantSelectionAreaProps.push(props);
    return <div data-testid='backend-selection-area' />;
  },
}));

vi.mock('@/renderer/pages/guid/components/GuidActionRow', () => ({
  default: (props: Record<string, unknown>) => {
    capturedGuidActionRowProps.push(props);
    return <div data-testid='guid-action-row' />;
  },
}));

vi.mock('@/renderer/pages/guid/components/GuidInputCard', () => ({
  default: (props: Record<string, unknown>) => {
    capturedGuidInputCardProps.push(props);
    return <div data-testid='guid-input-card'>{props.actionRow as React.ReactNode}</div>;
  },
}));

vi.mock('@/renderer/pages/guid/components/GuidModelSelector', () => ({
  default: () => <div data-testid='guid-model-selector' />,
}));

vi.mock('@/renderer/pages/guid/components/QuickActionButtons', () => ({
  default: () => <div data-testid='guid-quick-actions' />,
}));

// Renders unconditionally whenever the selected backend is dream (the
// default in this suite) and pulls in DreamModal, which needs a
// ThemeProvider this test's render tree doesn't supply -- same reason every
// other page-level subcomponent below is mocked away rather than exercised.
vi.mock('@/renderer/pages/guid/components/TrialModelBanner', () => ({
  default: () => null,
}));

vi.mock('@/renderer/components/settings/SettingsModal/contents/FeedbackReportModal', () => ({
  default: () => null,
}));

vi.mock('@/renderer/components/chat/SpeechInputButton', () => ({
  default: () => null,
}));

vi.mock('@/renderer/hooks/system/useLiveTranscriptInsertion', () => ({
  useLiveTranscriptInsertion: () => ({ handleLiveTranscript: vi.fn() }),
}));

vi.mock('@/renderer/hooks/system/useSpeechInput', () => ({
  appendSpeechTranscript: (prev: string, next: string) => `${prev}${next}`,
}));

vi.mock('@/renderer/utils/platform', () => ({
  openExternalUrl: vi.fn(),
  resolveExtensionAssetUrl: vi.fn(),
  resolveBackendAssetUrl: vi.fn((path: string) => path),
}));

vi.mock('@/renderer/pages/guid/utils/assistantDefaults', () => ({
  resolveGuidAssistantDefaults: (...args: unknown[]) => resolveGuidAssistantDefaultsMock(...args),
}));

const swrMock = vi.hoisted(() => ({
  useSWRMock: vi.fn(),
}));

const assistantDetailFixture = {
  prompts: {
    recommended: [],
    recommended_i18n: {
      'en-US': [
        'Create a three-page financial dashboard with profit, revenue mix, and conditional formatting highlights',
      ],
    },
  },
  defaults: {
    model: { mode: 'auto' },
    permission: { mode: 'auto' },
    skills: { mode: 'auto', value: [] },
    mcps: { mode: 'auto', value: [] },
  },
  preferences: {
    last_model_id: null,
    last_permission_value: null,
    last_skill_ids: [],
    last_disabled_builtin_skill_ids: [],
    last_mcp_ids: [],
  },
};

vi.mock('swr', async () => {
  const actual = await vi.importActual<typeof import('swr')>('swr');
  return {
    ...actual,
    default: swrMock.useSWRMock,
    mutate: vi.fn(),
  };
});

import GuidPage from '@/renderer/pages/guid/GuidPage';

const guidInputCardProps = {
  input: 'Existing Guid draft\nCreate with /cron in OneWork',
  onInputChange: vi.fn(),
  onKeyDown: vi.fn(),
  onPaste: vi.fn(),
  onFocus: vi.fn(),
  onBlur: vi.fn(),
  placeholder: 'Message',
  isInputActive: false,
  isFileDragging: false,
  activeBorderColor: 'var(--color-primary-6)',
  inactiveBorderColor: 'var(--color-border-2)',
  activeShadow: 'none',
  dragHandlers: {},
  files: [],
  onRemoveFile: vi.fn(),
  actionRow: null,
  workspaceDir: '',
  onSelectWorkspace: vi.fn(),
  onClearWorkspace: vi.fn(),
};

describe('GuidPage', () => {
  beforeEach(() => {
    locationMock.state = null;
    capturedSceneGridProps.length = 0;
    sceneStartMock.mockReset();
    sceneEnableMock.mockReset().mockResolvedValue(undefined);
    modelSelectionMock.current_model = undefined;
    locationMock.key = 'guid-location';
    navigateMock.mockReset();
    swrMock.useSWRMock.mockReturnValue({ data: null });
    capturedGuidActionRowProps.length = 0;
    capturedAssistantSelectionAreaProps.length = 0;
    capturedGuidInputCardProps.length = 0;
    capturedGuidSendDeps.length = 0;
    useGuidAssistantSelectionMock.mockClear();
    resolveGuidAssistantDefaultsMock.mockReturnValue({
      disabledBuiltinSkillIds: [],
      skillIds: [],
      mcpIds: [],
    });
    modelSelectionMock.modelList = [];
    modelSelectionMock.setCurrentModel.mockReset();
    modelSelectionMock.resetCurrentModel.mockReset();
    agentSelectionMock.currentAgentModeOptions = [];
    agentSelectionMock.currentAcpCachedModelInfo = null;
    agentSelectionMock.selectedAssistantBackend = 'dream';
    agentSelectionMock.setSelectedAcpModel.mockReset();
    agentSelectionMock.setSelectedMode.mockReset();
    agentSelectionMock.assistants = [
      {
        id: 'bare-dream-engine',
        source: 'generated',
        name: 'Aion CLI',
        name_i18n: {},
        description_i18n: {},
        enabled: true,
        sort_order: 10,
        preset_agent_type: 'dream',
        enabled_skills: [],
        custom_skill_names: [],
        disabled_builtin_skills: [],
        context_i18n: {},
        prompts: [],
        prompts_i18n: {},
        models: [],
        agent_status: 'online',
        team_selectable: true,
        deletable: false,
      },
    ];
  });

  it.each(['cancel', 'confirm', 'retry'] as const)('handles %s on the scene tool confirmation', async (action) => {
    modelSelectionMock.current_model = {
      id: 'provider',
      use_model: 'model',
    } as import('@/common/config/storage').TProviderWithModel;
    const item = {} as SceneItem;
    sceneStartMock
      .mockRejectedValueOnce(new SceneDependencyUnavailableError(['one-browser'], [], []))
      .mockResolvedValueOnce('scene-conversation');
    const showError = vi.spyOn(Message, 'error').mockImplementation(() => () => {});
    if (action === 'retry') sceneEnableMock.mockRejectedValueOnce(new Error('offline'));
    render(<GuidPage />);
    await act(async () => {
      await (capturedSceneGridProps.at(-1)!.onOpenScene as (scene: SceneItem) => Promise<void>)(item);
    });

    expect(
      await screen.findByText(commonZh.scenes.enableToolsPrompt.replace('{{names}}', 'one-browser'))
    ).toBeInTheDocument();
    expect(sceneEnableMock).not.toHaveBeenCalled();
    if (action === 'cancel') {
      fireEvent.click(screen.getByRole('button', { name: 'common.cancel' }));
      expect(sceneEnableMock).not.toHaveBeenCalled();
      expect(navigateMock).not.toHaveBeenCalled();
      showError.mockRestore();
      return;
    }

    const confirm = () => fireEvent.click(screen.getByRole('button', { name: commonZh.scenes.enableAndOpen }));
    confirm();
    if (action === 'retry') {
      await waitFor(() => expect(screen.getByRole('button', { name: commonZh.scenes.enableAndOpen })).toBeEnabled());
      expect(sceneStartMock).toHaveBeenCalledTimes(1);
      expect(showError).toHaveBeenCalledWith('Could not enable the tools. Please try again.');
      expect(navigateMock).not.toHaveBeenCalled();
      confirm();
    }
    await waitFor(() => expect(navigateMock).toHaveBeenCalledWith('/conversation/scene-conversation'));
    expect(sceneEnableMock).toHaveBeenCalledWith(['one-browser']);
    expect(sceneStartMock.mock.calls[1][0]).toBe(item);
    showError.mockRestore();
  });

  it('keeps settings as a fallback for missing dependencies', async () => {
    modelSelectionMock.current_model = {
      id: 'provider',
      use_model: 'model',
    } as import('@/common/config/storage').TProviderWithModel;
    sceneStartMock.mockRejectedValue(new SceneDependencyUnavailableError(['one-browser'], [], ['one-work-assistant']));
    render(<GuidPage />);
    try {
      await act(async () => {
        await (capturedSceneGridProps.at(-1)!.onOpenScene as (scene: SceneItem) => Promise<void>)({} as SceneItem);
      });
      expect(
        await screen.findByText(commonZh.scenes.missingDependencies.replace('{{names}}', 'one-work-assistant'))
      ).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'common.goToSettings' }));
      await waitFor(() => expect(navigateMock).toHaveBeenCalledWith('/settings/skills'));
      expect(sceneEnableMock).not.toHaveBeenCalled();
    } finally {
      act(() => Modal.destroyAll());
    }
  });

  it.each([{ resetAssistant: true }, { resetAssistant: true, workspace: '/project' }, { focusComposer: true }])(
    'requests composer focus once for a new chat with %o',
    (state) => {
      locationMock.state = state;
      const { rerender } = render(<GuidPage />);
      expect(capturedGuidInputCardProps.at(-1)?.focusRequestKey).toBe('guid-location');
      locationMock.state = null;
      locationMock.key = 'consumed';
      rerender(<GuidPage />);
      expect(capturedGuidInputCardProps.at(-1)?.focusRequestKey).toBeUndefined();
    }
  );

  it('keeps the existing replace contract for ordinary Guid prefills', () => {
    locationMock.state = { prefillPrompt: 'Replace with this prompt' };
    guidInputMock.setInput.mockClear();
    guidInputMock.setFiles.mockClear();
    guidInputMock.setDir.mockClear();

    render(<GuidPage />);

    expect(guidInputMock.setInput).toHaveBeenCalledWith('Replace with this prompt');
    expect(guidInputMock.setFiles).toHaveBeenCalledWith([]);
    expect(guidInputMock.setDir).toHaveBeenCalledWith('');
    expect(capturedGuidInputCardProps.at(-1)?.focusRequestKey).toBeUndefined();
  });

  it('keeps the connected remote directory when a new chat resets the workspace', () => {
    window.remoteWorkspaceIdentity = { target: 'dev@remote.example', directory: '/remote/project' };
    guidInputMock.setDir.mockClear();
    try {
      render(<GuidPage />);
      expect(guidInputMock.setDir).toHaveBeenCalledWith('/remote/project');
      expect(guidInputMock.setDir).not.toHaveBeenCalledWith('');
    } finally {
      delete window.remoteWorkspaceIdentity;
    }
  });

  it('does not clear a newly entered draft when consuming the new-chat assistant reset flag', () => {
    locationMock.state = { resetAssistant: true };
    const { rerender } = render(<GuidPage />);
    expect(navigateMock).toHaveBeenCalled();
    guidInputMock.setInput.mockClear();
    guidInputMock.setFiles.mockClear();
    locationMock.state = null;
    locationMock.key = 'guid-reset-consumed';
    rerender(<GuidPage />);
    expect(guidInputMock.setInput).not.toHaveBeenCalled();
    expect(guidInputMock.setFiles).not.toHaveBeenCalled();
  });

  it('keeps replacing attachments supplied by an ordinary Guid prefill', () => {
    locationMock.state = {
      prefillPrompt: 'Replace prompt and attachments',
      prefillFiles: ['/tmp/one.png', '/tmp/two.png'],
    };
    guidInputMock.setFiles.mockClear();

    render(<GuidPage />);

    // Prefill attachments carry no source tag → seeded as `upload` refs.
    expect(guidInputMock.setFiles).toHaveBeenCalledWith([
      { kind: 'upload', path: '/tmp/one.png' },
      { kind: 'upload', path: '/tmp/two.png' },
    ]);
  });

  it('appends a draft-preserving prefill without clearing attachments or workspace', () => {
    locationMock.state = {
      prefillPrompt: 'Create with /cron in OneWork',
      preservePrefillDraft: true,
      focusPrefill: true,
      returnTo: 'conversation-sidebar',
    };
    guidInputMock.setInput.mockClear();
    guidInputMock.setFiles.mockClear();
    guidInputMock.setDir.mockClear();

    const { rerender, unmount } = render(<GuidPage />);

    const inputUpdater = guidInputMock.setInput.mock.calls[0]?.[0];
    expect(inputUpdater).toBeTypeOf('function');
    expect(inputUpdater('Existing Guid draft')).toBe('Existing Guid draft\nCreate with /cron in OneWork');
    expect(guidInputMock.setFiles).not.toHaveBeenCalled();
    expect(guidInputMock.setDir).not.toHaveBeenCalled();
    expect(capturedGuidInputCardProps.at(-1)?.focusRequestKey).toBe('guid-location');
    expect(navigateMock).toHaveBeenCalledWith('/guid', {
      replace: true,
      state: { returnTo: 'conversation-sidebar' },
    });

    locationMock.state = { returnTo: 'conversation-sidebar' };
    locationMock.key = 'guid-location-replaced';
    rerender(<GuidPage />);
    expect(guidInputMock.setInput).toHaveBeenCalledOnce();
    expect(guidInputMock.setDir).not.toHaveBeenCalled();

    unmount();
    guidInputMock.setInput.mockClear();
    render(<GuidPage />);
    expect(guidInputMock.setInput).toHaveBeenCalledWith('');
    expect(guidInputMock.setInput.mock.calls.some(([value]) => typeof value === 'function')).toBe(false);
  });

  it('removes a consumed preserved prefill even when no other navigation state remains', () => {
    locationMock.state = {
      prefillPrompt: 'Create with /cron in OneWork',
      preservePrefillDraft: true,
      focusPrefill: true,
    };

    render(<GuidPage />);

    expect(navigateMock).toHaveBeenCalledWith('/guid', { replace: true, state: null });
  });

  it('keeps a generic conversation heading and omits assistant-detail chrome on the home page', () => {
    render(<GuidPage />);

    expect(screen.queryByLabelText('common.back')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Assistant Details')).not.toBeInTheDocument();
    expect(screen.queryByTestId('guid-quick-actions')).not.toBeInTheDocument();
    expect(screen.getByText('conversation.welcome.title')).toBeInTheDocument();
    expect(screen.getByTestId('backend-selection-area')).toBeInTheDocument();
    const latestAssistantSelectionAreaProps = capturedAssistantSelectionAreaProps.at(-1);
    const latestGuidActionRowProps = capturedGuidActionRowProps.at(-1);
    const latestGuidInputCardProps = capturedGuidInputCardProps.at(-1);

    expect(capturedAssistantSelectionAreaProps.length).toBeGreaterThan(0);
    expect(latestAssistantSelectionAreaProps).not.toHaveProperty('is_presetAgent');
    expect(latestAssistantSelectionAreaProps).not.toHaveProperty('selectedAgentInfo');
    expect(capturedGuidActionRowProps.length).toBeGreaterThan(0);
    expect(latestGuidActionRowProps).not.toHaveProperty('hidePresetTag');
    expect(latestGuidActionRowProps).not.toHaveProperty('is_presetAgent');
    expect(latestGuidActionRowProps).not.toHaveProperty('selectedAgent');
    expect(latestGuidActionRowProps).not.toHaveProperty('selectedAgentInfo');
    expect(latestGuidActionRowProps).not.toHaveProperty('onClosePresetTag');
    expect(capturedGuidInputCardProps.length).toBeGreaterThan(0);
    expect(latestGuidInputCardProps).not.toHaveProperty('mentionOpen');
    expect(latestGuidInputCardProps).not.toHaveProperty('mentionSelectorBadge');
    expect(latestGuidInputCardProps).not.toHaveProperty('mentionDropdown');
  });

  it('ignores legacy selectedAgentKey navigation state when preselecting an assistant', () => {
    locationMock.state = {
      selectedAgentKey: 'bare:claude',
    };

    render(<GuidPage />);

    expect(useGuidAssistantSelectionMock).toHaveBeenCalledWith(
      expect.objectContaining({
        preselectAssistantId: undefined,
      })
    );
  });

  it('renders example prompts with wrapping text for long assistant suggestions', () => {
    agentSelectionMock.assistants = [
      {
        id: 'bare-dream-engine',
        source: 'generated',
        name: 'Aion CLI',
        name_i18n: {},
        description_i18n: {},
        enabled: true,
        sort_order: 10,
        preset_agent_type: 'dream',
        enabled_skills: [],
        custom_skill_names: [],
        disabled_builtin_skills: [],
        context_i18n: {},
        prompts: [],
        prompts_i18n: {
          'en-US': [
            'Create a three-page financial dashboard with profit, revenue mix, and conditional formatting highlights',
          ],
        },
        models: [],
        agent_status: 'online',
        team_selectable: true,
        deletable: false,
      },
    ];

    swrMock.useSWRMock.mockImplementation((key: string | null) => {
      if (key?.startsWith('guid.assistant.detail.')) {
        return {
          data: assistantDetailFixture,
        };
      }
      return { data: null };
    });

    render(<GuidPage />);

    const promptButton = screen.getByRole('button', {
      name: /Create a three-page financial dashboard with profit/i,
    });

    expect(promptButton.className).toContain('!whitespace-normal');
    expect(promptButton.className).toContain('!break-words');
  });

  it('falls back to default instruction prompts when the selected assistant has no recommendations', () => {
    render(<GuidPage />);

    expect(screen.getByRole('button', { name: 'guid.defaultPrompts.understand' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'guid.defaultPrompts.cleanup' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'guid.defaultPrompts.create' })).toBeInTheDocument();
  });

  it('does not seed skill defaults from the assistant list while detail is loading', async () => {
    agentSelectionMock.assistants = [
      {
        id: 'bare-dream-engine',
        source: 'generated',
        name: 'Aion CLI',
        name_i18n: {},
        description_i18n: {},
        enabled: true,
        sort_order: 10,
        preset_agent_type: 'dream',
        enabled_skills: ['stale-list-skill'],
        custom_skill_names: [],
        disabled_builtin_skills: ['stale-disabled-builtin'],
        context_i18n: {},
        prompts: [],
        prompts_i18n: {},
        models: [],
        agent_status: 'online',
        team_selectable: true,
        deletable: false,
      },
    ];
    swrMock.useSWRMock.mockReturnValue({ data: null });

    render(<GuidPage />);

    await vi.waitFor(() => {
      const latestDeps = capturedGuidSendDeps.at(-1);
      expect(latestDeps).toMatchObject({
        guidEnabledSkills: undefined,
        guidDisabledBuiltinSkills: undefined,
      });
    });
  });

  it('keeps the skill selected in the hub when assistant defaults arrive after navigation', async () => {
    locationMock.search = '?skill=weekly-report-generator';
    const { rerender } = render(<GuidPage />);
    locationMock.search = '';
    expect(capturedGuidSendDeps.at(-1)?.guidEnabledSkills).toEqual(['weekly-report-generator']);
    swrMock.useSWRMock.mockImplementation((key: string | null) =>
      key === PROVIDERS_SWR_KEY ? { data: [] } : { data: assistantDetailFixture }
    );
    resolveGuidAssistantDefaultsMock.mockReturnValue({
      disabledBuiltinSkillIds: ['other'],
      skillIds: ['officecli'],
      mcpIds: [],
    });
    rerender(<GuidPage />);
    expect(capturedGuidSendDeps.at(-1)).toMatchObject({
      guidEnabledSkills: ['officecli', 'weekly-report-generator'],
      guidDisabledBuiltinSkills: ['other'],
    });
    act(() =>
      (capturedGuidActionRowProps.at(-1)?.onToggleSkill as (name: string, auto: boolean) => void)(
        'weekly-report-generator',
        false
      )
    );
    expect(capturedGuidSendDeps.at(-1)?.guidEnabledSkills).toEqual(['officecli']);
  });

  it('applies an dream-engine assistant default model after provider models load', async () => {
    // A blanket mockReturnValue answers every useSWR call in the tree with
    // this one fixture -- harmless while GuidPage only had one useSWR
    // consumer, wrong now that useMediaComposer's provider list is a second
    // one keyed 'providers': it would hand the assistant-detail fixture to
    // listMediaModels, which can't iterate an object.
    swrMock.useSWRMock.mockImplementation((key: string | null) =>
      key === PROVIDERS_SWR_KEY ? { data: [] } : { data: assistantDetailFixture }
    );
    resolveGuidAssistantDefaultsMock.mockReturnValue({
      modelId: 'gpt-4.1',
      disabledBuiltinSkillIds: [],
      skillIds: [],
      mcpIds: [],
    });

    const { rerender } = render(<GuidPage />);

    expect(modelSelectionMock.setCurrentModel).not.toHaveBeenCalled();

    modelSelectionMock.modelList = [
      {
        id: 'provider-openai',
        name: 'OpenAI',
        models: ['gpt-4.1'],
        use_model: 'gpt-4o',
        enabled: true,
      },
    ];

    rerender(<GuidPage />);

    await vi.waitFor(() => {
      expect(modelSelectionMock.setCurrentModel).toHaveBeenCalledWith(
        expect.objectContaining({
          id: 'provider-openai',
          use_model: 'gpt-4.1',
        }),
        { persistPreference: false }
      );
    });
  });

  it('does not reapply assistant default model over a guid-page model selection', async () => {
    // See the mockImplementation note in the test above: a blanket
    // mockReturnValue would also hand this fixture to useMediaComposer's
    // 'providers' useSWR call.
    swrMock.useSWRMock.mockImplementation((key: string | null) =>
      key === PROVIDERS_SWR_KEY ? { data: [] } : { data: assistantDetailFixture }
    );
    resolveGuidAssistantDefaultsMock.mockReturnValue({
      modelId: 'default',
      disabledBuiltinSkillIds: [],
      skillIds: [],
      mcpIds: [],
    });
    agentSelectionMock.selectedAssistantBackend = 'claude';
    agentSelectionMock.currentAcpCachedModelInfo = {
      current_model_id: 'default',
      current_model_label: 'Default',
      available_models: [
        { id: 'default', label: 'Default' },
        { id: 'global.anthropic.claude-opus-4-8', label: 'Opus 4.8' },
      ],
    };

    const { rerender } = render(<GuidPage />);

    await vi.waitFor(() => {
      expect(agentSelectionMock.setSelectedAcpModel).toHaveBeenCalledWith('default', { persistPreference: false });
    });
    agentSelectionMock.setSelectedAcpModel.mockClear();

    const latestActionRowProps = capturedGuidActionRowProps.at(-1);
    const modelSelectorNode = latestActionRowProps?.modelSelectorNode as React.ReactElement<{
      setSelectedAcpModel: (model: string) => void;
    }>;
    const setSelectedAcpModel = modelSelectorNode.props.setSelectedAcpModel;
    setSelectedAcpModel('global.anthropic.claude-opus-4-8');

    expect(agentSelectionMock.setSelectedAcpModel).toHaveBeenCalledWith('global.anthropic.claude-opus-4-8', {
      persistPreference: false,
    });
    agentSelectionMock.setSelectedAcpModel.mockClear();

    agentSelectionMock.currentAcpCachedModelInfo = {
      current_model_id: 'default',
      current_model_label: 'Default',
      available_models: [
        { id: 'default', label: 'Default' },
        { id: 'global.anthropic.claude-opus-4-8', label: 'Opus 4.8' },
        { id: 'global.anthropic.claude-sonnet-4-8', label: 'Sonnet 4.8' },
      ],
    };
    rerender(<GuidPage />);

    expect(agentSelectionMock.setSelectedAcpModel).not.toHaveBeenCalledWith('default', {
      persistPreference: false,
    });
  });
});

describe('GuidInputCard prefill focus', () => {
  // These tests need the *real* GuidInputCard, and importing it cold drags in
  // Arco's Input, icon-park, FilePreview, UploadProgressBar, the workspace
  // footnote and i18n. Doing that inside the first `it` was measured at 9687ms
  // against the 10000ms default testTimeout — the test spent its whole budget
  // on a module import before asserting anything, so any extra CPU contention
  // from the full 444-file run tipped it into a timeout that surfaced as the
  // focus assertions failing. The import always resolves (it cannot hang, it is
  // just slow), so load it once up front under its own budget and leave the
  // tests measuring behaviour only.
  let GuidInputCard: typeof import('@/renderer/pages/guid/components/GuidInputCard').default;

  beforeAll(async () => {
    const actual = await vi.importActual<typeof import('@/renderer/pages/guid/components/GuidInputCard')>(
      '@/renderer/pages/guid/components/GuidInputCard'
    );
    GuidInputCard = actual.default;
  }, 120000);

  // Focus state is global to the document, so a test that fails part-way through
  // must not leave a focused element behind for the next one to trip over.
  const outsideTargets: HTMLButtonElement[] = [];

  const createOutsideTarget = () => {
    const target = document.createElement('button');
    document.body.append(target);
    outsideTargets.push(target);
    return target;
  };

  afterEach(() => {
    while (outsideTargets.length > 0) {
      outsideTargets.pop()?.remove();
    }
  });

  it('focuses an empty desktop composer again on each new chat', () => {
    const composer = (key?: string) => (
      <LayoutContext.Provider value={{ isMobile: false, siderCollapsed: false, setSiderCollapsed: vi.fn() }}>
        <GuidInputCard {...guidInputCardProps} input='' focusRequestKey={key} />
      </LayoutContext.Provider>
    );
    const { rerender } = render(composer('new-chat-1'));
    const textarea = screen.getByTestId('guid-input');
    expect(textarea).toHaveFocus();
    rerender(composer());
    expect(textarea).toHaveFocus();
    const button = createOutsideTarget();
    button.focus();
    rerender(composer('new-chat-2'));
    expect(textarea).toHaveFocus();
  });

  it('focuses a draft-preserving prefill on desktop', async () => {
    const originalDraft = 'Existing Guid draft';
    const { rerender } = render(
      <LayoutContext.Provider value={{ isMobile: false, siderCollapsed: false, setSiderCollapsed: vi.fn() }}>
        <GuidInputCard {...guidInputCardProps} input={originalDraft} focusRequestKey='desktop-prefill' />
      </LayoutContext.Provider>
    );

    const textarea = screen.getByTestId('guid-input');
    await waitFor(() => expect(textarea).toHaveFocus());
    expect((textarea as HTMLTextAreaElement).selectionStart).toBe(originalDraft.length);

    const outsideTarget = createOutsideTarget();
    outsideTarget.focus();
    rerender(
      <LayoutContext.Provider value={{ isMobile: false, siderCollapsed: false, setSiderCollapsed: vi.fn() }}>
        <GuidInputCard {...guidInputCardProps} focusRequestKey='desktop-prefill' />
      </LayoutContext.Provider>
    );
    await waitFor(() => expect(textarea).toHaveFocus());
    expect((textarea as HTMLTextAreaElement).selectionStart).toBe(guidInputCardProps.input.length);

    outsideTarget.focus();
    rerender(
      <LayoutContext.Provider value={{ isMobile: false, siderCollapsed: false, setSiderCollapsed: vi.fn() }}>
        <GuidInputCard {...guidInputCardProps} focusRequestKey='desktop-prefill' />
      </LayoutContext.Provider>
    );
    expect(outsideTarget).toHaveFocus();

    rerender(
      <LayoutContext.Provider value={{ isMobile: false, siderCollapsed: false, setSiderCollapsed: vi.fn() }}>
        <GuidInputCard {...guidInputCardProps} input={`${guidInputCardProps.input}!`} />
      </LayoutContext.Provider>
    );
    expect(outsideTarget).toHaveFocus();
  });

  it('does not force focus for a mobile prefill', () => {
    render(
      <LayoutContext.Provider value={{ isMobile: true, siderCollapsed: false, setSiderCollapsed: vi.fn() }}>
        <GuidInputCard {...guidInputCardProps} focusRequestKey='mobile-prefill' />
      </LayoutContext.Provider>
    );

    expect(screen.getByTestId('guid-input')).not.toHaveFocus();
  });

  it('does not focus without an explicit request key', () => {
    const outsideTarget = createOutsideTarget();
    outsideTarget.focus();

    render(
      <LayoutContext.Provider value={{ isMobile: false, siderCollapsed: false, setSiderCollapsed: vi.fn() }}>
        <GuidInputCard {...guidInputCardProps} />
      </LayoutContext.Provider>
    );

    expect(outsideTarget).toHaveFocus();
  });
});
