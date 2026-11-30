/**
 * Copyright 2026 One Work
 */

/** The text inside an opened package, and chat records read back as messages. */

import type { PackageFile } from './packageFormat';

/**
 * Starts the block holding the decrypted text of an attached `.owenc` file.
 * It lives here, apart from the decryption code, so the question sync can cut
 * the block off. The lock is what the member sees in their message; the
 * invisible separator after it keeps a lock typed by hand from matching.
 */
export const SECURE_ATTACHMENT_MARKER = '\u{1F512}\u2063';

export const PACKAGE_TEXT_EXTENSIONS = [
  'md',
  'markdown',
  'txt',
  'json',
  'csv',
  'log',
  'html',
  'htm',
  'xml',
  'yaml',
  'yml',
];

export const extensionOf = (name: string): string => name.split('.').pop()?.toLowerCase() ?? '';

/** The files of a package that can be read as text, in package order. */
export function readableFiles(files: PackageFile[]): Array<{ name: string; text: string }> {
  return files
    .filter((file) => PACKAGE_TEXT_EXTENSIONS.includes(extensionOf(file.name)))
    .map((file) => ({ name: file.name, text: new TextDecoder().decode(file.bytes) }));
}

export type ImportedMessage = { type: 'text'; content: string; position: 'left' | 'right'; createdAt?: number };
export type ImportedConversation = { name: string; messages: ImportedMessage[] };

/** `## speaker · 2026-10-08 09:30` under a `---` rule, as the chat-record export writes it. */
const TURN_HEADING = /^---\n\n## (.+?) · (\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2})\n\n/gm;

const asMessage = (body: string, position: 'left' | 'right', createdAt?: number): ImportedMessage => ({
  type: 'text',
  content: JSON.stringify({ content: body }),
  position,
  ...(createdAt === undefined ? {} : { createdAt }),
});

/**
 * Turn one exported file into a conversation. A One Work chat record becomes its
 * messages again; any other text file becomes a single message holding it.
 *
 * The record names speakers in the exporter's language, so roles are not read
 * from the labels: a record opens with the person who asked, and every block
 * under that same name (including "name · answered questions") is theirs.
 */
export function toImportedConversation(fileName: string, text: string): ImportedConversation {
  const normalized = text.replace(/\r\n/g, '\n');
  const fallbackName = fileName.replace(/\.[^.]+$/, '');
  const headings = [...normalized.matchAll(TURN_HEADING)];
  if (!headings.length) {
    return { name: fallbackName, messages: [asMessage(normalized, 'right')] };
  }
  const title = /^# (.+)$/m.exec(normalized.slice(0, headings[0].index))?.[1]?.trim();
  const asker = headings[0][1];
  let previous = 0;
  const messages = headings.map((heading, index) => {
    const [matched, speaker, year, month, day, hour, minute] = heading;
    const start = heading.index + matched.length;
    const end = headings[index + 1]?.index ?? normalized.length;
    // Minute precision in the record: keep the order strict within a minute.
    const stamp = new Date(+year, +month - 1, +day, +hour, +minute).getTime();
    previous = Math.max(stamp, previous + 1);
    const mine = speaker === asker || speaker.startsWith(`${asker} · `);
    return asMessage(normalized.slice(start, end).trim(), mine ? 'right' : 'left', previous);
  });
  return { name: title || fallbackName, messages: messages.filter((m) => m.content !== '{"content":""}') };
}
