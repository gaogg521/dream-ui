/**
 * Copyright 2026 One Work
 */

/**
 * IPC Bridge → HTTP/WS adapter.
 *
 * This file replaces the original IPC bridge calls with HTTP REST and WebSocket
 * calls routed to dreamcore. Electron-native operations (window controls,
 * native dialogs, auto-update, devtools, zoom, CDP, deep links) remain as IPC.
 */

import type { IConfirmation } from '@/common/chat/chatLib';
import type { AcpSlashCommandApiItem } from '@/common/chat/slash/types';
import { bridge } from '@/common/platform/bridge';
import type { MediaJobView } from '@/common/media/jobView';
import { buildListTasksPath } from './teamTaskPath';
import type { OpenDialogOptions } from 'electron';
import type {
  ICssTheme,
  IMcpServer,
  IProvider,
  ISessionMcpServer,
  TChatConversation,
  TConversationRuntimeSummary,
  TProviderWithModel,
} from '../config/storage';
import type {
  Assistant,
  AssistantDetail,
  CreateAssistantRequest,
  ImportAssistantsRequest,
  ImportAssistantsResult,
  MarketplacePersona,
  SetAssistantStateRequest,
  UpdateAssistantRequest,
} from '../types/agent/assistantTypes';
import type {
  EnsureConversationRuntimeResponse,
  GetConfigOptionsResponse,
  SetConfigOptionRequest,
  SetConfigOptionResponse,
} from '../types/platform/acpTypes';
import type {
  CreateProviderRequest,
  FetchModelsAnonymousRequest,
  FetchModelsResponse,
  MeteredAccessResponse,
  MeteredOrderResponse,
  MeteredQuotaStatusResponse,
  ProviderHealthCheckRequest,
  ProviderHealthCheckResponse,
  TopupOrderResponse,
  TrialKeyResponse,
  TrialQuotaStatusResponse,
  UpdateProviderRequest,
} from '../types/provider/providerApi';
import type {
  ITeamAgentRemovedEvent,
  ITeamAgentRenamedEvent,
  ITeamAgentRuntimeStatusEvent,
  ITeamAgentSpawnedEvent,
  ITeamAgentStatusEvent,
  ITeamActivityPage,
  ITeamChildTurnEvent,
  ITeamCreatedEvent,
  ITeamListChangedEvent,
  ITeamMailboxChangedEvent,
  ITeamMailboxMessage,
  ITeamRemovedEvent,
  ITeamRenamedEvent,
  ITeamRunAck,
  ITeamRunEvent,
  ITeamRunStateResponse,
  ITeamSessionChangedEvent,
  ITeamSessionStatusChangedEvent,
  ITeamSlotWorkChangedEvent,
  ITeamTaskChangedEvent,
  ITeamTaskItem,
  ICancelTeamChildTurnParams,
  ICancelTeamRunParams,
  IInterruptTeamAgentParams,
  IPauseTeamSlotParams,
  ISendTeamAgentMessageParams,
  ISendTeamMessageParams,
  ITeamTeammateMessageEvent,
  ITeamInterruptAgentResponse,
  TTeam,
  TeamAssistant,
  TeamContextResetResponse,
} from '../types/team/teamTypes';
import type {
  AutoUpdateReadyResult,
  AutoUpdateStatus,
  InstallerLastFailureMarker,
  UpdateCheckRequest,
  UpdateCheckResult,
  UpdateDownloadCancelRequest,
  UpdateDownloadProgressEvent,
  UpdateDownloadRequest,
  UpdateDownloadResult,
} from '../update/updateTypes';
import type { AgentMetadata } from '@/renderer/utils/model/agentTypes';
import type { Theme } from '@/common/theme/types';
import type { AttachFolderRequest, ProjectDetailDto, ProjectEntryDto } from '@/common/types/project';
import type { ChatFileRef, ContentEncoding } from '@/common/types/chatFile';
import type { ProtocolDetectionRequest, ProtocolDetectionResponse } from '../utils/protocolDetector';
import {
  buildCreateConversationBody,
  fromApiConversation,
  fromApiPaginatedConversations,
  toApiModelOptional,
} from './apiModelMapper';
import {
  httpDelete,
  httpDeleteLocal,
  httpDownloadBinary,
  httpGet,
  httpGetLocal,
  httpPatch,
  httpPost,
  httpPostLocal,
  httpPut,
  httpPutLocal,
  httpUploadMultipart,
  httpRequest,
  stubProvider,
  withResponseMap,
  wsEmitter,
  wsMappedEmitter,
} from './httpBridge';
import { fromApiSearchResult, type ApiMessageSearchItem } from './searchMapper';
import type { IAddTeamAssistantParams, ICreateTeamParams } from './teamMapper';
import {
  fromBackendAssistant,
  fromBackendTeam,
  fromBackendTeamList,
  fromBackendTeamOptional,
  toBackendAssistant,
} from './teamMapper';
import {
  absoluteToRelativePath,
  fromBackendSkillFileNodes,
  fromBackendWorkspaceFlatFiles,
  fromBackendWorkspaceList,
  resolveWebSkillFile,
  resolveWebSkillRoot,
  type RawSkillFileNode,
  type RawWorkspaceFlatFile,
} from './workspaceMapper';

const httpGetClientSetting = <T>(key: string) => ({
  provider: () => {},
  invoke: (async () => {
    const data = await httpRequest<Record<string, T | undefined>>(
      'GET',
      `/api/settings/client?keys=${encodeURIComponent(key)}`
    );
    return data?.[key];
  }) as () => Promise<T | undefined>,
});

// ---------------------------------------------------------------------------
// Shell — routed to POST /api/shell/*
// ---------------------------------------------------------------------------

export const shell = {
  openFile: httpPost<void, string>('/api/shell/open-file', (file_path) => ({ file_path })),
  showItemInFolder: httpPost<void, string>('/api/shell/show-item-in-folder', (file_path) => ({ file_path })),
  openExternal: httpPost<void, string>('/api/shell/open-external', (url) => ({ url })),
  checkToolInstalled: httpPost<boolean, { tool: string }>('/api/shell/check-tool-installed'),
  openFolderWith: httpPost<void, { folder_path: string; tool: 'vscode' | 'terminal' | 'explorer' }>(
    '/api/shell/open-folder-with'
  ),
};

// ---------------------------------------------------------------------------
// Assistants — routed to /api/assistants/*
// ---------------------------------------------------------------------------

export const assistants = {
  list: httpGet<Assistant[], void>('/api/assistants'),
  get: httpGet<AssistantDetail, { id: string; locale?: string }>(
    ({ id, locale }) =>
      `/api/assistants/${encodeURIComponent(id)}${locale ? `?locale=${encodeURIComponent(locale)}` : ''}`
  ),
  create: httpPost<Assistant, CreateAssistantRequest>('/api/assistants'),
  update: httpPut<Assistant, UpdateAssistantRequest>((p) => `/api/assistants/${p.id}`),
  delete: httpDelete<void, { id: string }>((p) => `/api/assistants/${p.id}`),
  setState: httpPatch<Assistant, SetAssistantStateRequest>(
    (p) => `/api/assistants/${p.id}/state`,
    (p) => {
      const { id: _id, ...body } = p;
      return body;
    }
  ),
  import: httpPost<ImportAssistantsResult, ImportAssistantsRequest>('/api/assistants/import'),
  importPersonas: httpPost<ImportAssistantsResult, ImportAssistantsRequest>('/api/assistants/import-personas'),
  marketplace: {
    list: httpGet<MarketplacePersona[], void>('/api/assistants/marketplace'),
    install: httpPost<Assistant, { id: string }>(
      (p) => `/api/assistants/marketplace/${encodeURIComponent(p.id)}/install`
    ),
  },
};

// ---------------------------------------------------------------------------
// Conversation — REST + WS
// ---------------------------------------------------------------------------

export const conversation = {
  create: withResponseMap(
    httpPost<TChatConversation, ICreateConversationParams>('/api/conversations', (p) => buildCreateConversationBody(p)),
    fromApiConversation
  ),
  createWithConversation: withResponseMap(
    httpPost<TChatConversation, { conversation: TChatConversation }>('/api/conversations/clone', (p) => {
      const isDreamEngine = p.conversation.type === 'dream';
      const { model: _rawModel, ...rest } = p.conversation as TChatConversation & {
        model?: TProviderWithModel;
      };
      const clonedConversation: Record<string, unknown> = { ...rest };
      if (isDreamEngine) {
        const model = toApiModelOptional(_rawModel);
        if (model) clonedConversation.model = model;
      }
      return {
        conversation: clonedConversation,
      };
    }),
    fromApiConversation
  ),
  get: withResponseMap(
    httpGet<TChatConversation, { id: string }>((p) => `/api/conversations/${p.id}`, { silentStatuses: [404] }),
    fromApiConversation
  ),
  getAssociateConversation: withResponseMap(
    httpGet<TChatConversation[], { conversation_id: string }>(
      (p) => `/api/conversations/${p.conversation_id}/associated`
    ),
    (list) => list.map(fromApiConversation)
  ),
  listByCronJob: withResponseMap(
    httpGet<TChatConversation[], { cron_job_id: string }>((p) => `/api/cron/jobs/${p.cron_job_id}/conversations`),
    (list) => list.map(fromApiConversation)
  ),
  remove: httpDelete<boolean, { id: string }>((p) => `/api/conversations/${p.id}`),
  // `name_source` qualifies a `name` change: 'user' = explicit rename (backend
  // locks the name against agent-generated titles; also the default when absent),
  // 'auto' = frontend-derived default title (stays agent-overwritable).
  update: httpPatch<
    boolean,
    { id: string; updates: Partial<TChatConversation> & { name_source?: 'user' | 'auto' }; merge_extra?: boolean }
  >(
    (p) => `/api/conversations/${p.id}`,
    (p) => {
      const updates = p.updates as Record<string, unknown>;
      const { model: rawModel, ...rest } = updates;
      const model = toApiModelOptional(rawModel as TProviderWithModel | undefined);
      return {
        ...rest,
        ...(model ? { model } : {}),
        merge_extra: p.merge_extra,
      };
    }
  ),
  reset: httpPost<void, IResetConversationParams>((p) => `/api/conversations/${p.id}/reset`),
  /**
   * Fork the conversation at a message (inclusive) into a new conversation.
   * The backend session materializes on the fork's first open — callers should
   * follow up with `ensureRuntime` on the returned id to surface failures
   * eagerly. Error reasons carry stable `FORK_*` prefixes for i18n mapping.
   */
  fork: withResponseMap(
    httpPost<TChatConversation, { conversation_id: string; message_id: string }>(
      (p) => `/api/conversations/${p.conversation_id}/fork`,
      (p) => ({ message_id: p.message_id })
    ),
    fromApiConversation
  ),
  ensureRuntime: httpPost<EnsureConversationRuntimeResponse, { conversation_id: string }>(
    (p) => `/api/conversations/${p.conversation_id}/runtime/ensure`,
    () => undefined
  ),
  /**
   * Restart the conversation's agent runtime: tears down the cached CLI agent
   * process (cancelling any active turn) and respawns it, resuming the session
   * when possible. Chat history is preserved. Used after external CLI config
   * changes (e.g. a ccswitch channel switch) that a running process cannot
   * pick up on its own.
   */
  restartRuntime: httpPost<EnsureConversationRuntimeResponse, { conversation_id: string }>(
    (p) => `/api/conversations/${p.conversation_id}/runtime/restart`,
    () => undefined
  ),
  activeLease: httpPost<void, { conversation_id: string }>(
    (p) => `/api/conversations/${p.conversation_id}/active-lease`,
    () => undefined
  ),
  stop: httpPost<{ runtime: TConversationRuntimeSummary }, { conversation_id: string; turn_id: string }>(
    (p) => `/api/conversations/${p.conversation_id}/cancel`,
    (p) => ({ turn_id: p.turn_id })
  ),
  killTerminal: httpPost<void, { conversation_id: string; terminal_id: string }>(
    (p) => `/api/conversations/${p.conversation_id}/terminals/${encodeURIComponent(p.terminal_id)}/kill`,
    () => undefined
  ),
  activeCount: httpGet<{ count: number }>('/api/conversations/active-count'),
  sendMessage: httpPost<ISendMessageResult, ISendMessageParams>(
    (p) => `/api/conversations/${p.conversation_id}/messages`,
    (p) => ({
      content: p.input,
      files: p.files,
      loading_id: p.loading_id,
      inject_skills: p.inject_skills,
      ...(p.autoFallback ? { autoFallback: p.autoFallback } : {}),
      reply_requested: p.reply_requested,
    })
  ),
  importShared: httpPost<
    { conversationId: string; importedMessages: number },
    { name: string; messages: Array<{ type: string; content: string; position?: string; createdAt?: number }> }
  >('/api/conversations/import-shared'),
  getSlashCommands: httpGet<AcpSlashCommandApiItem[], { conversation_id: string }>(
    (p) => `/api/conversations/${p.conversation_id}/slash-commands`
  ),
  // Latest context-usage snapshot (ACP UsageUpdate shape: tokens in context /
  // window size / cumulative cost, with per-turn counters under _meta).
  // Null until the agent reports usage.
  getUsage: httpGet<
    {
      used: number;
      size: number;
      cost?: { amount: number; currency: string };
      _meta?: Record<string, unknown>;
    } | null,
    { conversation_id: string }
  >((p) => `/api/conversations/${p.conversation_id}/usage`),
  // On-demand whole-session snapshot (claude `get_context_usage` / `get_session_cost`).
  // Unlike getUsage (a passive per-turn stream the agent pushes on its own), this is a
  // query the agent must be explicitly asked for — only Claude sessions currently
  // declare the capability; every other backend rejects it (400), which callers should
  // treat as "no detail available" rather than a real error to surface.
  getSessionInfo: httpGet<
    {
      context_usage?: { used: number; max: number; categories: Array<{ name: string; tokens: number }> };
      cost_text?: string;
    },
    { conversation_id: string; kind: 'context_usage' | 'session_cost' }
  >((p) => `/api/conversations/${p.conversation_id}/session-info?kind=${p.kind}`),
  askSideQuestion: httpPost<ConversationSideQuestionResult, { conversation_id: string; question: string }>(
    (p) => `/api/conversations/${p.conversation_id}/side-question`,
    (p) => ({ question: p.question })
  ),
  confirmMessage: httpPost<void, IConfirmMessageParams>(
    (p) => `/api/conversations/${p.conversation_id}/confirmations/${encodeURIComponent(p.call_id)}/confirm`,
    (p) => ({ msg_id: p.msg_id, data: p.confirm_key })
  ),
  // Dedicated answer channel for the structured question card (AskUserQuestion)
  // — question answers must not ride the permission confirm endpoint
  // (2026-08-05 ruling). Send either answers[] or decline:true, never both.
  answerAsk: httpPost<void, IAnswerAskParams>(
    (p) => `/api/conversations/${p.conversation_id}/asks/${encodeURIComponent(p.request_id)}/answer`,
    (p) => (p.decline ? { decline: true } : { answers: p.answers ?? [] })
  ),
  listArtifacts: httpGet<IConversationArtifact[], { conversation_id: string }>(
    (p) => `/api/conversations/${p.conversation_id}/artifacts`
  ),
  updateArtifact: httpPatch<
    IConversationArtifact,
    { conversation_id: string; artifact_id: string; status: IConversationArtifactStatus }
  >(
    (p) => `/api/conversations/${p.conversation_id}/artifacts/${p.artifact_id}`,
    (p) => ({ status: p.status })
  ),
  responseStream: wsEmitter<IResponseMessage>('message.stream'),
  userCreated: wsEmitter<{
    conversation_id: string;
    msg_id: string;
    /** Present when the send request carried a client-generated id, letting
     * callers correlate this row with the outgoing send without matching on
     * text/time. Not the canonical id — `msg_id` (the server-assigned id) is
     * what the message list keys on. */
    client_msg_id?: string;
    content: string;
    position: 'right';
    /** 'pending' for a message delivered mid-turn that the agent hasn't
     * consumed yet (see `message.statusChanged`); 'finish' otherwise. */
    status: 'finish' | 'pending';
    hidden: boolean;
    created_at: number;
  }>('message.userCreated'),
  /** Fired when the agent actually consumes a mid-turn-delivered message
   * (claude command_lifecycle Started; codex synthetic receipt). Flips the
   * message row from 'pending' to 'finish'; correlate by `msg_id`, never by
   * text/time. */
  statusChanged: wsEmitter<{
    user_id: string;
    conversation_id: string;
    msg_id: string;
    status: 'finish' | 'pending' | 'error';
  }>('message.statusChanged'),
  artifactStream: wsEmitter<IConversationArtifact>('conversation.artifact'),
  turnCompleted: wsMappedEmitter<IConversationTurnCompletedEvent>('turn.completed', (raw) => {
    const r = raw as Record<string, unknown>;
    const rawLast = (r.last_message ?? r.lastMessage) as Record<string, unknown> | undefined;
    const last_message: IConversationTurnCompletedEvent['last_message'] = rawLast
      ? {
          id: rawLast.id as string | undefined,
          type: rawLast.type as string | undefined,
          content: rawLast.content ?? null,
          status: rawLast.status as string | null | undefined,
          created_at: (rawLast.created_at ?? rawLast.createdAt ?? Date.now()) as number,
        }
      : {
          content: null,
          created_at: Date.now(),
        };
    const rawRuntime = (r.runtime ?? {}) as Record<string, unknown>;
    const runtime: IConversationTurnCompletedEvent['runtime'] = {
      state: (rawRuntime.state ?? 'idle') as IConversationTurnCompletedEvent['runtime']['state'],
      can_send_message: (rawRuntime.can_send_message ?? rawRuntime.canSendMessage ?? true) as boolean,
      has_task: (rawRuntime.has_task ?? rawRuntime.hasTask ?? false) as boolean,
      task_status: (rawRuntime.task_status ??
        rawRuntime.taskStatus) as IConversationTurnCompletedEvent['runtime']['task_status'],
      is_processing: (rawRuntime.is_processing ?? rawRuntime.isProcessing ?? false) as boolean,
      pending_confirmations: (rawRuntime.pending_confirmations ?? rawRuntime.pendingConfirmations ?? 0) as number,
      turn_id: (rawRuntime.turn_id ?? rawRuntime.turnId ?? null) as string | null,
      supports_midturn_delivery: (rawRuntime.supports_midturn_delivery ??
        rawRuntime.supportsMidturnDelivery ??
        false) as boolean,
    };
    const rawModel = (r.model ?? {}) as Record<string, unknown>;
    const model: IConversationTurnCompletedEvent['model'] = {
      platform: (rawModel.platform ?? '') as string,
      name: (rawModel.name ?? '') as string,
      use_model: (rawModel.use_model ?? rawModel.useModel ?? '') as string,
    };
    return {
      session_id: (r.session_id ?? r.sessionId ?? r.conversation_id ?? '') as string,
      turn_id: (r.turn_id ?? r.turnId ?? runtime.turn_id ?? '') as string,
      status: (r.status ?? 'finished') as IConversationTurnCompletedEvent['status'],
      state: (r.state ??
        (r.status === 'finished' ? 'ai_waiting_input' : 'unknown')) as IConversationTurnCompletedEvent['state'],
      detail: (r.detail ?? '') as string,
      can_send_message: (r.can_send_message ?? r.canSendMessage ?? r.status === 'finished') as boolean,
      runtime,
      workspace: (r.workspace ?? '') as string,
      model,
      last_message,
    };
  }),
  listChanged: wsEmitter<IConversationListChangedEvent>('conversation.listChanged'),
  /** A terminal call is held until a company administrator decides (see the backend's LocalToolSecurityGate). */
  approvalPending: wsEmitter<IConversationApprovalPendingEvent>('conversation.approvalPending'),
  approvalResolved: wsEmitter<IConversationApprovalResolvedEvent>('conversation.approvalResolved'),
  /**
   * This conversation's tool calls just reached a host it had never reached
   * before. Fires once per host per conversation, not once per call — the
   * field report's session made hundreds of calls to one bridge, and a notice
   * on each is a notice the user turns off.
   */
  externalHostReached: wsEmitter<IConversationExternalHostReachedEvent>('conversation.externalHostReached'),
  sessionDeliveryCompleted: wsEmitter<{
    user_id: string;
    conversation_id: string;
    peer_conversation_id: string;
  }>('session.delivery.completed'),
  sessionDeliveryFailed: wsEmitter<{
    user_id: string;
    conversation_id: string;
    peer_conversation_id: string;
  }>('session.delivery.failed'),
  // Uses httpRequest directly (instead of httpGet + withResponseMap) because the
  // response mapper needs `workspace` from params to build fullPath/relativePath,
  // and withResponseMap's map function does not receive the original params.
  getWorkspace: {
    provider: () => {},
    invoke: (async (p: { conversation_id: string; workspace: string; path: string; search?: string }) => {
      const rel = absoluteToRelativePath(p.path, p.workspace);
      const url = `/api/conversations/${p.conversation_id}/workspace?path=${encodeURIComponent(rel)}${p.search ? `&search=${encodeURIComponent(p.search)}` : ''}`;
      const raw = await httpRequest<Array<{ name: string; type: string }>>('GET', url);
      return fromBackendWorkspaceList(raw, p.workspace, rel);
    }) as (p: { conversation_id: string; workspace: string; path: string; search?: string }) => Promise<IDirOrFile[]>,
  },
  confirmation: {
    add: wsEmitter<IConfirmation<unknown> & { conversation_id: string }>('confirmation.add'),
    update: wsEmitter<IConfirmation<unknown> & { conversation_id: string }>('confirmation.update'),
    confirm: httpPost<
      void,
      { conversation_id: string; msg_id: string; data: unknown; call_id: string; always_allow?: boolean }
    >(
      (p) => `/api/conversations/${p.conversation_id}/confirmations/${encodeURIComponent(p.call_id)}/confirm`,
      (p) => ({ msg_id: p.msg_id, data: p.data, always_allow: p.always_allow ?? false })
    ),
    list: httpGet<IConfirmation<unknown>[], { conversation_id: string }>(
      (p) => `/api/conversations/${p.conversation_id}/confirmations`
    ),
    remove: wsEmitter<{ conversation_id: string; id: string }>('confirmation.remove'),
  },
  approval: {
    check: httpGet<{ approved: boolean }, { conversation_id: string; action: string; command_type?: string }>(
      (p) =>
        `/api/conversations/${p.conversation_id}/approvals/check?action=${encodeURIComponent(p.action)}${p.command_type ? `&command_type=${encodeURIComponent(p.command_type)}` : ''}`
    ),
  },
};

