/**
 * Copyright 2026 One Work
 */

import {
  getEnterpriseConnectionScope,
  getEnterpriseSession,
  isEnterpriseModeEnabled,
} from '@/common/adapter/enterpriseMode';
import { ipcBridge } from '@/common';
import { buildGuidSlashCommands } from '@/common/chat/slash/guidSlashCommands';
import type { SlashCommandItem } from '@/common/chat/slash/types';
import type { IMcpServer, TProviderWithModel } from '@/common/config/storage';
import { resolveLocaleKey } from '@/common/utils';
import type { AssistantDetail } from '@/common/types/agent/assistantTypes';

import { useInputFocusRing } from '@/renderer/hooks/chat/useInputFocusRing';
import {
  appendPromptToDraft,
  requestConversationSendBoxFiles,
  requestConversationSendBoxPrefill,
} from '@/renderer/hooks/chat/useSendBoxDraft';
import { getFuzzyMatchIndices, useSlashCommandController } from '@/renderer/hooks/chat/useSlashCommandController';
import { openExternalUrl } from '@/renderer/utils/platform';
import SlashCommandMenu, { type SlashCommandMenuItem } from '@/renderer/components/chat/SlashCommandMenu';
import BackendSelectionArea from './components/BackendSelectionArea';
import { useAssistantOrder } from '@/renderer/hooks/assistant/useAssistantOrder';
import GuidActionRow from './components/GuidActionRow';
import MediaModeControl from '@/renderer/components/media/MediaModeControl';
import { useMediaComposer } from '@/renderer/hooks/media/useMediaComposer';
import { useProvidersQuery } from '@/renderer/hooks/agent/useModelProviderList';
import GuidAuthorTip from './components/GuidAuthorTip';
import GuidInputCard from './components/GuidInputCard';
import SceneGrid from '@/renderer/components/scenes/SceneGrid';
import {
  enableSceneTools,
  SceneDependencyUnavailableError,
  startSceneConversation,
} from '@/renderer/utils/scenes/sceneChat';
import type { SceneItem } from '@/renderer/utils/scenes/sceneItem';
import { emitter } from '@/renderer/utils/emitter';
import GuidModelSelector from './components/GuidModelSelector';
import TrialModelBanner from './components/TrialModelBanner';
import { useGuidAssistantSelection } from './hooks/useGuidAssistantSelection';
import { useGuidInput } from './hooks/useGuidInput';
import { useGuidModelSelection } from './hooks/useGuidModelSelection';
import { useGuidSend } from './hooks/useGuidSend';
import { useTypewriterPlaceholder } from './hooks/useTypewriterPlaceholder';
import { ensureBackendMcpCatalog } from '@/renderer/hooks/mcp/catalog';
import { useMarketplacePersonas } from '@/renderer/hooks/assistant/useMarketplacePersonas';
import { refreshManagedAgentCatalogAndAssistants } from '@/renderer/hooks/agent/useManagedAgents';
import { resolveGuidAssistantDefaults } from './utils/assistantDefaults';
import SpeechInputButton from '@/renderer/components/chat/SpeechInputButton';
import { chatFileRefPath, uploadFileRef } from '@/common/types/chatFile';
import { useOpenFileSelector } from '@/renderer/hooks/file/useOpenFileSelector';
import { appendSpeechTranscript } from '@/renderer/hooks/system/useSpeechInput';
import { useLiveTranscriptInsertion } from '@/renderer/hooks/system/useLiveTranscriptInsertion';
import { ArrowRightUp } from '@icon-park/react';
import { Button, ConfigProvider, Message, Modal } from '@arco-design/web-react';
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation, useNavigate } from 'react-router-dom';
import useSWR from 'swr';
import styles from './index.module.css';

type GuidNavigationState = {
  resetAssistant?: boolean;
  selectedAssistantId?: string;
  prefillPrompt?: string;
  prefillFiles?: string[];
  /** Already-uploaded files to attach to a blank draft (no prompt needed), e.g. from the library. */
  attachFiles?: string[];
  /** Open this scene right away (the scenes tab's start button). */
  openSceneKey?: string;
  preservePrefillDraft?: boolean;
  focusPrefill?: boolean;
  focusComposer?: boolean;
  workspace?: string;
  [key: string]: unknown;
};

/** Example prompts shown under the composer. */
const MAX_EXAMPLE_PROMPTS = 4;

/** How long to wait for the assistant's saved defaults before going on with the provisional model. */
const MODEL_SETTLE_TIMEOUT_MS = 3000;

