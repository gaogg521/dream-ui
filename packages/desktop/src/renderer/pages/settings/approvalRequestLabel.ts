/**
 * Copyright 2026 One Work
 */

/**
 * Turns an approval request's stored title into something a person can read.
 *
 * A terminal approval is raised by the policy gate, which builds its request
 * text from `format!("{tool_name} {input}")` and then truncates it to fit the
 * title column. Rows raised before the backend learned to humanise that reach
 * this page as
 * `ExecCommand {"cmd":"$r = Invoke-RestMethod -Uri \"https://…` — a tool name
 * followed by JSON that is usually cut off mid-string. Those rows live in the
 * enterprise database forever, so the reader is the only place that can still
 * make sense of them.
 *
 * Parsing is therefore deliberately tolerant: a truncated payload is the
 * common case, not the exception. Titles that are already prose (anything a
 * member typed, and newer backend titles like `终端命令：npm run build`) come
 * back untouched.
 */
export type ApprovalRequestLabel = {
  /** What was asked for, in words. Empty when the tool name says it. */
  label: string;
  /** Tool name as the backend recorded it, for the label lookup. */
  tool?: string;
  /** The literal command/arguments, when the title carried a tool payload. */
  command?: string;
  /** The payload was cut off, so `command` is a prefix of the real one. */
  truncated?: boolean;
};

/** `Name {` — the start of what `{tool_name} {input}` produces. */
const TOOL_TITLE = /^([A-Za-z][\w.-]*)\s+\{/;

/** Keys a tool's input uses for "the thing it is about to run", best first. */
const COMMAND_KEYS = ['cmd', 'command', 'script', 'path', 'file_path', 'url', 'query'];

const firstStringValue = (input: Record<string, unknown>): string | undefined => {
  for (const key of COMMAND_KEYS) {
    const value = input[key];
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  for (const value of Object.values(input)) {
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return undefined;
};

/**
 * Pull the first string value out of JSON that may stop mid-token. Walks the
 * characters rather than using a regex so an escaped quote inside the command
 * (`-Uri \"https://…\"`, which every PowerShell one-liner has) does not end
 * the value early.
 */
const scanTruncatedPayload = (body: string): { command?: string; truncated: boolean } => {
  const keyPattern = /"([\w.-]+)"\s*:\s*"/g;
  let best: { key: string; value: string; closed: boolean } | undefined;
  let match: RegExpExecArray | null;

  while ((match = keyPattern.exec(body)) !== null) {
    const key = match[1];
    let value = '';
    let closed = false;
    for (let i = keyPattern.lastIndex; i < body.length; i += 1) {
      const char = body[i];
      if (char === '\\') {
        const next = body[i + 1];
        if (next === undefined) break;
        value += next === 'n' ? '\n' : next === 't' ? '\t' : next;
        i += 1;
        continue;
      }
      if (char === '"') {
        closed = true;
        break;
      }
      value += char;
    }
    const trimmed = value.trim();
    if (!trimmed) continue;
    const rank = COMMAND_KEYS.indexOf(key);
    const bestRank = best ? COMMAND_KEYS.indexOf(best.key) : -1;
    const better = !best || (rank >= 0 && (bestRank < 0 || rank < bestRank)) || (rank < 0 && bestRank < 0 && false);
    if (better) best = { key, value: trimmed, closed };
    if (rank === 0) break;
  }

  if (!best) return { truncated: true };
  return { command: best.value, truncated: !best.closed };
};

export const parseApprovalRequest = (title: string): ApprovalRequestLabel => {
  const raw = (title ?? '').trim();
  const match = TOOL_TITLE.exec(raw);
  if (!match) return { label: raw };

  const tool = match[1];
  const body = raw.slice(raw.indexOf('{'));

  try {
    const parsed: unknown = JSON.parse(body);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return { label: '', tool, command: firstStringValue(parsed as Record<string, unknown>), truncated: false };
    }
  } catch {
    // Expected for a truncated title; fall through to the tolerant scan.
  }

  const scanned = scanTruncatedPayload(body);
  if (!scanned.command) {
    // A word followed by something brace-ish that carried no readable value —
    // show the original rather than inventing a label for it.
    return { label: raw };
  }
  return { label: '', tool, command: scanned.command, truncated: scanned.truncated };
};

export default parseApprovalRequest;
