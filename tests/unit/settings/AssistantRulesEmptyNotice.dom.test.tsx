/**
 * @license
 * Copyright 2026 One Work
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * The member whose assistant had `rules_content: ''` was certain the session
 * was pinned to one platform, because he had said so in the conversation.
 * Said in a conversation is stored nowhere — and this page did not say so
 * either: an empty rules box looks exactly like a filled one until you click
 * into it.
 */

import { render, screen } from '@testing-library/react';
import React from 'react';
import { describe, expect, it, vi } from 'vitest';

const nativeDialogAvailable = vi.fn(() => true);

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock('@/common', () => ({
  ipcBridge: {
    dialog: { showOpen: { invoke: vi.fn() } },
    application: { readTextFiles: { invoke: vi.fn() } },
  },
}));

vi.mock('@/common/adapter/ipcBridge', () => ({
  isNativeDialogAvailable: () => nativeDialogAvailable(),
}));

vi.mock('@/renderer/components/Markdown', () => ({
  default: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

import RulesSection from '@/renderer/pages/settings/AssistantSettings/editor/RulesSection';

const makeProps = (overrides: Partial<React.ComponentProps<typeof RulesSection>> = {}) => ({
  isReadOnly: false,
  promptViewMode: 'edit' as const,
  setPromptViewMode: vi.fn(),
  rulesExpanded: false,
  setRulesExpanded: vi.fn(),
  rulesContainerHeight: '280px',
  editContext: '',
  setEditContext: vi.fn(),
  readOnlyLabel: 'read only',
  ...overrides,
});

describe('assistant rules empty notice', () => {
  it('says so when the rules are empty', () => {
    render(<RulesSection {...makeProps()} />);
    expect(screen.getByTestId('assistant-rules-empty-notice')).toBeTruthy();
  });

  it('counts whitespace as empty', () => {
    render(<RulesSection {...makeProps({ editContext: '   \n  ' })} />);
    expect(
      screen.getByTestId('assistant-rules-empty-notice'),
      'a box holding only a newline is a box the member never filled in'
    ).toBeTruthy();
  });

  it('gets out of the way once rules exist', () => {
    render(<RulesSection {...makeProps({ editContext: 'Only ever post to bilibili.' })} />);
    expect(screen.queryByTestId('assistant-rules-empty-notice')).toBeNull();
  });

  it('stays silent on a read-only assistant, where the member cannot act on it', () => {
    render(<RulesSection {...makeProps({ isReadOnly: true })} />);
    expect(screen.queryByTestId('assistant-rules-empty-notice')).toBeNull();
  });

  it('offers the file import only where a native file dialog exists', () => {
    nativeDialogAvailable.mockReturnValueOnce(false);
    render(<RulesSection {...makeProps()} />);
    expect(screen.getByTestId('assistant-rules-empty-notice')).toBeTruthy();
    expect(
      screen.queryByText('settings.assistantRulesImport'),
      'the WebUI has no file picker, and a button that cannot open one is worse than none'
    ).toBeNull();
  });
});