const GuidPage: React.FC = () => {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const location = useLocation();
  const guidContainerRef = useRef<HTMLDivElement>(null);
  const { activeBorderColor, inactiveBorderColor, activeShadow } = useInputFocusRing();

  const localeKey = resolveLocaleKey(i18n.language);

  // --- Skills state ---
  // Skill metadata comes from the database-backed catalog. Built-in auto-inject
  // skills default checked; the rest are opt-in per conversation or pre-checked
  // by assistant defaults.
  const [allSkills, setAllSkills] = useState<
    Array<{
      name: string;
      description: string;
      isAuto: boolean;
      display_name?: string;
      icon_file?: string;
      source?: string;
    }>
  >([]);
  const [guidDisabledBuiltinSkills, setGuidDisabledBuiltinSkills] = useState<string[] | undefined>(undefined);
  const [guidEnabledSkills, setGuidEnabledSkills] = useState<string[] | undefined>(undefined);
  const requestedSkillRef = useRef<string | null>(null);
  const [availableMcpServers, setAvailableMcpServers] = useState<IMcpServer[]>([]);
  const [sceneDependency, setSceneDependency] = useState<{
    scene: SceneItem;
    error: SceneDependencyUnavailableError;
  } | null>(null);
  const [enablingSceneTools, setEnablingSceneTools] = useState(false);
  const enablingSceneToolsRef = useRef(false);
  const [guidSelectedMcpServerIds, setGuidSelectedMcpServerIds] = useState<string[] | undefined>(undefined);

  useEffect(() => {
    ipcBridge.fs.listAvailableSkills
      .invoke()
      .then((availableSkills) => {
        setAllSkills(
          availableSkills.map((s) => ({
            name: s.name,
            description: s.description,
            isAuto: s.source === 'builtin' && s.is_auto_inject,
            display_name: s.display_name,
            icon_file: s.icon_file,
            source: s.source,
          }))
        );
      })
      .catch(() => setAllSkills([]));
  }, []);

  useEffect(() => {
    void ensureBackendMcpCatalog()
      .then(({ allServers }) => {
        setAvailableMcpServers(allServers);
      })
      .catch((error) => {
        console.error('[GuidPage] Failed to load MCP catalog:', error);
        setAvailableMcpServers([]);
      });
  }, []);

  const handleToggleSkill = useCallback((skillName: string, isAuto: boolean) => {
    if (requestedSkillRef.current === skillName) requestedSkillRef.current = null;
    if (isAuto) {
      setGuidDisabledBuiltinSkills((prev) => {
        const list = prev ?? [];
        return list.includes(skillName) ? list.filter((s) => s !== skillName) : [...list, skillName];
      });
    } else {
      setGuidEnabledSkills((prev) => {
        const list = prev ?? [];
        return list.includes(skillName) ? list.filter((s) => s !== skillName) : [...list, skillName];
      });
    }
  }, []);

  const handleToggleMcpServer = useCallback((serverId: string) => {
    setGuidSelectedMcpServerIds((prev) => {
      const current = prev ?? [];
      return current.includes(serverId) ? current.filter((id) => id !== serverId) : [...current, serverId];
    });
  }, []);

  // --- Hooks ---
  // Only dream uses this provider-based model picker now (Gemini runs as a
  // regular ACP backend with its own model selector).
  const modelSelection = useGuidModelSelection('dream');
  const sceneModelSelection = useGuidModelSelection('dream', 'guid.sceneLastPickedModelKey');
  const { assistantOrder } = useAssistantOrder();

  const navState = location.state as GuidNavigationState | null;
  const focusComposerRequested = navState?.focusComposer === true;
  const resetAssistantRequested = navState?.resetAssistant === true;
  const preselectAssistantId = navState?.selectedAssistantId;
  const agentSelection = useGuidAssistantSelection({
    resetAssistant: resetAssistantRequested,
    preselectAssistantId,
    locationKey: location.key,
  });

  const guidInput = useGuidInput({
    locationState: location.state as { workspace?: string } | null,
  });
  // The `/open` builtin + attach picker browse the backend machine's filesystem
  // (native dialog / server-fs) → `local` refs, not uploads.
  const { onSlashBuiltinCommand } = useOpenFileSelector({
    onFilesSelected: guidInput.handleFilesPicked,
  });
  // Display/remove lanes stay path-based; the ref kind is carried only by the
  // send path (useGuidSend).
  const displayFilePaths = useMemo(() => guidInput.files.map(chatFileRefPath), [guidInput.files]);

  const resetMentionOpen = useCallback<React.Dispatch<React.SetStateAction<boolean>>>(() => {}, []);
  const resetMentionQuery = useCallback<React.Dispatch<React.SetStateAction<string | null>>>(() => {}, []);
  const resetMentionActiveIndex = useCallback<React.Dispatch<React.SetStateAction<number>>>(() => {}, []);

  const selectedAssistantId = agentSelection.selectedAssistantId;
  const hasSelectedAssistant = selectedAssistantId !== null;
  // Bare CLIs now live only in the backend switcher above, not mixed into
  // the persona pill list.
  const personaAssistants = useMemo(
    () => agentSelection.assistants.filter((assistant) => assistant.source !== 'generated'),
    [agentSelection.assistants]
  );
  const { data: selectedAssistantDetail } = useSWR(
    selectedAssistantId ? `guid.assistant.detail.${selectedAssistantId}.${localeKey}` : null,
    async (): Promise<AssistantDetail | null> =>
      ipcBridge.assistants.get
        .invoke({ id: selectedAssistantId!, locale: localeKey })
        .catch((_error: unknown): AssistantDetail | null => null)
  );
  const resolvedAssistantDefaults = useMemo(
    () => resolveGuidAssistantDefaults(selectedAssistantDetail),
    [selectedAssistantDetail]
  );
  /**
   * "Use this skill" from the Skills Marketplace arrives as `/guid?skill=<name>`.
   *
   * Seeded by MERGING into the assistant's defaults rather than replacing
   * them: `guidEnabledSkills` is the full enabled set, so assigning just the
   * requested name would silently switch off every skill the assistant
   * normally starts with. Remember the choice while the assistant details
   * load, even after consuming the URL parameter.
   */
  useEffect(() => {
    const requested = new URLSearchParams(location.search).get('skill');
    if (!requested) return;
    requestedSkillRef.current = requested;
    setGuidDisabledBuiltinSkills((current) => current?.filter((name) => name !== requested));
    setGuidEnabledSkills((current) => {
      const base = current ?? resolvedAssistantDefaults.skillIds ?? [];
      return base.includes(requested) ? base : [...base, requested];
    });
    navigate(location.pathname, { replace: true });
  }, [location.search, location.pathname, navigate, resolvedAssistantDefaults.skillIds]);

  const selectedSkillNames = useMemo(() => {
    const disabledBuiltinSkillSet = new Set(
      guidDisabledBuiltinSkills ?? resolvedAssistantDefaults.disabledBuiltinSkillIds
    );
    const enabledSkillSet = new Set(guidEnabledSkills ?? resolvedAssistantDefaults.skillIds);

    return allSkills
      .filter((skill) => (skill.isAuto ? !disabledBuiltinSkillSet.has(skill.name) : enabledSkillSet.has(skill.name)))
      .map((skill) => skill.name);
  }, [
    allSkills,
    guidDisabledBuiltinSkills,
    guidEnabledSkills,
    resolvedAssistantDefaults.disabledBuiltinSkillIds,
    resolvedAssistantDefaults.skillIds,
  ]);
  const skillDescriptionByName = useMemo(
    () => new Map(allSkills.map((skill) => [skill.name, skill.description])),
    [allSkills]
  );
  const guidBuiltinSlashCommands = useMemo<SlashCommandItem[]>(
    () => [
      {
        name: 'open',
        description: t('conversation.workspace.addFile', { defaultValue: 'Add File' }),
        kind: 'builtin',
        source: 'builtin',
      },
    ],
    [t]
  );
  const guidSlashCommands = useMemo(
    () =>
      buildGuidSlashCommands({
        builtinCommands: guidBuiltinSlashCommands,
        agentCommands: agentSelection.currentAgentAvailableCommands,
        selectedSkills: selectedSkillNames,
        descriptionByName: skillDescriptionByName,
        skillFallbackDescription: t('conversation.skills.slashHint', { defaultValue: 'Skill' }),
      }),
    [
      agentSelection.currentAgentAvailableCommands,
      guidBuiltinSlashCommands,
      selectedSkillNames,
      skillDescriptionByName,
      t,
    ]
  );
  const slashController = useSlashCommandController({
    input: guidInput.input,
    commands: guidSlashCommands,
    onExecuteBuiltin: (name) => {
      onSlashBuiltinCommand(name);
      guidInput.setInput('');
    },
    onSelectTemplate: (name) => {
      guidInput.setInput(`/${name} `);
    },
  });
  const slashMenuItems = useMemo<SlashCommandMenuItem[]>(
    () =>
      slashController.filteredCommands.map((command) => ({
        key: command.name,
        label: `/${command.name}`,
        description: command.description,
        badge: command.hint,
        highlightIndices: slashController.query
          ? getFuzzyMatchIndices(command.name, slashController.query)?.map((index) => index + 1)
          : undefined,
      })),
    [slashController.filteredCommands, slashController.query]
  );

  // Media generation from the welcome page: there is no conversation yet, so
  // the composer runs unbound and `handleSend` passes the freshly created id to
  // `submit`. Starting a job with no conversation would attach it to a
  // workspace instead, which is exactly the "it ended up somewhere else"
  // failure the job-belongs-to-a-conversation rule exists to prevent.
  const { data: mediaProviders } = useProvidersQuery();
  const mediaComposer = useMediaComposer(undefined, mediaProviders);

  const send = useGuidSend({
    media: mediaComposer,
    // Input state
    input: guidInput.input,
    setInput: guidInput.setInput,
    files: guidInput.files,
    setFiles: guidInput.setFiles,
    dir: guidInput.dir,
    setDir: guidInput.setDir,
    setLoading: guidInput.setLoading,
    loading: guidInput.loading,

    // Agent state
    selectedAssistantId: agentSelection.selectedAssistantId,
    selectedAssistantBackend: agentSelection.selectedAssistantBackend,
    selectedBackendAvailable: agentSelection.selectedBackendAvailable,
    selectedBackendAgentId: agentSelection.selectedBackendAgentId,
    selectedMode: agentSelection.selectedMode,
    selectedAcpModel: agentSelection.selectedAcpModel,
    selectedThoughtLevelValue: agentSelection.selectedThoughtLevelValue,
    autoProviders: modelSelection.modelList,
    current_model: modelSelection.current_model,

    guidDisabledBuiltinSkills,
    guidEnabledSkills,
    assistantDefaultSkillIds: resolvedAssistantDefaults.skillIds,
    assistantDefaultDisabledBuiltinSkillIds: resolvedAssistantDefaults.disabledBuiltinSkillIds,
    availableMcpServers,
    selectedMcpServerIds: guidSelectedMcpServerIds,
    assistantDefaultMcpIds: resolvedAssistantDefaults.mcpIds,
    isGoogleAuth: modelSelection.isGoogleAuth,

    // Mention state reset
    setMentionOpen: resetMentionOpen,
    setMentionQuery: resetMentionQuery,
    setMentionSelectorOpen: resetMentionOpen,
    setMentionActiveIndex: resetMentionActiveIndex,

    // Navigation
    navigate,
    t,
    localeKey,
  });

  // --- Coordinated handlers (depend on multiple hooks) ---
  const handleInputChange = useCallback(
    (value: string) => {
      guidInput.setInput(value);
    },
    [guidInput.setInput]
  );

  const handleInputKeyDown = useCallback(
    (event: React.KeyboardEvent) => {
      if (slashController.onKeyDown(event)) {
        return;
      }

      if (event.key === 'Enter' && !event.shiftKey) {
        event.preventDefault();
        if (!guidInput.input.trim() && guidInput.files.length === 0) return;
        send.sendMessageHandler();
      }
    },
    [guidInput.files.length, guidInput.input, send.sendMessageHandler, slashController]
  );

  const handleSelectAssistant = useCallback(
    (assistantId: string) => {
      agentSelection.setSelectedAssistantId(assistantId);
    },
    [agentSelection.setSelectedAssistantId]
  );

  // "Summon more experts" in the "+" menu's expert picker — jump straight to
  // the marketplace tab rather than the assistants page's default "Mine" tab.
  const handleBrowseMoreExperts = useCallback(() => {
    navigate('/settings/assistants', { state: { initialTab: 'marketplace' } });
  }, [navigate]);

  // The "+" menu's expert picker searches the full marketplace catalog (not
  // just already-installed assistants) — see GuidExpertPickerGrid for why.
  const { personas: marketplacePersonas, install: installMarketplacePersona } = useMarketplacePersonas();

  const handleInstallAndSelectPersona = useCallback(
    (assistantId: string) => {
      void installMarketplacePersona(assistantId)
        .then(() => refreshManagedAgentCatalogAndAssistants())
        .then(() => {
          agentSelection.setSelectedAssistantId(assistantId);
        })
        .catch((error) => {
          console.error('[Guid] Failed to install marketplace persona from expert picker:', error);
        });
    },
    [installMarketplacePersona, agentSelection]
  );

  // A bare-CLI assistant (source === 'generated') is the "no persona
  // layered on top" state — only show the selected-persona chip and expose
  // "clear" when something more specific than that is actually selected.
  const selectedPersona =
    agentSelection.selectedAssistant && agentSelection.selectedAssistant.source !== 'generated'
      ? agentSelection.selectedAssistant
      : null;

  const handleClearPersona = useCallback(() => {
    const bareCliAssistant = agentSelection.assistants.find(
      (assistant) => assistant.source === 'generated' && assistant.agent_id === agentSelection.selectedBackendAgentId
    );
    if (bareCliAssistant) {
      agentSelection.setSelectedAssistantId(bareCliAssistant.id);
    }
  }, [agentSelection]);

  const handleSelectBackend = useCallback(
    (agentId: string) => {
      agentSelection.setSelectedBackendAgentId(agentId);
      // No persona selected (bare-CLI mode): switching backends here used to
      // mean switching *which* bare CLI is selected outright, before personas
      // and backends were split into independent controls. Keep that — the
      // selected assistant's identity (name/avatar) should stay consistent
      // with the backend it's actually running on when there's no persona
      // layered on top of it.
      if (!agentSelection.selectedAssistant || agentSelection.selectedAssistant.source === 'generated') {
        const bareCliAssistant = agentSelection.assistants.find(
          (assistant) => assistant.source === 'generated' && assistant.agent_id === agentId
        );
        if (bareCliAssistant) {
          agentSelection.setSelectedAssistantId(bareCliAssistant.id);
        }
      }
    },
    [agentSelection]
  );

  // Typewriter placeholder
  const typewriterPlaceholder = useTypewriterPlaceholder(t('conversation.welcome.placeholder'));
  const selectedAssistantRecord = useMemo(() => {
    if (!selectedAssistantId) return undefined;
    const selectedId = agentSelection.selectedAssistantId;
    const strippedId = selectedId.replace(/^builtin-/, '');
    const candidates = new Set([selectedId, `builtin-${strippedId}`, strippedId]);
    return agentSelection.assistants.find((item) => candidates.has(item.id));
  }, [agentSelection.assistants, selectedAssistantId, agentSelection.selectedAssistantId]);
  const selectedAssistantPrompts = useMemo(() => {
    if (!selectedAssistantId) return [];
    const resolvedPrompts =
      selectedAssistantDetail?.prompts.recommended_i18n?.[localeKey] ||
      selectedAssistantDetail?.prompts.recommended_i18n?.['en-US'] ||
      selectedAssistantDetail?.prompts.recommended ||
      selectedAssistantRecord?.prompts_i18n?.[localeKey] ||
      selectedAssistantRecord?.prompts_i18n?.['en-US'] ||
      selectedAssistantRecord?.prompts ||
      [];

    if (resolvedPrompts.length > 0) {
      return resolvedPrompts;
    }

    return [t('guid.defaultPrompts.understand'), t('guid.defaultPrompts.cleanup'), t('guid.defaultPrompts.create')];
  }, [localeKey, selectedAssistantDetail, selectedAssistantRecord, selectedAssistantId, t]);

  // Sync disabledBuiltinSkills + enabledSkills from assistant detail defaults.
  useEffect(() => {
    const requested = requestedSkillRef.current;
    if (!selectedAssistantId || !selectedAssistantDetail) {
      setGuidDisabledBuiltinSkills(undefined);
      setGuidEnabledSkills(requested ? [requested] : undefined);
      return;
    }

    const resolvedDefaults = resolveGuidAssistantDefaults(selectedAssistantDetail);
    setGuidDisabledBuiltinSkills(resolvedDefaults.disabledBuiltinSkillIds.filter((name) => name !== requested));
    const skills = resolvedDefaults.skillIds;
    setGuidEnabledSkills(requested && !skills.includes(requested) ? [...skills, requested] : skills);
  }, [selectedAssistantDetail, selectedAssistantId]);

  const appliedAssistantDefaultsKeyRef = useRef<string | null>(null);
  // The assistant whose saved defaults (model, mode, ...) have finished being applied. Until then
  // `modelSelection.current_model` is only the provisional first provider.
  const [defaultsAppliedForAssistant, setDefaultsAppliedForAssistant] = useState<string | null>(null);
  // Give up waiting for the assistant list/detail after a moment, so a slow or failing load can
  // never keep something that waits on the model from ever running.
  const [modelSettleTimedOut, setModelSettleTimedOut] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => setModelSettleTimedOut(true), MODEL_SETTLE_TIMEOUT_MS);
    return () => window.clearTimeout(timer);
  }, []);
  const modelSettled =
    modelSettleTimedOut ||
    (agentSelection.assistants.length > 0 &&
      selectedAssistantId !== null &&
      (selectedAssistantDetail === null || defaultsAppliedForAssistant === selectedAssistantId));
  const manualModelSelectionAssistantRef = useRef<string | null>(null);
  const manualThoughtLevelSelectionAssistantRef = useRef<string | null>(null);
  useEffect(() => {
    if (!selectedAssistantId || !selectedAssistantDetail) {
      appliedAssistantDefaultsKeyRef.current = null;
      manualModelSelectionAssistantRef.current = null;
      manualThoughtLevelSelectionAssistantRef.current = null;
      return;
    }

    const signature = JSON.stringify({
      assistantId: selectedAssistantId,
      backend: agentSelection.selectedAssistantBackend,
      defaults: selectedAssistantDetail.defaults,
      preferences: {
        last_model_id: selectedAssistantDetail.preferences.last_model_id,
        last_permission_value: selectedAssistantDetail.preferences.last_permission_value,
        last_thought_level_value: selectedAssistantDetail.preferences.last_thought_level_value,
        last_mcp_ids: selectedAssistantDetail.preferences.last_mcp_ids,
      },
      availableModels: {
        acp: agentSelection.currentAcpCachedModelInfo?.available_models.map((model) => model.id) ?? [],
        dream: modelSelection.modelList.map((provider) => ({
          id: provider.id,
          models: provider.models,
        })),
      },
      availableModes: agentSelection.currentAgentModeOptions.map((mode) => mode.value),
      availableThoughtLevels: agentSelection.currentThoughtLevelOption?.options.map((option) => option.value) ?? [],
    });
    if (appliedAssistantDefaultsKeyRef.current === signature) {
      return;
    }
    appliedAssistantDefaultsKeyRef.current = signature;

    const applyAssistantDefaults = async () => {
      const resolvedDefaults = resolveGuidAssistantDefaults(selectedAssistantDetail);
      const effectiveBackend = agentSelection.selectedAssistantBackend;
      const shouldApplyDefaultModel = manualModelSelectionAssistantRef.current !== selectedAssistantId;
      const shouldApplyDefaultThoughtLevel = manualThoughtLevelSelectionAssistantRef.current !== selectedAssistantId;

      if (shouldApplyDefaultModel && effectiveBackend === 'dream') {
        if (resolvedDefaults.modelId) {
          const matchedProvider = modelSelection.modelList.find((provider) =>
            provider.models.includes(resolvedDefaults.modelId!)
          );
          if (matchedProvider) {
            await modelSelection.setCurrentModel(
              {
                ...matchedProvider,
                use_model: resolvedDefaults.modelId,
              },
              { persistPreference: false }
            );
          }
        } else {
          await modelSelection.resetCurrentModel({ persistPreference: false });
        }
      } else if (shouldApplyDefaultModel && resolvedDefaults.modelId) {
        const availableModelIds = new Set(agentSelection.currentAcpCachedModelInfo?.available_models.map((m) => m.id));
        agentSelection.setSelectedAcpModel(
          availableModelIds.size === 0 || availableModelIds.has(resolvedDefaults.modelId)
            ? resolvedDefaults.modelId
            : null,
          { persistPreference: false }
        );
      } else if (shouldApplyDefaultModel) {
        agentSelection.setSelectedAcpModel(null, { persistPreference: false });
      }

      if (resolvedDefaults.permissionMode) {
        const availableModeIds = new Set(agentSelection.currentAgentModeOptions.map((mode) => mode.value));
        if (availableModeIds.size === 0 || availableModeIds.has(resolvedDefaults.permissionMode)) {
          agentSelection.setSelectedMode(resolvedDefaults.permissionMode, { persistPreference: false });
        } else {
          const fallbackMode = agentSelection.currentAgentModeOptions[0]?.value;
          if (fallbackMode) {
            agentSelection.setSelectedMode(fallbackMode, { persistPreference: false });
          }
        }
      }
      if (shouldApplyDefaultThoughtLevel && agentSelection.currentThoughtLevelOption) {
        const availableThoughtLevelValues = new Set(
          agentSelection.currentThoughtLevelOption.options.map((option) => option.value)
        );
        if (resolvedDefaults.thoughtLevel && availableThoughtLevelValues.has(resolvedDefaults.thoughtLevel)) {
          agentSelection.setSelectedThoughtLevelValue(resolvedDefaults.thoughtLevel, { persistPreference: false });
        } else {
          const fallbackThoughtLevel =
            agentSelection.currentThoughtLevelOption.currentValue ||
            agentSelection.currentThoughtLevelOption.options[0]?.value ||
            '';
          agentSelection.setSelectedThoughtLevelValue(fallbackThoughtLevel, { persistPreference: false });
        }
      }
      setGuidSelectedMcpServerIds(resolvedDefaults.mcpIds);
    };

    void applyAssistantDefaults()
      .catch((error) => {
        console.error('[GuidPage] Failed to apply assistant defaults:', error);
      })
      .finally(() => setDefaultsAppliedForAssistant(selectedAssistantId));
  }, [
    agentSelection.currentAcpCachedModelInfo?.available_models,
    agentSelection.currentAgentModeOptions,
    agentSelection.currentThoughtLevelOption,
    agentSelection.selectedAssistantBackend,
    agentSelection.setSelectedAcpModel,
    agentSelection.setSelectedMode,
    agentSelection.setSelectedThoughtLevelValue,
    modelSelection.modelList,
    modelSelection.resetCurrentModel,
    modelSelection.setCurrentModel,
    selectedAssistantId,
    selectedAssistantDetail,
  ]);

  const setGuidSelectedMode = useCallback(
    (mode: React.SetStateAction<string>) => {
      agentSelection.setSelectedMode(mode, { persistPreference: !hasSelectedAssistant });
    },
    [agentSelection, hasSelectedAssistant]
  );
  const setGuidSelectedAcpModel = useCallback(
    (model: React.SetStateAction<string | null>) => {
      manualModelSelectionAssistantRef.current = selectedAssistantId;
      agentSelection.setSelectedAcpModel(model, { persistPreference: !hasSelectedAssistant });
    },
    [agentSelection, hasSelectedAssistant, selectedAssistantId]
  );
  const setGuidSelectedThoughtLevel = useCallback(
    (value: string) => {
      manualThoughtLevelSelectionAssistantRef.current = selectedAssistantId;
      agentSelection.setSelectedThoughtLevelValue(value, { persistPreference: !hasSelectedAssistant });
    },
    [agentSelection, hasSelectedAssistant, selectedAssistantId]
  );
  const setGuidCurrentModel = useCallback(
    (model: TProviderWithModel) => {
      manualModelSelectionAssistantRef.current = selectedAssistantId;
      return modelSelection.setCurrentModel(model, { persistPreference: !hasSelectedAssistant });
    },
    [hasSelectedAssistant, modelSelection, selectedAssistantId]
  );

  // Reset guid-local UI state before paint so same-route navigations do not
  // briefly show the previous draft or preset assistant layout. When a caller
  // navigates here with a `prefillPrompt` (e.g. "Create via chat" from the
  // scheduled tasks page), seed the input with it instead of clearing.
  //
  // The prefill is consumed once per navigation: a ref keyed on location.key
  // guards against re-seeding if the user later clears the input and returns to
  // this history entry (e.g. via back navigation), which would otherwise revive
  // the prompt from the still-present location.state.
  const consumedPrefillKeyRef = useRef<string | null>(null);
  // When a "via chat" navigation also pins an assistant (selectedAssistantId),
  // the assistant-selection cleanup effect below fires a state-clearing
  // replace() that churns location.key. That second pass has no prefillPrompt
  // and would otherwise wipe the freshly seeded input. This flag lets exactly
  // one such follow-up pass skip the clear, preserving the seeded prompt.
  const skipNextClearRef = useRef(false);
  useLayoutEffect(() => {
    const prefillState = location.state as GuidNavigationState | null;
    const prefillPrompt = prefillState?.prefillPrompt;
    const prefillFiles = [...(prefillState?.prefillFiles ?? []), ...(prefillState?.attachFiles ?? [])];
    const preserveCurrentDraft = Boolean(prefillState?.preservePrefillDraft || skipNextClearRef.current);
    if ((prefillPrompt || prefillFiles.length > 0) && consumedPrefillKeyRef.current !== location.key) {
      // Consume prompt + optional attachments (e.g. bug-report screenshots) once.
      consumedPrefillKeyRef.current = location.key;
      skipNextClearRef.current = true;
      if (prefillState?.preservePrefillDraft && prefillPrompt) {
        guidInput.setInput((draft) => appendPromptToDraft(draft, prefillPrompt));
      } else {
        guidInput.setInput(prefillPrompt ?? '');
        // Prefill attachments (e.g. "via chat" screenshots) arrive as bare paths
        // with no source tag; treat them as uploads to preserve prior behavior.
        guidInput.setFiles(prefillFiles.length > 0 ? prefillFiles.map(uploadFileRef) : []);
      }
    } else if (skipNextClearRef.current) {
      // This pass is the state-clearing replace() right after a prefill — keep
      // the seeded input instead of clearing it.
      skipNextClearRef.current = false;
    } else {
      guidInput.setInput('');
      guidInput.setFiles([]);
    }
    guidInput.setLoading(false);
    if (!preserveCurrentDraft && !(location.state as { workspace?: string } | null)?.workspace) {
      guidInput.setDir(window.remoteWorkspaceIdentity?.directory ?? '');
    }
  }, [guidInput.setDir, guidInput.setFiles, guidInput.setInput, guidInput.setLoading, location.key, location.state]);

  // A draft-preserving prefill is an action, not durable navigation state.
  // Strip it after consumption so browser history or a remount cannot replay it.
  useEffect(() => {
    const prefillState = location.state as GuidNavigationState | null;
    if (!prefillState?.preservePrefillDraft || !prefillState.prefillPrompt) return;

    const {
      prefillPrompt: _prefillPrompt,
      prefillFiles: _prefillFiles,
      preservePrefillDraft: _preservePrefillDraft,
      focusPrefill: _focusPrefill,
      ...remainingState
    } = prefillState;
    navigate(`${location.pathname}${location.search}${location.hash}`, {
      replace: true,
      state: Object.keys(remainingState).length > 0 ? remainingState : null,
    });
  }, [location.hash, location.pathname, location.search, location.state, navigate]);

  // Clear resetAssistant from location.state after the hook has consumed it,
  // so that re-renders don't re-trigger the reset logic.
  //
  // Must go through React Router's navigate — raw window.history.replaceState
  // with `location.pathname` would write the HashRouter virtual path (e.g.
  // '/guid') into the browser's real URL and strip the leading '#'. On the
  // next hard reload, the browser would then request '/guid' directly from
  // the dev server (which has no SPA fallback) and 404.
  useEffect(() => {
    if (!resetAssistantRequested && !preselectAssistantId && !focusComposerRequested) return;
    // Consuming navigation flags is not a second new-chat action. Keep any
    // draft entered while the assistant selection was settling.
    skipNextClearRef.current = true;
    navigate(`${location.pathname}${location.search}${location.hash}`, { replace: true, state: null });
  }, [
    resetAssistantRequested,
    preselectAssistantId,
    focusComposerRequested,
    location.pathname,
    location.search,
    location.hash,
    navigate,
  ]);

  // Agents that use configured model providers instead of ACP probe-based models.
  // Only dream now — Gemini runs as a regular ACP backend with ACP-cached models.
  const PROVIDER_BASED_AGENTS = new Set(['dream']);
  const isGeminiMode = PROVIDER_BASED_AGENTS.has(agentSelection.selectedAssistantBackend);

  // Build the mention dropdown node
  // Build the model selector node
  const modelSelectorNode = (
    <GuidModelSelector
      autoScope={
        agentSelection.selectedAssistantBackend === 'dream' ? 'new:' + agentSelection.selectedAssistantId : undefined
      }
      isGeminiMode={isGeminiMode}
      modelList={modelSelection.modelList}
      current_model={modelSelection.current_model}
      setCurrentModel={setGuidCurrentModel}
      currentAcpCachedModelInfo={agentSelection.currentAcpCachedModelInfo}
      selectedAcpModel={agentSelection.selectedAcpModel}
      setSelectedAcpModel={setGuidSelectedAcpModel}
      thoughtLevelOption={isGeminiMode ? null : agentSelection.currentThoughtLevelOption}
      onThoughtLevelSelect={setGuidSelectedThoughtLevel}
      backend={agentSelection.selectedAssistantBackend}
    />
  );

  const handleSpeechTranscript = useCallback(
    (transcript: string) => {
      guidInput.setInput((prev) => appendSpeechTranscript(prev, transcript));
    },
    [guidInput.setInput]
  );
  const { handleLiveTranscript } = useLiveTranscriptInsertion(guidInput.setInput);

  // Build the action row
  const actionRowNode = (
    <GuidActionRow
      files={displayFilePaths}
      onFilesUploaded={guidInput.handleFilesUploaded}
      onFilesPicked={guidInput.handleFilesPicked}
      modelSelectorNode={modelSelectorNode}
      /* Lets the row drop the chat model selector while generating — see
         `showModelSelector` there for why the two must not show together. */
      mediaActions={mediaComposer.actions}
      mediaActive={mediaComposer.mode !== 'off'}
      referenceOnly={mediaComposer.mode !== 'off'}
      mediaControlNode={
        <MediaModeControl
          mode={mediaComposer.mode}
          onModeChange={mediaComposer.changeMode}
          model={mediaComposer.model}
          providerId={mediaComposer.providerId}
          models={mediaComposer.models}
          onModelChange={mediaComposer.chooseModel}
          spec={mediaComposer.spec}
          params={mediaComposer.params}
          onParamsChange={mediaComposer.setParams}
        />
      }
      isGeminiMode={isGeminiMode}
      modelList={modelSelection.modelList}
      current_model={modelSelection.current_model}
      setCurrentModel={setGuidCurrentModel}
      currentAcpCachedModelInfo={agentSelection.currentAcpCachedModelInfo}
      selectedAcpModel={agentSelection.selectedAcpModel}
      setSelectedAcpModel={setGuidSelectedAcpModel}
      thoughtLevelOption={isGeminiMode ? null : agentSelection.currentThoughtLevelOption}
      onThoughtLevelSelect={setGuidSelectedThoughtLevel}
      modeBackend={agentSelection.selectedAssistantBackend}
      selectedMode={agentSelection.selectedMode}
      dynamicModes={agentSelection.currentAgentModeOptions}
      onModeSelect={setGuidSelectedMode}
      allSkills={allSkills}
      disabledBuiltinSkills={guidDisabledBuiltinSkills ?? []}
      enabledSkills={guidEnabledSkills ?? []}
      onToggleSkill={handleToggleSkill}
      mcpServers={availableMcpServers}
      selectedMcpServerIds={guidSelectedMcpServerIds ?? []}
      onToggleMcpServer={handleToggleMcpServer}
      personaAssistants={personaAssistants}
      marketplacePersonas={marketplacePersonas}
      selectedAssistantId={agentSelection.selectedAssistantId}
      selectedPersona={selectedPersona}
      localeKey={localeKey}
      onSelectAssistant={handleSelectAssistant}
      onInstallAndSelectPersona={handleInstallAndSelectPersona}
      onBrowseMoreExperts={handleBrowseMoreExperts}
      onClearPersona={handleClearPersona}
      speechInputNode={
        <SpeechInputButton onLiveTranscript={handleLiveTranscript} onTranscript={handleSpeechTranscript} />
      }
      loading={guidInput.loading}
      isButtonDisabled={send.isButtonDisabled}
      onSend={send.sendMessageHandler}
    />
  );
  const slashCommandMenuNode = slashController.isOpen ? (
    <SlashCommandMenu
      title={t('messages.slash.title', { defaultValue: 'Commands' })}
      hint={t('messages.slash.hint', { defaultValue: 'Type / to open command menu' })}
      items={slashMenuItems}
      activeIndex={slashController.activeIndex}
      loading={false}
      onHoverItem={slashController.setActiveIndex}
      onSelectItem={(item) => {
        const targetIndex = slashController.filteredCommands.findIndex((command) => command.name === item.key);
        if (targetIndex >= 0) {
          slashController.onSelectByIndex(targetIndex);
        }
      }}
      emptyText={t('messages.slash.empty', { defaultValue: 'No commands found' })}
    />
  ) : null;

  // A scene opens straight into a conversation that carries its prompt and
  // skills; the member types the task there, as with a company employee.
  const sceneModel = sceneModelSelection.current_model;
  const handleOpenScene = useCallback(
    async (scene: SceneItem) => {
      if (!sceneModel) {
        Message.warning(t('conversation.noModelConfigured'));
        await navigate('/settings/model');
        return;
      }
      try {
        const conversationId = await startSceneConversation(scene, sceneModel, guidInput.dir);
        if (!conversationId) {
          Message.error(t('common.scenes.openFailed'));
          return;
        }
        emitter.emit('chat.history.refresh');
        // What was already typed or attached on this page goes with the person into the
        // scene instead of being thrown away by the navigation. It lands in the send box
        // as a draft; nothing is sent on their behalf.
        const draft = guidInput.input.trim();
        if (draft) requestConversationSendBoxPrefill(conversationId, draft);
        requestConversationSendBoxFiles(conversationId, displayFilePaths);
        await navigate(`/conversation/${conversationId}`);
      } catch (error) {
        console.error('[GuidPage] Failed to open a scene conversation:', error);
        if (error instanceof SceneDependencyUnavailableError) {
          setSceneDependency({ scene, error });
          return;
        }
        Message.error(
          t(
            isEnterpriseModeEnabled() &&
              getEnterpriseSession() &&
              error instanceof Error &&
              error.message.includes('MCP_LIMIT_EXCEEDED')
              ? 'settings.mcpQuotaReplace'
              : error instanceof Error && error.message.includes('SCENE_DEPENDENCY_UNAVAILABLE')
                ? 'common.scenes.dependenciesUnavailable'
                : 'common.scenes.openFailed'
          )
        );
      }
    },
    [navigate, sceneModel, guidInput.dir, guidInput.input, displayFilePaths, t]
  );

  const sceneDependencyError = sceneDependency?.error;
  const hasMissingSceneDependencies = Boolean(
    sceneDependencyError?.missingTools.length || sceneDependencyError?.missingSkills.length
  );
  const canEnableSceneTools = Boolean(sceneDependencyError?.disabledTools.length && !hasMissingSceneDependencies);

  const handleSceneDependencyConfirm = async () => {
    if (!sceneDependency || enablingSceneToolsRef.current) return;
    const { scene, error } = sceneDependency;
    const scope = getEnterpriseConnectionScope();
    if (!canEnableSceneTools) {
      setSceneDependency(null);
      await navigate(error.missingTools.length ? '/settings/mcp' : '/settings/skills');
      return;
    }

    enablingSceneToolsRef.current = true;
    setEnablingSceneTools(true);
    try {
      await enableSceneTools(error.disabledTools);
      setSceneDependency(null);
      if (getEnterpriseConnectionScope() === scope) await handleOpenScene(scene);
    } catch (enableError) {
      console.error('[GuidPage] Failed to enable scene tools:', enableError);
      Message.error(
        t('common.scenes.enableToolsFailed', { defaultValue: 'Could not enable the tools. Please try again.' })
      );
    } finally {
      enablingSceneToolsRef.current = false;
      setEnablingSceneTools(false);
    }
  };

  // Making a scene happens on the scenes tab, which opens its editor for `new`.
  const handleCreateScene = useCallback(() => {
    void navigate('/settings/super-assistant?tab=scenes&new=1');
  }, [navigate]);

  return (
    <ConfigProvider getPopupContainer={() => guidContainerRef.current || document.body}>
      {sceneDependencyError && (
        <Modal
          visible
          maskClosable={false}
          title={
            canEnableSceneTools
              ? t('common.scenes.enableToolsTitle', { defaultValue: 'Enable scene tools?' })
              : t('common.scenes.dependenciesTitle')
          }
          okText={
            canEnableSceneTools
              ? t('common.scenes.enableAndOpen', { defaultValue: 'Enable and open' })
              : t('common.goToSettings')
          }
          cancelText={t('common.cancel')}
          confirmLoading={enablingSceneTools}
          closable={!enablingSceneTools}
          escToExit={!enablingSceneTools}
          cancelButtonProps={{ disabled: enablingSceneTools }}
          onCancel={() => {
            if (!enablingSceneToolsRef.current) setSceneDependency(null);
          }}
          onOk={() => void handleSceneDependencyConfirm()}
        >
          <div className='flex flex-col gap-12px'>
            {canEnableSceneTools && (
              <p>
                {t('common.scenes.enableToolsPrompt', {
                  names: sceneDependencyError.disabledTools.join(', '),
                  defaultValue:
                    'This scene needs these tools, which are turned off: {{names}}. Confirm to enable them and open the scene.',
                })}
              </p>
            )}
            {hasMissingSceneDependencies && (
              <p>
                {t('common.scenes.missingDependencies', {
                  names: [...sceneDependencyError.missingTools, ...sceneDependencyError.missingSkills].join(', '),
                })}
              </p>
            )}
          </div>
        </Modal>
      )}
      <div className={styles.guidViewport}>
        <div ref={guidContainerRef} className={styles.guidContainer}>
          <div className={styles.guidLayout}>
            <div className={styles.heroHeader}>
              <p className={styles.heroTitle}>{t('conversation.welcome.title')}</p>
            </div>

            <BackendSelectionArea
              assistants={agentSelection.assistants}
              selectedBackendAgentId={agentSelection.selectedBackendAgentId}
              localeKey={localeKey}
              onSelectBackend={handleSelectBackend}
              preferredOrder={assistantOrder}
            />

            <GuidInputCard
              focusRequestKey={
                resetAssistantRequested || focusComposerRequested || (navState?.focusPrefill && navState.prefillPrompt)
                  ? location.key
                  : undefined
              }
              input={guidInput.input}
              onInputChange={handleInputChange}
              onKeyDown={handleInputKeyDown}
              onPaste={guidInput.onPaste}
              onFocus={guidInput.handleTextareaFocus}
              onBlur={guidInput.handleTextareaBlur}
              placeholder={typewriterPlaceholder || t('conversation.welcome.placeholder')}
              isInputActive={guidInput.isInputFocused}
              isFileDragging={guidInput.isFileDragging}
              activeBorderColor={activeBorderColor}
              inactiveBorderColor={inactiveBorderColor}
              activeShadow={activeShadow}
              dragHandlers={guidInput.dragHandlers}
              files={displayFilePaths}
              onRemoveFile={guidInput.handleRemoveFile}
              actionRow={actionRowNode}
              slashCommandMenu={slashCommandMenuNode}
              workspaceDir={guidInput.dir}
              onSelectWorkspace={(dir) => guidInput.setDir(dir)}
              onClearWorkspace={() => guidInput.setDir('')}
            />

            <SceneGrid
              onOpenScene={handleOpenScene}
              onCreateScene={handleCreateScene}
              workspaceDir={guidInput.dir}
              agentNote={isGeminiMode ? undefined : t('common.scenes.usesDefaultEngine')}
              modelSelector={
                <GuidModelSelector
                  isGeminiMode
                  backend='dream'
                  modelList={sceneModelSelection.modelList}
                  current_model={sceneModel}
                  setCurrentModel={(model) => sceneModelSelection.setCurrentModel(model, { persistPreference: true })}
                  currentAcpCachedModelInfo={null}
                  selectedAcpModel={null}
                  setSelectedAcpModel={setGuidSelectedAcpModel}
                />
              }
              // Wait for initial selection/catalog loading before opening a scene from another page.
              autoOpenKey={
                sceneModel && modelSettled
                  ? ((location.state as GuidNavigationState | null)?.openSceneKey ?? undefined)
                  : undefined
              }
            />

            {selectedAssistantPrompts.length > 0 ? (
              <div className='mt-40px w-full animate-fade-in ps-20px'>
                <div className={`${styles.assistantPromptHint} mb-6px text-start`}>
                  {t('guid.promptExamplesHint', { defaultValue: 'Try these example prompts:' })}
                </div>
                {/* Two to a row (one when the column is narrow): four prompts take two rows, not four. */}
                <div
                  className='grid gap-x-16px gap-y-4px'
                  style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 280px), 1fr))' }}
                >
                  {selectedAssistantPrompts.slice(0, MAX_EXAMPLE_PROMPTS).map((prompt, index) => (
                    <Button
                      key={`${index}-${prompt}`}
                      type='text'
                      className='group !h-auto !w-full !border-none !bg-transparent !px-0 !py-6px !text-start !text-12.5px !text-t-secondary !whitespace-normal !break-words transition-colors hover:!bg-transparent hover:!text-t-primary'
                      onClick={() => {
                        guidInput.setInput(prompt);
                        guidInput.handleTextareaFocus();
                      }}
                    >
                      <span>{prompt}</span>
                      <ArrowRightUp
                        theme='outline'
                        size='13'
                        className='ms-6px inline-flex flex-shrink-0 align-[-1px] text-t-primary opacity-0 transition-opacity group-hover:opacity-100'
                      />
                    </Button>
                  ))}
                </div>
              </div>
            ) : null}
          </div>
          {/* Outside the content column on purpose. It is a standing promotion,
            not part of the hero → agent → composer flow, and pinning it to the
            corner keeps that flow uninterrupted. Visibility is decided inside
            the component: it hides once any provider already serves the free
            models, and a dismissal sticks across launches. */}
          {isGeminiMode ? <TrialModelBanner providers={mediaProviders} /> : null}
        </div>
        <GuidAuthorTip />
      </div>
    </ConfigProvider>
  );
};

export default GuidPage;
