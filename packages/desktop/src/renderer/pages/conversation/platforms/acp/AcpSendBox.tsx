import { ipcBridge } from '@/common';
import type { IConversationMcpStatus } from '@/common/config/storage';
import { isBackendHttpError } from '@/common/adapter/httpBridge';
import { isSideQuestionSupported } from '@/common/chat/sideQuestion';
import { parseError, uuid } from '@/common/utils';
import { modelKindLabelByName } from '@/common/utils/modelCapabilities';
import AgentModeSelector from '@/renderer/components/agent/AgentModeSelector';
import { recordUserQuestion } from '@/renderer/utils/enterprise/questionSync';
import {
  expandSecureAttachments,
  hasSecureAttachment,
} from '@/renderer/utils/enterprise/secureExport/secureAttachments';
import ModelKindTag from '@/renderer/components/settings/ModelKindTag';
import { detectMediaIntent } from '@/common/media/detectMediaIntent';
import MediaModeControl from '@/renderer/components/media/MediaModeControl';
import { useMediaComposer } from '@/renderer/hooks/media/useMediaComposer';
import { useMediaIntentConfirmation } from '@/renderer/hooks/media/useMediaIntentConfirmation';
import { useProvidersQuery } from '@/renderer/hooks/agent/useModelProviderList';
import ContextUsageIndicator from '@/renderer/components/agent/ContextUsageIndicator';
import EnterpriseSceneContext from '@/renderer/components/enterprise/EnterpriseSceneContext';
import CommandQueuePanel from '@/renderer/components/chat/CommandQueuePanel';
import { resolveExtensionAssetUrl } from '@/renderer/utils/platform';
import useSWR from 'swr';
import MobileActionSheet, {
  type MobileActionSheetEntry,
  type MobileActionSheetOption,
  useAttachEntry,
} from '@/renderer/components/chat/MobileActionSheet';
import SendBox from '@/renderer/components/chat/SendBox';
import ThoughtDisplay from '@/renderer/components/chat/ThoughtDisplay';
import { useTerminalApprovalWait } from '@/renderer/hooks/chat/useTerminalApprovalWait';
import ExternalReachNotice from '@/renderer/pages/conversation/components/ExternalReachNotice';
import FileAttachButton from '@/renderer/components/media/FileAttachButton';
import { audioExts, getFileExtension, imageExts } from '@/renderer/services/FileService';
import FilePreview from '@/renderer/components/media/FilePreview';
import HorizontalFileList from '@/renderer/components/media/HorizontalFileList';
import { classifyConfigSetError, useAcpConfigOptions } from '@/renderer/hooks/agent/useAcpConfigOptions';
import { useAcpModelInfo } from '@/renderer/hooks/agent/useAcpModelInfo';
import { useClaudeBridgeEnabled } from '@/renderer/hooks/agent/useClaudeBridgeStatus';
import { useCodexBridgeEnabled } from '@/renderer/hooks/agent/useCodexBridgeStatus';
import { useAutoTitle } from '@/renderer/hooks/chat/useAutoTitle';
import { getSendBoxDraftHook, type FileOrFolderItem } from '@/renderer/hooks/chat/useSendBoxDraft';
import { createSetUploadFile, useSendBoxFiles } from '@/renderer/hooks/chat/useSendBoxFiles';
import { useConversationContextSafe } from '@/renderer/hooks/context/ConversationContext';
import { useLayoutContext } from '@/renderer/hooks/context/LayoutContext';
import { useOpenFileSelector } from '@/renderer/hooks/file/useOpenFileSelector';
import { useLatestRef } from '@/renderer/hooks/ui/useLatestRef';
import { useAddOrUpdateMessage } from '@/renderer/pages/conversation/Messages/hooks';
import {
  useConversationCommandQueue,
  type ConversationCommandQueueItem,
} from '@/renderer/pages/conversation/platforms/useConversationCommandQueue';
import { usePreviewContext } from '@/renderer/pages/conversation/Preview';
import { useConversationRuntimeView } from '@/renderer/pages/conversation/runtime/useConversationRuntimeView';
import { useConfig } from '@/renderer/hooks/config/useConfig';
import { getConversationRuntimeWorkspaceErrorMessage } from '@/renderer/pages/conversation/utils/conversationCreateError';
import { getChatSurfaceWidthClass } from '@/renderer/pages/conversation/utils/chatSurfaceWidth';
import { useTeamPermission } from '@/renderer/pages/team/hooks/TeamPermissionContext';
import type { TeamSendBoxRuntime } from '@/renderer/pages/team/components/teamSendRuntime';
import { allSupportedExts } from '@/renderer/services/FileService';
import { iconColors } from '@/renderer/styles/colors';
import { emitter, useAddEventListener } from '@/renderer/utils/emitter';
import { localSelectionItems, mergeFileSelectionItems } from '@/renderer/utils/file/fileSelection';
import { collectChatFileRefs, splitChatFileRefs } from '@/renderer/utils/file/messageFiles';
import { baseName, splitReferenceInputs } from '@/common/media/referenceInputs';
import type { ChatFileRef } from '@/common/types/chatFile';
import { Button, Message, Tag } from '@arco-design/web-react';
import { Brain, Lightning, MagicHat, Shield } from '@icon-park/react';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { classifyConversationBusyError } from '../conversationBusyError';
import { getPolicyDenialMessage } from '../policyDenialError';
import { buildSendFailureError } from './buildSendFailureError';
import { useAcpInitialMessage } from './useAcpInitialMessage';
import type { UseAcpMessageReturn } from './useAcpMessage';

