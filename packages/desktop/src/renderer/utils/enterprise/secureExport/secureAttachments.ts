/**
 * Copyright 2026 One Work
 */

/**
 * What a recipient can do with an opened `.owenc` package beyond reading it:
 * attach it to a chat message, or import its chat records as conversations.
 *
 * Attached to a message:
 *
 * The agent cannot read the ciphertext, so a recipient used to have to open the
 * file, copy it out and paste it by hand. When this client is allowed to open
 * the package — the company server decides, exactly as for the viewer — its
 * text is put into the message instead. The member is told first: from then on
 * the content lives in the local conversation and is sent to the model, and a
 * later revocation or expiry no longer reaches it. The company's export record
 * logs it like the viewer's "copy all"; an import is logged the same way.
 */

import { Modal } from '@arco-design/web-react';
import { ipcBridge } from '@/common';
import { chatFileRefPath, type ChatFileRef } from '@/common/types/chatFile';
import { emitter } from '@/renderer/utils/emitter';
import { recordClipboardCopy } from './gateway';
import { loadSecurePackage, type OpenedPackage } from './openPackage';
import type { PackageFile } from './packageFormat';
import { SECURE_ATTACHMENT_MARKER, readableFiles, toImportedConversation } from './packageText';

/** Past this the message would not fit a model's context anyway. */
export const SECURE_ATTACHMENT_MAX_CHARS = 200_000;

type Translate = (key: string, values?: Record<string, unknown>) => string;

export const isSecurePackageRef = (file: ChatFileRef): boolean => /\.owenc$/i.test(chatFileRefPath(file));

export const hasSecureAttachment = (files: ChatFileRef[]): boolean => files.some(isSecurePackageRef);

const baseNameOf = (path: string): string => path.split(/[\\/]/).pop() || path;

/** The block appended to the typed message for one opened package. */
function describePackage(opened: OpenedPackage, t: Translate): string {
  const parts = readableFiles(opened.files).map((file) => `### ${file.name}\n\n${file.text}`);
  const heading = t('messages.secureExport.attachmentHeading', { name: baseNameOf(opened.sourcePath) });
  return [`${SECURE_ATTACHMENT_MARKER} ${heading}`, ...parts].join('\n\n');
}

const confirmSend = (t: Translate, names: string): Promise<boolean> =>
  new Promise((resolve) => {
    Modal.confirm({
      title: t('messages.secureExport.attachmentConfirmTitle'),
      content: t('messages.secureExport.attachmentConfirmBody', { names }),
      okText: t('messages.secureExport.attachmentConfirmOk'),
      cancelText: t('common.cancel'),
      onOk: () => resolve(true),
      onCancel: () => resolve(false),
    });
  });

export type ExpandedMessage = { input: string; files: ChatFileRef[] };
/** Not a discriminated union: this tsconfig does not narrow one. */
export type ExpandResult = { ok: boolean; message?: ExpandedMessage; reason?: string };

/**
 * Replace attached packages by their decrypted text. `ok: false` means nothing
 * must be sent: `reason` is set when something failed, absent when the member
 * said no.
 */
export async function expandSecureAttachments(
  input: string,
  files: ChatFileRef[],
  t: Translate
): Promise<ExpandResult> {
  const packages = files.filter(isSecurePackageRef);
  if (!packages.length) return { ok: true, message: { input, files } };

  const opened: OpenedPackage[] = [];
  for (const ref of packages) {
    // oxlint-disable-next-line no-await-in-loop -- one server decision at a time
    const result = await loadSecurePackage(ref, t);
    if (!result.ok || !result.value) {
      const name = baseNameOf(chatFileRefPath(ref));
      return { ok: false, reason: `${name}：${result.message ?? t('messages.secureExport.openCorrupted')}` };
    }
    if (!readableFiles(result.value.files).length) {
      return {
        ok: false,
        reason: t('messages.secureExport.attachmentNoText', { name: baseNameOf(result.value.sourcePath) }),
      };
    }
    opened.push(result.value);
  }

  const blocks = opened.map((item) => describePackage(item, t));
  const content = blocks.join('\n\n');
  if (content.length > SECURE_ATTACHMENT_MAX_CHARS) {
    return { ok: false, reason: t('messages.secureExport.attachmentTooLarge') };
  }
  if (!(await confirmSend(t, opened.map((item) => baseNameOf(item.sourcePath)).join('、')))) return { ok: false };

  void recordClipboardCopy(content.length);
  return {
    ok: true,
    message: {
      input: input.trim() ? `${input}\n\n${content}` : content,
      files: files.filter((file) => !isSecurePackageRef(file)),
    },
  };
}

/** Save the package's chat records as local conversations; returns their ids in package order. */
export async function importPackageAsConversations(files: PackageFile[]): Promise<string[]> {
  const ids: string[] = [];
  let chars = 0;
  try {
    for (const file of readableFiles(files)) {
      const conversation = toImportedConversation(file.name, file.text);
      // oxlint-disable-next-line no-await-in-loop -- keeps the package order in the history
      const result = await ipcBridge.conversation.importShared.invoke(conversation);
      ids.push(result.conversationId);
      chars += file.text.length;
    }
  } finally {
    // Whatever made it in is on disk now, even if a later file failed.
    if (chars) void recordClipboardCopy(chars);
    if (ids.length) emitter.emit('chat.history.refresh');
  }
  return ids;
}