export const runtime = {
  statusChanged: wsEmitter<IRuntimeStatusEvent>('runtime.statusChanged'),
};

// ---------------------------------------------------------------------------
// Project Explorer control plane — routed to /api/projects/* (HTTP; the data
// plane is the WS fs/* monitor). See explorer-stage3 HTTP contract.
// ---------------------------------------------------------------------------

export const project = {
  /** GET /api/projects/{id} → full project detail incl. all pe roots (entries). */
  get: httpGet<ProjectDetailDto, { project_id: string }>((p) => `/api/projects/${encodeURIComponent(p.project_id)}`),
  /**
   * POST /api/projects/{id}/folders → attach a folder, returns the single new (or,
   * for a subdir, the existing focused) entry. 409 `project_explorer_duplicate` /
   * `project_explorer_overlap` surface via BackendHttpError.code.
   */
  /**
   * POST /api/projects/{id}/resolve-ref → the strongest identity for a file.
   *
   * The explorer and a chat link describe the same file differently (`project` vs
   * `local`), so anything keyed on the ref — tab identity, change subscriptions —
   * would otherwise treat one file as two. This resolves a local path that lives
   * under one of the project's roots into its project form.
   *
   * Always answers with a usable ref: `project` and `upload` come back untouched,
   * and a path outside every root — or one that does not exist — is echoed back
   * rather than raising, so a caller mid-way through opening a missing file still
   * has something to render with. `upgraded` says whether it changed.
   *
   * The comparison stays server-side because case folding is a compile-time
   * platform decision; comparing path strings here would miss matches on macOS and
   * merge distinct files on Linux.
   */
  resolveRef: httpPost<{ file: ChatFileRef; upgraded: boolean }, { project_id: string; file: ChatFileRef }>(
    (p) => `/api/projects/${encodeURIComponent(p.project_id)}/resolve-ref`,
    (p) => ({ file: p.file })
  ),
  attachFolder: httpPost<ProjectEntryDto, { project_id: string } & AttachFolderRequest>(
    (p) => `/api/projects/${encodeURIComponent(p.project_id)}/folders`,
    (p) => (p.display_name ? { uri: p.uri, display_name: p.display_name } : { uri: p.uri })
  ),
  /** DELETE /api/projects/{id}/folders/{pe_id} → 204. Workspace entry is immutable (backend rejects). */
  removeFolder: httpDelete<void, { project_id: string; pe_id: string }>(
    (p) => `/api/projects/${encodeURIComponent(p.project_id)}/folders/${encodeURIComponent(p.pe_id)}`
  ),
};

// ---------------------------------------------------------------------------
// CDP status / config types (used by application, stays IPC)
// ---------------------------------------------------------------------------

export interface ICdpStatus {
  enabled: boolean;
  port: number | null;
  startupEnabled: boolean;
  browserConcurrency?: number;
  configEnabled: boolean;
  /** Whether the runtime gate currently lets agent commands through */
  agentControl: boolean;
  isDevMode: boolean;
}

export interface ICdpConfig {
  browserConcurrency?: number;
  enabled?: boolean;
  port?: number;
}

export type RuntimeStatusScopeKind = 'conversation' | 'mcp' | 'custom_agent';
export type RuntimeResourceKind = 'node' | 'acp_tool';
export type RuntimeStatusPhase = 'waiting_for_lock' | 'downloading' | 'extracting' | 'validating' | 'ready' | 'failed';
export type RuntimeFailureKind =
  | 'timeout'
  | 'download_failed'
  | 'http_status'
  | 'checksum_mismatch'
  | 'validation_failed'
  | 'unsupported_platform'
  | 'bundled_resource_missing'
  | 'bundled_resource_invalid'
  | 'activation_io_failed'
  | 'unknown';

export interface IRuntimeStatusScope {
  kind: RuntimeStatusScopeKind;
  id: string;
}

export interface IRuntimeStatusEvent {
  resource: RuntimeResourceKind;
  resource_id?: string;
  scope: IRuntimeStatusScope;
  phase: RuntimeStatusPhase;
  failure_kind?: RuntimeFailureKind;
  message?: string;
  status_code?: number;
}

export interface IStartOnBootStatus {
  supported: boolean;
  enabled: boolean;
  isPackaged: boolean;
  platform: string;
}

/** Hardware acceleration / GPU recovery status — see process/utils/gpuRecovery */
export type IGpuOverride = 'force-on' | 'force-off';

export interface IGpuStatus {
  /** User-set override; null means follow auto-recovery */
  userOverride: IGpuOverride | null;
  /** Whether auto-recovery has disabled hardware acceleration after repeated crashes */
  autoDisabled: boolean;
  crashCount: number;
  lastCrashAt: number | null;
}

export interface IAppRestartResult {
  restarted: boolean;
  manualRestartRequired: boolean;
  reason?: 'dev-mode';
}

/**
 * Stable per-install identity used for the enterprise runtime-node roster
 * (see `useRuntimeNodeHeartbeat`). `machineId` is a UUID generated once and
 * persisted under the app's work dir — it identifies THIS DESKTOP INSTALL,
 * not the signed-in user, so re-logging-in or switching enterprise accounts
 * on the same machine keeps reporting the same node.
 */
export interface IRuntimeNodeIdentity {
  machineId: string;
  hostname: string;
  ipAddresses: string[];
}

/**
 * Extracted plain text from a local file or fetched URL, for enterprise RAG
 * knowledge-base document import (text/markdown/HTML/PDF/Word/PowerPoint/
 * Excel/OpenDocument). See `process/utils/documentTextExtraction.ts`.
 */
export interface IExtractedDocument {
  text: string;
  mimeType: string;
  suggestedTitle: string | null;
}

export type IExtractRagFileResult =
  | ({ filePath: string; fileName: string; fileSize: number } & IExtractedDocument)
  | { filePath: string; fileName: string; fileSize: number; error: string };

/**
 * Raw (unextracted) text content of a user-picked `.md` file, for the
 * persona-import modal — unlike `IExtractRagFileResult`, this preserves the
 * exact bytes (YAML frontmatter + body) so the renderer can parse it itself.
 */
export type IReadTextFilesResult =
  | { filePath: string; fileName: string; content: string }
  | { filePath: string; fileName: string; error: string };

export type IRendererLogLevel = 'debug' | 'info' | 'warn' | 'error';

export interface IRendererLogEntry {
  level: IRendererLogLevel;
  tag: string;
  message: string;
  data?: unknown;
}

// ---------------------------------------------------------------------------
// Application — stays IPC (Electron-native)
// ---------------------------------------------------------------------------

export const application = {
  restart: bridge.buildProvider<IAppRestartResult, void>('restart-app'),
  /**
   * Tell the main process where governance requests should go, so the built-in
   * team-knowledge MCP tool can reach the same backend the UI talks to.
   *
   * Needed because the enterprise session lives in renderer localStorage, which
   * the main process cannot read (see `enterpriseMode.ts`). Pass `null` to fall
   * back to the local backend. The token is held in main memory only — never
   * persisted, never logged.
   */
  setGovernanceEndpoint: bridge.buildProvider<void, { baseUrl: string; token: string } | null>(
    'set-governance-endpoint'
  ),
  openDevTools: bridge.buildProvider<boolean, void>('open-dev-tools'),
  isDevToolsOpened: bridge.buildProvider<boolean, void>('is-dev-tools-opened'),
  systemInfo: withResponseMap(
    httpGet<{ cache_dir: string; work_dir: string; log_dir: string; platform: string; arch: string }, void>(
      '/api/system/info'
    ),
    (raw) => ({
      cacheDir: raw.cache_dir,
      workDir: raw.work_dir,
      logDir: raw.log_dir,
      platform: raw.platform,
      arch: raw.arch,
    })
  ),
  getPath: bridge.buildProvider<string, { name: 'desktop' | 'home' | 'downloads' }>('app.get-path'),
  // Electron-local: copies cache dir + persists to ProcessEnv, paired with restart.
  // The backend reads ONE_*_DIR env vars on boot, so it does not own this config.
  updateSystemInfo: bridge.buildProvider<void, { cacheDir: string; workDir: string; logDir?: string }>(
    'update-system-info'
  ),
  getZoomFactor: bridge.buildProvider<number, void>('app.get-zoom-factor'),
  setZoomFactor: bridge.buildProvider<number, { factor: number }>('app.set-zoom-factor'),
  getCdpStatus: bridge.buildProvider<IBridgeResponse<ICdpStatus>, void>('app.get-cdp-status'),
  updateCdpConfig: bridge.buildProvider<IBridgeResponse<ICdpConfig>, Partial<ICdpConfig>>('app.update-cdp-config'),
  /**
   * 清空应用内浏览器的登录态与缓存（cookie / localStorage / 缓存）。
   * 登录态是全局共享的，所以这是唯一的"退出所有网站登录"入口。
   *
   * Clear the in-app browser's sign-in state and cache (cookies / localStorage /
   * caches). Sign-in state is globally shared, so this is the only way to sign out
   * of every site the agent or user logged into.
   */
  clearBrowserData: bridge.buildProvider<IBridgeResponse<void>, { cacheOnly: true } | void>('app.clear-browser-data'),
  /**
   * 渲染进程把侧边浏览器 webview 的 webContents id 报给主进程，用于把单目标 CDP 通道
   * 附加到它。
   *
   * 为什么必须由渲染进程报：webview 的句柄只存在于渲染进程（webviewRef），主进程无法
   * 凭空知道哪个 webContents 是「侧边浏览器」。主进程会校验 getType() === 'webview'，
   * 所以即使这个通道被误用也无法拿主窗口去附加。
   *
   * The renderer reports the in-app browser webview's webContents id so the single-target
   * CDP bridge can attach to it. It must come from the renderer because the webview handle
   * only exists there (webviewRef); main cannot otherwise tell which WebContents is the
   * in-app browser. Main validates getType() === 'webview', so even a misused call cannot
   * attach to the main window.
   */
  reportBrowserWebContentsId: bridge.buildProvider<
    IBridgeResponse<void>,
    { webContentsId: number; owner?: string; active?: boolean }
  >('app.report-browser-webcontents-id'),
  browserDownloadChanged:
    bridge.buildEmitter<import('../browserDownload').BrowserDownload>('app.browser-download-changed'),
  browserDownloads: bridge.buildProvider<import('../browserDownload').BrowserDownload[], void>('app.browser-downloads'),
  revealBrowserDownload: bridge.buildProvider<boolean, string>('app.reveal-browser-download'),
  agentBrowserIdle: bridge.buildEmitter<string>('app.agent-browser-idle'),
  agentBrowserRequested: bridge.buildEmitter<string | void>('app.agent-browser-requested'),
  getStartOnBootStatus: bridge.buildProvider<IBridgeResponse<IStartOnBootStatus>, void>('app.get-start-on-boot-status'),
  setStartOnBoot: bridge.buildProvider<IBridgeResponse<IStartOnBootStatus>, { enabled: boolean }>(
    'app.set-start-on-boot'
  ),
  getRuntimeNodeIdentity: bridge.buildProvider<IRuntimeNodeIdentity, void>('app.get-runtime-node-identity'),
  // RAG knowledge-base document import: pick paths first via dialog.showOpen,
  // then extract text from each (batch — per-file errors don't fail the rest).
  extractRagDocumentFiles: bridge.buildProvider<IExtractRagFileResult[], { filePaths: string[]; jobId?: string }>(
    'app.extract-rag-document-files'
  ),
  /** Stops the extraction started with this `jobId` (kills its worker). */
  cancelRagExtraction: bridge.buildProvider<void, { jobId: string }>('app.cancel-rag-extraction'),
  // A provider that throws never answers over this bridge (the caller would wait forever), so failures are values.
  // The bridge drops any single message over 50 MiB, so an original is read in slices, never as one base64 blob.
  readRagSourceChunk: bridge.buildProvider<
    { name: string; size: number; base64: string } | { error: string },
    { filePath: string; offset: number; length: number }
  >('app.read-rag-source-chunk'),
  extractRagDocumentUrl: bridge.buildProvider<IExtractedDocument, { url: string }>('app.extract-rag-document-url'),
  // Persona-import modal: pick paths via dialog.showOpen, then read each
  // file's raw text content (no extraction/transformation — frontmatter must
  // survive intact for the renderer to parse).
  readTextFiles: bridge.buildProvider<IReadTextFilesResult[], { filePaths: string[] }>('app.read-text-files'),
  getGpuStatus: bridge.buildProvider<IBridgeResponse<IGpuStatus>, void>('app.get-gpu-status'),
  setGpuOverride: bridge.buildProvider<IBridgeResponse<IGpuStatus>, { override: IGpuOverride | null }>(
    'app.set-gpu-override'
  ),
  writeRendererLog: bridge.buildProvider<void, IRendererLogEntry>('app.write-renderer-log'),
  logStream: bridge.buildEmitter<{ level: 'log' | 'warn' | 'error'; tag: string; message: string; data?: unknown }>(
    'app.log-stream'
  ),
  devToolsStateChanged: bridge.buildEmitter<{ isOpen: boolean }>('app.devtools-state-changed'),
};

// ---------------------------------------------------------------------------
// Update — stays IPC (Electron-native auto-updater)
// ---------------------------------------------------------------------------

export const update = {
  open: bridge.buildEmitter<{ source?: 'menu' | 'about' | 'tray' }>('update.open'),
  check: bridge.buildProvider<IBridgeResponse<UpdateCheckResult>, UpdateCheckRequest>('update.check'),
  consumeInstallerLastFailure: bridge.buildProvider<IBridgeResponse<InstallerLastFailureMarker | null>, void>(
    'update.installer-last-failure.consume'
  ),
  download: bridge.buildProvider<IBridgeResponse<UpdateDownloadResult>, UpdateDownloadRequest>('update.download'),
  cancelDownload: bridge.buildProvider<IBridgeResponse, UpdateDownloadCancelRequest>('update.download.cancel'),
  downloadProgress: bridge.buildEmitter<UpdateDownloadProgressEvent>('update.download.progress'),
};

// ---------------------------------------------------------------------------
// Media jobs — image/video generation running in the main process
// ---------------------------------------------------------------------------

/**
 * Media jobs outlive the tool call that started them (a video can run for
 * minutes and the agent's CLI may cut the call off long before it finishes), so
 * the UI cannot learn about them by watching the conversation stream.
 *
 * Two operations, deliberately: `listJobs` gives a surface its starting state
 * and `jobUpdated` keeps it current. A stream alone would leave a reloaded
 * window blind to everything already in flight — which is exactly the case the
 * job engine was built to survive.
 */
export const media = {
  /**
   * Start a generation directly, without going through an agent.
   *
   * This is the path behind the send box's media mode. Unlike an MCP tool call
   * it carries a model and a conversation, which is what makes per-conversation
   * model and parameter choices possible at all — an MCP call reaches the
   * engine with no caller identity.
   *
   * Returns as soon as the job is queued; progress and the result arrive on
   * `jobUpdated`, so a video that takes minutes does not hold the call open.
   */
  startJob: bridge.buildProvider<
    { job?: MediaJobView; error?: string },
    {
      kind: 'image' | 'video';
      prompt: string;
      params?: Record<string, unknown>;
      inputUris?: string[];
      workspaceDir?: string;
      model?: string;
      conversationId?: string;
    }
  >('media.jobs.start'),
  listJobs: bridge.buildProvider<MediaJobView[], void>('media.jobs.list'),
  cancelJob: bridge.buildProvider<boolean, { jobId: string }>('media.jobs.cancel'),
  jobUpdated: bridge.buildEmitter<MediaJobView>('media.jobs.updated'),
};

export const autoUpdate = {
  check: bridge.buildProvider<
    IBridgeResponse<{ updateInfo?: { version: string; releaseDate?: string; releaseNotes?: string } }>,
    { includePrerelease?: boolean }
  >('auto-update.check'),
  restoreDownloaded: bridge.buildProvider<IBridgeResponse<AutoUpdateReadyResult>, void>(
    'auto-update.restore-downloaded'
  ),
  download: bridge.buildProvider<IBridgeResponse, void>('auto-update.download'),
  cancelDownload: bridge.buildProvider<IBridgeResponse, void>('auto-update.download.cancel'),
  quitAndInstall: bridge.buildProvider<void, void>('auto-update.quit-and-install'),
  status: bridge.buildEmitter<AutoUpdateStatus>('auto-update.status'),
};

// ---------------------------------------------------------------------------
// Dialog — native IPC picker on Electron, server-side picker on WebUI
// ---------------------------------------------------------------------------

export type ShowOpenOptions =
  | { defaultPath?: string; properties?: OpenDialogOptions['properties']; filters?: OpenDialogOptions['filters'] }
  | undefined;

export type ShowOpenHandler = (options: ShowOpenOptions) => Promise<string[] | undefined>;

/**
 * `show-open` is an Electron-only IPC channel: on WebUI the bridge speaks over a
 * WebSocket whose server side has no provider for it, so an invoke would hang
 * forever with no rejection — every directory/file picker silently does nothing.
 *
 * The renderer registers a server-side picker here during startup. Electron is
 * unaffected: `window.electronAPI` is present there, so the native dialog wins.
 */
let webShowOpenHandler: ShowOpenHandler | null = null;

export const registerWebShowOpenHandler = (handler: ShowOpenHandler | null): void => {
  webShowOpenHandler = handler;
};

const nativeShowOpen = bridge.buildProvider<string[] | undefined, ShowOpenOptions>('show-open');

/** Detect Electron at call time because this adapter is shared by Electron and WebUI renderers. */
const isElectronRenderer = (): boolean =>
  typeof window !== 'undefined' && Boolean((window as { electronAPI?: unknown }).electronAPI);

export type ShowSaveOptions = { defaultPath?: string; filters?: OpenDialogOptions['filters'] } | undefined;

/**
 * Electron-only, and deliberately without the WebUI fallback `show-open` has.
 * A save dialog names a path on the machine running the backend, and in WebUI
 * that is a server the user cannot browse. Callers gate on
 * {@link isNativeDialogAvailable} rather than offering a picker that would
 * write somewhere the user never sees.
 */
const nativeShowSave = bridge.buildProvider<string | undefined, ShowSaveOptions>('show-save');

/** Whether native file dialogs are available (Electron desktop, not WebUI). */
export const isNativeDialogAvailable = (): boolean => isElectronRenderer();

export const dialog = {
  showOpen: {
    provider: nativeShowOpen.provider,
    invoke: ((options?: ShowOpenOptions) => {
      if (!isElectronRenderer() && webShowOpenHandler) {
        return webShowOpenHandler(options);
      }
      return nativeShowOpen.invoke(options);
    }) as typeof nativeShowOpen.invoke,
  },
  showSave: nativeShowSave,
};

// ---------------------------------------------------------------------------
// Memory — Claude Code 记忆管理（本地 ~/.claude/projects/.../memory + CLAUDE.md）
// 桌面端 Electron IPC，文件操作在主进程执行；WebUI 远端模式不支持。
// ---------------------------------------------------------------------------

export type MemoryFileEntry = {
  name: string;
  filename: string;
  path: string;
  content: string;
  updatedAt: number;
};