const configErrorMessageKey = (error: unknown) => {
  const errorKind = classifyConfigSetError(error);
  if (errorKind === 'command_ack') return 'agent.config.commandAck';
  if (errorKind === 'confirmation_timeout') return 'agent.config.timeout';
  if (errorKind === 'config_update_in_progress') return 'agent.config.busy';
  return 'agent.config.failed';
};

const useAcpSendBoxDraft = getSendBoxDraftHook('acp', {
  _type: 'acp',
  atPath: [],
  content: '',
  uploadFile: [],
});

const EMPTY_AT_PATH: Array<string | FileOrFolderItem> = [];
const EMPTY_UPLOAD_FILES: string[] = [];

const useSendBoxDraft = (conversation_id: string) => {
  const { data, mutate } = useAcpSendBoxDraft(conversation_id);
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

const AcpSendBox: React.FC<{
  conversation_id: string;
  /** Where generated media is written; media mode needs it. */
  workspace?: string;
  backend: string;
  session_mode?: string;
  agent_name?: string;
  messageState: UseAcpMessageReturn;
  teamSendMessage?: (payload: { input: string; files: ChatFileRef[] }) => Promise<void>;
  teamRuntime?: TeamSendBoxRuntime;
}> = ({
  conversation_id,
  workspace,
  backend,
  session_mode,
  agent_name,
  messageState,
  teamSendMessage,
  teamRuntime,
}) => {
  const {
    aiProcessing,
    setAiProcessing,
    turnStartedAtMs,
    resetState,
    hasThinkingMessage,
    slashCommands,
    slashCommandsStatus,
    tokenUsage,
    context_limit,
  } = messageState;
  const { t } = useTranslation();
  // A terminal call held for a company administrator's approval would otherwise
  // look like a frozen turn for up to ten minutes.
  const approvalWait = useTerminalApprovalWait(conversation_id);
  const confirmMediaIntent = useMediaIntentConfirmation();
  const teamPermission = useTeamPermission();
  // In team mode, all agents show the permission mode selector (members don't propagate)
  const showModeSelector = true;
  const isLeaderInTeam = teamPermission && conversation_id === teamPermission.leaderConversationId;
  const { checkAndUpdateTitle } = useAutoTitle();
  const { atPath, uploadFile, setAtPath, setUploadFile, content, setContent } = useSendBoxDraft(conversation_id);
  const { data: mediaProviders } = useProvidersQuery();
  const mediaComposer = useMediaComposer(conversation_id, mediaProviders);
  const layout = useLayoutContext();
  const isMobile = Boolean(layout?.isMobile);
  const conversationContext = useConversationContextSafe();
  const loadedSkills = conversationContext?.loadedSkills ?? [];
  // Shared index for the skills submenu grid (same SWR key as SendBox).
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
  const promptCapability = conversationContext?.promptCapability;
  // Hint shown on a media chip when the agent takes no native image/audio
  // blocks — the attachment then reaches it as a file path. SVG is never
  // sent natively (vision APIs reject it), so it always hints like a path.
  const mediaPathHintFor = useCallback(
    (path: string): string | undefined => {
      const ext = getFileExtension(path).toLowerCase();
      const isNativeImage = ext !== '.svg' && imageExts.includes(ext);
      const isNativeAudio = audioExts.includes(ext);
      if (!isNativeImage && !isNativeAudio) return undefined;
      const supported = isNativeImage ? promptCapability?.image : promptCapability?.audio;
      if (supported) return undefined;
      return t('conversation.sendbox.mediaPathFallback', {
        defaultValue: 'This agent has no native support for this file type; it will be sent as a file path.',
      });
    },
    [promptCapability, t]
  );
  const [isMobileSheetOpen, setIsMobileSheetOpen] = useState(false);
  const [initialSentDraft, setInitialSentDraft] = useState<{ conversationId: string; text: string }>();
  const [compactingConversation, setCompactingConversation] = useState<string | null>(null);
  const [currentMode, setCurrentMode] = useState<string | undefined>(session_mode);
  const prepareRuntimeConfig = useCallback(async () => {
    if (teamPermission) return;
  }, [teamPermission]);
  const runtimeConfig = useAcpConfigOptions({
    conversation_id,
    prepareRuntime: prepareRuntimeConfig,
    prepareSetRuntime: teamPermission?.warmupSession,
    configOptionsPort: teamPermission?.configOptionsPort,
    enabled: true,
  });
  const runtimeMode = runtimeConfig.mode;
  const runtimeThoughtLevel = runtimeConfig.thoughtLevel;
  const handleThoughtLevelSetOption = useCallback(
    async (optionId: string, value: string) => runtimeConfig.setConfigOption(optionId, value),
    [runtimeConfig]
  );

  const codexBridgeEnabled = useCodexBridgeEnabled();
  const claudeBridgeEnabled = useClaudeBridgeEnabled();
  const isCodexBridgeLocked = backend === 'codex' && codexBridgeEnabled;
  const isClaudeBridgeLocked = backend === 'claude' && claudeBridgeEnabled;
  const isBridgeLocked = isCodexBridgeLocked || isClaudeBridgeLocked;

  // Drive the mobile sheet's model entry off the same source AcpModelSelector uses
  const {
    model_info,
    canSwitch: canSwitchModel,
    selectModel,
  } = useAcpModelInfo({
    conversation_id,
    backend,
    prepareRuntime: prepareRuntimeConfig,
    prepareSetRuntime: teamPermission?.warmupSession,
    configOptionsPort: teamPermission?.configOptionsPort,
    enabled: isMobile,
    onSelectModelSuccess: () => Message.success(t('agent.model.switchSuccess')),
    onSelectModelFailed: (_modelId, error) =>
      Message.error(getPolicyDenialMessage(error, t) ?? t(configErrorMessageKey(error))),
  });
  useEffect(() => {
    if (!runtimeMode?.currentValue) return;
    setCurrentMode(runtimeMode.currentValue);
  }, [runtimeMode?.currentValue]);

  const handleSheetModeChange = useCallback(
    async (mode: string) => {
      if (!runtimeMode || mode === runtimeMode.currentValue) return;
      try {
        await runtimeConfig.setConfigOption(runtimeMode.id, mode);
        setCurrentMode(mode);
        if (isLeaderInTeam) teamPermission?.propagateMode?.(mode);
        Message.success(t('agentMode.switchSuccess'));
      } catch (error) {
        console.error('[AcpSendBox] Failed to switch mode via sheet:', error);
        Message.error(t(configErrorMessageKey(error)));
      }
    },
    [isLeaderInTeam, runtimeConfig, runtimeMode, t, teamPermission]
  );

  const handleContentChange = useCallback(
    (val: string) => {
      setContent(val);
    },
    [setContent]
  );
  const { setSendBoxHandler } = usePreviewContext();

  // Use useLatestRef to keep latest setters to avoid re-registering handler
  const setContentRef = useLatestRef(setContent);
  const contentRef = useLatestRef(content);
  const atPathRef = useLatestRef(atPath);

  const addOrUpdateMessage = useAddOrUpdateMessage(); // Move this here so it's available in useEffect
  const addOrUpdateMessageRef = useLatestRef(addOrUpdateMessage);
  const runtimeView = useConversationRuntimeView(conversation_id);
  const { markSendStarted, markSendAccepted, markSendFailed, supportsMidturnDelivery } = runtimeView;
  const [sendWhileBusy] = useConfig('chat.sendWhileBusy');
  // Sending mid-reply interjects unless the user chose to queue (settings), or
  // this agent cannot take a message mid-turn.
  const interjectNow = sendWhileBusy !== 'queue' && supportsMidturnDelivery;

  // Shared file handling logic
  const { handleFilesAdded, clearFiles } = useSendBoxFiles({
    atPath,
    uploadFile,
    setAtPath,
    setUploadFile,
  });
  const commandQueueRuntimeGate = teamRuntime?.runtimeGate ?? {
    hydrated: runtimeView.hydrated,
    canSendMessage: runtimeView.canSendMessage,
    isProcessing: runtimeView.isProcessing,
  };
  const isCancelling = runtimeView.state === 'cancelling';
  const isBusy = isCancelling || commandQueueRuntimeGate.isProcessing || !commandQueueRuntimeGate.canSendMessage;

  // Register handler for adding text from preview panel to sendbox
  useEffect(() => {
    const handler = (text: string) => {
      // If there's existing content, add newline and new text; otherwise just set the text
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

  // Check for and send initial message from guid page
  useAcpInitialMessage({
    conversation_id: conversation_id,
    backend,
    setAiProcessing,
    resetState,
    markSendStarted,
    markSendAccepted,
    markSendFailed,
    checkAndUpdateTitle,
    addOrUpdateMessage: addOrUpdateMessageRef.current,
    onInitialSend: setInitialSentDraft,
    onInitialNotSent: (text) => setContentRef.current(text),
  });

  const executeCommand = useCallback(
    async ({ input, files }: Pick<ConversationCommandQueueItem, 'input' | 'files'>) => {
      // Plain user text; the backend resolves each ChatFileRef and injects the
      // [[DREAM_FILES]] marker at the send edge (no front-end path/marker building).
      try {
        if (teamPermission) await teamPermission.warmupSession();
        void checkAndUpdateTitle(conversation_id, input);
        if (teamSendMessage) {
          await teamSendMessage({ input, files });
          recordUserQuestion(conversation_id, input);
          emitter.emit('chat.history.refresh');
          if (files.length > 0) {
            emitter.emit('acp.workspace.refresh');
          }
          return;
        }

        if (!runtimeView.isProcessing) {
          setCompactingConversation(/^\/compact(?:\s|$)/.test(input.trim()) ? conversation_id : null);
        }
        markSendStarted();
        setAiProcessing(true);
        const result = await ipcBridge.acpConversation.sendMessage.invoke({
          input,
          conversation_id,
          files,
        });
        markSendAccepted(result.turn_id, result.runtime, result.msg_id);
        recordUserQuestion(conversation_id, input);
        emitter.emit('chat.history.refresh');
      } catch (error: unknown) {
        setCompactingConversation(null);
        const errorMsg =
          getPolicyDenialMessage(error, t) ||
          getConversationRuntimeWorkspaceErrorMessage(error, t) ||
          parseError(error) ||
          t('common.unknownError');
        const busyError = classifyConversationBusyError(error);
        if (busyError) {
          markSendFailed({
            kind: 'busy_conflict',
            reason: errorMsg,
            busyKind: busyError.kind,
            status: busyError.status,
            code: busyError.code,
          });
          throw error;
        }

        markSendFailed({ kind: 'ordinary', reason: errorMsg });

        // Archived conversation (e.g. legacy Gemini). Backend signals this
        // via HTTP 410 + code='CONVERSATION_ARCHIVED' — identified by code,
        // not by substring matching.
        if (isBackendHttpError(error) && error.code === 'CONVERSATION_ARCHIVED') {
          Message.error({
            content: error.backendMessage || errorMsg,
            duration: 6000,
          });
          setAiProcessing(false);
          throw error;
        }

        const isAuthError =
          errorMsg.includes('[ACP-AUTH-') ||
          errorMsg.includes('authentication failed') ||
          errorMsg.includes('认证失败');
        if (isAuthError) {
          const errorMessage = {
            id: uuid(),
            msg_id: uuid(),
            turn_id: '',
            conversation_id,
            type: 'error',
            data: t('acp.auth.failed', {
              backend,
              error: errorMsg,
              defaultValue: `${backend} authentication failed:

{{error}}

Please check your local CLI tool authentication status`,
            }),
          };

          ipcBridge.acpConversation.responseStream.emit(errorMessage);
        } else {
          addOrUpdateMessageRef.current(
            {
              id: uuid(),
              msg_id: uuid(),
              type: 'tips',
              position: 'center',
              conversation_id,
              created_at: Date.now(),
              content: {
                content: errorMsg,
                type: 'error',
                error: buildSendFailureError(error, errorMsg),
              },
            },
            true
          );
        }

        resetState();
        setAiProcessing(false);
        throw error;
      }

      if (files.length > 0) {
        emitter.emit('acp.workspace.refresh');
      }
    },
    [
      backend,
      checkAndUpdateTitle,
      conversation_id,
      markSendAccepted,
      markSendFailed,
      markSendStarted,
      resetState,
      setAiProcessing,
      t,
      teamPermission,
      teamSendMessage,
      runtimeView.isProcessing,
    ]
  );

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
    // The queue (panel, runner, auto-send) is always live: backends that can
    // deliver mid-turn (supports_midturn_delivery) still need a working
    // enqueue for the explicit "add to queue" entry, and queued items must
    // keep auto-sending once their turn arrives, same as non-supporting
    // backends. What changed is who can trigger enqueue implicitly — see
    // onSendHandler below.
    enabled: true,
    isBusy,
    runtimeGate: commandQueueRuntimeGate,
    onExecute: executeCommand,
  });

  const translate = (key: string, values?: Record<string, unknown>) => String(t(key as never, values as never));

  const onSendHandler = async (typed: string): Promise<void | false> => {
    let message = typed;
    // The mode is off but the message asks for a picture or a video, and a
    // model for that kind is configured. Switch the mode and hand the message
    // back instead of generating straight away: the detection can misread, and
    // a generation the user did not ask for costs real money.
    if (mediaComposer.mode === 'off') {
      const intent = detectMediaIntent(message);
      if (intent && mediaComposer.hasModelFor(intent)) {
        const selectedMode = await confirmMediaIntent(intent, (mode) => mediaComposer.hasModelFor(mode));
        if (selectedMode !== 'chat') {
          mediaComposer.changeMode(selectedMode);
          return false;
        }
      }
    }

    let allFiles = collectChatFileRefs(uploadFile, atPath);
    if (mediaComposer.mode === 'off' && hasSecureAttachment(allFiles)) {
      const expanded = await expandSecureAttachments(typed, allFiles, translate);
      if (expanded.ok === false) {
        if (expanded.reason) Message.error({ content: expanded.reason, duration: 6000 });
        return false;
      }
      ({ input: message, files: allFiles } = expanded.message);
    }

    // Media mode short-circuits the agent: the user asked for a picture, not a
    // conversation about one. The job still belongs to this conversation and
    // renders in it, so switching back to chat is just talking again.
    if (mediaComposer.mode !== 'off') {
      if (mediaComposer.needsModel) {
        Message.warning(t('conversation.mediaModeNoModel'));
        return;
      }
      // Only files with a real path can be a reference image. A project-scoped
      // ref is relative to a project entry the media engine knows nothing
      // about, so passing it would resolve to the wrong file or none at all.
      // Non-images are dropped with a notice: every adapter treats an input as
      // an image, so a PDF surfaced as an opaque provider parse error.
      const { images: referencePaths, rejected } = splitReferenceInputs(
        allFiles
          .filter((file): file is Extract<ChatFileRef, { path: string }> => 'path' in file)
          .map((file) => file.path)
      );
      if (rejected.length) {
        Message.warning(t('conversation.mediaModeNonImageIgnored', { files: rejected.map(baseName).join('、') }));
      }
      clearFiles();
      emitter.emit('acp.selected.file.clear');
      const started = await mediaComposer.submit(message, workspace, referencePaths);
      if (!started.started) {
        Message.error(t('conversation.mediaModeStartFailed', { reason: started.error || '' }));
      }
      return;
    }

    // While the agent is replying, a sent message either interjects into the
    // running turn (the default) or, when the user prefers it or the agent
    // cannot take it, is queued above the composer where it can still be
    // edited, reordered or removed. Queued messages go out one per finished
    // turn; "Send now" on one delivers it into the running turn when the agent
    // supports that, or stops the reply first when it does not
    // (handleSendNowQueued).
    clearFiles();
    emitter.emit('acp.selected.file.clear');
    if (isBusy && !interjectNow) {
      enqueue({ input: message, files: allFiles });
      return;
    }
    await executeCommand({ input: message, files: allFiles });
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
    emitter.emit('acp.selected.file.clear');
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
      // Restore upload refs → uploadFile paths, project refs → atPath items.
      const { uploadFiles, atPath: restoredAtPath } = splitChatFileRefs(item.files);
      setUploadFile(uploadFiles);
      setAtPath(restoredAtPath);
      emitter.emit('acp.selected.file.clear');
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
  });

  const sheetEntries = useMemo<MobileActionSheetEntry[]>(() => {
    if (!isMobile) return [];

    const availableModes =
      runtimeMode?.options.map((item) => ({
        value: item.value,
        label: item.label,
        description: item.description ?? undefined,
      })) ?? [];
    const modeOptions: MobileActionSheetOption[] = availableModes.map((mode) => ({
      key: mode.value,
      label: t(`agentMode.${mode.value}`, { defaultValue: mode.label }),
      description: mode.description,
      active: (runtimeMode?.currentValue ?? currentMode) === mode.value,
    }));

    const modelOptions: MobileActionSheetOption[] =
      canSwitchModel && !isBridgeLocked
        ? (model_info?.available_models ?? []).map((model) => ({
            key: model.id,
            label: (
              <span className='flex items-center gap-6px min-w-0'>
                <span className='min-w-0 truncate'>{model.label || model.id}</span>
                <ModelKindTag {...modelKindLabelByName(mediaProviders, model.id)} />
              </span>
            ),
            description: model.description,
            active: model_info?.current_model_id === model.id,
          }))
        : [];

    const currentModelLabel =
      model_info?.current_model_label || model_info?.current_model_id || t('conversation.welcome.useCliModel');
    const currentModeLabel =
      modeOptions.find((opt) => opt.active)?.label ?? t('agentMode.default', { defaultValue: 'Default' });

    const entries: MobileActionSheetEntry[] = [];

    // Model entry: only when the agent exposes a switchable list. Otherwise
    // (Codex with no list, no info) skip — exposing a no-op row would be noise.
    if (modelOptions.length > 0) {
      entries.push({
        key: 'model',
        icon: <Brain theme='outline' size='16' />,
        label: t('common.model', { defaultValue: 'Model' }),
        meta: currentModelLabel,
        submenu: {
          title: t('common.model', { defaultValue: 'Model' }),
          options: modelOptions,
          onSelect: (id) => selectModel(id),
        },
      });
    }

    if (runtimeThoughtLevel) {
      entries.push({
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
            void handleThoughtLevelSetOption(runtimeThoughtLevel.id, value)
              .then(() => Message.success(t('agent.thoughtLevel.switchSuccess')))
              .catch((error) => Message.error(t(configErrorMessageKey(error))));
          },
        },
      });
    }

    if (modeOptions.length > 0) {
      entries.push({
        key: 'permission',
        icon: <Shield theme='outline' size='16' />,
        label: t('agentMode.permission', { defaultValue: 'Permission' }),
        meta: currentModeLabel,
        submenu: {
          title: t('agentMode.permission', { defaultValue: 'Permission' }),
          options: modeOptions,
          onSelect: (key) => void handleSheetModeChange(key),
        },
      });
    }

    attachEntries.forEach((entry, idx) => {
      entries.push({
        ...entry,
        dividerBefore: idx === 0 ? entries.length > 0 : false,
      });
    });

    if (loadedSkills.length > 0) {
      // Same shared index the SendBox uses — display name + icon for the grid.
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
    canSwitchModel,
    currentMode,
    handleSheetModeChange,
    handleThoughtLevelSetOption,
    isBridgeLocked,
    isMobile,
    loadedMcpStatuses,
    loadedSkills,
    model_info,
    runtimeMode,
    runtimeThoughtLevel,
    selectModel,
    setContent,
    t,
  ]);

  // Accept file-selection events only when targeted at this conversation (or
  // untargeted); on the multi-column team route this stops same-type peers from
  // receiving each other's selections. See emitter EventTypes comment.
  useAddEventListener(
    'acp.selected.file',
    (items: Array<string | FileOrFolderItem>, targetConversationId: string | undefined) => {
      if (targetConversationId === undefined || targetConversationId === conversation_id) setAtPath(items);
    },
    [conversation_id, setAtPath]
  );
  useAddEventListener(
    'acp.selected.file.append',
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
    // Cancelling is best-effort: swallow errors (e.g. backend WS not yet
    // connected → 409) so they don't bubble up as unhandled rejections.
    // UI state is still reset via finally.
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
      console.warn('[AcpSendBox] stop request failed', error);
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
        // Supporting agents can deliver directly into the running turn — no
        // need to stop/restart. Remove the item BEFORE executing (rather than
        // after success) so the queue's own auto-drain effect can never
        // double-pick it: send-now can be clicked while the turn is still
        // busy (isProcessing → canExecute stays false, drain naturally
        // skips) or while idle (canExecute true, drain WOULD race to dequeue
        // the same front-of-queue item concurrently with this manual send).
        // Removing first closes that race in both cases.
        remove(item.id);
        try {
          await executeCommand({ input: item.input, files: item.files });
        } catch {
          // executeCommand already surfaces the failure (busy-conflict toast,
          // error message card, etc.) via its own catch path — don't show a
          // second one. Restore the user's content instead of dropping it:
          // enqueue appends to the end, so promote it back to the front to
          // match "send now" intent (it was already next in line).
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
        running={teamRuntime?.loading ?? (aiProcessing && !hasThinkingMessage)}
        statusText={
          approvalWait
            ? t('conversation.chat.waitingApproval', { command: approvalWait.command })
            : (teamRuntime?.statusText ??
              (aiProcessing && compactingConversation === conversation_id
                ? t('conversation.chat.compacting')
                : undefined))
        }
        externalElapsedSource={Boolean(teamRuntime) || turnStartedAtMs != null}
        startedAtMs={teamRuntime ? (teamRuntime.startedAtMs ?? null) : turnStartedAtMs}
        onStop={effectiveHandleStop}
        onRetryStart={teamRuntime?.onRetryStart ? () => void teamRuntime.onRetryStart?.() : undefined}
      />
      <ExternalReachNotice conversationId={conversation_id} />
      <SendBox
        onMobilePlusClick={isMobile ? () => setIsMobileSheetOpen(true) : undefined}
        value={content}
        onChange={handleContentChange}
        selectedWorkspaceItems={atPath}
        onSelectedWorkspaceItemsChange={(items) => {
          emitter.emit('acp.selected.file', items, conversation_id);
          setAtPath(items);
        }}
        loading={teamRuntime?.loading ?? isBusy}
        initialSentDraft={initialSentDraft}
        active={teamRuntime?.isActive}
        onFocused={teamRuntime?.onFocus}
        disabled={false}
        placeholder={
          // In media mode the input no longer sends a message, so it must stop
          // reading like a chat box — this line is what the user is looking at
          // the instant before they hit Enter.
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
              : t('acp.sendbox.placeholder', {
                  backend: agent_name || backend,
                  defaultValue: `Send message to {{backend}}...`,
                })
        }
        hideChatHint={mediaComposer.mode !== 'off'}
        onStop={effectiveHandleStop}
        className='z-10'
        onFilesAdded={handleFilesAdded}
        hasPendingAttachments={uploadFile.length > 0 || atPath.length > 0}
        enableBtw={isSideQuestionSupported({ type: 'acp', backend })}
        supportedExts={allSupportedExts}
        defaultMultiLine={!isMobile}
        lockMultiLine={!isMobile}
        tools={
          <div className='flex items-center gap-8px min-w-0'>
            <FileAttachButton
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
            {showModeSelector && (
              <AgentModeSelector
                backend={backend}
                conversation_id={conversation_id}
                compact
                initialMode={session_mode}
                compactLeadingIcon={<Shield theme='outline' size='14' fill={iconColors.secondary} />}
                modeLabelFormatter={(mode) => t(`agentMode.${mode.value}`, { defaultValue: mode.label })}
                compactLabelPrefix={t('agentMode.permission')}
                hideCompactLabelPrefixOnMobile
                onModeChanged={isLeaderInTeam ? teamPermission?.propagateMode : undefined}
                beforeRuntimeSync={prepareRuntimeConfig}
                beforeRuntimeSet={teamPermission?.warmupSession}
                configOptionsPort={teamPermission?.configOptionsPort}
              />
            )}
          </div>
        }
        contextFooter={<EnterpriseSceneContext compact />}
        prefix={
          <>
            {uploadFile.length > 0 && (
              <HorizontalFileList>
                {uploadFile.map((path) => (
                  <FilePreview
                    key={path}
                    path={path}
                    hint={mediaPathHintFor(path)}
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
                    return (
                      <Tag
                        key={item.path}
                        color='blue'
                        closable
                        onClose={() => {
                          const newAtPath = atPath.filter((v) => (typeof v === 'string' ? true : v.path !== item.path));
                          emitter.emit('acp.selected.file', newAtPath, conversation_id);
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
        slash_commands={slashCommands}
        onSlashBuiltinCommand={onSlashBuiltinCommand}
        allowSendWhileLoading
        compactActions={false}
        sendButtonPrefix={
          // Agents reporting a window size (UsageUpdate.size) get a progress
          // ring; agents reporting only a token count get a hollow ring whose
          // popover shows the raw count — never a percentage against a
          // guessed denominator. No usage report at all → nothing.
          <>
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
              <ContextUsageIndicator
                tokenUsage={tokenUsage}
                context_limit={context_limit}
                onCompact={
                  !teamSendMessage &&
                  slashCommands.some((command) => command.source === 'acp' && command.name === 'compact')
                    ? () => executeCommand({ input: '/compact', files: [] })
                    : undefined
                }
                // Without this the button renders "this conversation cannot be
                // compacted, start a new one" during the whole window before the
                // backend has answered — advice that discards the very context
                // the user wanted compacted.
                compactSupportStatus={teamSendMessage ? 'ready' : slashCommandsStatus}
                compactDisabled={isBusy || isQueueInteractionLocked || !commandQueueRuntimeGate.hydrated}
              />
            ) : undefined}
          </>
        }
      ></SendBox>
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

export default AcpSendBox;
