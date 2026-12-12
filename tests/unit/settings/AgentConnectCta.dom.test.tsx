/**
 * @license
 * Copyright 2026 One Work
 * SPDX-License-Identifier: Apache-2.0
 */

import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

const navigate = vi.hoisted(() => vi.fn());
const conversation = vi.hoisted(() => ({ value: null as { type: string } | null }));

vi.mock('react-router-dom', () => ({
  useNavigate: () => navigate,
}));

vi.mock('@/renderer/hooks/context/ConversationContext', () => ({
  useConversationContextSafe: () => conversation.value,
}));

import AgentConnectCta from '@/renderer/pages/conversation/Messages/components/AgentConnectCta';

afterEach(() => {
  cleanup();
  navigate.mockReset();
  conversation.value = null;
});

describe('AgentConnectCta', () => {
  it('opens the Codex bridge settings for a Codex conversation', () => {
    conversation.value = { type: 'codex' };
    render(<AgentConnectCta />);

    fireEvent.click(screen.getByRole('button', { name: 'conversation.agentError.connectAction' }));

    expect(navigate).toHaveBeenCalledWith('/settings/bridges?tab=codex');
  });

  it('opens Agent settings for any other conversation type', () => {
    conversation.value = { type: 'acp' };
    render(<AgentConnectCta />);

    fireEvent.click(screen.getByRole('button', { name: 'conversation.agentError.connectAction' }));

    expect(navigate).toHaveBeenCalledWith('/settings/agent');
  });

  it('falls back to Agent settings when no conversation context is mounted', () => {
    render(<AgentConnectCta />);

    fireEvent.click(screen.getByRole('button', { name: 'conversation.agentError.connectAction' }));

    expect(navigate).toHaveBeenCalledWith('/settings/agent');
  });
});