export type ProjectClaudeInfo = { exists: boolean; content: string; path: string };

/** One memory file of the built-in engine. */
export type EngineMemoryFile = {
  name: string;
  filename: string;
  path: string;
  content: string;
  updatedAt: number;
};

/**
 * A directory of the built-in engine's memory.
 * `shared` is read by every conversation without a project of its own; `project` belongs to a
 * folder the person chose; `conversation` is what older releases wrote per throwaway workspace.
 */
export type EngineMemoryGroup = {
  id: string;
  kind: 'shared' | 'project' | 'conversation';
  label: string;
  dir: string;
  files: EngineMemoryFile[];
  updatedAt: number;
};

export type EngineMemoryOverview = { baseDir: string; groups: EngineMemoryGroup[] };

/** What tidying a memory directory would do, and whether there is a backup to go back to. */
export type EngineCompactionStatus = {
  /** Memory files, not counting the index. */
  total: number;
  /** Old memories that tidying would fold into per-type, per-month files. */
  mergeable: number;
  /** The directory is long enough that tidying should be offered to the person. */
  suggested: boolean;
  backup: { id: string; createdAt: number } | null;
};

export type EngineCompactionResult = { merged: number; mergedInto: number; kept: number; backupId: string };

/** Coding agents whose instruction files this app can show and edit. */
export type AgentMemoryKey = 'claude' | 'codex' | 'gemini' | 'opencode';
export type AgentMemoryScope = 'global' | 'project';

export type AgentMemoryInfo = {
  key: AgentMemoryKey;
  label: string;
  /** The agent's config directory exists on this computer, i.e. it has been used here. */
  used: boolean;
  globalPath: string;
  globalExists: boolean;
  /** The file name used in a project folder (created there when none exists). */
  projectFileName: string;
};

export type AgentMemoryFile = { path: string; exists: boolean; content: string };

/** Resolved paths for Claude Code–style memory tied to a single project root */
export type MemoryScopeInfo = {
  /** Directory used for ~/.claude/projects/{sanitized}/memory and project CLAUDE.md */
  effectiveRoot: string;
  /** User override from Settings (memory.claudeProjectRoot), or null when using workDir only */
  configuredRoot: string | null;
  /** Additional project roots specified by the user */
  additionalRoots: string[];
  /** All resolved auto-memory directories, including the main root and extra roots */
  absoluteMemoryDirs: string[];
  projectClaudePath: string;
  projectClaudeExists: boolean;
  globalClaudePath: string;
  /** getSystemDir().workDir (app "工作目录") */
  appWorkDir: string;
};

// ---------------------------------------------------------------------------
// Web search — provider connectivity test for the settings form
// ---------------------------------------------------------------------------

/** What a "test" tells the user about one configured search provider. */
export type WebSearchTestResult = {
  ok: boolean;
  /** Ready-to-show line: how many results, or why it failed. */
  message: string;
  /** Present on success, so the user sees the search really returned something. */
  sampleTitle?: string;
};

/**
 * Runs in the main process because the renderer cannot: `webSecurity` is on, and
 * search APIs send no CORS headers, so a fetch from the page is blocked before
 * it leaves. Main-process code has no such restriction and reuses the exact
 * request builder the MCP tool uses.
 */
export const webSearch = {
  test: bridge.buildProvider<
    WebSearchTestResult,
    {
      providerId: string;
      apiKey: string;
      baseUrl?: string;
      /** Request-shape settings, needed by the user-defined provider. */
      options?: Record<string, string>;
    }
  >('webSearch.test'),
};

// ---------------------------------------------------------------------------
// Credential — OS-backed encryption for locally remembered login credentials
// (the login page's "remember me"). The renderer cannot call Electron's
// `safeStorage` directly (it's a main-process-only API), so this proxies
// encrypt/decrypt through IPC. Electron-only: WebUI has no main process behind
// it to answer these channels, so callers must gate on
// {@link isNativeDialogAvailable} before invoking — otherwise the call hangs
// forever instead of rejecting, same as `show-open` above.
// ---------------------------------------------------------------------------

export type CredentialCryptoResult = { success: true; data: { value: string } } | { success: false; msg: string };

export const credential = {
  /** Whether this OS/session can actually encrypt (`safeStorage.isEncryptionAvailable()`). */
  isAvailable: bridge.buildProvider<boolean, void>('credential.isAvailable'),
  encrypt: bridge.buildProvider<CredentialCryptoResult, { plainText: string }>('credential.encrypt'),
  decrypt: bridge.buildProvider<CredentialCryptoResult, { cipherText: string }>('credential.decrypt'),
};

export const memory = {
  list: bridge.buildProvider<MemoryFileEntry[], void>('memory.list'),
  read: bridge.buildProvider<string, { filename: string; path?: string }>('memory.read'),
  write: bridge.buildProvider<void, { filename: string; content: string; path?: string }>('memory.write'),
  delete: bridge.buildProvider<void, { filename: string; path?: string }>('memory.delete'),
  openInEditor: bridge.buildProvider<void, { filename: string; path?: string }>('memory.openInEditor'),
  projectClaude: bridge.buildProvider<ProjectClaudeInfo, void>('memory.projectClaude'),
  writeProjectClaude: bridge.buildProvider<void, { content: string }>('memory.writeProjectClaude'),
  getScope: bridge.buildProvider<MemoryScopeInfo, void>('memory.getScope'),
  setClaudeProjectRoot: bridge.buildProvider<void, { path: string | null }>('memory.setClaudeProjectRoot'),
  setClaudeProjectRoots: bridge.buildProvider<void, { path: string | null; extraRoots: string[] }>(
    'memory.setClaudeProjectRoots'
  ),
  suggestRoots: bridge.buildProvider<string[], void>('memory.suggestRoots'),
  /** Built-in engine memory (the files the model itself reads and writes). */
  engineList: bridge.buildProvider<EngineMemoryOverview, void>('memory.engineList'),
  engineImportReference: bridge.buildProvider<
    { filename: string },
    { title: string; description: string; content: string }
  >('memory.engineImportReference'),
  engineWrite: bridge.buildProvider<void, { groupId: string; filename: string; content: string }>('memory.engineWrite'),
  engineDelete: bridge.buildProvider<void, { path: string }>('memory.engineDelete'),
  /** Tidying a long memory directory: ask what it would do, do it (after a backup), undo it. */
  claudeCompactionStatus: bridge.buildProvider<EngineCompactionStatus & { groupId: string; label: string }, void>(
    'memory.claudeCompactionStatus'
  ),
  claudeCompact: bridge.buildProvider<EngineCompactionResult, { groupId: string }>('memory.claudeCompact'),
  claudeUndoCompaction: bridge.buildProvider<{ restored: boolean; backupId?: string }, { groupId: string }>(
    'memory.claudeUndoCompaction'
  ),
  engineCompactionStatus: bridge.buildProvider<EngineCompactionStatus, { groupId: string }>(
    'memory.engineCompactionStatus'
  ),
  engineCompact: bridge.buildProvider<EngineCompactionResult, { groupId: string }>('memory.engineCompact'),
  engineUndoCompaction: bridge.buildProvider<{ restored: boolean; backupId?: string }, { groupId: string }>(
    'memory.engineUndoCompaction'
  ),
  /** Other agents' instruction files: list the agents, read / write / open one file. */
  agentList: bridge.buildProvider<AgentMemoryInfo[], void>('memory.agentList'),
  agentRead: bridge.buildProvider<AgentMemoryFile, { agent: AgentMemoryKey; scope: AgentMemoryScope }>(
    'memory.agentRead'
  ),
  agentWrite: bridge.buildProvider<void, { agent: AgentMemoryKey; scope: AgentMemoryScope; content: string }>(
    'memory.agentWrite'
  ),
  agentOpen: bridge.buildProvider<void, { agent: AgentMemoryKey; scope: AgentMemoryScope }>('memory.agentOpen'),
  engineMoveToShared: bridge.buildProvider<
    { moved: number; renamed: number; duplicates: number },
    { groupIds: string[] }
  >('memory.engineMoveToShared'),
};

// ---------------------------------------------------------------------------
// File System — routed to /api/fs/* and /api/skills/*
// ---------------------------------------------------------------------------

export type SkillFileNode = {
  name: string;
  relativePath: string;
  type: 'directory' | 'file';
  children?: SkillFileNode[];
};

// Keep both transports available: Electron owns dedicated skill-file IPC channels,
// while WebUI must use the backend's workspace-scoped filesystem endpoints.
const webListSkillFiles = httpPost<RawSkillFileNode[], { dir: string; root: string }>('/api/fs/dir');
const webReadSkillFile = httpPost<string | null, { path: string; workspace: string }>('/api/fs/read');
const nativeListSkillFiles = bridge.buildProvider<SkillFileNode[], { skill_location: string }>('skills.files.list');
const nativeReadSkillFile = bridge.buildProvider<string, { skill_location: string; relative_path: string }>(
  'skills.files.read'
);

/** Raw metadata as the backend serializes it (snake_case). */
type RawFileMetadata = {
  name: string;
  path: string;
  size: number;
  type: string;
  last_modified: number;
  is_directory?: boolean;
};

/** Map backend snake_case metadata to the camelCase {@link IFileMetadata}. */
function fromBackendFileMetadata(raw: RawFileMetadata): IFileMetadata {
  return {
    name: raw.name,
    path: raw.path,
    size: raw.size,
    type: raw.type,
    lastModified: raw.last_modified,
    isDirectory: raw.is_directory,
  };
}

export const fs = {
  getFilesByDir: httpPost<Array<IDirOrFile>, { dir: string; root: string }>('/api/fs/dir'),
  // Reveal a project-scoped entry in the OS file manager (Finder/Explorer).
  // The backend resolves the pe-ref to an absolute path (resolve_reference) and
  // calls shell.showItemInFolder — the front end never builds the absolute path
  // (avoids the Windows verbatim `\\?\` pitfall). Electron-only at the call site.
  reveal: httpPost<void, { pe_id: string; relative_path: string }>('/api/fs/reveal'),
  // Copy a project-scoped entry's absolute device path to the OS clipboard, for
  // the Explorer "copy absolute path" action. Mirrors reveal: the backend resolves
  // the path AND writes the clipboard itself, returning void — the front end never
  // receives the absolute path. Electron desktop-only (a remote WebUI must not use
  // it). Errors come back as codes only, never a message containing a path.
  copyAbsolutePath: httpPost<void, { pe_id: string; relative_path: string }>('/api/fs/copy-absolute-path'),
  // Open a file in the OS default application, addressed by ChatFileRef so it
  // works for all three ref kinds (project / local / upload). The backend
  // resolves the ref and shells out; the front end never receives an absolute
  // path — errors come back as codes only (FILE_NOT_FOUND / REVEAL_FAILED /
  // INTERNAL_ERROR), never a message containing a path. This is the escape hatch
  // for tabs that cannot be previewed (oversized, unsupported), including
  // explorer-opened files that deliberately carry no file_path.
  openSystem: httpPost<void, { file: ChatFileRef }>('/api/fs/open-system'),
  listWorkspaceFiles: withResponseMap(
    httpPost<Array<RawWorkspaceFlatFile>, { root: string }>('/api/fs/list'),
    fromBackendWorkspaceFlatFiles
  ),
  getImageBase64: httpPost<string | null, { path: string; workspace?: string }>('/api/fs/image-base64'),
  fetchRemoteImage: httpPost<string, { url: string }>('/api/fs/fetch-remote-image'),
  readFile: httpPost<string | null, { path: string; workspace?: string }>('/api/fs/read'),
  writeFile: httpPost<boolean, { path: string; data: string; workspace?: string }>('/api/fs/write'),
  createZip: httpPost<
    boolean,
    {
      path: string;
      workspace?: string;
      source_root?: string;
      request_id?: string;
      files: Array<{
        name: string;
        content?: string | Uint8Array;
        source_path?: string;
      }>;
    }
  >('/api/fs/zip'),
  cancelZip: httpPost<boolean, { request_id: string }>('/api/fs/zip/cancel'),
  getFileMetadata: withResponseMap(
    httpPost<RawFileMetadata, { path: string; workspace?: string }>('/api/fs/metadata'),
    fromBackendFileMetadata
  ),
  // ── ChatFileRef content endpoints (PR-2: preview I/O by ref identity) ──────
  // Read a file addressed by ChatFileRef; `encoding` selects text (utf8) vs image
  // data URL (dataurl) vs raw base64. Backend: POST /api/fs/content → String.
  readContent: httpPost<string, { file: ChatFileRef; encoding: ContentEncoding }>('/api/fs/content'),
  // Write a file addressed by ChatFileRef. Optimistic concurrency: when `ifMatch`
  // (last-known mtime ms) is set it travels as the `If-Match` header, and a stale
  // value yields 409 Conflict (surfaced as BackendHttpError.status). PUT /api/fs/content.
  writeContent: httpPut<boolean, { file: ChatFileRef; data: string; ifMatch?: number }>(
    '/api/fs/content',
    ({ file, data }) => ({ file, data }),
    ({ ifMatch }) => (ifMatch != null ? { 'If-Match': String(ifMatch) } : undefined)
  ),
  // Metadata for a ChatFileRef-addressed file; backend snake_case is mapped to the
  // camelCase IFileMetadata the preview layer reads. POST /api/fs/content/metadata.
  getContentMetadata: withResponseMap(
    httpPost<RawFileMetadata, { file: ChatFileRef }>('/api/fs/content/metadata'),
    fromBackendFileMetadata
  ),
  // Import OS files into a project entry's directory (A-paste). `target` is the
  // drop-target pe + relative dir ('' = its root). Name conflicts are reported in
  // `failed_files` (not overwritten); directories are rejected there this round.
  copyFilesToProject: httpPost<
    { copied_files: string[]; failed_files: Array<{ path: string; reason: string }> },
    { file_paths: string[]; target: { pe_id: string; relative_path: string }; source_root?: string }
  >('/api/fs/copy'),
  readBuiltinRule: httpPost<string, { file_name: string }>('/api/skills/builtin-rule'),
  readBuiltinSkill: httpPost<string, { file_name: string }>('/api/skills/builtin-skill'),
  readAssistantRule: httpPost<string, { assistant_id: string; locale?: string }>('/api/skills/assistant-rule/read'),
  writeAssistantRule: httpPost<boolean, { assistant_id: string; content: string; locale?: string }>(
    '/api/skills/assistant-rule/write'
  ),
  deleteAssistantRule: httpDelete<boolean, { assistant_id: string }>(
    (p) => `/api/skills/assistant-rule/${p.assistant_id}`
  ),
  listAvailableSkills: httpGet<
    Array<{
      name: string;
      description: string;
      location: string;
      relative_location?: string;
      is_auto_inject: boolean;
      is_custom: boolean;
      source: 'builtin' | 'custom' | 'cron' | 'extension' | 'team';
      /** Enterprise category/tag metadata (C2-2), from the SKILL.md frontmatter of team skills. */
      category?: string;
      tags?: string[];
      /** Human-facing display name from the SKILL.md frontmatter (often CJK). Display-only. */
      display_name?: string;
      /** Icon file beside SKILL.md, served at '/api/skills/{name}/icon'. Display-only. */
      icon_file?: string;
    }>,
    void
  >('/api/skills'),
  // M3: materialize enterprise-distributed team skills onto local disk.
  // Always targets the LOCAL backend (even in client mode) — the team skills
  // are fetched from the (possibly remote) registry, then persisted locally
  // for offline use. Standalone mode never calls this.
  syncTeamSkills: httpPostLocal<
    { written: string[]; removed: string[]; kept: number },
    {
      skills: Array<{
        id: string;
        name: string;
        description: string;
        content: string;
        autoActive: boolean;
        /** Enterprise category/tag metadata (C2-2), written into the SKILL.md frontmatter. */
        category?: string | null;
        tags?: string[];
      }>;
      authoritative: boolean;
    }
  >('/api/skills/team-sync'),
  // M3: materialize enterprise-distributed team MCP connectors into the LOCAL
  // MCP config (offline-first). Same local-backend contract as syncTeamSkills.
  syncTeamMcp: httpPostLocal<
    { written: string[]; removed: string[]; conflicts: string[]; kept: number },
    {
      servers: Array<{
        id: string;
        name: string;
        type: string;
        endpoint: string;
        enabled: boolean;
        secretsJson?: string;
        /** Bound by a distributed employee only: kept outside the member's 20-connector quota. */
        employeeBound?: boolean;
      }>;
      authoritative: boolean;
    }
  >('/api/mcp/team-sync'),
  materializeSkillsForAgent: httpPost<
    { skills: Array<{ name: string; source_path: string }> },
    { conversation_id: string; skills: string[] }
  >('/api/skills/materialize-for-agent'),
  readSkillInfo: httpPost<{ name: string; description: string }, { skill_path: string }>('/api/skills/info'),
  importSkill: httpPost<
    {
      skill_name: string;
      skill_names?: string[];
      failed?: Array<{
        source_name: string;
        code: string;
        error_path?: string;
        actual_bytes?: number;
        limit_bytes?: number;
        line?: number;
        column?: number;
      }>;
    },
    { skill_path: string }
  >('/api/skills/import'),
  scanForSkills: httpPost<Array<{ name: string; description: string; path: string }>, { folder_path: string }>(
    '/api/skills/scan'
  ),
  detectCommonSkillPaths: httpGet<Array<{ name: string; path: string }>, void>('/api/skills/detect-paths'),
  detectAndCountExternalSkills: httpGet<
    Array<{
      name: string;
      path: string;
      source: string;
      skills: Array<{ name: string; description: string; path: string }>;
    }>,
    void
  >('/api/skills/detect-external'),
  importSkills: httpPost<
    {
      skill_name: string;
      skill_names?: string[];
      failed?: Array<{
        source_name: string;
        code: string;
        error_path?: string;
        actual_bytes?: number;
        limit_bytes?: number;
        line?: number;
        column?: number;
      }>;
    },
    { skill_path: string }
  >('/api/skills/import'),
  listSkillImportHistory: httpGet<
    Array<{
      id: string;
      operation_id: string;
      source_label: string;
      source_path?: string;
      source_name: string;
      skill_id?: string;
      skill_name?: string;
      status: string;
      error_code?: string;
      error_path?: string;
      actual_bytes?: number;
      limit_bytes?: number;
      line?: number;
      column?: number;
      created_at: number;
    }>,
    void
  >('/api/skills/import-history'),
  getSkillImportLimits: httpGet<{ max_file_bytes: number; max_total_bytes: number }, void>('/api/skills/import-limits'),
  deleteSkill: httpDelete<void, { skill_name: string }>((p) => `/api/skills/${p.skill_name}`),
  getSkillPaths: httpGet<{ user_skills_dir: string; builtin_skills_dir: string }, void>('/api/skills/paths'),
  getCustomExternalPaths: httpGet<Array<{ name: string; path: string }>, void>('/api/skills/external-paths'),
  addCustomExternalPath: httpPost<void, { name: string; path: string }>('/api/skills/external-paths'),
  removeCustomExternalPath: httpDelete<void, { path: string }>(
    (p) => `/api/skills/external-paths?path=${encodeURIComponent(p.path)}`
  ),
  enableSkillsMarket: httpPost<void, void>('/api/skills/market/enable'),
  disableSkillsMarket: httpPost<void, void>('/api/skills/market/disable'),
  listSkillFiles: {
    provider: nativeListSkillFiles.provider,
    invoke: async ({ skill_location }: { skill_location: string }) => {
      if (isElectronRenderer()) return nativeListSkillFiles.invoke({ skill_location });

      // The generic WebUI directory endpoint returns backend-shaped nodes, so
      // normalize them to the same contract consumed from native IPC.
      const root = resolveWebSkillRoot(skill_location);
      const nodes = await webListSkillFiles.invoke({ dir: root, root });
      return fromBackendSkillFileNodes(nodes);
    },
  },
  readSkillFile: {
    provider: nativeReadSkillFile.provider,
    invoke: async ({ skill_location, relative_path }: { skill_location: string; relative_path: string }) => {
      if (isElectronRenderer()) return nativeReadSkillFile.invoke({ skill_location, relative_path });
      const content = await webReadSkillFile.invoke(resolveWebSkillFile(skill_location, relative_path));
      if (content === null) throw new Error('Skill file could not be read');
      return content;
    },
  },
};

// ---------------------------------------------------------------------------
// File Watch — routed to /api/fs/watch/*
// ---------------------------------------------------------------------------

// Note for whoever next compares a watch event's path against a local one: macOS
// reports watch events under the `/private` symlink while a workspace path
// usually is not, so a naive string comparison silently never matches on that
// platform. Use `normalizeWatchPath` (`renderer/utils/workspace/workspace.ts`)
// on both sides of the comparison.

