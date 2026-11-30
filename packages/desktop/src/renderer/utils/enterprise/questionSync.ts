/**
 * Copyright 2026 One Work
 */

/**
 * Sync the questions a member types to the company, for 智能体会话.
 *
 * Only the typed text goes up. No replies, tool traffic or attachment contents —
 * a full transcript is still uploaded only when an administrator requests it
 * (`fulfilAuditUploadRequests`).
 *
 * A question is queued only while this client is connected and signed in, at the
 * moment it is sent. Nothing typed in personal mode, and no older conversation
 * history, can therefore ever be uploaded. The queue survives the server being
 * briefly unreachable and the automatic offline fallback; leaving by choice
 * drops it (`enterpriseMode.ts`).
 */

import { ipcBridge } from '@/common';
import { isBackendHttpError } from '@/common/adapter/httpBridge';
import {
  ENTERPRISE_QUESTION_QUEUE_KEY,
  getEnterpriseServerUrl,
  getEnterpriseSession,
  isEnterpriseRemoteActive,
} from '@/common/adapter/enterpriseMode';
import { uuid } from '@/common/utils';
import { SECURE_ATTACHMENT_MARKER } from '@/renderer/utils/enterprise/secureExport/packageText';

/** Oldest entries are dropped beyond this, so a long outage cannot grow without bound. */
export const QUESTION_QUEUE_LIMIT = 200;
export const QUESTION_MAX_CHARS = 20_000;
const BATCH_SIZE = 20;
const RETRY_DELAY_MS = 60 * 1000;
/** `/compact`, `/clear` and bare commands steer the app; they are not questions. */
const CONTROL_COMMAND = /^\s*\/(?:compact|clear)(?:\s|$)|^\s*\/[\w:-]+\s*$/;
/** Answers that will not change on retry — including a server that predates this feature. */
const FINAL_REFUSALS = new Set([400, 403, 404, 405, 413, 422]);

type PendingQuestion = {
  server: string;
  userId: string;
  conversationId: string;
  messageId: string;
  content: string;
  askedAt: number;
};

function readQueue(): PendingQuestion[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(ENTERPRISE_QUESTION_QUEUE_KEY) ?? '[]');
    return Array.isArray(parsed) ? (parsed as PendingQuestion[]) : [];
  } catch {
    return [];
  }
}

function writeQueue(queue: PendingQuestion[]): void {
  try {
    if (queue.length) localStorage.setItem(ENTERPRISE_QUESTION_QUEUE_KEY, JSON.stringify(queue));
    else localStorage.removeItem(ENTERPRISE_QUESTION_QUEUE_KEY);
  } catch {
    // Storage full: losing an audit entry must never break sending a message.
  }
}

/** Where a question would go right now, or null when this client is not signed in to a company. */
function currentDestination(): { server: string; userId: string } | null {
  if (!isEnterpriseRemoteActive()) return null;
  const server = getEnterpriseServerUrl();
  const userId = getEnterpriseSession()?.userId;
  return server && userId ? { server, userId } : null;
}

/**
 * Call once a message the member typed has been accepted. `content` must be the
 * text from the composer, before the app appends its own instructions.
 */
export function recordUserQuestion(conversationId: string, message: string): void {
  // An opened attachment travels inside the message; only what was typed is a question.
  const content = message.split(SECURE_ATTACHMENT_MARKER)[0].trimEnd();
  const destination = currentDestination();
  if (!destination || !content.trim() || CONTROL_COMMAND.test(content)) return;
  const entry: PendingQuestion = {
    ...destination,
    conversationId,
    messageId: uuid(),
    content: content.slice(0, QUESTION_MAX_CHARS),
    askedAt: Date.now(),
  };
  writeQueue([...readQueue(), entry].slice(-QUESTION_QUEUE_LIMIT));
  void flushUserQuestions();
}

let flushing: Promise<void> | null = null;
let retryTimer: ReturnType<typeof setTimeout> | null = null;

function scheduleRetry(): void {
  retryTimer ??= setTimeout(() => {
    retryTimer = null;
    void flushUserQuestions();
  }, RETRY_DELAY_MS);
}

async function drain(): Promise<void> {
  for (;;) {
    const destination = currentDestination();
    if (!destination) return;
    const queue = readQueue();
    // Another company's, or another account's, questions are never sent on.
    const own = queue.filter((q) => q.server === destination.server && q.userId === destination.userId);
    if (own.length !== queue.length) writeQueue(own);
    const batch = own.slice(0, BATCH_SIZE);
    if (!batch.length) return;
    try {
      await ipcBridge.oneBilling.syncConversationQuestions.invoke({
        questions: batch.map(({ conversationId, messageId, content, askedAt }) => ({
          conversationId,
          messageId,
          content,
          askedAt,
        })),
      });
    } catch (error) {
      if (!isBackendHttpError(error) || !FINAL_REFUSALS.has(error.status)) {
        scheduleRetry();
        return;
      }
    }
    const done = new Set(batch.map((q) => q.messageId));
    writeQueue(readQueue().filter((q) => !done.has(q.messageId)));
  }
}

/** Upload whatever is waiting. Safe to call at any time; runs one at a time. */
export function flushUserQuestions(): Promise<void> {
  flushing ??= drain().finally(() => {
    flushing = null;
  });
  return flushing;
}
