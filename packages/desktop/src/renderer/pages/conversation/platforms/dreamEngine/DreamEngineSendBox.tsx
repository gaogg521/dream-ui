import { autoId, autoEnabled, useAuto, setAuto, pickChatModel } from '@/renderer/utils/model/autoChatModel';
/**
 * Copyright 2026 One Work
 */

import { ipcBridge } from '@/common';
import { withBackgroundCollaboration } from '@/common/chat/backgroundCollaboration';
import { TEAM_MODE_ENABLED } from '@/common/config/constants';
import type { IConversationMcpStatus } from '@/common/config/storage';
import { modelKindLabelOf } from '@/common/utils/modelCapabilities';
import MediaModeControl from '@/renderer/components/media/MediaModeControl';
import { recordUserQuestion } from '@/renderer/utils/enterprise/questionSync';
import {
  expandSecureAttachments,
  hasSecureAttachment,
} from '@/renderer/utils/enterprise/secureExport/secureAttachments';
import { useMediaComposer } from '@/renderer/hooks/media/useMediaComposer';
import { fetchProviders, useProvidersQuery } from '@/renderer/hooks/agent/useModelProviderList';
import AgentModeSelector from '@/renderer/components/agent/AgentModeSelector';
import ContextUsageIndicator from '@/renderer/components/agent/ContextUsageIndicator';
import EnterpriseSceneContext from '@/renderer/components/enterprise/EnterpriseSceneContext';
import SceneStarters from '@/renderer/components/scenes/SceneStarters';
import ModelKindTag from '@/renderer/components/settings/ModelKindTag';
import CommandQueuePanel from '@/renderer/components/chat/CommandQueuePanel';
import { resolveExtensionAssetUrl } from '@/renderer/utils/platform';
import useSWR from 'swr';
import MobileActionSheet, {
  type MobileActionSheetEntry,
  type MobileActionSheetOption,
  useAttachEntry,
} from '@/renderer/components/chat/MobileActionSheet';
import SendBox from '@/renderer/components/chat/SendBox';
import type { SessionAtMenuItem } from '@/renderer/components/chat/SessionAtMenu';
import ThoughtDisplay from '@/renderer/components/chat/ThoughtDisplay';
import { useTerminalApprovalWait } from '@/renderer/hooks/chat/useTerminalApprovalWait';
import ExternalReachNotice from '@/renderer/pages/conversation/components/ExternalReachNotice';
import FileAttachButton from '@/renderer/components/media/FileAttachButton';
import FilePreview from '@/renderer/components/media/FilePreview';
import HorizontalFileList from '@/renderer/components/media/HorizontalFileList';
import { classifyConfigSetError, useAcpConfigOptions } from '@/renderer/hooks/agent/useAcpConfigOptions';
import { useConversationContextSafe } from '@/renderer/hooks/context/ConversationContext';
import { useConversationHistoryContextSafe } from '@/renderer/hooks/context/ConversationHistoryContext';
import { useLayoutContext } from '@/renderer/hooks/context/LayoutContext';
import { useAutoTitle } from '@/renderer/hooks/chat/useAutoTitle';
import { getSendBoxDraftHook, type FileOrFolderItem } from '@/renderer/hooks/chat/useSendBoxDraft';
import { createSetUploadFile, useSendBoxFiles } from '@/renderer/hooks/chat/useSendBoxFiles';
import { useSlashCommands } from '@/renderer/hooks/chat/useSlashCommands';
import { useOpenFileSelector } from '@/renderer/hooks/file/useOpenFileSelector';
import { useLatestRef } from '@/renderer/hooks/ui/useLatestRef';
import {
  useConversationCommandQueue,
  type ConversationCommandQueueItem,
} from '@/renderer/pages/conversation/platforms/useConversationCommandQueue';
import { useConversationRuntimeView } from '@/renderer/pages/conversation/runtime/useConversationRuntimeView';
import { useConfig } from '@/renderer/hooks/config/useConfig';
import { getConversationRuntimeWorkspaceErrorMessage } from '@/renderer/pages/conversation/utils/conversationCreateError';
import { getChatSurfaceWidthClass } from '@/renderer/pages/conversation/utils/chatSurfaceWidth';
import { ensureConversationRuntime } from '@/renderer/pages/conversation/utils/ensureConversationRuntime';
import { usePreviewContext } from '@/renderer/pages/conversation/Preview';
import { useTeamPermission } from '@/renderer/pages/team/hooks/TeamPermissionContext';
import type { TeamSendBoxRuntime } from '@/renderer/pages/team/components/teamSendRuntime';
import { allSupportedExts } from '@/renderer/services/FileService';
import { iconColors } from '@/renderer/styles/colors';
import { emitter, useAddEventListener } from '@/renderer/utils/emitter';
import { type ChatFileRef, isChatFileRef, uploadFileRef } from '@/common/types/chatFile';
import { localSelectionItems, mergeFileSelectionItems } from '@/renderer/utils/file/fileSelection';
import { collectChatFileRefs, splitChatFileRefs } from '@/renderer/utils/file/messageFiles';
import { baseName, splitReferenceInputs } from '@/common/media/referenceInputs';
import type { AgentModeOption } from '@/renderer/utils/model/agentTypes';
import { Button, Checkbox, Message, Modal, Tag } from '@arco-design/web-react';
import { Brain, Lightning, MagicHat, Peoples, Shield } from '@icon-park/react';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { useManagedAgents } from '@/renderer/hooks/agent/useManagedAgents';
import { resolveBackendLabel } from '@/renderer/utils/model/backendDisplay';
import { classifyConversationBusyError } from '../conversationBusyError';
import { getPolicyDenialMessage } from '../policyDenialError';
import { useDreamEngineMessage } from './useDreamEngineMessage';
import type { DreamEngineModelSelection } from './useDreamEngineModelSelection';
import { collaborationLeaderInput, createCollaborationTeam } from './autoCollaboration';

const configErrorMessageKey = (error: unknown) => {
  const errorKind = classifyConfigSetError(error);
  if (errorKind === 'command_ack') return 'agent.config.commandAck';
  if (errorKind === 'confirmation_timeout') return 'agent.config.timeout';
  if (errorKind === 'config_update_in_progress') return 'agent.config.busy';
  return 'agent.config.failed';
};

const toModeLabel = (value: string): string =>
  value
    .split('_')
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');

const modeOptionsFromCapabilities = (modes: string[]): AgentModeOption[] =>
  modes.map((value) => ({ value, label: toModeLabel(value) }));

const useDreamEngineSendBoxDraft = getSendBoxDraftHook('dream', {
  _type: 'dream',
  atPath: [],
  content: '',
  uploadFile: [],
});