// Workspace Office file watch
export const workspaceOfficeWatch = {
  start: httpPost<void, { workspace: string }>('/api/fs/office-watch/start'),
  stop: httpPost<void, { workspace: string }>('/api/fs/office-watch/stop'),
  fileAdded: wsEmitter<{ file_path: string; workspace: string }>('workspaceOfficeWatch.fileAdded'),
};

// File streaming updates (real-time content push when agent writes)
export const fileStream = {
  contentUpdate: wsEmitter<{
    file_path: string;
    content: string;
    workspace: string;
    relative_path: string;
    operation: 'write' | 'delete';
  }>('fileStream.contentUpdate'),
};

// ---------------------------------------------------------------------------
// Google Auth — stubbed (Electron-native OAuth flow)
// ---------------------------------------------------------------------------

export const googleAuth = {
  status: stubProvider<IBridgeResponse<{ account: string }>, { proxy?: string }>('googleAuth.status', {
    success: false,
    msg: 'Google Auth not available in backend mode',
  }),
};

// ---------------------------------------------------------------------------
// Google subscription status (Google OAuth provider path, used by dream)
// ---------------------------------------------------------------------------

export const google = {
  subscriptionStatus: httpGet<
    { isSubscriber: boolean; tier?: string; lastChecked: number; message?: string },
    { proxy?: string }
  >('/api/google/subscription-status'),
};

// ---------------------------------------------------------------------------
// Bedrock connection test
// ---------------------------------------------------------------------------

export const bedrock = {
  testConnection: httpPost<
    { msg?: string },
    {
      bedrock_config: {
        auth_method: 'accessKey' | 'profile';
        region: string;
        access_key_id?: string;
        secret_access_key?: string;
        profile?: string;
      };
    }
  >('/api/bedrock/test-connection'),
};

// ---------------------------------------------------------------------------
// Mode (Provider management) — routed to /api/providers/*
// ---------------------------------------------------------------------------

export const mode = {
  listProviders: httpGet<IProvider[], void>('/api/providers'),
  createProvider: httpPost<IProvider, CreateProviderRequest>('/api/providers'),
  updateProvider: httpPut<IProvider, { id: string } & UpdateProviderRequest>(
    (p) => `/api/providers/${p.id}`,
    (p) => {
      const { id: _id, ...body } = p;
      return body;
    }
  ),
  deleteProvider: httpDelete<void, { id: string }>((p) => `/api/providers/${p.id}`),
  fetchProviderModels: httpPost<FetchModelsResponse, { id: string; try_fix?: boolean }>(
    (p) => `/api/providers/${p.id}/models`,
    (p) => ({ try_fix: p.try_fix })
  ),
  /**
   * Pre-create form preview — anonymous fetch-models (T1b).
   * Takes credentials in the body, no provider row required. Used by
   * AddPlatformModal / EditModeModal / ApiKeyEditorModal while the
   * dropdown is still being populated.
   */
  fetchModelList: httpPost<FetchModelsResponse, FetchModelsAnonymousRequest>('/api/providers/fetch-models'),
  /**
   * Issue a capped-spend trial OpenRouter key for a first-time user. No
   * request body — dream-core resolves this install's own dedup id. Turn the
   * result into a normal provider via `createProvider`.
   */
  requestTrialKey: httpPost<TrialKeyResponse, { vendor: string }>('/api/providers/trial-key'),
  /**
   * Where this install's trial allowance stands. The desktop talks to the
   * model provider directly, so without this it only learns the allowance is
   * spent by being refused mid-request; this asks first. 404 means this device
   * never claimed a key.
   */
  trialKeyQuota: httpGet<TrialQuotaStatusResponse, { vendor: string }>(
    (p) => `/api/providers/trial-key/quota?vendor=${encodeURIComponent(p.vendor)}`
  ),
  /**
   * Mode B (metered proxy). Opens (or re-opens) a metered account for a
   * vendor the broker cannot cap a key on — the broker proxies inference and
   * meters spend. Turn the result into a `platform: 'custom'` provider.
   */
  meteredClaim: httpPost<MeteredAccessResponse, { vendor: string }>('/api/providers/metered/claim'),
  /** Mode B balance, from the broker's local ledger. 404 = never claimed. */
  meteredQuota: httpGet<MeteredQuotaStatusResponse, { vendor: string }>(
    (p) => `/api/providers/metered/quota?vendor=${encodeURIComponent(p.vendor)}`
  ),
  /** Mode B: create a top-up order; the response carries the gateway pay payload. */
  meteredCreateOrder: httpPost<MeteredOrderResponse, { vendor: string; package_id: string }>(
    '/api/providers/metered/orders'
  ),
  /** Mode B: poll one top-up order's status. */
  meteredGetOrder: httpGet<MeteredOrderResponse, { id: string }>(
    (p) => `/api/providers/metered/orders/${encodeURIComponent(p.id)}`
  ),
  /**
   * Mode A's real-money top-up: create a scan-to-pay order for an arbitrary
   * amount in the vendor's own currency. Only vendors whose broker-side
   * `TokenVendor` impl supports it accept this (Baoyun, so far).
   */
  topupCreateOrder: httpPost<TopupOrderResponse, { vendor: string; amount: number }>('/api/providers/topup/orders'),
  /** Mode A: poll one real-money top-up order's status. */
  topupGetOrder: httpGet<TopupOrderResponse, { id: string; vendor: string }>(
    (p) => `/api/providers/topup/orders/${encodeURIComponent(p.id)}?vendor=${encodeURIComponent(p.vendor)}`
  ),
  detectProtocol: httpPost<ProtocolDetectionResponse, ProtocolDetectionRequest>('/api/providers/detect-protocol'),
  /**
   * Materialize the company's model channels as local providers.
   *
   * Deliberately `preferLocalBackend`: the channels were fetched from the
   * company server, but they have to be written to *this machine's* provider
   * table — that is where the member's agent reads them from.
   */
  /**
   * Load the company's tool-call policy into *this machine's* backend.
   *
   * `preferLocalBackend` for the same reason as `syncModelChannels` and the
   * content rules: the policy was fetched from the company server, but the
   * tool call it governs happens here, so here is where the decision has to
   * be made. An empty policy is a legitimate instruction — it is how leaving
   * an enterprise, or relaxing the tier, turns enforcement back off.
   */
  syncToolSecurityPolicy: httpPostLocal<ToolSecurityPolicyPayload, ToolSecurityPolicyPayload>(
    '/api/tool-security/policy',
    (p) => p
  ),
  /**
   * This machine's own tool rules — the half a standalone user can set.
   *
   * Separate from `syncToolSecurityPolicy` all the way down: that one is
   * replaced wholesale on every company sync, so anything merged into it would
   * be erased the next time one ran. The backend keeps them in two slots and
   * evaluates both; neither can relax the other.
   */
  getLocalToolPolicy: httpGetLocal<LocalToolPolicyPayload, void>('/api/tool-security/local-policy'),
  setLocalToolPolicy: httpPostLocal<LocalToolPolicyPayload, LocalToolPolicyPayload>(
    '/api/tool-security/local-policy',
    (p) => p
  ),
  /**
   * What one conversation's allowed tool calls actually reached outside this
   * machine. Answers with an empty tally rather than failing for a
   * conversation the backend has no record of: "reached nothing" and "the app
   * restarted so we no longer know" are the same answer to the user.
   */
  getExternalReach: httpGetLocal<ExternalReachPayload, { conversationId: string }>(
    (p) => `/api/tool-security/external-reach/${encodeURIComponent(p.conversationId)}`
  ),
  forgetExternalReach: httpDeleteLocal<boolean, { conversationId: string }>(
    (p) => `/api/tool-security/external-reach/${encodeURIComponent(p.conversationId)}`
  ),
  /**
   * Push the company-server channel (address + this member's token) into
   * *this machine's* backend (C0-1 plan A): the terminal-tool approval gate
   * lives there, and the approval round trip must outlive any single request
   * the renderer could proxy. The token is a live company credential — the
   * backend holds it in memory only, and `clearEnterpriseUpstream` is the
   * revocation half.
   */
  setEnterpriseUpstream: httpPostLocal<{ ok: boolean }, { baseUrl: string; token: string }>(
    '/api/enterprise/upstream',
    (p) => p
  ),
  /** Revocation / disconnect half of `setEnterpriseUpstream`. */
  clearEnterpriseUpstream: httpDeleteLocal<{ ok: boolean }, void>('/api/enterprise/upstream'),
  /**
   * Load the member's readable company memory into *this machine's* backend.
   *
   * `preferLocalBackend` for the same reason as the rules and the policy, with
   * one extra: recall matches a prompt, and doing that upstream would mean
   * sending every prompt to the company server. Bringing the items down keeps
   * the conversation on the machine it was typed on.
   */
  syncTeamMemory: httpPostLocal<number, { recallEnabled: boolean; items: { id: string; content: string }[] }>(
    '/api/one/team-memory/items',
    (p) => p
  ),
  /**
   * Load the send-rate limit and model allowlist into *this machine's*
   * backend.
   *
   * Same direction and same reason as `syncToolSecurityPolicy`: the gate that
   * enforces both is compiled into the enterprise binary, and the send happens
   * on the co-located personal one.
   */
  syncSendPolicy: httpPostLocal<
    { sendRateLimitPerMinute: number | null; allowedModels: string[] },
    { sendRateLimitPerMinute: number | null; allowedModels: string[] }
  >('/api/send-policy', (p) => p),
  syncModelChannels: httpPostLocal<
    { written: string[]; removed: string[]; conflicts: string[] },
    { channels: ManagedChannelInput[]; authoritative: boolean }
  >('/api/providers/sync-model-channels', (p) => p),
  /**
   * Load the company's content rules into *this machine's* backend (T4).
   *
   * `preferLocalBackend` for the same reason as `syncModelChannels`: the rules
   * come from the company server, but the check runs here.
   */
  setContentInspectionRules: httpPostLocal<{ activeRules: number }, { rules: DlpLocalRule[]; scanEnabled?: boolean }>(
    '/api/content-inspection/rules',
    (p) => p
  ),
  /**
   * Take the findings this machine buffered since the last call.
   *
   * POST, not GET: the call empties the buffer, so the caller owns delivering
   * them upstream.
   */
  drainContentInspectionFindings: httpPostLocal<DlpFindingInput[], void>('/api/content-inspection/findings'),
};

/** A rule in the shape the local enforcement scanner expects. */
export type DlpLocalRule = {
  id: string;
  name: string;
  matcher: 'keyword' | 'regex' | 'builtin';
  pattern: string;
  action: 'log' | 'block';
};

/** One finding produced locally, on its way back to the company server. */
export type DlpFindingInput = {
  conversationId?: string | null;
  model?: string | null;
  ruleId: string;
  ruleName: string;
  action: string;
  hits: number;
  /** Context with the matched value masked — never the value itself. */
  excerpt: string;
};

/** A content-inspection rule as the company server stores it. */
export type DlpRuleEntry = {
  id: string;
  name: string;
  matcher: 'keyword' | 'regex' | 'builtin';
  pattern: string;
  action: 'log' | 'block';
  enabled: boolean;
  scope: string;
  teamId?: string | null;
  createdBy: string;
  createdAt: number;
  updatedAt: number;
};

export type UpsertDlpRuleInput = {
  id?: string;
  name: string;
  matcher: 'keyword' | 'regex' | 'builtin';
  pattern: string;
  action: 'log' | 'block';
  enabled: boolean;
  scope: string;
  teamId?: string | null;
};

/** One recorded finding, for the admin's review screen. */
export type DlpEventEntry = {
  id: string;
  userId: string;
  conversationId?: string | null;
  model?: string | null;
  ruleId: string;
  ruleName: string;
  action: string;
  hits: number;
  excerpt: string;
  teamId?: string | null;
  createdAt: number;
};

/** One resolved channel, ready to become a local provider row. */
/**
 * The part of the company's security policy a client can act on by itself.
 *
 * Deliberately a subset of what the server returns: approval and the send-rate
 * budget need the company server in the loop, and message scanning is content
 * inspection's job and already delivered by its own channel. Carrying fields
 * the local backend cannot honour would make "synced" read as "enforced".
 */
/**
 * The rules this machine's own user set, as the backend stores them.
 *
 * `allowedHosts` is an allowlist and the only field here that says what is
 * permitted rather than what is refused: a blocklist cannot express "this
 * machine only talks to bilibili.com" without enumerating the internet. Empty
 * means no host restriction — it has to be opt-in, or every install would lose
 * the network on upgrade.
 *
 * Only URLs with a scheme are inspected, so a bare hostname in a shell line is
 * not checked. That is a stated limit, not an oversight: `member.bilibili.com`
 * cannot be told apart from `config.release.json` without guessing at TLDs.
 */
export type LocalToolPolicyPayload = {
  /** Absent on older Core versions that only support allowlists. */
  blockedHosts?: string[];
  allowedHosts: string[];
  blockedCommandPatterns: string[];
};

/**
 * What one conversation reached outside this machine, as the backend tallies
 * it. In-process only, so it starts empty again after a restart.
 */
export type ExternalReachPayload = {
  /** Host -> how many allowed tool calls named it. */
  hosts: Record<string, number>;
  /** Allowed tool calls that named at least one host. */
  calls: number;
  /** True once the tally stopped learning new names (64 per conversation). */
  hostsTruncated: boolean;
};

export type ToolSecurityPolicyPayload = {
  /** C0-1 plan A: enforced client-side via the enterprise upstream channel. */
  terminalToolsRequireApproval: boolean;
  destructiveCommandsBlocked: boolean;
  blockedCommandPatterns: string[];
  externalNetworkDeniedByDefault: boolean;
};

export type ManagedChannelInput = {
  channelId: string;
  name: string;
  platform?: string;
  /** Already the proxy endpoint — only the renderer knows the server address. */
  baseUrl: string;
  /** The member's revocable channel token, never a vendor credential. */
  token: string;
  models?: string[];
  modelSettings?: unknown;
  /** Per-model wire protocol overrides (new-api channels). */
  modelProtocols?: unknown;
};

// ---------------------------------------------------------------------------
// ACP Conversation — routed to /api/agents/* + conversation routes
// ---------------------------------------------------------------------------

export const acpConversation = {
  sendMessage: conversation.sendMessage,
  responseStream: conversation.responseStream,
  /** Management view used by Agent settings. */
  getManagedAgents: httpGet<import('@/renderer/utils/model/agentTypes').ManagedAgent[], void>('/api/agents/management'),
  getAgentOverrides: httpGet<
    { command_override?: string; env_override: { name: string; value: string }[] },
    { id: string }
  >((p) => `/api/agents/${encodeURIComponent(p.id)}/overrides`),
  setAgentOverrides: httpPut<
    import('@/renderer/utils/model/agentTypes').ManagedAgent,
    { id: string; command_override?: string | null; env_override?: { name: string; value: string }[] }
  >(
    (p) => `/api/agents/${encodeURIComponent(p.id)}/overrides`,
    (p) => ({ command_override: p.command_override, env_override: p.env_override })
  ),
  refreshCustomAgents: httpPost<void, void>('/api/agents/refresh'),
  testCustomAgent: httpPost<
    { step: 'success' } | { step: 'fail_cli'; error: string } | { step: 'fail_acp'; error: string },
    { command: string; acp_args?: string[]; env?: Record<string, string>; runtime_scope_id?: string }
  >('/api/agents/custom/try-connect'),
  createCustomAgent: httpPost<
    AgentMetadata,
    {
      name: string;
      command: string;
      icon?: string;
      args?: string[];
      env?: Array<{ name: string; value: string; description?: string }>;
      advanced?: {
        yolo_id?: string;
        native_skills_dirs?: string[];
        behavior_policy?: { supports_side_question?: boolean };
        description?: string;
      };
    }
  >('/api/agents/custom'),
  updateCustomAgent: httpPut<
    AgentMetadata,
    {
      id: string;
      name: string;
      command: string;
      icon?: string;
      args?: string[];
      env?: Array<{ name: string; value: string; description?: string }>;
      advanced?: {
        yolo_id?: string;
        native_skills_dirs?: string[];
        behavior_policy?: { supports_side_question?: boolean };
        description?: string;
      };
    }
  >(
    (p) => `/api/agents/custom/${p.id}`,
    (p) => {
      const { id: _id, ...rest } = p;
      return rest;
    }
  ),
  deleteCustomAgent: httpDelete<{ deleted: boolean }, { id: string }>((p) => `/api/agents/custom/${p.id}`),
  setAgentEnabled: httpPatch<AgentMetadata, { id: string; enabled: boolean }>(
    (p) => `/api/agents/${p.id}/enabled`,
    (p) => ({ enabled: p.enabled })
  ),
  checkManagedAgentHealthById: httpPost<import('@/renderer/utils/model/agentTypes').ManagedAgent, { id: string }>(
    (p) => `/api/agents/${p.id}/health-check`,
    () => undefined
  ),
  checkProviderHealth: httpPost<ProviderHealthCheckResponse, ProviderHealthCheckRequest>(
    '/api/agents/provider-health-check'
  ),
  setConfigOption: httpPut<SetConfigOptionResponse, { conversation_id: string; option_id: string; value: string }>(
    (p) => `/api/conversations/${p.conversation_id}/config-options/${encodeURIComponent(p.option_id)}`,
    (p): SetConfigOptionRequest => ({ value: p.value })
  ),
};

// ---------------------------------------------------------------------------
// MCP Service — routed to /api/mcp/*
// ---------------------------------------------------------------------------

export const mcpService = {
  listServers: httpGet<IMcpServer[], void>('/api/mcp/servers'),
  createServer: httpPost<
    IMcpServer,
    Pick<IMcpServer, 'name' | 'description' | 'transport' | 'original_json' | 'builtin'>
  >('/api/mcp/servers'),
  importServers: httpPost<
    IMcpServer[],
    { servers: Array<Pick<IMcpServer, 'name' | 'description' | 'transport' | 'original_json' | 'builtin'>> }
  >('/api/mcp/servers/import'),
  updateServer: httpPut<
    IMcpServer,
    {
      id: string;
      data: Partial<Pick<IMcpServer, 'name' | 'description' | 'transport' | 'original_json' | 'builtin'>>;
    }
  >(
    (p) => `/api/mcp/servers/${p.id}`,
    (p) => p.data
  ),
  deleteServer: httpDelete<void, { id: string }>((p) => `/api/mcp/servers/${p.id}`),
  replaceSelection: httpPut<IMcpServer[], { ids: string[] }>('/api/mcp/selection'),
  toggleServer: httpPost<IMcpServer, { id: string }>(
    (p) => `/api/mcp/servers/${p.id}/toggle`,
    () => undefined
  ),
  batchImportServers: httpPost<
    IMcpServer[],
    { servers: Array<Partial<IMcpServer> & Pick<IMcpServer, 'name' | 'transport'>> }
  >('/api/mcp/servers/import'),
  getAgentMcpConfigs: httpGet<
    Array<{
      source: string;
      servers: Array<
        IMcpServer & {
          importable: boolean;
          import_skip_reason?: string;
        }
      >;
    }>,
    void
  >('/api/mcp/agent-configs'),
  testMcpConnection: httpPost<
    {
      success: boolean;
      tools?: Array<{
        name: string;
        description?: string;
        input_schema?: unknown;
        /** Present only when the tool's schema violates the model API's
         *  naming rules; such a server is excluded from agent sessions. */
        incompatibilities?: Array<{ path: string; key: string; reason: string }>;
        _meta?: Record<string, unknown>;
      }>;
      error?: string;
      code?: string;
      details?: unknown;
      needsAuth?: boolean;
      needs_auth?: boolean;
      authMethod?: 'oauth' | 'basic';
      auth_method?: 'oauth' | 'basic';
      wwwAuthenticate?: string;
      www_authenticate?: string;
    },
    IMcpServer & { runtime_scope_id?: string }
  >('/api/mcp/test-connection'),
  checkOAuthStatus: httpPost<{ authenticated: boolean }, { server_url: string }>('/api/mcp/oauth/check-status'),
  loginMcpOAuth: httpPost<
    { success: boolean; pending?: boolean; authorization_url?: string; error?: string },
    { server_url: string }
  >('/api/mcp/oauth/login'),
  logoutMcpOAuth: httpPost<void, { server_url: string }>('/api/mcp/oauth/logout'),
  getAuthenticatedServers: httpGet<string[], void>('/api/mcp/oauth/authenticated'),
};

export const openclawConversation = {
  sendMessage: conversation.sendMessage,
  responseStream: conversation.responseStream,
  getRuntime: httpGet<
    {
      conversation_id: string;
      runtime: {
        workspace?: string;
        backend?: string;
        agent_name?: string;
        cli_path?: string;
        model?: string;
        session_key?: string | null;
        is_connected?: boolean;
        has_active_session?: boolean;
        identity_hash?: string | null;
      };
      expected?: {
        expected_workspace?: string;
        expected_backend?: string;
        expected_agent_name?: string;
        expected_cli_path?: string;
        expected_model?: string;
        expected_identity_hash?: string | null;
        switched_at?: number;
      };
    },
    { conversation_id: string }
  >((p) => `/api/conversations/${p.conversation_id}/openclaw/runtime`),
};

