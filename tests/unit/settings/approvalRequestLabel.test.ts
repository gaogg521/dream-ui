/**
 * @license
 * Copyright 2026 One Work
 * SPDX-License-Identifier: Apache-2.0
 */

import { describe, expect, it } from 'vitest';
import { parseApprovalRequest } from '@/renderer/pages/settings/approvalRequestLabel';

describe('parseApprovalRequest', () => {
  // The exact shape the policy gate produces: `format!("{tool_name} {input}")`.
  it('splits a tool request into the tool and the command it would run', () => {
    const result = parseApprovalRequest(
      'ExecCommand {"cmd":"$r = Invoke-RestMethod -Uri \\"https://wttr.in/Shanghai?format=j1\\" -TimeoutSec 20"}'
    );

    expect(result.tool).toBe('ExecCommand');
    expect(result.command).toBe('$r = Invoke-RestMethod -Uri "https://wttr.in/Shanghai?format=j1" -TimeoutSec 20');
  });

  it('falls back to the first string field when the tool uses another key', () => {
    expect(parseApprovalRequest('ReadFile {"note":"x","path":"D:/secrets.txt"}')).toMatchObject({
      tool: 'ReadFile',
      command: 'D:/secrets.txt',
    });
    expect(parseApprovalRequest('Weird {"whatever":"only value"}')).toMatchObject({
      tool: 'Weird',
      command: 'only value',
    });
  });

  it('leaves a request a person typed alone', () => {
    const typed = '申请打开 Figma 的访问权限';
    expect(parseApprovalRequest(typed)).toEqual({ label: typed });

    // Humanised backend titles must survive untouched too.
    const humanised = '终端命令：npm run build';
    expect(parseApprovalRequest(humanised)).toEqual({ label: humanised });
  });

  it('does not mangle a title that merely looks like one', () => {
    // A word followed by something brace-ish that is not JSON.
    const odd = 'Deploy {staging}';
    expect(parseApprovalRequest(odd)).toEqual({ label: odd });
  });

  it('keeps the tool name when the payload carries no usable string', () => {
    expect(parseApprovalRequest('ExecCommand {"timeout":30}')).toEqual({
      label: '',
      tool: 'ExecCommand',
      command: undefined,
      truncated: false,
    });
  });

  // The real-world case: the stored title is cut to fit the column, so the
  // payload ends mid-string and never parses as JSON.
  it('reads a title whose payload was cut off', () => {
    const result = parseApprovalRequest(
      'ExecCommand {"cmd":"$r = Invoke-RestMethod -Uri \\"https://wttr.in/Shanghai?format=j1\\" -TimeoutSec 20; $cur = $r.cu'
    );

    expect(result.tool).toBe('ExecCommand');
    expect(result.truncated).toBe(true);
    // The escaped quotes inside the command must not end the value early.
    expect(result.command).toBe(
      '$r = Invoke-RestMethod -Uri "https://wttr.in/Shanghai?format=j1" -TimeoutSec 20; $cur = $r.cu'
    );
  });

  it('prefers the command key over whatever came first', () => {
    const result = parseApprovalRequest('ExecCommand {"reason":"policy","cmd":"npm run build"}');
    expect(result.command).toBe('npm run build');
    expect(result.truncated).toBe(false);
  });
});
