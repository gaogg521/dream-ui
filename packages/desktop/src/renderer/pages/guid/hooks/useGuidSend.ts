import { getAvailableModels } from '../utils/modelUtils';
import { autoEnabled, setAuto, pickChatModel } from '@/renderer/utils/model/autoChatModel';
/**
 * Copyright 2026 One Work
 */

import { ipcBridge } from '@/common';
import { type ChatFileRef, chatFileRefPath } from '@/common/types/chatFile';
import { baseName, splitReferenceInputs } from '@/common/media/referenceInputs';
import type { IProvider, IMcpServer, TProviderWithModel } from '@/common/config/storage';
import { toSessionMcpServer, withBuiltinMediaMcp } from '@/renderer/hooks/mcp/catalog';
import { emitter } from '@/renderer/utils/emitter';
import { updateWorkspaceTime } from '@/renderer/utils/workspace/workspaceHistory';
import { Message } from '@arco-design/web-react';
import { useCallback, useRef } from 'react';
import { type TFunction } from 'i18next';
import type { NavigateFunction } from 'react-router-dom';
import { mutate as swrMutate } from 'swr';
import { getConversationCreateErrorMessage } from '@/renderer/pages/conversation/utils/conversationCreateError';
import { useBridgeModelPrompt } from '@/renderer/hooks/agent/bridge/useBridgeModelPrompt';

/** Just the slice of `useMediaComposer` the welcome page needs. */
export type GuidMediaComposer = {
  mode: 'off' | 'image' | 'video';
  needsModel: boolean;
  submit: (
    prompt: string,
    workspaceDir?: string,
    inputUris?: string[],
    conversationIdOverride?: string
  ) => Promise<{ started: true } | { started: false; error?: string }>;
};

export type GuidSendDeps = {
  media?: GuidMediaComposer;
  // Input state
  input: string;
  setInput: React.Dispatch<React.SetStateAction<string>>;
  files: ChatFileRef[];
  setFiles: React.Dispatch<React.SetStateAction<ChatFileRef[]>>;
  dir: string;
  setDir: React.Dispatch<React.SetStateAction<string>>;
  setLoading: React.Dispatch<React.SetStateAction<boolean>>;
  loading: boolean;

  // Assistant state
  selectedAssistantId: string | null;
  selectedAssistantBackend: string;
  selectedBackendAvailable: boolean;
  /** agent_id the next conversation runs under — may differ from the
   * selected assistant's own default (see the Guid page backend switcher). */
  selectedBackendAgentId: string | null;
  selectedMode: string;
  selectedAcpModel: string | null;
  selectedThoughtLevelValue?: string;
  autoProviders?: IProvider[];
  current_model: TProviderWithModel | undefined;

  guidDisabledBuiltinSkills: string[] | undefined;
  guidEnabledSkills: string[] | undefined;
  assistantDefaultSkillIds?: string[];
  assistantDefaultDisabledBuiltinSkillIds?: string[];
  availableMcpServers: IMcpServer[];
  selectedMcpServerIds: string[] | undefined;
  assistantDefaultMcpIds?: string[];
  isGoogleAuth: boolean;

  // Mention state reset
  setMentionOpen: React.Dispatch<React.SetStateAction<boolean>>;
  setMentionQuery: React.Dispatch<React.SetStateAction<string | null>>;
  setMentionSelectorOpen: React.Dispatch<React.SetStateAction<boolean>>;
  setMentionActiveIndex: React.Dispatch<React.SetStateAction<number>>;

  // Navigation
  navigate: NavigateFunction;
  t: TFunction;
  localeKey: string;
};

export type GuidSendResult = {
  handleSend: () => Promise<void | false>;
  sendMessageHandler: () => void;
  isButtonDisabled: boolean;
};

/**
 * Hook that manages the send logic for ACP and Dream CLI conversations.
 */