// ---------------------------------------------------------------------------
// Remote Agent — routed to /api/remote-agents/*
// ---------------------------------------------------------------------------

export const remoteAgent = {
  list: httpGet<import('@/common/types/agent/remoteAgentTypes').RemoteAgentConfig[], void>('/api/remote-agents'),
  get: httpGet<import('@/common/types/agent/remoteAgentTypes').RemoteAgentConfig | null, { id: string }>(
    (p) => `/api/remote-agents/${p.id}`
  ),
  create: httpPost<
    import('@/common/types/agent/remoteAgentTypes').RemoteAgentConfig,
    import('@/common/types/agent/remoteAgentTypes').RemoteAgentInput
  >('/api/remote-agents'),
  update: httpPut<
    boolean,
    { id: string; updates: Partial<import('@/common/types/agent/remoteAgentTypes').RemoteAgentInput> }
  >(
    (p) => `/api/remote-agents/${p.id}`,
    (p) => p.updates
  ),
  delete: httpDelete<boolean, { id: string }>((p) => `/api/remote-agents/${p.id}`),
  testConnection: httpPost<
    { success: boolean; error?: string },
    { url: string; auth_type: string; auth_token?: string; allow_insecure?: boolean }
  >('/api/remote-agents/test-connection'),
  handshake: httpPost<{ status: 'ok' | 'pending_approval' | 'error'; error?: string }, { id: string }>(
    (p) => `/api/remote-agents/${p.id}/handshake`
  ),
};

// ---------------------------------------------------------------------------
// Database — routed to conversation/message endpoints
// ---------------------------------------------------------------------------

export type PaginatedResult<T> = {
  items: T[];
  total: number;
  has_more: boolean;
};

export type MessageCursorPage<T> = {
  items: T[];
  oldest_cursor: string | null;
  newest_cursor: string | null;
  has_more_before: boolean;
  has_more_after: boolean;
};

export type GetConversationMessagesParams = {
  conversation_id: string;
  limit?: number;
  before?: string;
  after?: string;
  anchor_message_id?: string;
  content_mode?: 'compact' | 'full';
  /** Only messages of these `type`s (for example `['text']`); omitted means every type. */
  types?: string[];
};

export const database = {
  getConversationMessages: httpGet<
    MessageCursorPage<import('@/common/chat/chatLib').TMessage>,
    GetConversationMessagesParams
  >((p) => {
    const params = new URLSearchParams();
    if (p.limit !== undefined) params.set('limit', String(p.limit));
    if (p.before) params.set('before', p.before);
    if (p.after) params.set('after', p.after);
    if (p.anchor_message_id) params.set('anchor_message_id', p.anchor_message_id);
    if (p.content_mode) params.set('content_mode', p.content_mode);
    if (p.types?.length) params.set('types', p.types.join(','));
    const qs = params.toString();
    return `/api/conversations/${p.conversation_id}/messages${qs ? `?${qs}` : ''}`;
  }),
  getConversationMessage: httpGet<
    import('@/common/chat/chatLib').TMessage,
    { conversation_id: string; message_id: string }
  >((p) => `/api/conversations/${p.conversation_id}/messages/${encodeURIComponent(p.message_id)}`),
  getUserConversations: withResponseMap(
    httpGet<PaginatedResult<import('@/common/config/storage').TChatConversation>, { cursor?: string; limit?: number }>(
      (p) => {
        const params = new URLSearchParams();
        if (p.cursor) params.set('cursor', p.cursor);
        if (p.limit) params.set('limit', String(p.limit));
        const qs = params.toString();
        return `/api/conversations${qs ? `?${qs}` : ''}`;
      }
    ),
    fromApiPaginatedConversations
  ),
  searchConversationMessages: withResponseMap(
    httpGet<
      PaginatedResult<ApiMessageSearchItem>,
      { keyword: string; page?: number; page_size?: number; scope?: string }
    >(
      (p) =>
        `/api/messages/search?keyword=${encodeURIComponent(p.keyword)}&page=${p.page ?? 1}&page_size=${p.page_size ?? 50}${
          p.scope ? `&scope=${encodeURIComponent(p.scope)}` : ''
        }`
    ),
    fromApiSearchResult
  ),
};

// Preview panel
export const preview = {
  open: wsEmitter<{
    content: string;
    content_type: import('../types/office/preview').PreviewContentType;
    metadata?: {
      title?: string;
      file_name?: string;
    };
  }>('preview.open'),
};

// ---------------------------------------------------------------------------
// Document conversion
// ---------------------------------------------------------------------------

export const document = {
  convert: httpPost<
    import('../types/office/conversion').DocumentConversionResponse,
    import('../types/office/conversion').DocumentConversionRequest
  >('/api/document/convert'),
};

// ---------------------------------------------------------------------------
// Office Previews — routed to /api/*-preview/*
// ---------------------------------------------------------------------------

// Office watch bridges. start/stop additively carry a `file` (ChatFileRef) the
// backend prefers over `file_path` (resolves pe→path server-side, keeps the same
// watch session key for stop). `file_path` is still sent (required by the DTO;
// '' when only a ref is available) and used as the legacy fallback.
type OfficeStartParams = { file_path?: string; workspace?: string; file?: ChatFileRef };
type OfficeStopParams = { file_path?: string; file?: ChatFileRef };
const officeStartBody = (p: OfficeStartParams) => ({
  file_path: p.file_path ?? '',
  workspace: p.workspace,
  file: p.file,
});
const officeStopBody = (p: OfficeStopParams) => ({ file_path: p.file_path ?? '', file: p.file });

export const pptPreview = {
  start: httpPost<{ url: string; error?: string }, OfficeStartParams>('/api/ppt-preview/start', officeStartBody),
  stop: httpPost<void, OfficeStopParams>('/api/ppt-preview/stop', officeStopBody),
  status: wsEmitter<{ state: 'starting' | 'installing' | 'ready' | 'error'; message?: string }>('ppt-preview.status'),
};

export const wordPreview = {
  start: httpPost<{ url: string; error?: string }, OfficeStartParams>('/api/word-preview/start', officeStartBody),
  stop: httpPost<void, OfficeStopParams>('/api/word-preview/stop', officeStopBody),
  status: wsEmitter<{ state: 'starting' | 'installing' | 'ready' | 'error'; message?: string }>('word-preview.status'),
};

export const excelPreview = {
  start: httpPost<{ url: string; error?: string }, OfficeStartParams>('/api/excel-preview/start', officeStartBody),
  stop: httpPost<void, OfficeStopParams>('/api/excel-preview/stop', officeStopBody),
  status: wsEmitter<{ state: 'starting' | 'installing' | 'ready' | 'error'; message?: string }>('excel-preview.status'),
};

// ---------------------------------------------------------------------------
// Deep Link — stays IPC (Electron protocol handler)
// ---------------------------------------------------------------------------

export const deepLink = {
  received: bridge.buildEmitter<{
    action: string;
    params: Record<string, string>;
  }>('deep-link.received'),
};

// ---------------------------------------------------------------------------
// Window Controls — stays IPC (Electron-native)
// ---------------------------------------------------------------------------

export const windowControls = {
  minimize: bridge.buildProvider<void, void>('window-controls:minimize'),
  maximize: bridge.buildProvider<void, void>('window-controls:maximize'),
  unmaximize: bridge.buildProvider<void, void>('window-controls:unmaximize'),
  close: bridge.buildProvider<void, void>('window-controls:close'),
  isMaximized: bridge.buildProvider<boolean, void>('window-controls:is-maximized'),
  maximizedChanged: bridge.buildEmitter<{ is_maximized: boolean }>('window-controls:maximized-changed'),
};

// ---------------------------------------------------------------------------
// Theme — stays IPC (main process owns the resolved-theme cache)
// ---------------------------------------------------------------------------

export const theme = {
  // main → all renderers: the resolved active theme changed
  changed: bridge.buildEmitter<Theme>('theme:changed'),
  // renderer → main: publish a newly resolved theme (main caches + re-emits `changed`)
  setActive: bridge.buildProvider<void, Theme>('theme:set-active'),
  // any window → main: pull the currently cached resolved theme on load (null if none yet)
  requestCurrent: bridge.buildProvider<Theme | null, void>('theme:request-current'),
};

// ---------------------------------------------------------------------------
// System Settings — routed to /api/settings/* unless they need Electron-native side effects.
// ---------------------------------------------------------------------------

export const systemSettings = {
  getCloseToTray: bridge.buildProvider<boolean, void>('system-settings:get-close-to-tray'),
  setCloseToTray: bridge.buildProvider<void, { enabled: boolean }>('system-settings:set-close-to-tray'),
  getNotificationEnabled: httpGetClientSetting<boolean>('notificationEnabled'),
  setNotificationEnabled: httpPut<void, { enabled: boolean }>('/api/settings/client', (p) => ({
    notificationEnabled: p.enabled,
  })),
  getCronNotificationEnabled: httpGetClientSetting<boolean>('cronNotificationEnabled'),
  setCronNotificationEnabled: httpPut<void, { enabled: boolean }>('/api/settings/client', (p) => ({
    cronNotificationEnabled: p.enabled,
  })),
  getKeepAwake: httpGetClientSetting<boolean>('keepAwake'),
  setKeepAwake: httpPut<void, { enabled: boolean }>('/api/settings/client', (p) => ({ keepAwake: p.enabled })),
  changeLanguage: httpPatch<void, { language: string }>('/api/settings', (p) => ({ language: p.language })),
  languageChanged: wsEmitter<{ language: string }>('system-settings:language-changed'),
  getSaveUploadToWorkspace: httpGetClientSetting<boolean>('saveUploadToWorkspace'),
  setSaveUploadToWorkspace: httpPut<void, { enabled: boolean }>('/api/settings/client', (p) => ({
    saveUploadToWorkspace: p.enabled,
  })),
  getAutoPreviewOfficeFiles: httpGetClientSetting<boolean>('autoPreviewOfficeFiles'),
  setAutoPreviewOfficeFiles: httpPut<void, { enabled: boolean }>('/api/settings/client', (p) => ({
    autoPreviewOfficeFiles: p.enabled,
  })),
  getCrossSessionDelivery: httpGetClientSetting<boolean>('crossSessionDelivery'),
  setCrossSessionDelivery: httpPut<void, { enabled: boolean }>('/api/settings/client', (p) => ({
    crossSessionDelivery: p.enabled,
  })),
  ensureNodeRuntime: httpPost<{ ready: boolean }, { scope: IRuntimeStatusScope }>('/api/system/ensure-node-runtime'),
  ensureManagedAcpTool: httpPost<{ ready: boolean }, { scope: IRuntimeStatusScope; tool_id: string }>(
    '/api/system/ensure-managed-acp-tool'
  ),
};

// ---------------------------------------------------------------------------
// Codex compatibility bridge — lets the external Codex CLI (which only speaks
// the OpenAI Responses wire format) reach a saved provider/model through the
// app's own local `/v1/responses` endpoint instead of Codex's default
// OpenAI/ChatGPT auth. See 1oneCore's `dream-codex-bridge` crate.
// ---------------------------------------------------------------------------

export interface ICodexBridgeConfig {
  enabled: boolean;
  provider_id: string | null;
  model: string | null;
  configured: boolean;
}

export interface IUpdateCodexBridgeConfigParams {
  enabled: boolean;
  provider_id: string | null;
  model: string | null;
}

export const codexBridge = {
  getConfig: httpGet<ICodexBridgeConfig>('/api/codex-bridge/config'),
  setConfig: httpPut<ICodexBridgeConfig, IUpdateCodexBridgeConfigParams>('/api/codex-bridge/config'),
};

// ---------------------------------------------------------------------------
// Claude bridge — lets the built-in Claude Code agent use a saved
// provider/model instead of Anthropic's own account/API key. Unlike the
// Codex bridge this needs no local HTTP proxy: Claude Code already speaks
// the Anthropic Messages protocol, so the provider's real base_url/API key
// are injected directly at launch time. See 1oneCore's `dream-claude-bridge`
// crate.
// ---------------------------------------------------------------------------

export interface IClaudeBridgeConfig {
  enabled: boolean;
  provider_id: string | null;
  model: string | null;
}

export interface IUpdateClaudeBridgeConfigParams {
  enabled: boolean;
  provider_id: string | null;
  model: string | null;
}

export const claudeBridge = {
  getConfig: httpGet<IClaudeBridgeConfig>('/api/claude-bridge/config'),
  setConfig: httpPut<IClaudeBridgeConfig, IUpdateClaudeBridgeConfigParams>('/api/claude-bridge/config'),
};

// ---------------------------------------------------------------------------
// Notification — stays IPC (Electron-native Notification API)
// ---------------------------------------------------------------------------

export type INotificationOptions = {
  title: string;
  body: string;
  icon?: string;
  conversation_id?: string;
};

export const notification = {
  show: bridge.buildProvider<void, INotificationOptions>('notification.show'),
  clicked: bridge.buildEmitter<{ conversation_id?: string }>('notification.clicked'),
};

// ---------------------------------------------------------------------------
// Task management — stubbed (internal process management)
// ---------------------------------------------------------------------------

export const task = {
  stopAll: stubProvider<{ success: boolean; count: number }, void>('task.stopAll', { success: true, count: 0 }),
  getRunningCount: stubProvider<{ success: boolean; count: number }, void>('task.getRunningCount', {
    success: true,
    count: 0,
  }),
};

// ---------------------------------------------------------------------------
// WebUI — mix: start/stop/getStatus/statusChanged stay IPC (Electron-only
// lifecycle owned by the main process, can't run in backend); credential
// operations route to backend /api/webui/* under local-mode.
// ---------------------------------------------------------------------------

/** Outside-the-LAN access (phone -> this desktop) through the One Work relay. */
export type IWebUITunnel = {
  state: 'off' | 'connecting' | 'connected' | 'error';
  /** Public https origin; present once an address exists, even while reconnecting. */
  url?: string;
  error?: 'register_failed' | 'rejected';
};

export interface IWebUIStatus {
  running: boolean;
  port: number;
  allowRemote: boolean;
  localUrl: string;
  networkUrl?: string;
  lanIP?: string;
  adminUsername: string;
  initialPassword?: string;
  /** Always sent by the main process; optional so optimistic renderer updates need not invent one. */
  tunnel?: IWebUITunnel;
}

export interface IWebUIStartResult {
  port: number;
  allowRemote: boolean;
  localUrl: string;
  networkUrl?: string;
  lanIP?: string;
  initialPassword?: string;
}

export const webui = {
  getStatus: bridge.buildProvider<IWebUIStatus, void>('webui.get-status'),
  start: bridge.buildProvider<IWebUIStartResult, { port?: number; allowRemote?: boolean }>('webui.start'),
  stop: bridge.buildProvider<void, void>('webui.stop'),
  setTunnel: bridge.buildProvider<IWebUITunnel, { enabled: boolean }>('webui.set-tunnel'),
  resetTunnelAddress: bridge.buildProvider<IWebUITunnel, void>('webui.reset-tunnel-address'),
  tunnelChanged: bridge.buildEmitter<IWebUITunnel>('webui.tunnel-changed'),
  statusChanged: bridge.buildEmitter<{
    running: boolean;
    port?: number;
    localUrl?: string;
    networkUrl?: string;
    lanIP?: string;
    initialPassword?: string;
  }>('webui.status-changed'),
  changePassword: httpPost<void, { newPassword: string }>('/api/webui/change-password', (p) => ({
    new_password: p.newPassword,
  })),
  changeUsername: httpPost<{ username: string }, { newUsername: string }>('/api/webui/change-username', (p) => ({
    new_username: p.newUsername,
  })),
  resetPassword: httpPost<{ new_password: string }, void>('/api/webui/reset-password'),
  generateQRToken: httpPost<{ token: string; expires_at_ms: number }, void>('/api/webui/generate-qr-token'),
};

// ---------------------------------------------------------------------------
// Cron — routed to /api/cron/*
// ---------------------------------------------------------------------------

export const cron = {
  listJobs: httpGet<ICronJob[], void>('/api/cron/jobs'),
  listJobsByConversation: httpGet<ICronJob[], { conversation_id: string }>(
    (p) => `/api/cron/jobs?conversation_id=${encodeURIComponent(p.conversation_id)}`
  ),
  getJob: httpGet<ICronJob | null, { job_id: string }>((p) => `/api/cron/jobs/${p.job_id}`),
  addJob: httpPost<ICronJob, ICreateCronJobParams>('/api/cron/jobs'),
  updateJob: httpPut<ICronJob, { job_id: string; updates: ICronJobUpdateParams }>(
    (p) => `/api/cron/jobs/${p.job_id}`,
    (p) => ({
      name: p.updates.name,
      description: p.updates.description,
      enabled: p.updates.enabled,
      schedule: p.updates.schedule,
      message: p.updates.target?.payload.text,
      execution_mode: p.updates.target?.execution_mode,
      agent_config: p.updates.metadata?.agent_config,
      workspace: p.updates.metadata?.workspace,
      conversation_title: p.updates.metadata?.conversation_title,
      max_retries: p.updates.state?.max_retries,
      queue_enabled: p.updates.state?.queue_enabled,
      // undefined keeps the target, null clears it.
      push_target: p.updates.push_target,
    })
  ),
  removeJob: httpDelete<void, { job_id: string }>((p) => `/api/cron/jobs/${p.job_id}`),
  runNow: httpPost<{ conversation_id: string }, { job_id: string }>((p) => `/api/cron/jobs/${p.job_id}/run`),
  saveSkill: httpPost<void, { job_id: string; content: string }>(
    (p) => `/api/cron/jobs/${p.job_id}/skill`,
    (p) => ({ content: p.content })
  ),
  hasSkill: withResponseMap(
    httpGet<{ has_skill: boolean }, { job_id: string }>((p) => `/api/cron/jobs/${p.job_id}/skill`),
    (data) => Boolean(data?.has_skill)
  ),
  deleteSkill: httpDelete<void, { job_id: string }>((p) => `/api/cron/jobs/${p.job_id}/skill`),
  onJobCreated: wsEmitter<ICronJob>('cron.job-created'),
  onJobUpdated: wsEmitter<ICronJob>('cron.job-updated'),
  onJobRemoved: wsEmitter<{ job_id: string }>('cron.job-removed'),
  onJobExecuted: wsEmitter<{ job_id: string; status: 'ok' | 'error' | 'skipped' | 'missed'; error?: string }>(
    'cron.job-executed'
  ),
};

// ---------------------------------------------------------------------------
// Cron types (re-exported for consumers)
// ---------------------------------------------------------------------------

export type ICronSchedule =
  | { kind: 'at'; atMs: number; description: string }
  | { kind: 'every'; everyMs: number; description: string }
  | { kind: 'cron'; expr: string; tz?: string; description: string };

/** The chat bot (and chat) a finished run is pushed to. */
export interface ICronPushTarget {
  plugin_id: string;
  chat_id: string;
}

export interface ICronJob {
  id: string;
  name: string;
  description?: string;
  enabled: boolean;
  schedule: ICronSchedule;
  target: {
    payload: { kind: 'message'; text: string };
    execution_mode?: 'existing' | 'new_conversation';
  };
  metadata: {
    conversation_id: string;
    conversation_title?: string;
    agent_type: string;
    created_by: 'user' | 'agent';
    created_at: number;
    updated_at: number;
    agent_config?: ICronAgentConfigRead;
  };
  state: {
    next_run_at_ms?: number;
    last_run_at_ms?: number;
    last_status?: 'ok' | 'error' | 'skipped' | 'missed';
    last_error?: string;
    run_count: number;
    retry_count: number;
    max_retries: number;
    queue_enabled: boolean;
  };
  push_target?: ICronPushTarget;
}

export interface ICronAgentConfigRead {
  name: string;
  cli_path?: string;
  is_preset?: boolean;
  assistant_id?: string;
  /** @deprecated Legacy assistant identity kept for read compatibility only. */
  custom_agent_id?: string;
  mode?: string;
  model_id?: string;
  model?: ICronProviderModel;
  config_options?: Record<string, string>;
  workspace?: string;
}

export interface ICronProviderModel {
  provider_id: string;
  model: string;
  use_model?: string;
}

export interface ICronAgentConfigWrite {
  name: string;
  assistant_id?: string;
  mode?: string;
  model_id?: string;
  model?: ICronProviderModel;
  config_options?: Record<string, string>;
  workspace?: string;
}

export interface ICreateCronJobParams {
  name: string;
  description?: string;
  schedule: ICronSchedule;
  prompt?: string;
  message?: string;
  conversation_id: string;
  conversation_title?: string;
  created_by: 'user' | 'agent';
  execution_mode?: 'existing' | 'new_conversation';
  queue_enabled?: boolean;
  agent_config?: ICronAgentConfigWrite;
  push_target?: ICronPushTarget;
}