const EMPTY_AT_PATH: Array<string | FileOrFolderItem> = [];
const EMPTY_UPLOAD_FILES: string[] = [];

const useSendBoxDraft = (conversation_id: string) => {
  const { data, mutate } = useDreamEngineSendBoxDraft(conversation_id);

  const atPath = data?.atPath ?? EMPTY_AT_PATH;
  const uploadFile = data?.uploadFile ?? EMPTY_UPLOAD_FILES;
  const content = data?.content ?? '';

  const setAtPath = useCallback(
    (nextAtPath: Array<string | FileOrFolderItem>) => {
      mutate((prev) => ({ ...prev, atPath: nextAtPath }));
    },
    [data, mutate]
  );

  const setUploadFile = createSetUploadFile(mutate, data);

  const setContent = useCallback(
    (nextContent: string) => {
      mutate((prev) => ({ ...prev, content: nextContent }));
    },
    [data, mutate]
  );

  return {
    atPath,
    uploadFile,
    setAtPath,
    setUploadFile,
    content,
    setContent,
  };
};

const DreamEngineSendBox: React.FC<{
  conversation_id: string;
  retrySend?: import('../../Messages/components/RetryModelMessage').RetrySender;
  modelSelection: DreamEngineModelSelection;
  session_mode?: string;
  agent_name?: string;
  teamSendMessage?: (payload: { input: string; files: ChatFileRef[] }) => Promise<void>;
  teamRuntime?: TeamSendBoxRuntime;
}> = ({ conversation_id, retrySend, modelSelection, session_mode, agent_name, teamSendMessage, teamRuntime }) => {
  const [dynamicModes, setDynamicModes] = useState<AgentModeOption[]>([]);
  const [initialSentDraft, setInitialSentDraft] = useState<{ conversationId: string; text: string }>();
  const [compactingConversation, setCompactingConversation] = useState<string | null>(null);
  const [currentMode, setCurrentMode] = useState<string | undefined>(session_mode);
  const [isMobileSheetOpen, setIsMobileSheetOpen] = useState(false);
  const layout = useLayoutContext();
  const isMobile = Boolean(layout?.isMobile);
  const conversationContext = useConversationContextSafe();
  const historyContext = useConversationHistoryContextSafe();
  const historyConversations = historyContext?.conversations ?? [];
  const sessionConversationOptions = useMemo((): SessionAtMenuItem[] => {
    return historyConversations
      .filter((entry) => entry.type === 'dream')
      .map((entry) => ({ id: entry.id, title: entry.name || entry.id }));
  }, [historyConversations]);
  // Media mode is shared with the ACP send box through this hook so the two
  // behave identically — an inconsistency here is indistinguishable from a bug.
  const { data: mediaProviders } = useProvidersQuery();
  const mediaComposer = useMediaComposer(conversation_id, mediaProviders);
  const loadedSkills = conversationContext?.loadedSkills ?? [];
  // Shared with SendBox's slash-command index (same SWR key) — provides
  // display_name / icon_file for the skills submenu grid.
  const { data: skillsIndex } = useSWR(loadedSkills.length > 0 ? 'skills-index' : null, () =>
    ipcBridge.fs.listAvailableSkills.invoke()
  );
  const loadedMcpStatuses =
    conversationContext?.loadedMcpStatuses ??
    (conversationContext?.loadedMcpServers ?? []).map<IConversationMcpStatus>((name) => ({
      id: name,
      name,
      status: 'loaded',
    }));
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const [collaborationFor, setCollaborationFor] = useState<string>();
  const [startingCollaboration, setStartingCollaboration] = useState(false);
  const collaborationLaunch = useRef<{ conversationId: string; teamId?: string; starting: boolean } | undefined>(
    undefined
  );
  const [collaborationSeconds, setCollaborationSeconds] = useState<number | null>(null);
  const collaborationChoice = useRef<{
    finish: (choice: 'background' | 'team' | 'cancel') => void;
  } | null>(null);
  useEffect(() => () => collaborationChoice.current?.finish('cancel'), [conversation_id]);

  const chooseCollaboration = () =>
    new Promise<'background' | 'team' | 'cancel'>((resolve) => {
      const deadline = Date.now() + 5000;
      setCollaborationSeconds(5);
      const timer = setInterval(() => {
        const seconds = Math.ceil((deadline - Date.now()) / 1000);
        if (seconds <= 0) collaborationChoice.current?.finish('background');
        else setCollaborationSeconds(seconds);
      }, 200);
      collaborationChoice.current = {
        finish(choice) {
          clearInterval(timer);
          collaborationChoice.current = null;
          setCollaborationSeconds(null);
          resolve(choice);
        },
      };
    });
  const collaborationAvailable = TEAM_MODE_ENABLED && !teamSendMessage && !teamRuntime && mediaComposer.mode === 'off';
  const collaborationEnabled = collaborationAvailable && collaborationFor === conversation_id;
  // A terminal call held for a company administrator's approval would otherwise
  // look like a frozen turn for up to ten minutes.
  const approvalWait = useTerminalApprovalWait(conversation_id);
  const { agents: managedAgents } = useManagedAgents();
  // 'dream' is this send box's own backend; the catalog is what turns it into
  // the product name the rest of the UI uses.
  const brandedBackend = resolveBackendLabel('dream', managedAgents, i18n.language);
  const { checkAndUpdateTitle } = useAutoTitle();
  const { current_model } = modelSelection;
  const automatic = useAuto(conversation_id);
  const teamPermission = useTeamPermission();
  const propagateMode = teamPermission?.propagateMode;

  const {
    thought,
    running,
    turnStartedAtMs,
    setActiveMsgId,
    setWaitingResponse,
    resetState,
    tokenUsage,
    context_limit,
  } = useDreamEngineMessage(conversation_id, {
    onConfigChanged: (capabilities) => {
      const modes = (capabilities as { modes?: string[] })?.modes;
      if (modes && modes.length > 0) {
        setDynamicModes(modeOptionsFromCapabilities(modes));
      }
    },
  });
  const runtimeView = useConversationRuntimeView(conversation_id);
  const { markSendStarted, markSendAccepted, markSendFailed } = runtimeView;
  // The engine folds a message sent mid-reply into the running turn. Team
  // members get the same: their send asks the team to interject, and the team
  // routes it into the member's running turn.
  const supportsMidturnDelivery = runtimeView.supportsMidturnDelivery;
  const [sendWhileBusy] = useConfig('chat.sendWhileBusy');
  // Sending mid-reply interjects unless the user chose to queue (settings), or
  // this agent cannot take a message mid-turn.
  const interjectNow = sendWhileBusy !== 'queue' && supportsMidturnDelivery;

  const { atPath, uploadFile, setAtPath, setUploadFile, content, setContent } = useSendBoxDraft(conversation_id);

  const handleContentChange = useCallback(
    (val: string) => {
      setContent(val);
    },
    [setContent]
  );

  const [agentWarmed, setAgentWarmed] = useState(false);
  const prepareRuntimeConfig = useCallback(async () => {
    if (teamPermission) return;
  }, [teamPermission]);
  const prepareRuntimeSync = useCallback(async () => {
    if (teamPermission) {
      await teamPermission.warmupSession();
      return;
    }
    await ensureConversationRuntime(conversation_id);
  }, [conversation_id, teamPermission]);
  const runtimeConfig = useAcpConfigOptions({
    conversation_id,
    prepareRuntime: prepareRuntimeConfig,
    prepareSetRuntime: teamPermission?.warmupSession,
    configOptionsPort: teamPermission?.configOptionsPort,
    enabled: Boolean(conversation_id),
  });
  const runtimeMode = runtimeConfig.mode;
  const runtimeThoughtLevel = runtimeConfig.thoughtLevel;

  useEffect(() => {
    if (!runtimeMode?.currentValue) return;
    setCurrentMode(runtimeMode.currentValue);
  }, [runtimeMode?.currentValue]);

  // Without a model there is no runtime to read options from (an imported
  // conversation opens that way), so read them once one is chosen.
  const hasModel = Boolean(current_model?.use_model);
  const hadModel = useRef(hasModel);
  const reloadRuntimeConfig = useLatestRef(runtimeConfig.reload);
  useEffect(() => {
    if (hasModel && !hadModel.current) void reloadRuntimeConfig.current?.()?.catch(() => {});
    hadModel.current = hasModel;
  }, [hasModel, reloadRuntimeConfig]);

  useEffect(() => {
    if (!conversation_id) return;
    setAgentWarmed(false);
    void prepareRuntimeSync()
      .then(() => {
        setAgentWarmed(true);
      })
      .catch((error) => {
        Message.error(getConversationRuntimeWorkspaceErrorMessage(error, t));
      });
  }, [conversation_id, prepareRuntimeSync, t]);

  const slash_commands = useSlashCommands(conversation_id, {
    conversation_type: 'dream',
    agentStatus: agentWarmed ? 'active' : null,
    prepareRuntime: teamPermission ? prepareRuntimeSync : undefined,
  });

  const { setSendBoxHandler } = usePreviewContext();
  const commandQueueRuntimeGate = teamRuntime?.runtimeGate ?? {
    hydrated: runtimeView.hydrated,
    canSendMessage: runtimeView.canSendMessage,
    isProcessing: runtimeView.isProcessing,
  };
  const isCancelling = runtimeView.state === 'cancelling';
  const isBusy = isCancelling || commandQueueRuntimeGate.isProcessing || !commandQueueRuntimeGate.canSendMessage;

  const setContentRef = useLatestRef(setContent);
  const contentRef = useLatestRef(content);
  const atPathRef = useLatestRef(atPath);

  // Register handler for adding text from preview panel to sendbox
  useEffect(() => {
    const handler = (text: string) => {
      const new_content = content ? `${content}\n${text}` : text;
      setContentRef.current(new_content);
    };
    setSendBoxHandler(handler);
  }, [setSendBoxHandler, content]);

  // Listen for sendbox.fill event to append text to sendbox
  useAddEventListener(
    'sendbox.fill',
    (text: string) => {
      const prev = contentRef.current;
      setContentRef.current(prev ? `${prev}${text}` : text);
    },
    []
  );

  // Shared file handling logic
  const { handleFilesAdded, clearFiles } = useSendBoxFiles({
    atPath,
    uploadFile,
    setAtPath,
    setUploadFile,
  });

  const [replyRequested, setReplyRequested] = useState(false);
  const hasSessionToken = /@@conv:[A-Za-z0-9_-]+/.test(content);

  useEffect(() => {
    const completedEmitter = ipcBridge.conversation.sessionDeliveryCompleted;
    const failedEmitter = ipcBridge.conversation.sessionDeliveryFailed;
    if (!completedEmitter?.on || !failedEmitter?.on) {
      return;
    }

    const resolvePeerLabel = (peerId: string) =>
      historyConversations.find((entry) => entry.id === peerId)?.name ?? peerId;

    const offCompleted = completedEmitter.on((event) => {
      if (event.conversation_id !== conversation_id) {
        return;
      }
      Message.success(
        t('conversation.sessionDelivery.delivered', {
          peer: resolvePeerLabel(event.peer_conversation_id),
          defaultValue: 'Message delivered to the other session',
        })
      );
    });
    const offFailed = failedEmitter.on((event) => {
      if (event.conversation_id !== conversation_id) {
        return;
      }
      Message.error(
        t('conversation.sessionDelivery.deliveryFailed', {
          peer: resolvePeerLabel(event.peer_conversation_id),
          defaultValue: 'Cross-session delivery failed',
        })
      );
    });
    return () => {
      offCompleted();
      offFailed();
    };
  }, [conversation_id, historyConversations, t]);

  const executeCommand = useCallback(
    async ({ input, files }: Pick<ConversationCommandQueueItem, 'input' | 'files'>, background = false) => {
      if (teamPermission) await teamPermission.warmupSession();
      if (!current_model?.use_model) {
        Message.warning(t('conversation.chat.noModelSelected'));
        throw new Error('No model selected');
      }

      // The message body is plain user text; the backend resolves each
      // ChatFileRef to an absolute path and injects the [[DREAM_FILES]] marker at
      // the send edge — the front-end no longer builds paths nor the marker.
      try {
        void checkAndUpdateTitle(conversation_id, input);
        if (teamSendMessage) {
          await teamSendMessage({ input, files });
          recordUserQuestion(conversation_id, input);
          emitter.emit('chat.history.refresh');
          if (files.length > 0) {
            emitter.emit('dream.workspace.refresh');
          }
          return;
        }

        if (!runtimeView.isProcessing) {
          setCompactingConversation(/^\/compact(?:\s|$)/.test(input.trim()) ? conversation_id : null);
        }
        let fallback: NonNullable<ReturnType<typeof pickChatModel>>['fallback'];
        if (
          autoEnabled(conversation_id) &&
          !runtimeView.isProcessing &&
          !runtimeView.activeTurnId &&
          !input.trimStart().startsWith('/')
        ) {
          const candidates = modelSelection.providers.length ? modelSelection.providers : await fetchProviders();
          const choice = pickChatModel(candidates, modelSelection.getAvailableModels, current_model, input, files);
          if (!choice) throw Error(t('conversation.noModelConfigured'));
          fallback = choice.fallback;
          if (!choice.selected && autoEnabled(conversation_id) && modelSelection.routeModel) {
            await modelSelection.routeModel(choice.provider, choice.name);
            const from =
              (candidates.find((p) => p.id === current_model.id)?.name || current_model.name || current_model.id) +
              '/' +
              current_model.use_model;
            const to = (choice.provider.name || choice.provider.id) + '/' + choice.name;
            Message.info(
              i18n.language.startsWith('zh') ? 'Auto · 已从 ' + from + ' 切换至 ' + to : 'Auto · ' + from + ' → ' + to
            );
          }
        }
        markSendStarted();
        setWaitingResponse(true);
        const res = await ipcBridge.conversation.sendMessage.invoke({
          input: background ? withBackgroundCollaboration(input, i18n.resolvedLanguage ?? i18n.language) : input,
          conversation_id,
          files,
          ...(fallback && autoEnabled(conversation_id) ? { autoFallback: fallback } : {}),
          reply_requested: replyRequested,
        });
        setActiveMsgId(res.msg_id);
        markSendAccepted(res.turn_id, res.runtime, res.msg_id);
        recordUserQuestion(conversation_id, input);
        emitter.emit('chat.history.refresh');
        if (files.length > 0) {
          emitter.emit('dream.workspace.refresh');
        }
      } catch (error) {
        setCompactingConversation(null);
        // A send refused at the HTTP layer never produces a stream, and the
        // stream events are the only thing that clears `waitingResponse` while
        // the member stays in this conversation (the rehydration that also
        // clears it runs on conversation switch). Leaving it set turns every
        // refusal — company content policy, budget, model allowlist, seat
        // limit, or a plain network error — into a turn timer that counts up
        // forever behind a toast the reader has ten seconds to catch.
        setWaitingResponse(false);
        const errorMessage =
          getPolicyDenialMessage(error, t) ||
          getConversationRuntimeWorkspaceErrorMessage(error, t) ||
          (error instanceof Error ? error.message : String(error));
        const busyError = classifyConversationBusyError(error);
        if (busyError) {
          markSendFailed({
            kind: 'busy_conflict',
            reason: errorMessage,
            busyKind: busyError.kind,
            status: busyError.status,
            code: busyError.code,
          });
          throw error;
        }

        markSendFailed({ kind: 'ordinary', reason: errorMessage });
        Message.error(errorMessage);
        throw error;
      }
    },
    [
      checkAndUpdateTitle,
      conversation_id,
      current_model,
      modelSelection,
      runtimeView.activeTurnId,
      i18n,
      markSendAccepted,
      markSendFailed,
      markSendStarted,
      setActiveMsgId,
      setWaitingResponse,
      t,
      teamPermission,
      teamSendMessage,
      replyRequested,
      runtimeView.isProcessing,
    ]
  );

  React.useLayoutEffect(() => {
    if (!retrySend) return;
    retrySend.current = async (input) => {
      if (isBusy || runtimeView.activeTurnId || !current_model?.use_model) return false;
      try {
        await executeCommand({ input, files: [] });
        return true;
      } catch {
        return false;
      } // executeCommand has already surfaced the error.
    };
    return () => {
      retrySend.current = null;
    };
  }, [retrySend, executeCommand, isBusy, runtimeView.activeTurnId, current_model]);

  const {
    items: queuedCommands,
    isInteractionLocked: isQueueInteractionLocked,
    enqueue,
    remove,
    prioritize,
    sendNow,
    reorder,
    lockInteraction,
    unlockInteraction,
    resetActiveExecution,
  } = useConversationCommandQueue({
    conversation_id: conversation_id,
    enabled: true,
    isBusy,
    runtimeGate: commandQueueRuntimeGate,
    onExecute: executeCommand,
  });

  const translate = useCallback(
    (key: string, values?: Record<string, unknown>) => String(t(key as never, values as never)),
    [t]
  );

  // Handle initial message from Guid page — wait until model is ready
  useEffect(() => {
    if (!conversation_id || !current_model?.use_model) return;

    const storageKey = `one_initial_message_${conversation_id}`;
    const processedKey = `one_initial_processed_${conversation_id}`;

    const processInitialMessage = async () => {
      if (sessionStorage.getItem(processedKey)) return;
      const storedMessage = sessionStorage.getItem(storageKey);
      if (!storedMessage) return;

      sessionStorage.setItem(processedKey, '1');
      sessionStorage.removeItem(storageKey);

      try {
        const { input, files: initialFiles } = JSON.parse(storedMessage);
        // Guid-page initial files are source-tagged ChatFileRefs (`local` for
        // backend-machine picks, `upload` for device uploads). Legacy string[]
        // entries (a stale pre-upgrade session) coerce to upload refs.
        const initialRefs: ChatFileRef[] = Array.isArray(initialFiles)
          ? initialFiles.map((f: unknown) => (typeof f === 'string' ? uploadFileRef(f) : f)).filter(isChatFileRef)
          : [];
        const expanded = await expandSecureAttachments(input, initialRefs, translate);
        if (expanded.ok === false) {
          // Nothing was sent: hand the typed text back to the composer.
          if (expanded.reason) Message.error({ content: expanded.reason, duration: 6000 });
          setContentRef.current(input);
          return;
        }
        setInitialSentDraft({ conversationId: conversation_id, text: input });
        await executeCommand(expanded.message);
      } catch (error) {
        console.error('[DreamEngineSendBox] Failed to send initial message:', error);
        sessionStorage.removeItem(processedKey);
      }
    };

    void processInitialMessage();
  }, [conversation_id, current_model?.use_model, executeCommand]);

  // While the agent is replying, a sent message either interjects into the
  // running turn (the default) or, when the user prefers it or the agent
  // cannot take it, is queued above the composer where it can still be edited,
  // reordered or removed. Queued messages go out one per finished turn; "Send
  // now" on one interjects it (handleSendNowQueued).
  const onSendHandler = async (typed: string): Promise<void | false> => {
    if (collaborationChoice.current) return false;
    let message = typed;
    let attachments = collectChatFileRefs(uploadFile, atPath);
    if (mediaComposer.mode === 'off' && hasSecureAttachment(attachments)) {
      const expanded = await expandSecureAttachments(typed, attachments, translate);
      if (expanded.ok === false) {
        if (expanded.reason) Message.error({ content: expanded.reason, duration: 6000 });
        return false;
      }
      ({ input: message, files: attachments } = expanded.message);
    }
    const choice =
      collaborationEnabled && !isBusy && message.trim() && !message.trimStart().startsWith('/')
        ? await chooseCollaboration()
        : undefined;
    if (choice === 'cancel') return false;
    if (choice === 'team') {
      const model = current_model?.use_model;
      if (!model || isBusy || !message.trim() || collaborationLaunch.current?.starting) return false;
      const launch =
        collaborationLaunch.current?.conversationId === conversation_id
          ? collaborationLaunch.current
          : { conversationId: conversation_id, starting: false };
      collaborationLaunch.current = launch;
      launch.starting = true;
      setStartingCollaboration(true);
      try {
        launch.teamId ??= await createCollaborationTeam({
          name: `${t('team.autoCollaboration.label')} · ${Array.from(message.trim().replace(/\s+/g, ' ')).slice(0, 48).join('')}`,
          workspace: conversationContext?.workspace ?? '',
          model,
          assistantId: conversationContext?.assistantId,
        });
        if (currentMode)
          await ipcBridge.team.setSessionMode.invoke({ team_id: launch.teamId, session_mode: currentMode });
        const ack = await ipcBridge.team.sendMessage.invoke({
          team_id: launch.teamId,
          input: collaborationLeaderInput(message),
          files: attachments,
        });
        if (!ack?.message_id) throw new Error('Team send returned no message ID');
        recordUserQuestion(conversation_id, message);
        collaborationLaunch.current = undefined;
        setCollaborationFor(undefined);
        setContent('');
        clearFiles();
        emitter.emit('dream.selected.file.clear');
        void navigate(`/team/${launch.teamId}`);
      } catch (error) {
        console.error('[AutoCollaboration] Could not start team turn', error);
        Message.error(t('team.autoCollaboration.failed'));
        return false;
      } finally {
        launch.starting = false;
        setStartingCollaboration(false);
      }
      return;
    }

    if (isBusy && mediaComposer.mode === 'off' && !interjectNow) {
      enqueue({ input: message, files: attachments });
      clearFiles();
      emitter.emit('dream.selected.file.clear');
      return;
    }

    const filesToSend = attachments;

    // Only a manually selected media shortcut bypasses the agent.
    if (mediaComposer.mode !== 'off') {
      if (mediaComposer.needsModel) {
        Message.warning(t('conversation.mediaModeNoModel'));
        return false;
      }
      // Only files with a real path can be a reference image; a project-scoped
      // ref points at an entry the media engine knows nothing about. Non-images
      // are dropped with a notice rather than forwarded — the adapters treat
      // every input as an image, so a PDF came back as an opaque provider parse
      // error that named nothing.
      const { images: referencePaths, rejected } = splitReferenceInputs(
        filesToSend
          .filter((file): file is Extract<ChatFileRef, { path: string }> => 'path' in file)
          .map((file) => file.path)
      );
      if (rejected.length) {
        Message.warning(t('conversation.mediaModeNonImageIgnored', { files: rejected.map(baseName).join('、') }));
      }
      const started = await mediaComposer.submit(message, conversationContext?.workspace, referencePaths);
      if (!started.started) {
        Message.error(t('conversation.mediaModeStartFailed', { reason: started.error || '' }));
        return false;
      }
      clearFiles();
      emitter.emit('dream.selected.file.clear');
      return;
    }

    clearFiles();
    emitter.emit('dream.selected.file.clear');
    await executeCommand({ input: message, files: filesToSend }, choice === 'background');
  };

  const [interrupting, setInterrupting] = useState(false);
  const handleInterruptSend = async () => {
    if (!teamRuntime?.onInterruptSend || !content.trim() || interrupting) return;
    let files = collectChatFileRefs(uploadFile, atPath);
    let input = content;
    if (hasSecureAttachment(files)) {
      const expanded = await expandSecureAttachments(input, files, translate);
      if (expanded.ok === false) {
        if (expanded.reason) Message.error({ content: expanded.reason, duration: 6000 });
        return;
      }
      ({ input, files } = expanded.message);
    }
    setContent('');
    clearFiles();
    emitter.emit('dream.selected.file.clear');
    setInterrupting(true);
    try {
      await teamRuntime.onInterruptSend({ input, files });
      recordUserQuestion(conversation_id, input);
    } finally {
      setInterrupting(false);
    }
  };

  const handleEditQueuedCommand = useCallback(
    (item: ConversationCommandQueueItem) => {
      remove(item.id);
      setContent(item.input);
      // Restore the two selection lanes: upload refs → uploadFile paths,
      // project refs → atPath items carrying their chatRef (so a re-send
      // collects the same project ref).
      const { uploadFiles, atPath: restoredAtPath } = splitChatFileRefs(item.files);
      setUploadFile(uploadFiles);
      setAtPath(restoredAtPath);
      emitter.emit('dream.selected.file.clear');
    },
    [remove, setAtPath, setContent, setUploadFile]
  );

  const appendSelectedFiles = useCallback(
    (files: string[]) => {
      // "Add files" picks a file from the backend machine's own filesystem
      // (native dialog / server-fs browse) — an absolute backend path. Send it
      // as a `local` ref (via the atPath lane, external-owned), NOT an `upload`
      // ref: the raw path is not under the managed upload dir and would be
      // rejected. Merge into this box's atPath only (no cross-column emit).
      const merged = mergeFileSelectionItems(atPathRef.current, localSelectionItems(files));
      if (merged !== atPathRef.current) setAtPath(merged as Array<string | FileOrFolderItem>);
    },
    [setAtPath]
  );
  const { openFileSelector, onSlashBuiltinCommand } = useOpenFileSelector({
    onFilesSelected: appendSelectedFiles,
  });

  const { entries: attachEntries, hiddenFileInput: attachHiddenInput } = useAttachEntry({
    openFileSelector,
    onLocalFilesAdded: handleFilesAdded,
    dividerBefore: true,
  });

  const handleSheetModeChange = useCallback(
    async (mode: string) => {
      if (!runtimeMode || mode === runtimeMode.currentValue) return;
      try {
        await runtimeConfig.setConfigOption(runtimeMode.id, mode);
        setCurrentMode(mode);
        propagateMode?.(mode);
        Message.success(t('agentMode.switchSuccess'));
      } catch (error) {
        console.error('[DreamEngineSendBox] Failed to switch mode via sheet:', error);
        Message.error(t(configErrorMessageKey(error)));
      }
    },
    [propagateMode, runtimeConfig, runtimeMode, t]
  );

  const handleSheetModelSelect = useCallback(
    (value: string) => {
      if (runtimeConfig.isConfigOptionBlocked?.('model')) return;
      if (value === autoId) {
        setAuto(conversation_id, true);
        return;
      }
      // value format: `${providerId}::${modelName}`
      const [providerId, modelName] = value.split('::');
      const provider = modelSelection.providers.find((p) => p.id === providerId);
      if (!provider || !modelName) return;
      setAuto(conversation_id, false);
      void modelSelection.handleSelectModel(provider, modelName);
    },
    [conversation_id, modelSelection, runtimeConfig]
  );

  const sheetEntries = useMemo<MobileActionSheetEntry[]>(() => {
    if (!isMobile) return [];

    const availableModes: AgentModeOption[] =
      runtimeMode?.options.map((item) => ({
        value: item.value,
        label: item.label,
        description: item.description ?? undefined,
      })) ??
      (dynamicModes.length > 0
        ? dynamicModes
        : [
            { value: 'default', label: 'Default' },
            { value: 'auto_edit', label: 'Auto-Accept Edits' },
            { value: 'yolo', label: 'YOLO' },
          ]);
    const modeOptions: MobileActionSheetOption[] = availableModes.map((mode) => ({
      key: mode.value,
      label: t(`agentMode.${mode.value}`, { defaultValue: mode.label }),
      description: mode.description,
      active: (runtimeMode?.currentValue ?? currentMode) === mode.value,
    }));

    const modelOptions: MobileActionSheetOption[] = modelSelection.providers.flatMap((provider) =>
      modelSelection.getAvailableModels(provider).map((modelName) => ({
        key: `${provider.id}::${modelName}`,
        label: (
          <span className='flex items-center gap-6px min-w-0'>
            <span className='min-w-0 truncate'>{modelName}</span>
            <ModelKindTag {...modelKindLabelOf(provider, modelName)} />
          </span>
        ),
        description: provider.name,
        active:
          !automatic &&
          modelSelection.current_model?.id === provider.id &&
          modelSelection.current_model?.use_model === modelName,
      }))
    );

    const currentModeLabel =
      modeOptions.find((opt) => opt.active)?.label ?? t('agentMode.default', { defaultValue: 'Default' });
    if (modelOptions.length) modelOptions.unshift({ key: autoId, label: 'Auto', active: automatic });
    const currentModelLabel = automatic
      ? 'Auto'
      : modelSelection.current_model?.use_model || t('conversation.welcome.selectModel');

    const entries: MobileActionSheetEntry[] = [
      {
        key: 'model',
        icon: <Brain theme='outline' size='16' />,
        label: t('common.model', { defaultValue: 'Model' }),
        meta: currentModelLabel,
        submenu: {
          title: t('common.model', { defaultValue: 'Model' }),
          options: modelOptions,
          onSelect: handleSheetModelSelect,
          emptyText: t('conversation.welcome.selectModel'),
        },
      },
      {
        key: 'permission',
        icon: <Shield theme='outline' size='16' />,
        label: t('agentMode.permission', { defaultValue: 'Permission' }),
        meta: currentModeLabel,
        submenu: {
          title: t('agentMode.permission', { defaultValue: 'Permission' }),
          options: modeOptions,
          onSelect: (key) => void handleSheetModeChange(key),
        },
      },
      ...attachEntries,
    ];

    if (runtimeThoughtLevel) {
      entries.splice(1, 0, {
        key: 'thought-level',
        icon: <Brain theme='outline' size='16' />,
        label: t('agent.thoughtLevel.label'),
        meta:
          runtimeThoughtLevel.options.find((item) => item.value === runtimeThoughtLevel.currentValue)?.label ||
          runtimeThoughtLevel.currentValue ||
          '',
        submenu: {
          title: t('agent.thoughtLevel.label'),
          options: runtimeThoughtLevel.options.map((item) => ({
            key: item.value,
            label: item.label,
            description: item.description ?? undefined,
            active: runtimeThoughtLevel.currentValue === item.value,
          })),
          onSelect: (value) => {
            void runtimeConfig
              .setConfigOption(runtimeThoughtLevel.id, value)
              .then(() => Message.success(t('agent.thoughtLevel.switchSuccess')))
              .catch((error) => Message.error(t(configErrorMessageKey(error))));
          },
        },
      });
    }

    if (loadedSkills.length > 0) {
      // Presentation metadata (display name, icon) comes from the shared
      // skills index — same SWR key the SendBox slash-command list uses, so
      // it is fetched once and shared.
      const byName = new Map((skillsIndex ?? []).map((s) => [s.name, s]));
      const skillOptions: MobileActionSheetOption[] = loadedSkills.map((name) => {
        const meta = byName.get(name);
        return {
          key: name,
          label: `/${name}`,
          displayName: meta?.display_name || name,
          iconUrl: meta?.icon_file
            ? resolveExtensionAssetUrl(`/api/skills/${encodeURIComponent(name)}/icon`)
            : undefined,
        };
      });
      entries.push({
        key: 'skills',
        icon: <MagicHat theme='outline' size='16' />,
        label: t('common.selectedSkills', { defaultValue: 'Selected skills' }),
        variant: 'muted',
        submenu: {
          title: t('common.selectedSkills', { defaultValue: 'Selected skills' }),
          selectable: false,
          grid: true,
          searchPlaceholder: t('settings.skillsHub.searchPlaceholder', { defaultValue: 'Search skills...' }),
          options: skillOptions,
          onSelect: (name) => {
            setContent(`/${name} `);
          },
        },
      });
    }

    if (loadedMcpStatuses.length > 0) {
      const mcpOptions: MobileActionSheetOption[] = loadedMcpStatuses.map((item) => ({
        key: item.id,
        label: item.name,
        description:
          item.status === 'loaded'
            ? undefined
            : item.reason
              ? `${t(`conversation.mcp.status.${item.status}` as const)} · ${item.reason}`
              : t(`conversation.mcp.status.${item.status}` as const),
      }));
      entries.push({
        key: 'mcp',
        icon: <Shield theme='outline' size='16' />,
        label: t('conversation.mcp.selected', { defaultValue: 'Selected MCP' }),
        variant: 'muted',
        submenu: {
          title: t('conversation.mcp.selected', { defaultValue: 'Selected MCP' }),
          selectable: false,
          options: mcpOptions,
          onSelect: () => undefined,
        },
      });
    }

    return entries;
  }, [
    attachEntries,
    currentMode,
    dynamicModes,
    handleSheetModeChange,
    handleSheetModelSelect,
    automatic,
    isMobile,
    loadedMcpStatuses,
    loadedSkills,
    modelSelection,
    runtimeConfig,
    runtimeMode,
    runtimeThoughtLevel,
    setContent,
    t,
  ]);

  // Accept file-selection events only when targeted at this conversation (or
  // untargeted); stops same-type peers on the team route from receiving each
  // other's selections. See emitter EventTypes comment.
  useAddEventListener(
    'dream.selected.file',
    (items: Array<string | FileOrFolderItem>, targetConversationId: string | undefined) => {
      if (targetConversationId === undefined || targetConversationId === conversation_id) setAtPath(items);
    },
    [conversation_id, setAtPath]
  );
  useAddEventListener(
    'dream.selected.file.append',
    (selectedItems: Array<string | FileOrFolderItem>, targetConversationId: string | undefined) => {
      if (targetConversationId !== undefined && targetConversationId !== conversation_id) return;
      const merged = mergeFileSelectionItems(atPathRef.current, selectedItems);
      if (merged !== atPathRef.current) {
        setAtPath(merged as Array<string | FileOrFolderItem>);
      }
    },
    [conversation_id, setAtPath]
  );

  // Stop conversation handler
  const handleStop = async (): Promise<void | false> => {
    // Best-effort cancel: swallow rejections so they don't bubble up as
    // unhandled rejections. UI state is still reset via finally.
    const turnId = runtimeView.activeTurnId;
    if (!turnId) {
      resetState();
      resetActiveExecution('stop');
      return;
    }
    runtimeView.markStopRequested(turnId);
    try {
      const result = await ipcBridge.conversation.stop.invoke({ conversation_id, turn_id: turnId });
      runtimeView.markStopAcknowledged(turnId, result.runtime);
    } catch (error) {
      console.warn('[DreamEngineSendBox] stop request failed', error);
      runtimeView.resetLocalGate('stop_failed');
      return false;
    } finally {
      resetState();
      resetActiveExecution('stop');
    }
  };
  const effectiveHandleStop = teamRuntime?.onStop ?? handleStop;
  const handleSendNowQueued = useCallback(
    async (item: ConversationCommandQueueItem) => {
      if (supportsMidturnDelivery) {
        // Delivered straight into the running turn — no stop/restart. Remove
        // the item first so the queue's auto-drain can never pick it up at the
        // same time (same reasoning as AcpSendBox).
        remove(item.id);
        try {
          await executeCommand({ input: item.input, files: item.files });
        } catch {
          // executeCommand already surfaced the failure; put the draft back at
          // the front instead of dropping what the user wrote.
          const restored = enqueue({ input: item.input, files: item.files });
          if (restored) prioritize(restored.id);
        }
        return;
      }

      // Stop the current reply (best-effort), then promote the chosen command
      // to the front of the queue in auto mode.  The drain effect will fire it
      // once the execution gate shows canExecute — avoiding the 409 race that
      // occurs when sendNow() calls onExecute() directly before the backend
      // has finished processing the stop.
      await effectiveHandleStop();
      prioritize(item.id);
    },
    [effectiveHandleStop, enqueue, executeCommand, prioritize, remove, supportsMidturnDelivery]
  );
  const sendBoxWidthClass = getChatSurfaceWidthClass();

  return (
    <div className={`${sendBoxWidthClass} flex flex-col mt-auto mb-16px`}>
      {collaborationSeconds !== null && (
        <Modal
          title={
            <span className='flex items-center gap-8px text-15px font-semibold'>
              <span className='flex size-28px items-center justify-center rounded-8px bg-2 text-t-secondary'>
                <Peoples size={16} aria-hidden='true' />
              </span>
              {t('team.autoCollaboration.chooseTitle', { defaultValue: 'Choose how to collaborate' })}
            </span>
          }
          visible
          onCancel={() => collaborationChoice.current?.finish('cancel')}
          alignCenter
          style={{ width: 380, maxWidth: 'calc(100vw - 32px)', borderRadius: 16, overflow: 'hidden' }}
          className='[&_.arco-modal-content]:!px-16px [&_.arco-modal-content]:!pt-12px [&_.arco-modal-content]:!pb-16px'
          footer={null}
        >
          <p className='m-0 text-13px leading-5 text-t-secondary'>
            {t('team.autoCollaboration.chooseDescription', {
              defaultValue: 'The lead works solo by default and delegates in parallel when it helps.',
            })}
          </p>
          <div className='mt-12px flex flex-wrap items-center justify-end gap-6px'>
            <Button type='text' onClick={() => collaborationChoice.current?.finish('team')}>
              {t('team.autoCollaboration.startTeam', { defaultValue: 'Start team mode' })}
            </Button>
            <Button type='primary' shape='round' onClick={() => collaborationChoice.current?.finish('background')}>
              {t('team.autoCollaboration.stayHere', {
                defaultValue: 'Stay in this chat ({{seconds}}s)',
                seconds: collaborationSeconds,
              })}
            </Button>
          </div>
        </Modal>
      )}
      <CommandQueuePanel
        items={queuedCommands}
        isMobile={isMobile}
        interactionLocked={isQueueInteractionLocked}
        onInteractionLock={lockInteraction}
        onInteractionUnlock={unlockInteraction}
        onEdit={handleEditQueuedCommand}
        onSendNow={handleSendNowQueued}
        onReorder={reorder}
        onRemove={remove}
      />
      <ThoughtDisplay
        thought={thought}
        running={teamRuntime?.loading ?? running}
        statusText={
          approvalWait
            ? t('conversation.chat.waitingApproval', { command: approvalWait.command })
            : (teamRuntime?.statusText ??
              (running && compactingConversation === conversation_id ? t('conversation.chat.compacting') : undefined))
        }
        externalElapsedSource={Boolean(teamRuntime) || turnStartedAtMs != null}
        startedAtMs={teamRuntime ? (teamRuntime.startedAtMs ?? null) : turnStartedAtMs}
        onStop={effectiveHandleStop}
        onRetryStart={teamRuntime?.onRetryStart ? () => void teamRuntime.onRetryStart?.() : undefined}
      />
      <ExternalReachNotice conversationId={conversation_id} />
      <SendBox
        data-testid='dream-engine-sendbox'
        onMobilePlusClick={isMobile ? () => setIsMobileSheetOpen(true) : undefined}
        sessionConversationOptions={sessionConversationOptions}
        value={content}
        onChange={handleContentChange}
        selectedWorkspaceItems={atPath}
        onSelectedWorkspaceItemsChange={(items) => {
          emitter.emit('dream.selected.file', items, conversation_id);
          setAtPath(items);
        }}
        loading={teamRuntime?.loading ?? isBusy}
        initialSentDraft={initialSentDraft}
        active={teamRuntime?.isActive}
        onFocused={teamRuntime?.onFocus}
        // Media mode does not use the chat model, so a missing one must not
        // lock the input — the media model is chosen separately.
        disabled={mediaComposer.mode === 'off' && !current_model?.use_model}
        placeholder={
          // Same reasoning as the ACP send box: in media mode the input does
          // not send a message, so it must not look like it does.
          mediaComposer.mode !== 'off'
            ? t(
                mediaComposer.mode === 'video'
                  ? mediaComposer.supportsReference
                    ? 'conversation.mediaModeVideoHintRef'
                    : 'conversation.mediaModeVideoHint'
                  : mediaComposer.supportsReference
                    ? 'conversation.mediaModeImageHintRef'
                    : 'conversation.mediaModeImageHint'
              )
            : isBusy
              ? interjectNow
                ? t('conversation.commandQueue.interjectPlaceholder', {
                    defaultValue: 'Add something — it reaches the agent right away',
                  })
                : t('conversation.commandQueue.queuedPlaceholder', {
                    defaultValue: 'Keep typing to queue a follow-up',
                  })
              : current_model?.use_model
                ? t('acp.sendbox.placeholder', {
                    // Never hardcode a product name here: the branded label lives
                    // on the managed-agent catalog row (migration 019 sets the
                    // dream entry to "1ONE CLI"). The literal that used to sit
                    // in this fallback is why the box read "DreamCLI".
                    backend: agent_name || brandedBackend || t('conversation.chat.thisAgent'),
                    defaultValue: `Send message to {{backend}}...`,
                  })
                : t('conversation.chat.noModelSelected')
        }
        hideChatHint={mediaComposer.mode !== 'off'}
        onStop={effectiveHandleStop}
        className='z-10'
        onFilesAdded={handleFilesAdded}
        hasPendingAttachments={uploadFile.length > 0 || atPath.length > 0}
        supportedExts={allSupportedExts}
        defaultMultiLine={!isMobile}
        lockMultiLine={!isMobile}
        tools={
          <div className='flex items-center gap-8px min-w-0'>
            <FileAttachButton
              mediaActions={mediaComposer.actions}
              openFileSelector={openFileSelector}
              onLocalFilesAdded={handleFilesAdded}
              loadedMcpStatuses={loadedMcpStatuses}
              referenceOnly={mediaComposer.mode !== 'off'}
            />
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
          </div>
        }
        rightTools={
          <div className='flex items-center gap-8px min-w-0'>
            <AgentModeSelector
              backend='dream'
              conversation_id={conversation_id}
              compact
              initialMode={session_mode}
              dynamicModes={dynamicModes}
              compactLeadingIcon={<Shield theme='outline' size='14' fill={iconColors.secondary} />}
              modeLabelFormatter={(mode) => t(`agentMode.${mode.value}`, { defaultValue: mode.label })}
              compactLabelPrefix={t('agentMode.permission')}
              hideCompactLabelPrefixOnMobile
              onModeChanged={propagateMode}
              beforeRuntimeSync={prepareRuntimeConfig}
              beforeRuntimeSet={teamPermission?.warmupSession}
              configOptionsPort={teamPermission?.configOptionsPort}
            />
          </div>
        }
        contextFooter={
          <>
            {collaborationAvailable && (
              <Button
                size='mini'
                type='text'
                shape='round'
                style={collaborationEnabled ? { backgroundColor: '#17754b', color: '#fff' } : undefined}
                className={`!px-6px !text-12px ${collaborationEnabled ? '!text-white' : '!text-t-secondary'}`}
                icon={<Peoples theme='outline' size='13' fill='currentColor' />}
                aria-pressed={collaborationEnabled}
                title={t('team.autoCollaboration.hint')}
                loading={startingCollaboration}
                disabled={isBusy || !current_model?.use_model}
                onClick={() => setCollaborationFor(collaborationEnabled ? undefined : conversation_id)}
              >
                {t('team.autoCollaboration.label')}
              </Button>
            )}
            <SceneStarters conversationId={conversation_id} hasInput={content.length > 0} />
            <EnterpriseSceneContext compact />
          </>
        }
        prefix={
          <>
            {uploadFile.length > 0 && (
              <HorizontalFileList>
                {uploadFile.map((path) => (
                  <FilePreview
                    key={path}
                    data-testid={`dream-engine-file-tag-${uploadFile.indexOf(path)}`}
                    path={path}
                    onRemove={() => setUploadFile(uploadFile.filter((v) => v !== path))}
                  />
                ))}
              </HorizontalFileList>
            )}
            {atPath.some((item) => (typeof item === 'string' ? false : !item.isFile)) && (
              <div className='flex flex-wrap items-center gap-8px mb-8px'>
                {atPath.map((item) => {
                  if (typeof item === 'string') return null;
                  if (!item.isFile) {
                    const folderIndex = atPath.filter((v) => typeof v !== 'string' && !v.isFile).indexOf(item);
                    return (
                      <Tag
                        key={item.path}
                        data-testid={`dream-engine-folder-tag-${folderIndex}`}
                        color='blue'
                        closable
                        onClose={() => {
                          const newAtPath = atPath.filter((v) => (typeof v === 'string' ? true : v.path !== item.path));
                          emitter.emit('dream.selected.file', newAtPath, conversation_id);
                          setAtPath(newAtPath);
                        }}
                      >
                        {item.name}
                      </Tag>
                    );
                  }
                  return null;
                })}
              </div>
            )}
          </>
        }
        onSend={onSendHandler}
        slash_commands={slash_commands}
        onSlashBuiltinCommand={onSlashBuiltinCommand}
        allowSendWhileLoading
        sendButtonPrefix={
          <>
            {hasSessionToken && (
              <Checkbox checked={replyRequested} onChange={setReplyRequested} className='mr-8px'>
                {t('conversation.sessionDelivery.replyRequested', { defaultValue: 'Request reply' })}
              </Checkbox>
            )}
            {teamRuntime?.onInterruptSend && content.trim() && (
              <Button
                size='mini'
                type='secondary'
                icon={<Lightning />}
                loading={interrupting}
                onClick={() => void handleInterruptSend()}
              >
                {t('team.interruptAndSend')}
              </Button>
            )}
            {tokenUsage ? (
              // The window size is whatever the backend stated, 0 when it
              // stated none — the indicator's own "window unknown" fallback
              // then renders the raw count rather than a fabricated
              // percentage. It used to be hard-coded to 0 on the grounds that
              // dream never reports a size; passing the real value costs
              // nothing while that holds and starts showing the percentage the
              // moment a backend does report one. No onQueryDetail: the
              // category-detail query is a Claude-only capability.
              <ContextUsageIndicator
                tokenUsage={tokenUsage}
                context_limit={context_limit}
                onCompact={
                  !teamSendMessage &&
                  slash_commands.some((command) => command.source === 'acp' && command.name === 'compact')
                    ? () => executeCommand({ input: '/compact', files: [] })
                    : undefined
                }
                compactDisabled={isBusy || isQueueInteractionLocked || !commandQueueRuntimeGate.hydrated}
              />
            ) : undefined}
          </>
        }
      />
      {isMobile && (
        <>
          <MobileActionSheet
            open={isMobileSheetOpen}
            onClose={() => setIsMobileSheetOpen(false)}
            title={t('common.more', { defaultValue: 'More' })}
            entries={sheetEntries}
          />
          {attachHiddenInput}
        </>
      )}
    </div>
  );
};

export default DreamEngineSendBox;