export const useGuidSend = (deps: GuidSendDeps): GuidSendResult => {
  const {
    media,
    input,
    setInput,
    files,
    setFiles,
    dir,
    setDir,
    setLoading,
    loading,
    selectedAssistantId,
    selectedAssistantBackend,
    selectedBackendAvailable,
    selectedBackendAgentId,
    selectedMode,
    selectedAcpModel,
    selectedThoughtLevelValue,
    autoProviders,
    current_model,
    guidDisabledBuiltinSkills,
    guidEnabledSkills,
    assistantDefaultSkillIds,
    assistantDefaultDisabledBuiltinSkillIds,
    availableMcpServers,
    selectedMcpServerIds,
    assistantDefaultMcpIds,
    setMentionOpen,
    setMentionQuery,
    setMentionSelectorOpen,
    setMentionActiveIndex,
    navigate,
    t,
    localeKey,
  } = deps;
  const sendingRef = useRef(false);
  const offerBridgeModel = useBridgeModelPrompt({ navigate, t });

  const handleSend = useCallback(async (): Promise<void | false> => {
    if (!selectedAssistantId) {
      return false;
    }
    if (!selectedBackendAvailable) {
      Message.warning(t('conversation.agentError.codes.USER_AGENT_NOT_INSTALLED.title'));
      return false;
    }

    const isCustomWorkspace = !!dir;
    const finalWorkspace = dir || '';

    // Only an explicit one-shot shortcut bypasses the agent. Send natural
    // language requests through the normal turn, including all attachments.
    if (media && media.mode !== 'off') {
      if (media.needsModel) {
        Message.warning(t('conversation.mediaModeNoModel'));
        return false;
      }
      if (!current_model) {
        Message.warning(t('conversation.noModelConfigured'));
        return false;
      }
      const conversation = await ipcBridge.conversation.create.invoke({
        type: 'dream',
        name: input,
        model: current_model,
        extra: {
          workspace: finalWorkspace,
          custom_workspace: isCustomWorkspace,
          selected_mcp_server_ids: [],
          selected_session_mcp_servers: [],
        },
      });
      if (!conversation?.id) {
        Message.error(t('conversation.createFailed'));
        return false;
      }
      if (isCustomWorkspace) updateWorkspaceTime(finalWorkspace);
      emitter.emit('chat.history.refresh');

      const { images, rejected } = splitReferenceInputs(files.map(chatFileRefPath));
      if (rejected.length) {
        Message.warning(t('conversation.mediaModeNonImageIgnored', { files: rejected.map(baseName).join('、') }));
      }
      // Use the workspace the backend actually assigned, not the (possibly
      // empty) one the user picked: with no project selected `finalWorkspace`
      // is '' and the job would fall back to the app's own directory, putting
      // the result somewhere no one would look for it.
      const jobWorkspace = conversation.extra?.workspace || finalWorkspace || undefined;
      const started = await media.submit(input, jobWorkspace, images, conversation.id);
      if (started.started === false) {
        Message.error(t('conversation.mediaModeStartFailed', { reason: started.error ?? '' }));
        return false;
      }
      await navigate(`/conversation/${conversation.id}`);
      return;
    }

    const assistantConversationId = selectedAssistantId;
    const assistantBackend = selectedAssistantBackend;
    const enabled_skills_to_send = guidEnabledSkills ?? assistantDefaultSkillIds;
    const excludeBuiltinSkills = guidDisabledBuiltinSkills ?? assistantDefaultDisabledBuiltinSkillIds;
    const selectedAllMcpServerIds = selectedMcpServerIds ?? [];
    const selectedMcpServerIdSet = new Set(selectedAllMcpServerIds);
    const selectedUserMcpServerIds = availableMcpServers
      .filter((server) => selectedMcpServerIdSet.has(server.id) && server.builtin !== true)
      .map((server) => server.id);
    const selectedAllSessionMcpServers = availableMcpServers
      .filter((server) => selectedMcpServerIdSet.has(server.id))
      .map((server) => toSessionMcpServer(server));
    const selectedSessionMcpServers = availableMcpServers
      .filter((server) => selectedMcpServerIdSet.has(server.id) && server.builtin === true)
      .map((server) => toSessionMcpServer(server));
    const defaultSelectedMcpServerIds = assistantDefaultMcpIds;
    const defaultSelectedUserMcpServerIds = availableMcpServers
      .filter((server) => (defaultSelectedMcpServerIds ?? []).includes(server.id) && server.builtin !== true)
      .map((server) => server.id);
    const assistantOverrideMcpIds =
      selectedMcpServerIds !== undefined ? selectedAllMcpServerIds : defaultSelectedMcpServerIds;
    const selectedUserMcpServerIdsToSend =
      selectedMcpServerIds !== undefined ? selectedUserMcpServerIds : defaultSelectedUserMcpServerIds;
    // Include the media tool even when only unrelated servers were picked.
    const selectedSessionMcpServersToSend = withBuiltinMediaMcp(
      selectedMcpServerIds !== undefined
        ? selectedAllSessionMcpServers
        : availableMcpServers
            .filter((server) => (defaultSelectedMcpServerIds ?? []).includes(server.id))
            .map((server) => toSessionMcpServer(server)),
      availableMcpServers
    );

    // `current_model` is the dream provider selection and means nothing to a
    // CLI agent, which owns its own model list. Used as a blanket fallback it
    // leaked into the FIRST turn of every CLI conversation: before the agent's
    // catalog has been probed the two preceding options are empty, so a brand
    // new Antigravity conversation started with e.g. `gemini-3.1-pro-preview`
    // — a provider model agy has never heard of — and the turn failed with
    // USER_LLM_PROVIDER_MODEL_NOT_FOUND. Once the catalog lands the second
    // option wins, which is why it only ever reproduced on first use.
    //
    // Omitting it lets the agent start on its own default, which is what a user
    // who has not picked a model means. The cron dialog already gates the same
    // value this way (`resolvedBackend !== 'dream' → undefined`).
    //
    // The cached `current_model_id` is NOT a fallback for the same reason, and it
    // used to defeat the very intent described above. It is whatever the LAST
    // session of this agent wrote back, so an unpicked conversation inherited a
    // stranger's choice: for claude that was usually its `default` row, which
    // PINS the account default and overrides the user's own ANTHROPIC_MODEL — so
    // the app ran a different model than `claude` in a terminal did, and the
    // picker contradicted itself (the row promised one model, the session used
    // another). Omit it: no pick means no override, and the agent resolves the
    // model from the user's own config.
    const bridge = await offerBridgeModel(assistantBackend, {
      providerId: current_model?.id,
      model: current_model?.use_model,
    });
    if (bridge === 'stop') return false;

    const assistantOverrideModel =
      selectedAcpModel || (assistantBackend === 'dream' ? current_model?.use_model : undefined) || undefined;
    // A model picked from the agent's own list does not exist on a bridge that
    // was set up a moment ago.
    const assistantOverrides = {
      model: bridge === 'bridged' ? undefined : assistantOverrideModel,
      permission: selectedMode || undefined,
      thought_level: selectedThoughtLevelValue || undefined,
      skill_ids: enabled_skills_to_send,
      disabled_builtin_skill_ids: excludeBuiltinSkills,
      mcp_ids: assistantOverrideMcpIds,
      // Lets a persona (e.g. an imported one) run under any installed
      // backend rather than being locked to its own default agent_id.
      agent_id: selectedBackendAgentId || undefined,
    };

    if (assistantBackend === 'dream') {
      if (!current_model) {
        Message.warning(t('conversation.noModelConfigured'));
        return false;
      }
      try {
        const automatic = autoEnabled('new:' + assistantConversationId);
        const choice = automatic
          ? pickChatModel(autoProviders ?? [], getAvailableModels, current_model, input, files)
          : undefined;
        if (automatic && !choice) {
          Message.warning(t('conversation.noModelConfigured'));
          return false;
        }
        const initialModel = choice ? { ...choice.provider, use_model: choice.name } : current_model;
        const conversation = await ipcBridge.conversation.create.invoke({
          name: input,
          model: initialModel,
          assistant: {
            id: assistantConversationId,
            locale: localeKey,
            conversation_overrides: automatic
              ? { ...assistantOverrides, model: initialModel.use_model }
              : assistantOverrides,
          },
          extra: {
            default_files: files.map(chatFileRefPath),
            workspace: finalWorkspace,
            custom_workspace: isCustomWorkspace,
            selected_mcp_server_ids: selectedUserMcpServerIdsToSend,
            selected_session_mcp_servers: selectedSessionMcpServersToSend,
          },
        });

        if (!conversation || !conversation.id) {
          Message.error(t('conversation.createFailed'));
          return false;
        }

        if (isCustomWorkspace) {
          updateWorkspaceTime(finalWorkspace);
        }

        if (assistantConversationId) {
          await Promise.all([
            swrMutate(`guid.assistant.detail.${assistantConversationId}.${localeKey}`),
            swrMutate('assistants.list'),
          ]);
        }

        emitter.emit('chat.history.refresh');

        if (automatic) setAuto(conversation.id, true);
        const initialMessage = {
          input,
          files: files.length > 0 ? files : undefined,
        };
        sessionStorage.setItem(`one_initial_message_${conversation.id}`, JSON.stringify(initialMessage));

        await navigate(`/conversation/${conversation.id}`);
      } catch (error: unknown) {
        console.error('Failed to create Aion CLI conversation:', error);
        throw error;
      }
      return;
    }

    try {
      const conversation = await ipcBridge.conversation.create.invoke({
        name: input,
        assistant: {
          id: assistantConversationId,
          locale: localeKey,
          conversation_overrides: assistantOverrides,
        },
        extra: {
          workspace: finalWorkspace,
          custom_workspace: isCustomWorkspace,
          default_files: files.map(chatFileRefPath),
          selected_mcp_server_ids: selectedUserMcpServerIdsToSend,
          selected_session_mcp_servers:
            selectedMcpServerIds !== undefined
              ? withBuiltinMediaMcp(selectedSessionMcpServers, availableMcpServers)
              : selectedSessionMcpServersToSend,
        },
      });
      if (!conversation || !conversation.id) {
        console.error('Failed to create ACP conversation - conversation object is null or missing id');
        return false;
      }

      if (isCustomWorkspace) {
        updateWorkspaceTime(finalWorkspace);
      }

      if (assistantConversationId) {
        await Promise.all([
          swrMutate(`guid.assistant.detail.${assistantConversationId}.${localeKey}`),
          swrMutate('assistants.list'),
        ]);
      }

      emitter.emit('chat.history.refresh');

      const initialMessage = {
        input,
        files: files.length > 0 ? files : undefined,
      };
      sessionStorage.setItem(`acp_initial_message_${conversation.id}`, JSON.stringify(initialMessage));

      await navigate(`/conversation/${conversation.id}`);
    } catch (error: unknown) {
      console.error('Failed to create ACP conversation:', error);
      throw error;
    }
  }, [
    // `media` carries the live mode; without it here the callback keeps the
    // first render's composer and every send looks like plain chat.
    media,
    offerBridgeModel,
    input,
    files,
    dir,
    selectedAssistantId,
    selectedAssistantBackend,
    selectedBackendAvailable,
    selectedBackendAgentId,
    selectedMode,
    selectedAcpModel,
    selectedThoughtLevelValue,
    autoProviders,
    current_model,
    guidDisabledBuiltinSkills,
    guidEnabledSkills,
    assistantDefaultSkillIds,
    assistantDefaultDisabledBuiltinSkillIds,
    availableMcpServers,
    selectedMcpServerIds,
    assistantDefaultMcpIds,
    navigate,
    t,
    localeKey,
  ]);

  const sendMessageHandler = useCallback(() => {
    if (loading || sendingRef.current) return;
    sendingRef.current = true;
    setLoading(true);
    handleSend()
      .then((sent) => {
        if (sent === false) return;
        setInput('');
        setMentionOpen(false);
        setMentionQuery(null);
        setMentionSelectorOpen(false);
        setMentionActiveIndex(0);
        setFiles([]);
        setDir(window.remoteWorkspaceIdentity?.directory ?? '');
      })
      .catch((error) => {
        console.error('Failed to send message:', error);
        Message.error(getConversationCreateErrorMessage(error, t));
      })
      .finally(() => {
        sendingRef.current = false;
        setLoading(false);
      });
  }, [
    loading,
    handleSend,
    setLoading,
    setInput,
    setMentionOpen,
    setMentionQuery,
    setMentionSelectorOpen,
    setMentionActiveIndex,
    setFiles,
    setDir,
    t,
  ]);

  // Calculate button disabled state
  const isButtonDisabled =
    loading || (!input.trim() && files.length === 0) || !selectedAssistantId || !selectedBackendAvailable;

  return {
    handleSend,
    sendMessageHandler,
    isButtonDisabled,
  };
};