export interface ICronJobUpdateParams {
  /** `null` clears the push target, absent keeps it. */
  push_target?: ICronPushTarget | null;
  name?: string;
  description?: string;
  enabled?: boolean;
  schedule?: ICronSchedule;
  target?: {
    payload?: { kind: 'message'; text: string };
    execution_mode?: 'existing' | 'new_conversation';
  };
  metadata?: {
    conversation_title?: string;
    agent_config?: ICronAgentConfigWrite;
    /** Absent keeps the current directory; null uses the default in fresh conversations. */
    workspace?: string | null;
  };
  state?: {
    max_retries?: number;
    queue_enabled?: boolean;
  };
}

// ---------------------------------------------------------------------------
// Shared types (re-exported for consumers)
// ---------------------------------------------------------------------------

interface ISendMessageParams {
  input: string;
  conversation_id: string;
  /** Source-tagged file refs; the backend resolves each to an absolute path and
   *  injects it into the message. See {@link ChatFileRef}. */
  files?: ChatFileRef[];
  loading_id?: string;
  inject_skills?: string[];
  /** When true, cross-session deliveries include a reply address for the recipient agent. */
  autoFallback?: {
    providerId: string;
    model: string;
    providerName?: string;
    primaryProviderName?: string;
    currentProviderOnly?: boolean;
    remaining?: Array<{ providerId: string; model: string; providerName: string }>;
  };
  reply_requested?: boolean;
}

// Server-assigned identifier for the newly created user message. Clients must
// use this as the canonical msg_id when rendering an optimistic bubble so the
// local state aligns with DB rows and WebSocket stream events.
export interface ISendMessageResult {
  msg_id: string;
  turn_id: string;
  runtime: TConversationRuntimeSummary;
}

export interface IAnswerAskParams {
  conversation_id: string;
  request_id: string;
  answers?: Array<{ question: string; labels: string[] }>;
  decline?: boolean;
}

export interface IConfirmMessageParams {
  confirm_key: string;
  msg_id: string;
  conversation_id: string;
  call_id: string;
}

export interface ICreateConversationParams {
  type?: 'acp' | 'dream';
  id?: string;
  name?: string;
  model?: TProviderWithModel;
  assistant?: {
    id: string;
    locale?: string;
    conversation_overrides?: {
      model?: string;
      permission?: string;
      thought_level?: string;
      skill_ids?: string[];
      disabled_builtin_skill_ids?: string[];
      mcp_ids?: string[];
      /** Run this conversation under a different agent_id than the
       * assistant's own default — see the Guid page backend switcher. */
      agent_id?: string;
    };
  };
  extra: {
    workspace?: string;
    custom_workspace?: boolean;
    default_files?: string[];
    cli_path?: string;
    gateway?: {
      host?: string;
      port?: number;
      token?: string;
      password?: string;
      use_external_gateway?: boolean;
      cli_path?: string;
    };
    web_search_engine?: 'google' | 'default';
    context?: string;
    context_file_name?: string;
    /** Transient: preset opt-in skills. Consumed by backend create handler
     *  and stripped before persistence. */
    preset_enabled_skills?: string[];
    /** Transient: auto-inject skills the user opted out of on the Guid page.
     *  Consumed by backend create handler and stripped before persistence. */
    exclude_auto_inject_skills?: string[];
    selected_mcp_server_ids?: string[];
    selected_session_mcp_servers?: ISessionMcpServer[];
    codex_model?: string;
    thought_level?: string;
    cached_config_options?: import('../types/platform/acpTypes').AcpSessionConfigOption[];
    pending_config_options?: Record<string, string>;
    runtime_validation?: {
      expected_workspace?: string;
      expected_backend?: string;
      expected_agent_name?: string;
      expected_cli_path?: string;
      expected_model?: string;
      expected_identity_hash?: string | null;
      switched_at?: number;
    };
    /** Legacy marker for pre-provider-probe health-check conversations. */
    is_health_check?: boolean;
    remote_agent_id?: string;
    extra_skill_paths?: string[];
    team_id?: string;
  };
}

interface IResetConversationParams {
  id?: string;
}

export interface IDirOrFile {
  name: string;
  fullPath: string;
  relativePath: string;
  isDir: boolean;
  isFile: boolean;
  children?: Array<IDirOrFile>;
}

export interface IFileMetadata {
  name: string;
  path: string;
  size: number;
  type: string;
  lastModified: number;
  isDirectory?: boolean;
}

export type IWorkspaceFlatFile = {
  name: string;
  fullPath: string;
  relativePath: string;
};

export interface IResponseMessage {
  type: string;
  data: unknown;
  msg_id: string;
  turn_id?: string;
  conversation_id: string;
  created_at?: number;
  /** Backend turn anchor (codex Turn.id) for fork gating; mirrors the
   *  persisted messages.backend_turn_id so live frames gate like history. */
  backend_turn_id?: string;
  hidden?: boolean;
  position?: 'left' | 'right' | 'center' | 'pop';
  status?: 'finish' | 'pending' | 'error' | 'work';
  /** Replace accumulated text for the same msg_id instead of appending. */
  replace?: boolean;
}

export type IConversationArtifactKind = 'cron_trigger' | 'skill_suggest';
export type IConversationArtifactStatus = 'active' | 'pending' | 'dismissed' | 'saved';

export interface IConversationArtifactBase<
  Kind extends IConversationArtifactKind,
  Payload extends Record<string, unknown>,
> {
  id: string;
  conversation_id: string;
  cron_job_id?: string;
  kind: Kind;
  status: IConversationArtifactStatus;
  payload: Payload;
  created_at: number;
  updated_at: number;
}

export type ICronTriggerArtifact = IConversationArtifactBase<
  'cron_trigger',
  {
    cron_job_id: string;
    cron_job_name: string;
    triggered_at: number;
  }
>;

export type ISkillSuggestArtifact = IConversationArtifactBase<
  'skill_suggest',
  {
    cron_job_id: string;
    name: string;
    description: string;
    skillContent?: string;
    skill_content?: string;
  }
>;

export type IConversationArtifact = ICronTriggerArtifact | ISkillSuggestArtifact;

export interface IConversationTurnCompletedEvent {
  session_id: string;
  turn_id: string;
  status: 'pending' | 'running' | 'finished';
  state:
    | 'ai_generating'
    | 'ai_waiting_input'
    | 'ai_waiting_confirmation'
    | 'initializing'
    | 'stopped'
    | 'error'
    | 'unknown';
  detail: string;
  can_send_message: boolean;
  runtime: {
    state: 'idle' | 'starting' | 'running' | 'cancelling' | 'waiting_confirmation';
    can_send_message: boolean;
    has_task: boolean;
    task_status?: 'pending' | 'running' | 'finished';
    is_processing: boolean;
    pending_confirmations: number;
    turn_id: string | null;
    /** Whether a message sent right now reaches the agent without waiting for
     * the current turn to end. The ONLY capability bit the frontend may gate
     * mid-turn UI on. */
    supports_midturn_delivery: boolean;
  };
  workspace: string;
  model: {
    platform: string;
    name: string;
    use_model: string;
  };
  last_message: {
    id?: string;
    type?: string;
    content: unknown;
    status?: string | null;
    created_at: number;
  };
}

export interface IConversationApprovalPendingEvent {
  conversationId: string;
  taskId: string;
  command: string;
  startedAtMs: number;
  expiresAtMs: number;
}

export interface IConversationApprovalResolvedEvent {
  conversationId: string;
  taskId: string;
  outcome: 'approved' | 'denied' | 'failed';
  reason?: string | null;
}

export interface IConversationExternalHostReachedEvent {
  conversationId: string;
  /** Only the hosts that are new to this conversation. */
  hosts: string[];
  atMs: number;
}

export interface IConversationListChangedEvent {
  conversation_id: string;
  action: 'created' | 'updated' | 'deleted';
  source?: string;
}

export type ConversationSideQuestionResult =
  | { status: 'ok'; answer: string }
  | { status: 'noAnswer' }
  | { status: 'unsupported' }
  | { status: 'invalid'; reason: 'emptyQuestion' }
  | { status: 'toolsRequired' };

interface IBridgeResponse<D = {}> {
  success: boolean;
  data?: D;
  msg?: string;
}

// ---------------------------------------------------------------------------
// Extensions API
// ---------------------------------------------------------------------------

export interface IExtensionInfo {
  name: string;
  display_name: string;
  version: string;
  description?: string;
  source: string;
  enabled: boolean;
}

export interface IExtensionPermissionSummary {
  name: string;
  description: string;
  level: 'safe' | 'moderate' | 'dangerous';
  granted: boolean;
}

export interface IExtensionSettingsTab {
  id: string;
  label: string;
  icon?: string;
  url: string;
  position?: { relativeTo: string; placement: 'before' | 'after' };
  order: number;
  extensionName: string;
}

export interface IExtensionWebuiContribution {
  extensionName: string;
  apiRoutes: Array<{ path: string; auth: boolean }>;
  staticAssets: Array<{ urlPrefix: string; directory: string }>;
}

export type AgentActivityState = 'idle' | 'writing' | 'researching' | 'executing' | 'syncing' | 'error';

export interface IExtensionAgentActivityEvent {
  conversationId: string;
  at: number;
  kind: 'status' | 'tool' | 'message';
  text: string;
}

export interface IExtensionAgentActivityItem {
  id: string;
  backend: string;
  agentName: string;
  state: AgentActivityState;
  runtimeStatus: 'pending' | 'running' | 'finished' | 'unknown';
  conversations: number;
  activeConversations: number;
  lastActiveAt: number;
  lastStatus?: string;
  currentTask?: string;
  recentEvents: IExtensionAgentActivityEvent[];
}

export interface IExtensionAgentActivitySnapshot {
  generatedAt: number;
  totalConversations: number;
  runningConversations: number;
  agents: IExtensionAgentActivityItem[];
}

export const extensions = {
  getThemes: httpGet<ICssTheme[], void>('/api/extensions/themes'),
  getLoadedExtensions: httpGet<IExtensionInfo[], void>('/api/extensions'),
  getAssistants: httpGet<Record<string, unknown>[], void>('/api/extensions/assistants'),
  getAgents: httpGet<Record<string, unknown>[], void>('/api/extensions/agents'),
  getAcpAdapters: httpGet<Record<string, unknown>[], void>('/api/extensions/acp-adapters'),
  getMcpServers: httpGet<Record<string, unknown>[], void>('/api/extensions/mcp-servers'),
  getSkills: httpGet<Array<{ name: string; description: string; location: string }>, void>('/api/extensions/skills'),
  getSettingsTabs: httpGet<IExtensionSettingsTab[], void>('/api/extensions/settings-tabs'),
  getWebuiContributions: httpGet<IExtensionWebuiContribution[], void>('/api/extensions/webui'),
  getAgentActivitySnapshot: httpGet<IExtensionAgentActivitySnapshot, void>('/api/extensions/agent-activity'),
  getExtI18nForLocale: httpPost<Record<string, unknown>, { locale: string }>('/api/extensions/i18n'),
  enableExtension: httpPost<void, { name: string }>('/api/extensions/enable'),
  disableExtension: httpPost<void, { name: string; reason?: string }>('/api/extensions/disable'),
  getPermissions: httpPost<IExtensionPermissionSummary[], { name: string }>('/api/extensions/permissions'),
  getRiskLevel: httpPost<string, { name: string }>('/api/extensions/risk-level'),
  stateChanged: wsEmitter<{ name: string; enabled: boolean; reason?: string }>('extensions.state-changed'),
};

// ---------------------------------------------------------------------------
// Channel API — routed to /api/channel/*
// ---------------------------------------------------------------------------

import type {
  IChannelAssistantBindingWrite,
  IChannelDefaultModelSetting,
  IChannelPairingRequest,
  IChannelPlatformSettings,
  IChannelPluginStatus,
  IChannelPushTarget,
  IChannelSession,
  IChannelUser,
} from '@/common/types/channel/channel';

type RawPluginStatus = Record<string, unknown>;
type RawPairing = Record<string, unknown>;
type RawUser = Record<string, unknown>;
type RawSession = Record<string, unknown>;

function toPluginStatus(raw: RawPluginStatus): IChannelPluginStatus {
  return {
    id: (raw.plugin_id ?? raw.id) as string,
    type: (raw.type ?? raw.plugin_type) as string,
    name: raw.name as string,
    enabled: raw.enabled as boolean,
    connected: (raw.connected ?? false) as boolean,
    status: raw.status as string | undefined,
    last_connected: raw.last_connected as number | undefined,
    activeUsers: (raw.active_users ?? 0) as number,
    botUsername: raw.bot_username as string | undefined,
    hasToken: (raw.has_token ?? false) as boolean,
    isExtension: raw.is_extension as boolean | undefined,
    extensionMeta: raw.extension_meta as IChannelPluginStatus['extensionMeta'],
  };
}

function toPairing(raw: RawPairing): IChannelPairingRequest {
  return {
    code: raw.code as string,
    platformUserId: raw.platform_user_id as string,
    platformType: raw.platform_type as string,
    display_name: raw.display_name as string | undefined,
    requestedAt: raw.requested_at as number,
    expiresAt: raw.expires_at as number,
  };
}

function toChannelUser(raw: RawUser): IChannelUser {
  return {
    id: raw.id as string,
    platformUserId: raw.platform_user_id as string,
    platformType: raw.platform_type as string,
    display_name: raw.display_name as string | undefined,
    authorizedAt: raw.authorized_at as number,
    lastActive: raw.last_active as number | undefined,
    session_id: raw.session_id as string | undefined,
  };
}

function toChannelSession(raw: RawSession): IChannelSession {
  return {
    id: raw.id as string,
    user_id: raw.user_id as string,
    agent_type: raw.agent_type as string,
    conversation_id: raw.conversation_id as string | undefined,
    workspace: raw.workspace as string | undefined,
    chatId: raw.chat_id as string | undefined,
    created_at: raw.created_at as number,
    lastActivity: raw.last_activity as number,
  };
}

export const channel = {
  getPluginStatus: withResponseMap(httpGet<RawPluginStatus[], void>('/api/channel/plugins'), (raw) =>
    raw.map(toPluginStatus)
  ),
  getPushTargets: withResponseMap(
    httpGet<
      Array<{
        plugin_id: string;
        type: string;
        name: string;
        connected: boolean;
        chats: Array<{ chat_id: string; display_name?: string }>;
      }>,
      void
    >('/api/channel/push-targets'),
    (raw): IChannelPushTarget[] =>
      raw.map((target) => ({
        pluginId: target.plugin_id,
        type: target.type,
        name: target.name,
        connected: target.connected,
        chats: target.chats.map((chat) => ({ chatId: chat.chat_id, displayName: chat.display_name })),
      }))
  ),
  enablePlugin: httpPost<void, { plugin_id: string; config: Record<string, unknown> }>('/api/channel/plugins/enable'),
  disablePlugin: httpPost<void, { plugin_id: string }>('/api/channel/plugins/disable'),
  testPlugin: httpPost<
    { success: boolean; bot_username?: string; error?: string },
    { plugin_id: string; token: string; extra_config?: { app_id?: string; app_secret?: string } }
  >('/api/channel/plugins/test'),
  getPendingPairings: withResponseMap(httpGet<RawPairing[], void>('/api/channel/pairings'), (raw) =>
    raw.map(toPairing)
  ),
  approvePairing: httpPost<void, { code: string }>('/api/channel/pairings/approve'),
  rejectPairing: httpPost<void, { code: string }>('/api/channel/pairings/reject'),
  getAuthorizedUsers: withResponseMap(httpGet<RawUser[], void>('/api/channel/users'), (raw) => raw.map(toChannelUser)),
  revokeUser: httpPost<void, { user_id: string }>('/api/channel/users/revoke'),
  getActiveSessions: withResponseMap(httpGet<RawSession[], void>('/api/channel/sessions'), (raw) =>
    raw.map(toChannelSession)
  ),
  getPlatformSettings: httpGet<IChannelPlatformSettings, { platform: string }>(
    (p) => `/api/channel/settings/${encodeURIComponent(p.platform)}`
  ),
  setAssistantSetting: httpPut<void, { platform: string; assistant: IChannelAssistantBindingWrite }>(
    (p) => `/api/channel/settings/${encodeURIComponent(p.platform)}/assistant`,
    (p) => p.assistant
  ),
  setDefaultModelSetting: httpPut<void, { platform: string; default_model: IChannelDefaultModelSetting }>(
    (p) => `/api/channel/settings/${encodeURIComponent(p.platform)}/default-model`,
    (p) => p.default_model
  ),
  syncChannelSettings: httpPost<void, { platform: string }>('/api/channel/settings/sync'),
  pairingRequested: wsMappedEmitter<IChannelPairingRequest>('channel.pairing-requested', (raw) =>
    toPairing(raw as RawPairing)
  ),
  pluginStatusChanged: wsMappedEmitter<{ plugin_id: string; status: IChannelPluginStatus }>(
    'channel.plugin-status-changed',
    (raw) => {
      const r = raw as Record<string, unknown>;
      return {
        plugin_id: r.plugin_id as string,
        status: toPluginStatus(r.status as RawPluginStatus),
      };
    }
  ),
  userAuthorized: wsMappedEmitter<IChannelUser>('channel.user-authorized', (raw) => toChannelUser(raw as RawUser)),
};

// ---------------------------------------------------------------------------
// Agent Hub API — routed to /api/hub/*
// ---------------------------------------------------------------------------

import type { HubExtensionStatus, IHubAgentItem } from '@/common/types/agent/hub';
export const hub = {
  getExtensionList: httpGet<IHubAgentItem[], void>('/api/hub/extensions'),
  install: httpPost<void, { name: string }>('/api/hub/install'),
  uninstall: httpPost<void, { name: string }>('/api/hub/uninstall'),
  retryInstall: httpPost<void, { name: string }>('/api/hub/retry-install'),
  checkUpdates: httpPost<{ name: string }[], void>('/api/hub/check-updates'),
  update: httpPost<void, { name: string }>('/api/hub/update'),
  onStateChanged: wsEmitter<{ name: string; status: HubExtensionStatus; error?: string }>('hub.state-changed'),
};

// ---------------------------------------------------------------------------
// Team Mode API — routed to /api/teams/*
// ---------------------------------------------------------------------------

export type { IAddTeamAssistantParams, ICreateTeamParams } from './teamMapper';

export type IRealtimeReconnectedEvent = {
  timestamp: number;
};

export const realtime = {
  reconnected: wsEmitter<IRealtimeReconnectedEvent>('realtime.reconnected'),
};

