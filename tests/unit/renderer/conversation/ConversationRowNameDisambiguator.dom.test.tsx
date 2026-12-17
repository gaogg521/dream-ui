/**
 * @license
 * Copyright 2026 One Work
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * Two conversations in one project both called 小电视, driven by two
 * completely different assistants — from the sidebar they read as one session,
 * and the member worked on the wrong one for days. The row says which
 * assistant it is, but only when the name alone cannot tell them apart: a
 * label on every row is a label nobody reads.
 */

import type { TChatConversation } from '@/common/config/storage';
import { render, screen } from '@testing-library/react';
import React from 'react';
import { describe, expect, it, vi } from 'vitest';

const assistantInfo: { name: string } | null = { name: 'Claude Code' };

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock('@/renderer/hooks/agent/usePresetAssistantInfo', () => ({
  usePresetAssistantInfo: () => ({ info: assistantInfo }),
}));

vi.mock('@/renderer/hooks/context/LayoutContext', () => ({
  useLayoutContext: () => ({ isMobile: false }),
}));

vi.mock('@/renderer/pages/conversation/utils/conversationAssistantIdentity', () => ({
  resolveConversationLeadingMark: () => ({ kind: 'default' }),
}));

vi.mock('@/renderer/pages/cron', () => ({
  CronJobIndicator: () => null,
}));

vi.mock('@/renderer/utils/model/agentLogo', () => ({
  useAgentLogos: () => ({}),
}));

vi.mock('@/renderer/utils/ui/siderTooltip', () => ({
  cleanupSiderTooltips: vi.fn(),
  getSiderTooltipProps: () => ({ disabled: true }),
}));

import ConversationRow from '@/renderer/pages/conversation/GroupedHistory/ConversationRow';
import type { ConversationRowProps } from '@/renderer/pages/conversation/GroupedHistory/types';

const conversation = {
  id: 'ambiguous-name-conversation',
  name: '小电视',
  type: 'acp',
  created_at: 1,
  modified_at: 1,
  extra: { backend: 'claude' },
  model: {},
} as TChatConversation;

const makeProps = (overrides: Partial<ConversationRowProps> = {}): ConversationRowProps => ({
  conversation,
  isGenerating: false,
  hasUnread: false,
  isManualUnread: false,
  collapsed: false,
  tooltipEnabled: false,
  batchMode: false,
  checked: false,
  selected: false,
  menuVisible: false,
  onToggleChecked: vi.fn(),
  onConversationClick: vi.fn(),
  onOpenMenu: vi.fn(),
  onMenuVisibleChange: vi.fn(),
  onEditStart: vi.fn(),
  onCreateCronTask: vi.fn(),
  onDelete: vi.fn(),
  onTogglePin: vi.fn(),
  onToggleManualUnread: vi.fn(),
  getJobStatus: () => 'none',
  ...overrides,
});

describe('same-named conversations in the sidebar', () => {
  it('names the assistant when another conversation shares this name', () => {
    render(<ConversationRow {...makeProps({ nameIsAmbiguous: true })} />);
    expect(screen.getByTestId('conversation-assistant-disambiguator').textContent).toBe('Claude Code');
  });

  it('stays out of the way when the name is already unique', () => {
    render(<ConversationRow {...makeProps({ nameIsAmbiguous: false })} />);
    expect(screen.queryByTestId('conversation-assistant-disambiguator')).toBeNull();
  });

  it('adds nothing when the prop is absent, so existing callers are unchanged', () => {
    render(<ConversationRow {...makeProps()} />);
    expect(screen.queryByTestId('conversation-assistant-disambiguator')).toBeNull();
  });

  it('also names the assistant in the session-centre detailed row', () => {
    // The row has two layouts and the name is shown in both; a fix applied to
    // only one of them leaves the same two sessions indistinguishable wherever
    // the member happens to be looking.
    render(<ConversationRow {...makeProps({ nameIsAmbiguous: true, detailed: true })} />);
    expect(screen.getByTestId('conversation-assistant-disambiguator').textContent).toBe('Claude Code');
  });
});