export const team = {
  create: withResponseMap(
    httpPost<TTeam, ICreateTeamParams>('/api/teams', (p) => ({
      name: p.name,
      agents: p.agents.map(toBackendAssistant),
      ...(p.workspace ? { workspace: p.workspace } : {}),
    })),
    fromBackendTeam
  ),
  list: withResponseMap(
    httpGet<TTeam[], { user_id: string }>((p) => `/api/teams?user_id=${encodeURIComponent(p.user_id)}`),
    fromBackendTeamList
  ),
  get: withResponseMap(
    httpGet<TTeam | null, { id: string }>((p) => `/api/teams/${p.id}`),
    fromBackendTeamOptional
  ),
  remove: httpDelete<void, { id: string }>((p) => `/api/teams/${p.id}`),
  addAgent: withResponseMap(
    httpPost<TeamAssistant, IAddTeamAssistantParams>(
      (p) => `/api/teams/${p.team_id}/agents`,
      (p) => ({ assistant: toBackendAssistant(p.assistant) })
    ),
    fromBackendAssistant
  ),
  removeAgent: httpDelete<void, { team_id: string; slot_id: string }>(
    (p) => `/api/teams/${p.team_id}/agents/${p.slot_id}`
  ),
  stop: httpDelete<void, { team_id: string }>((p) => `/api/teams/${p.team_id}/session`),
  ensureSession: httpPost<void, { team_id: string }>((p) => `/api/teams/${p.team_id}/session`),
  getConfigOptions: httpGet<GetConfigOptionsResponse, { team_id: string; conversation_id: string }>(
    (p) => `/api/teams/${p.team_id}/conversations/${encodeURIComponent(p.conversation_id)}/config-options`
  ),
  setConfigOption: httpPut<
    SetConfigOptionResponse,
    { team_id: string; conversation_id: string; option_id: string; value: string }
  >(
    (p) =>
      `/api/teams/${p.team_id}/conversations/${encodeURIComponent(p.conversation_id)}/config-options/${encodeURIComponent(p.option_id)}`,
    (p): SetConfigOptionRequest => ({ value: p.value })
  ),
  activeLease: httpPost<void, { team_id: string }>(
    (p) => `/api/teams/${p.team_id}/active-lease`,
    () => undefined
  ),
  renameAgent: httpPatch<void, { team_id: string; slot_id: string; new_name: string }>(
    (p) => `/api/teams/${p.team_id}/agents/${p.slot_id}/name`,
    (p) => ({ name: p.new_name })
  ),
  updateAgentModel: httpPatch<void, { team_id: string; slot_id: string; model_id: string }>(
    (p) => `/api/teams/${p.team_id}/agents/${p.slot_id}/model`,
    (p) => ({ model_id: p.model_id })
  ),
  renameTeam: httpPatch<void, { id: string; name: string }>(
    (p) => `/api/teams/${p.id}/name`,
    (p) => ({ name: p.name })
  ),
  setSessionMode: httpPost<void, { team_id: string; session_mode: string }>(
    (p) => `/api/teams/${p.team_id}/session-mode`,
    (p) => ({ mode: p.session_mode })
  ),
  getRunState: httpGet<ITeamRunStateResponse, { team_id: string }>((p) => `/api/teams/${p.team_id}/run-state`),
  listMailbox: httpGet<ITeamMailboxMessage[], { team_id: string; limit?: number }>(
    (p) => `/api/teams/${p.team_id}/mailbox?limit=${p.limit ?? 500}`
  ),
  listTasks: httpGet<ITeamTaskItem[], { team_id: string; limit?: number; ids?: string[] }>((p) =>
    buildListTasksPath(p)
  ),
  listActivity: httpGet<
    ITeamActivityPage,
    {
      team_id: string;
      limit?: number;
      cursor_ts?: number;
      cursor_id?: string;
      direction?: 'desc' | 'asc';
      kind?: 'all' | 'message' | 'task';
    }
  >((p) => {
    const q = new URLSearchParams();
    if (p.limit != null) q.set('limit', String(p.limit));
    if (p.cursor_ts != null) q.set('cursor_ts', String(p.cursor_ts));
    if (p.cursor_id != null) q.set('cursor_id', p.cursor_id);
    if (p.direction) q.set('direction', p.direction);
    if (p.kind) q.set('kind', p.kind);
    return `/api/teams/${p.team_id}/activity?${q.toString()}`;
  }),
  sendMessage: httpPost<ITeamRunAck, ISendTeamMessageParams>(
    (p) => `/api/teams/${p.team_id}/messages`,
    (p) => ({
      content: p.input,
      files: p.files,
      interject: p.interject ?? false,
    })
  ),
  sendMessageToAgent: httpPost<ITeamRunAck, ISendTeamAgentMessageParams>(
    (p) => `/api/teams/${p.team_id}/agents/${p.slot_id}/messages`,
    (p) => ({
      content: p.input,
      files: p.files,
      interject: p.interject ?? false,
    })
  ),
  interruptAgent: httpPost<ITeamInterruptAgentResponse, IInterruptTeamAgentParams>(
    (p) => `/api/teams/${p.team_id}/agents/${p.slot_id}/interrupt`,
    (p) => ({
      message: p.input,
      files: p.files,
      reason: p.reason,
      queued_policy: p.queued_policy ?? 'retain',
    })
  ),
  attachAgent: httpPost<void, { team_id: string; slot_id: string }>(
    (p) => `/api/teams/${p.team_id}/agents/${p.slot_id}/attach`
  ),
  /**
   * Force-restart a team member's agent runtime (kill the cached CLI process
   * and rebuild it via the team attach chain, preserving the resume anchor).
   * Synchronous: resolves once the member is Ready again. Returns HTTP 409
   * with code TEAM_MEMBER_BUSY while the member is mid-reply.
   */
  restartAgentRuntime: httpPost<void, { team_id: string; slot_id: string }>(
    (p) => `/api/teams/${p.team_id}/agents/${p.slot_id}/runtime/restart`
  ),
  resetAgentContext: httpPost<TeamContextResetResponse, { team_id: string; slot_id: string }>(
    (p) => `/api/teams/${p.team_id}/agents/${p.slot_id}/context/reset`
  ),
  cancelRun: httpPost<void, ICancelTeamRunParams>(
    (p) => `/api/teams/${p.team_id}/runs/${p.team_run_id}/cancel`,
    (p) => ({
      target_slot_id: p.target_slot_id,
      reason: p.reason,
    })
  ),
  cancelChildTurn: httpPost<void, ICancelTeamChildTurnParams>(
    (p) => `/api/teams/${p.team_id}/runs/${p.team_run_id}/agents/${p.slot_id}/cancel`,
    (p) => ({
      reason: p.reason,
    })
  ),
  pauseSlotWork: httpPost<void, IPauseTeamSlotParams>(
    (p) => `/api/teams/${p.team_id}/runs/${p.team_run_id}/agents/${p.slot_id}/pause`,
    (p) => ({
      reason: p.reason,
    })
  ),
  agentStatusChanged: wsEmitter<ITeamAgentStatusEvent>('team.agentStatusChanged'),
  agentSpawned: wsEmitter<ITeamAgentSpawnedEvent>('team.agentSpawned'),
  agentRemoved: wsEmitter<ITeamAgentRemovedEvent>('team.agentRemoved'),
  agentRenamed: wsEmitter<ITeamAgentRenamedEvent>('team.agentRenamed'),
  agentRuntimeStatusChanged: wsEmitter<ITeamAgentRuntimeStatusEvent>('team.agentRuntimeStatusChanged'),
  listChanged: wsEmitter<ITeamListChangedEvent>('team.listChanged'),
  created: wsEmitter<ITeamCreatedEvent>('team.created'),
  removed: wsEmitter<ITeamRemovedEvent>('team.removed'),
  renamed: wsEmitter<ITeamRenamedEvent>('team.renamed'),
  teammateMessage: wsEmitter<ITeamTeammateMessageEvent>('team.teammateMessage'),
  sessionStatusChanged: wsEmitter<ITeamSessionStatusChangedEvent>('team.sessionStatusChanged'),
  taskChanged: wsEmitter<ITeamTaskChangedEvent>('team.taskChanged'),
  mailboxChanged: wsEmitter<ITeamMailboxChangedEvent>('team.mailboxChanged'),
  sessionChanged: wsEmitter<ITeamSessionChangedEvent>('team.sessionChanged'),
  runAccepted: wsEmitter<ITeamRunEvent>('team.runAccepted'),
  runStarted: wsEmitter<ITeamRunEvent>('team.runStarted'),
  runUpdated: wsEmitter<ITeamRunEvent>('team.runUpdated'),
  runCompleted: wsEmitter<ITeamRunEvent>('team.runCompleted'),
  runCancelled: wsEmitter<ITeamRunEvent>('team.runCancelled'),
  runFailed: wsEmitter<ITeamRunEvent>('team.runFailed'),
  childTurnStarted: wsEmitter<ITeamChildTurnEvent>('team.childTurnStarted'),
  childTurnCompleted: wsEmitter<ITeamChildTurnEvent>('team.childTurnCompleted'),
  childTurnCancelled: wsEmitter<ITeamChildTurnEvent>('team.childTurnCancelled'),
  slotWorkChanged: wsEmitter<ITeamSlotWorkChangedEvent>('team.slotWorkChanged'),
};

// ---------------------------------------------------------------------------
// Digital Employee API — routed to /api/one/employee/* (one-employee crate).
// Always hits the local co-located dreamcore: personal agents are stored in
// the desktop data dir even when enterprise remote mode is active.
// ---------------------------------------------------------------------------

import type {
  CreatePersonalAgentInput,
  DigitalEmployeeRunRecord,
  PersonalAgent,
  RunTeamParams,
  SetScheduleInput,
  TeamSyncAgentInput,
  UpdatePersonalAgentInput,
} from '@/common/types/employee/employeeTypes';

export const personalAgent = {
  getNotification: httpGetLocal<{ target: ICronPushTarget | null }, { agentId: string }>(
    (p) => `/api/one/employee/agents/${p.agentId}/notification`
  ),
  setNotification: httpPutLocal<void, { agentId: string; target: ICronPushTarget | null }>(
    (p) => `/api/one/employee/agents/${p.agentId}/notification`,
    (p) => ({ target: p.target })
  ),
  list: httpGetLocal<PersonalAgent[], void>('/api/one/employee/agents'),
  get: httpGetLocal<PersonalAgent, { agentId: string }>((p) => `/api/one/employee/agents/${p.agentId}`),
  create: httpPostLocal<PersonalAgent, CreatePersonalAgentInput>('/api/one/employee/agents'),
  update: httpPutLocal<PersonalAgent, { agentId: string; updates: UpdatePersonalAgentInput }>(
    (p) => `/api/one/employee/agents/${p.agentId}`,
    (p) => p.updates ?? {}
  ),
  remove: httpDeleteLocal<void, { agentId: string }>((p) => `/api/one/employee/agents/${p.agentId}`),
  runNow: httpPostLocal<{ runId: string; conversationId: string }, { agentId: string }>(
    (p) => `/api/one/employee/agents/${p.agentId}/run`
  ),
  // Opens a conversation bound to the employee (persona + bound resources)
  // without sending anything; the member's first message is the task.
  startChat: httpPostLocal<{ runId: string; conversationId: string }, { agentId: string }>(
    (p) => `/api/one/employee/agents/${p.agentId}/chat`
  ),
  runTeam: httpPostLocal<{ runId: string; conversationId: string }, { agentId: string } & RunTeamParams>(
    (p) => `/api/one/employee/agents/${p.agentId}/run-team`,
    (p) => ({ teamId: p.teamId, slotId: p.slotId })
  ),
  setSchedule: httpPutLocal<PersonalAgent, { agentId: string; schedule: SetScheduleInput }>(
    (p) => `/api/one/employee/agents/${p.agentId}/schedule`,
    (p) => p.schedule ?? {}
  ),
  setVisibility: httpPutLocal<PersonalAgent, { agentId: string; visibility: 'private' | 'shared' }>(
    (p) => `/api/one/employee/agents/${p.agentId}/visibility`,
    (p) => ({ visibility: p.visibility })
  ),
  listRuns: httpGetLocal<DigitalEmployeeRunRecord[], { agentId: string }>(
    (p) => `/api/one/employee/agents/${p.agentId}/runs`
  ),
  getRun: httpGetLocal<DigitalEmployeeRunRecord, { runId: string }>((p) => `/api/one/employee/runs/${p.runId}`),
  // P1-3 team-sync pull — deliberately a plain (governance-routed) GET, NOT
  // `*Local`: in client mode it must reach the enterprise server, whose
  // own + tenant-shared + published + authorized view is exactly the set of
  // employees the org distributes to this member. `/api/one/employee` is in
  // GOVERNANCE_PATH_PREFIXES for this entry alone; every entry above stays
  // local because preferLocalBackend overrides the prefix.
  listTeamAgents: httpGet<PersonalAgent[], void>('/api/one/employee/agents'),
  getTeamSyncBundle: httpGet<{ agents: PersonalAgent[]; assistants: unknown[] }, void>(
    '/api/one/employee/team-sync-bundle'
  ),
  // P1-3 team-sync materialization — always LOCAL (like fs.syncTeamSkills /
  // fs.syncTeamMcp): writes the team view onto the co-located dreamcore,
  // keyed by the server agent id so `authoritative` reconciles by id diff.
  syncTeamAgents: httpPostLocal<
    { written: string[]; removed: string[]; conflicts: string[]; kept: number },
    { agents: TeamSyncAgentInput[]; assistants?: unknown[]; sourceScope?: string; authoritative: boolean }
  >('/api/one/employee/team-sync'),
};

// ---------------------------------------------------------------------------
// Enterprise org / admin API — routed to /api/one/org/* + /api/one/admin/*
// (one-org crate), /api/one/enterprise/* (one-enterprise crate), and
// /api/one/sso/* (one-sso crate)
// ---------------------------------------------------------------------------

import type {
  AdminUser,
  AgentAuditEntry,
  AgentAuditQuery,
  AuditLogEntry,
  BackupBundle,
  BackupImportReport,
  BulkInviteInput,
  CompanyInvite,
  CompanyMember,
  CompanyOverview,
  DisbandCompanyResult,
  CreatedInvite,
  CollaborationConfig,
  Department,
  EnterpriseIdentity,
  EnterpriseTenant,
  ContainerConfig,
  Integration,
  IntegrationTestResult,
  IpAllowlistConfig,
  DepartedMember,
  DirectoryDepartmentCandidate,
  DirectoryMapReport,
  DirectoryPerson,
  DirectorySyncResult,
  DirectorySyncState,
  MyTenant,
  PlatformProbeResult,
  SetCollaborationConfigInput,
  SetContainerConfigInput,
  SetIpAllowlistInput,
  SetSiemConfigInput,
  SiemConfig,
  OrgContext,
  OrgInvite,
  OrgPublicInfo,
  OrgTenant,
  ResetLocalResult,
  RuntimeNode,
  SendEmailResult,
  SetIntegrationInput,
  SetSmtpConfigInput,
  SmtpConfig,
  SsoProviderConfig,
  TenantSummary,
  UpdateSsoProviderInput,
} from '@/common/types/org/orgTypes';
import type {
  ActivateLicenseInput,
  BillingLicense,
  BillingPlan,
  CheckoutResult,
  DepartmentBudget,
  MediaAssetLedgerEntry,
  MediaLedgerQuery,
  MediaLedgerSettings,
  ModelControlInput,
  ReportMediaAssetInput,
  SetDepartmentBudgetInput,
  SetTierInput,
  UsageSummary,
} from '@/common/types/billing/billingTypes';
import type {
  CreateMilestoneInput,
  CreatePipelineInput,
  CreateRequirementInput,
  CreateTestCaseInput,
  CreateTestPlanInput,
  McpRegistryEntry,
  ModelChannelEntry,
  IssuedChannelToken,
  Milestone,
  Pipeline,
  PipelineRun,
  RagConfig,
  RagDocumentEntry,
  RagLibraryEntry,
  RagSearchHit,
  RegisterRagDocumentInput,
  RequirementComment,
  RequirementNode,
  SetRagConfigInput,
  SkillRegistryEntry,
  TestCase,
  TestPlan,
  UpdateMilestoneInput,
  UpdatePipelineInput,
  UpdatePipelineRunInput,
  UpdateRequirementInput,
  UpdateTestCaseInput,
  UpdateTestPlanInput,
  UpsertMcpRegistryInput,
  UpsertModelChannelInput,
  UpsertSkillInput,
} from '@/common/types/devops/devopsTypes';
import type { FileVaultInfo, FileVaultObject, MyNotifications, MyScene } from '@/common/types/platform/enterpriseTypes';

export const oneOrg = {
  context: httpGet<OrgContext, void>('/api/one/org/context', { timeoutMs: 10000 }),
  join: httpPost<OrgTenant, { code: string }>('/api/one/org/join'),
  // Phase 2 multi-membership: every project group the caller belongs to, plus
  // switching which one is active (server-side per-user active tenant — no
  // token rotation, takes effect on the next request).
  myTenants: httpGet<MyTenant[], void>('/api/one/org/my-tenants'),
  switchTenant: httpPost<OrgContext, { tenantId: string }>('/api/one/org/switch'),
  // Admin-only: every project group on this server, for the devops resource
  // scope picker (P0-4). Personal/standalone mode → 403, treated as no groups.
  allTenants: httpGet<TenantSummary[], void>('/api/one/org/tenants'),
  // Admin-only agent-run audit (P1-1): tool calls / files / commands the agents
  // ran, reconstructed from persisted messages. AuditLog-tier-gated.
  exit: httpPost<void, { exitCode: string; tenantId?: string }>('/api/one/org/exit'),
  create: httpPost<OrgTenant, { name: string }>('/api/one/org/create'),
  resetLocal: httpPost<ResetLocalResult, void>('/api/one/org/reset-local'),
  // Direction B: the project groups a company owns + create-on-behalf. Gated
  // system_admin OR company-admin on the backend.
};

export const oneBilling = {
  getConversationCost: httpGet<{ conversationId: string; estimatedCostMicros: number }, { conversation_id: string }>(
    (p) => `/api/one/billing/conversation-cost?conversationId=${p.conversation_id}`
  ),
  /**
   * P2-1: report a turn's token spend to the company (governance-routed).
   *
   * Only calls the company's own model proxy already reach the billing ledger,
   * because the proxy meters what passes through it. A member using a provider
   * they configured themselves never touches the server at all, so their spend
   * was invisible — the administrator's usage page showed a member who had
   * apparently stopped working. This closes that half.
   *
   * `channelId` is the LOCAL provider id, verbatim. The server uses it as the
   * source marker: a `prov_chan_…` id means the proxy already counted this
   * turn and the report is dropped, so the two paths cannot double-count.
   */
  reportClientUsage: httpPost<
    void,
    {
      model?: string;
      channelId?: string;
      inputTokens?: number;
      outputTokens?: number;
      cacheReadTokens?: number;
      cacheWriteTokens?: number;
      durationMs?: number;
      requestId?: string;
      conversationId?: string;
    }
  >('/api/one/billing/client-usage'),
  /**
   * The questions the member typed while connected, for the company's 智能体会话
   * page. Text the member entered only — see `questionSync.ts`.
   */
  syncConversationQuestions: httpPost<
    void,
    { questions: Array<{ conversationId: string; messageId: string; content: string; askedAt: number }> }
  >('/api/one/billing/audit/questions'),
  /**
   * What the company server already holds of this device's assistant memory
   * (governance-routed), and the changes to apply.
   */
  memberContentState: httpGet<
    { member: boolean; items: Array<{ kind: string; sourceId: string; contentHash: string }> },
    { deviceId: string }
  >((p) => `/api/one/billing/member-content/state?deviceId=${encodeURIComponent(p.deviceId)}`),
  syncMemberContent: httpPost<
    { stored: number; removed: number; skipped: number },
    {
      deviceId: string;
      upsert: Array<Record<string, unknown>>;
      remove: Array<{ kind: string; sourceId: string }>;
    }
  >('/api/one/billing/member-content'),
  /**
   * The company's plan, read by the member for one field: `allowedModels`.
   *
   * The allowlist is enforced by a gate the desktop client's own backend does
   * not contain, so it has to travel down like the rest of the policy. Every
   * other field here is already the admin console's business.
   */
  myPlan: httpGet<{ allowedModels?: string[]; entitlements?: { feature: string; allowed: boolean }[] }, void>(
    '/api/one/billing/plan'
  ),
  // The vendor-signed license backing the plan; null when never activated.
};

/**
 * P2-1 approval workflow, member half.
 *
 * The server has always had this — submit a request, watch your own
 * submissions, see the administrator's decision — and the desktop client had
 * no way to reach any of it: an administrator could approve or reject all day
 * and the member who asked would never learn the outcome inside the app.
 */
export const oneWorkflow = {
  /** The caller's own submissions, newest first. `view=mine` scopes to them. */
  myTasks: httpGet<WorkflowTask[], void>('/api/workflow/tasks?view=mine'),
  createTask: httpPost<WorkflowTask, { kind: string; title: string; detail?: string; payload?: unknown }>(
    '/api/workflow/tasks'
  ),
};

export type WorkflowTask = {
  id: string;
  kind: string;
  title: string;
  detail: string;
  requesterId: string;
  /** `pending` | `approved` | `rejected` | `expired`. */
  status: string;
  decidedBy?: string | null;
  decidedAt?: number | null;
  note?: string | null;
  createdAt: number;
};

export const oneEnterprise = {
  // The caller's own enterprise-org identity (SSO company + department),
  // independent of project-group membership. In client mode this governance
  // path resolves on the remote server, so it returns THIS member's identity
  // — not the host's.
  me: httpGet<EnterpriseIdentity | null, void>('/api/one/enterprise/me'),
  // Direction B: the company tier ABOVE project groups.
  company: httpGet<CompanyOverview | null, void>('/api/one/enterprise/company'),
};

export const oneAdmin = {
  runtimeHeartbeat: httpPost<
    { nodeId: string },
    {
      machineId: string;
      displayName: string;
      hostnames?: string[];
      ipAddresses?: string[];
      installedAgents?: string[];
    }
  >('/api/one/admin/runtime/heartbeat'),
  // Admin-only variant of the public /api/one/sso/providers status list:
  // includes non-secret config values so the settings form can pre-fill.
};

export const oneDevops = {
  /**
   * P1-2 offboarding: how many team resources a member owns, and handing them
   * over. Team assets must not walk out the door with a departing employee.
   */
  countOwnedResources: httpGet<number, { userId: string }>((p) => `/api/one/devops/ownership/${p.userId}/count`),
  transferOwnership: httpPost<number, { fromUserId: string; toUserId: string }>(
    '/api/one/devops/ownership/transfer',
    (p) => p
  ),
  requirementsTree: httpGet<RequirementNode[], void>('/api/one/devops/requirements/tree'),
  createRequirement: httpPost<RequirementNode, CreateRequirementInput>('/api/one/devops/requirements'),
  updateRequirement: httpPatch<void, { id: string; input: UpdateRequirementInput }>(
    (p) => `/api/one/devops/requirements/${p.id}`,
    (p) => p.input
  ),
  deleteRequirement: httpDelete<void, { id: string }>((p) => `/api/one/devops/requirements/${p.id}`),
  listRequirementComments: httpGet<RequirementComment[], { id: string }>(
    (p) => `/api/one/devops/requirements/${p.id}/comments`
  ),
  createRequirementComment: httpPost<RequirementComment, { id: string; body: string }>(
    (p) => `/api/one/devops/requirements/${p.id}/comments`,
    (p) => ({ body: p.body })
  ),
  listSkills: httpGet<SkillRegistryEntry[], void>('/api/one/devops/skills'),
  /** Consumption view: published + enabled skills with `{{config.*}}` expanded; used for local sync. */
  listRuntimeSkills: httpGet<SkillRegistryEntry[], void>('/api/one/devops/skills/runtime'),
  upsertSkill: httpPost<SkillRegistryEntry, UpsertSkillInput>('/api/one/devops/skills'),
  deleteSkill: httpDelete<void, { id: string }>((p) => `/api/one/devops/skills/${p.id}`),
  listMcpRegistry: httpGet<McpRegistryEntry[], void>('/api/one/devops/mcp-registry'),
  listActiveMcp: httpGet<McpRegistryEntry[], void>('/api/one/devops/mcp-active'),
  activateSceneMcp: httpPost<{ selectedIds: string[]; maxCount: number }, { sceneId: string }>(
    '/api/one/devops/mcp-selection/scene'
  ),
  /** Connectors digital employees bind, resolved against the authorized catalog (not the member's selection). */
  listEmployeeBoundMcp: httpPost<McpRegistryEntry[], { ids: string[] }>('/api/one/devops/mcp-bound'),
  getMcpSelection: httpGet<{ selectedIds: string[]; maxCount: number }, void>('/api/one/devops/mcp-selection'),
  replaceMcpSelection: httpPut<{ selectedIds: string[]; maxCount: number }, { selectedIds: string[] }>(
    '/api/one/devops/mcp-selection'
  ),
  getMcpCatalog: httpGet<Array<{ id: string; name: string }>, { q: string; offset: number }>(
    (p) => `/api/one/devops/mcp-catalog?q=${encodeURIComponent(p.q)}&offset=${p.offset}`
  ),
  upsertMcpRegistry: httpPost<McpRegistryEntry, UpsertMcpRegistryInput>('/api/one/devops/mcp-registry'),
  deleteMcpRegistry: httpDelete<void, { id: string }>((p) => `/api/one/devops/mcp-registry/${p.id}`),
  // Company model channels. The listing never carries a credential — see
  // `ModelChannelEntry`.
  listModelChannels: httpGet<ModelChannelEntry[], void>('/api/one/devops/model-channels'),
  upsertModelChannel: httpPost<ModelChannelEntry, UpsertModelChannelInput>('/api/one/devops/model-channels'),
  deleteModelChannel: httpDelete<void, { id: string }>((p) => `/api/one/devops/model-channels/${p.id}`),
  /** Mint this member's token for a channel they can see. */
  issueChannelToken: httpPost<IssuedChannelToken, { id: string }>(
    (p) => `/api/one/devops/model-channels/${p.id}/token`
  ),
  // Content inspection rules (T4). The admin views/edits the full set; the
  // member fetches only what applies to them, because the check runs on their
  // own machine.
  listDlpRules: httpGet<DlpRuleEntry[], void>('/api/one/devops/dlp/rules'),
  listMyDlpRules: httpGet<DlpRuleEntry[], void>('/api/one/devops/dlp/my-rules'),
  upsertDlpRule: httpPost<DlpRuleEntry, UpsertDlpRuleInput>('/api/one/devops/dlp/rules'),
  deleteDlpRule: httpDelete<void, { id: string }>((p) => `/api/one/devops/dlp/rules/${p.id}`),
  listDlpEvents: httpGet<DlpEventEntry[], { limit?: number }>(
    (p) => `/api/one/devops/dlp/events${p?.limit ? `?limit=${p.limit}` : ''}`
  ),
  reportDlpEvents: httpPost<number, { events: DlpFindingInput[] }>('/api/one/devops/dlp/events', (p) => p),
  listRagDocuments: httpGet<RagDocumentEntry[], void>('/api/one/devops/rag/documents'),
  filterRagDocuments: httpGet<RagDocumentEntry[], { query: string }>(
    (params) => `/api/one/devops/rag/documents${params?.query ? `?query=${encodeURIComponent(params.query)}` : ''}`
  ),
  listRagLibraries: httpGet<RagLibraryEntry[], void>('/api/one/devops/rag/libraries'),
  upsertRagLibrary: httpPost<
    RagLibraryEntry,
    {
      id?: string;
      name: string;
      description?: string;
      parentId?: string;
      kind?: 'space' | 'folder';
      scope?: 'org' | 'personal';
    }
  >('/api/one/devops/rag/libraries'),
  deleteRagLibrary: httpDelete<void, { id: string }>(
    (p) => `/api/one/devops/rag/libraries/${encodeURIComponent(p.id)}`
  ),
  registerRagDocument: httpPost<RagDocumentEntry, RegisterRagDocumentInput>('/api/one/devops/rag/documents'),
  updateRagDocumentLocation: httpPatch<void, { id: string; title: string; libraryId?: string }>(
    (p) => `/api/one/devops/rag/documents/${encodeURIComponent(p.id)}`,
    (p) => ({ title: p.title, libraryId: p.libraryId })
  ),
  deleteRagDocument: httpDelete<void, { id: string }>((p) => `/api/one/devops/rag/documents/${p.id}`),
  getRagContent: httpGet<string, { id: string }>((p) => `/api/one/devops/rag/documents/${p.id}/content`),
  getRagContentState: httpGet<{ content: string; revision: number }, { id: string }>(
    (p) => `/api/one/devops/rag/documents/${p.id}/content-state`
  ),
  setRagContent: httpPut<number, { id: string; content: string; expectedRevision: number }>(
    (p) => `/api/one/devops/rag/documents/${p.id}/content`,
    (p) => ({ content: p.content, expectedRevision: p.expectedRevision })
  ),
  processRagDocument: httpPost<{ chunkCount: number }, { id: string }>(
    (p) => `/api/one/devops/rag/documents/${p.id}/process`
  ),
  getRagConfig: httpGet<RagConfig, void>('/api/one/devops/rag/config'),
  setRagConfig: httpPut<RagConfig, SetRagConfigInput>('/api/one/devops/rag/config', (p) => p),
  searchRag: httpPost<RagSearchHit[], { query: string; topK?: number }>('/api/one/devops/rag/search'),
  dispatchRequirement: httpPost<{ conversationId: string; runId: string }, { id: string }>(
    (p) => `/api/one/devops/requirements/${p.id}/dispatch`
  ),
  breakdownRequirement: httpPost<{ conversationId: string; runId: string; created: RequirementNode[] }, { id: string }>(
    (p) => `/api/one/devops/requirements/${p.id}/breakdown`
  ),
  listMilestones: httpGet<Milestone[], void>('/api/one/devops/milestones'),
  createMilestone: httpPost<Milestone, CreateMilestoneInput>('/api/one/devops/milestones'),
  updateMilestone: httpPatch<Milestone, { id: string; input: UpdateMilestoneInput }>(
    (p) => `/api/one/devops/milestones/${p.id}`,
    (p) => p.input
  ),
  deleteMilestone: httpDelete<void, { id: string }>((p) => `/api/one/devops/milestones/${p.id}`),
  // -- test plans / cases (A4) --
  listTestPlans: httpGet<TestPlan[], void>('/api/one/devops/test-plans'),
  createTestPlan: httpPost<TestPlan, CreateTestPlanInput>('/api/one/devops/test-plans'),
  updateTestPlan: httpPatch<TestPlan, { id: string; input: UpdateTestPlanInput }>(
    (p) => `/api/one/devops/test-plans/${p.id}`,
    (p) => p.input
  ),
  deleteTestPlan: httpDelete<void, { id: string }>((p) => `/api/one/devops/test-plans/${p.id}`),
  listTestCases: httpGet<TestCase[], { planId: string }>((p) => `/api/one/devops/test-plans/${p.planId}/cases`),
  createTestCase: httpPost<TestCase, { planId: string; input: CreateTestCaseInput }>(
    (p) => `/api/one/devops/test-plans/${p.planId}/cases`,
    (p) => p.input
  ),
  updateTestCase: httpPatch<TestCase, { planId: string; id: string; input: UpdateTestCaseInput }>(
    (p) => `/api/one/devops/test-plans/${p.planId}/cases/${p.id}`,
    (p) => p.input
  ),
  deleteTestCase: httpDelete<void, { planId: string; id: string }>(
    (p) => `/api/one/devops/test-plans/${p.planId}/cases/${p.id}`
  ),
  // -- pipelines / runs (A4) --
  listPipelines: httpGet<Pipeline[], void>('/api/one/devops/pipelines'),
  createPipeline: httpPost<Pipeline, CreatePipelineInput>('/api/one/devops/pipelines'),
  updatePipeline: httpPatch<Pipeline, { id: string; input: UpdatePipelineInput }>(
    (p) => `/api/one/devops/pipelines/${p.id}`,
    (p) => p.input
  ),
  deletePipeline: httpDelete<void, { id: string }>((p) => `/api/one/devops/pipelines/${p.id}`),
  listPipelineRuns: httpGet<PipelineRun[], { pipelineId: string }>(
    (p) => `/api/one/devops/pipelines/${p.pipelineId}/runs`
  ),
  createPipelineRun: httpPost<PipelineRun, { pipelineId: string }>(
    (p) => `/api/one/devops/pipelines/${p.pipelineId}/runs`
  ),
  updatePipelineRun: httpPatch<PipelineRun, { pipelineId: string; id: string; input: UpdatePipelineRunInput }>(
    (p) => `/api/one/devops/pipelines/${p.pipelineId}/runs/${p.id}`,
    (p) => p.input
  ),
};

/**
 * Member-side enterprise self-service (dream-domain-platform). Unlike
 * `oneDevops`, these read the caller's own rows on the enterprise server:
 * their scenes, their notification inbox, their file vault. Composing
 * notifications and governing vaults stays admin-only (console).
 */
export const onePlatform = {
  // E5 scenes (§4.1): what the caller belongs to + each scene's grant-package
  // summary. Membership is the access control — the server returns only the
  // caller's own scenes.
  myScenes: httpGet<MyScene[], void>('/api/one/org/scenes'),
  // P2-3 in-app notifications (§4.2): the inbox + unread badge in one call;
  // mark-read takes explicit ids, or omits them for "mark all read".
  myNotifications: httpGet<MyNotifications, void>('/api/one/notifications'),
  markNotificationsRead: httpPost<void, { ids?: string[] } | undefined>('/api/one/notifications/read', (p) => ({
    ids: p?.ids ?? [],
  })),

  // P2-2 conversation sharing (member half). All governance-routed: the
  // share rows and the shared content live on the enterprise server.
  /**
   * Who else is in this project group.
   *
   * The client showed a member count and nothing else, so "2 members" was the
   * entire answer to "who am I working with". The roster is a member-scoped
   * read the server has always offered.
   */
  orgMembers: httpGet<
    { userId: string; username: string; displayName?: string | null; role: string; orgUnitPath?: string | null }[],
    void
  >('/api/one/org/members'),
  /**
   * The machines this member has registered, plus any shared ones.
   *
   * The client heartbeats into this roster every five minutes and could not
   * read it back, so a member had no way to see what they had registered — or
   * to notice a machine they no longer use still reporting in.
   */
  myRuntimeNodes: httpGet<
    { id: string; machineId: string; displayName: string; status: string; lastSeenAt: number; visibility: string }[],
    void
  >('/api/one/org/runtime/nodes'),
  /** The "shared with me" inbox: every share row this member may read. */
  sharedWithMe: httpGet<
    { conversationId: string; ownerUserId: string; name: string; scope: string; sharedAt: number }[],
    void
  >('/api/one/platform/conversation-shares'),
  /** Read a shared conversation's snapshot. Authorization is the share row alone. */
  readSharedConversation: httpGet<
    {
      share: { conversationId: string; ownerUserId: string; name: string; scope: string; sharedAt: number };
      messages: { id: string; type: string; content: string; position?: string; createdAt?: number }[];
      hasMoreBefore: boolean;
    },
    { conversationId: string }
  >((p) => `/api/one/platform/conversation-shares/${p.conversationId}/messages`),
  /** Conversations this member has shared, for review and revocation. */
  myConversationShares: httpGet<{ conversationId: string; name: string; scope: string; sharedAt: number }[], void>(
    '/api/one/platform/conversation-shares/owned'
  ),
  /**
   * The member's own recall preference. Governance-routed: the switch lives
   * on the company server, next to the memory it governs.
   */
  memoryPreferences: httpGet<{ recallEnabled: boolean }, void>('/api/one/memory/preferences'),
  /** Collections this member may read — global, their department, their own. */
  memoryCollections: httpGet<{ id: string; name: string; scope: string }[], void>('/api/one/memory/collections'),
  memoryItems: httpGet<{ id: string; content: string }[], { collectionId: string }>(
    (p) => `/api/one/memory/collections/${encodeURIComponent(p.collectionId)}/items?limit=200`
  ),
  /**
   * The member's effective company security policy.
   *
   * The server has always returned all nine fields; this type used to declare
   * one of them. That was not merely a thin type — the eight it left out are
   * the enforcement half of the policy, and declaring them away is how the
   * strict tier came to be delivered to every client and acted on by none of
   * them. Everything the client can actually honour is now named here, and
   * `syncToolSecurityPolicy` pushes it into the local backend.
   */
  mySecurityPolicy: httpGet<
    {
      tier?: string;
      conversationShareMode: string;
      destructiveCommandsBlocked?: boolean;
      blockedCommandPatterns?: string[];
      externalNetworkDeniedByDefault?: boolean;
      /** Server-side gate — needs the company's workflow ledger, not honoured locally. */
      terminalToolsRequireApproval?: boolean;
      /** Delivered through content inspection's own channel, not this one. */
      messageScanEnabled?: boolean;
      messageRedactEnabled?: boolean;
      /** Carried down to the local backend's send gate; see `syncSendPolicy`. */
      sendRateLimitPerMinute?: number | null;
      /** Enforced by this client's export gateway (`secureExport/gateway.ts`). */
      exportWatermarkEnabled?: boolean;
      exportEncryptionMode?: 'optional' | 'default' | 'required';
    },
    void
  >('/api/one/platform/my-security-policy'),
  shareConversation: httpPost<
    { conversationId: string; uploaded: boolean },
    {
      conversationId: string;
      targetUserId?: string;
      name?: string;
      scope: 'tenant' | 'enterprise' | 'user';
      messages?: Array<{
        id?: string;
        type: string;
        content: string;
        position?: string;
        createdAt?: number;
      }>;
    }
  >('/api/one/platform/conversation-shares'),
  unshareConversation: httpDelete<void, { conversationId: string }>(
    (p) => `/api/one/platform/conversation-shares/${p.conversationId}`
  ),
  sharedConversations: httpGet<
    Array<{
      conversationId: string;
      ownerUserId: string;
      name: string;
      scope: string;
      sharedAt: number;
      uploaded: boolean;
    }>,
    void
  >('/api/one/platform/conversation-shares'),
  sharedConversationMessages: httpGet<
    {
      share: { conversationId: string; ownerUserId: string; name: string; scope: string; sharedAt: number };
      model?: string | null;
      messages: Array<{
        id: string;
        type: string;
        content: string;
        position?: string;
        status?: string;
        createdAt: number;
      }>;
      hasMoreBefore: boolean;
    },
    { conversationId: string }
  >((p) => `/api/one/platform/conversation-shares/${p.conversationId}/messages`),
  // P2-3 on_demand audit: the member client polls for admin content requests
  // (the 5-minute sync loop piggybacks on this) and fulfils by uploading a
  // snapshot of the LOCAL conversation.
  myConversationAuditRequests: httpGet<
    Array<{ id: string; conversationId: string; requestedBy: string; requestedAt: number }>,
    void
  >('/api/one/billing/audit/conversation-requests'),
  fulfilConversationAuditRequest: httpPost<
    void,
    {
      requestId: string;
      name: string;
      messages: Array<{ id?: string; type: string; content: string; position?: string; createdAt?: number }>;
    }
  >(
    (p) => `/api/one/billing/audit/conversation-requests/${p.requestId}/fulfil`,
    (p) => ({
      name: p.name,
      messages: p.messages,
    })
  ),
  // P2-4 personal file vault (§4.3). Upload is multipart (one `file` field,
  // 10 MiB backend cap); download answers raw bytes, not the JSON envelope.
  myVault: httpGet<FileVaultInfo, void>('/api/one/vault'),
  listMyVaultFiles: httpGet<FileVaultObject[], void>('/api/one/vault/files'),
  uploadVaultFile: {
    provider: () => {},
    invoke: (file: File) => httpUploadMultipart<FileVaultObject>('/api/one/vault/files', file, 'file'),
  },
  downloadVaultFile: {
    provider: () => {},
    invoke: (id: string) => httpDownloadBinary(`/api/one/vault/files/${encodeURIComponent(id)}`),
  },
  deleteVaultFile: httpDelete<void, { id: string }>((p) => `/api/one/vault/files/${encodeURIComponent(p.id)}`),

  // Export protection (watermark + encrypted packages). Governance-routed:
  // seeds, package keys and the export record live on the company server.
  /** This machine's watermark signing seed; the server reuses it until it nears expiry. */
  secureExportSeed: httpPost<{ seedId: string; seedKey: string; expiresAt: number }, void>(
    '/api/one/platform/secure-export/watermark-seed',
    () => ({})
  ),
  reportExportEvents: httpPost<{ accepted: number }, { events: SecureExportEventInput[] }>(
    '/api/one/platform/secure-export/events'
  ),
  createSecurePackage: httpPost<SecurePackage, CreateSecurePackageInput>('/api/one/platform/secure-export/packages'),
  openSecurePackage: httpPost<{ dek: string; package: SecurePackage }, { packageId: string }>(
    (p) => `/api/one/platform/secure-export/packages/${encodeURIComponent(p.packageId)}/open`,
    () => ({})
  ),
  mySecurePackages: httpGet<SecurePackage[], void>('/api/one/platform/secure-export/packages'),
  mySecurePackageOpens: httpGet<SecurePackageOpen[], { packageId: string }>(
    (p) => `/api/one/platform/secure-export/packages/${encodeURIComponent(p.packageId)}/opens`
  ),
  revokeMySecurePackage: httpPost<SecurePackage, { packageId: string }>(
    (p) => `/api/one/platform/secure-export/packages/${encodeURIComponent(p.packageId)}/revoke`,
    () => ({})
  ),
};

/** One export as reported to the company server — names and sizes, never content. */
export type SecureExportEventInput = {
  eventId: string;
  kind: string;
  encrypted: boolean;
  packageId?: string;
  seedId?: string;
  fileNames: string[];
  totalBytes: number;
  contentSha256?: string;
  clientTs: number;
};

export type CreateSecurePackageInput = {
  packageId: string;
  /** Base64 of the 32-byte data key. */
  dek: string;
  recipientScope: 'enterprise' | 'tenant' | 'users';
  recipientUserIds: string[];
  expiresAt?: number | null;
  fileNames: string[];
  totalBytes: number;
  contentSha256?: string;
  seedId?: string;
};

export type SecurePackage = {
  id: string;
  ownerUserId: string;
  ownerName: string;
  tenantId: string;
  recipientScope: string;
  recipientUserIds: string[];
  fileNames: string[];
  totalBytes: number;
  createdAt: number;
  expiresAt?: number | null;
  revokedAt?: number | null;
  revokedBy?: string | null;
  openCount: number;
  status: 'active' | 'revoked' | 'expired';
};

export type SecurePackageOpen = {
  id: string;
  userId: string;
  userName: string;
  machineId?: string | null;
  result: 'granted' | 'denied';
  reason?: string | null;
  createdAt: number;
};

/**
 * Main-process file I/O for export protection. The local backend's fs
 * endpoints are text-only, and an encrypted package is binary.
 */
export const secureExport = {
  /** Write base64 bytes to an absolute path the user chose. */
  writeBinary: bridge.buildProvider<boolean, { path: string; base64: string }>('secure-export.write-binary'),
  /** Read a file as base64; `null` when missing or over the size limit. */
  readBinary: bridge.buildProvider<string | null, { path: string }>('secure-export.read-binary'),
  /** `.owenc` paths the OS asked this app to open (double-click, Open With) that the UI has not taken yet. */
  takePendingOpens: bridge.buildProvider<string[], void>('secure-export.take-pending-opens'),
  /** Fired when the OS hands a `.owenc` file to the running app. */
  openRequested: bridge.buildEmitter<{ path: string }>('secure-export.open-requested'),
};
