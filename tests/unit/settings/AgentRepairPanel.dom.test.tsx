/**
 * @license
 * Copyright 2026 One Work
 * SPDX-License-Identifier: Apache-2.0
 */

import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ManagedAgent } from '@/renderer/utils/model/agentTypes';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock('@/common/adapter/ipcBridge', () => ({
  acpConversation: {
    getAgentOverrides: { invoke: vi.fn(async () => ({ env: {} })) },
    saveAgentOverrides: { invoke: vi.fn(async () => undefined) },
  },
}));

import AgentRepairPanel from '@/renderer/pages/settings/AgentSettings/AgentRepairPanel';

const agentFixture = (status: ManagedAgent['status']): ManagedAgent =>
  ({
    id: 'codex-cli',
    name: 'Codex CLI',
    command: 'codex',
    agent_type: 'codex',
    agent_source: 'external',
    installed: true,
    status,
  }) as unknown as ManagedAgent;

afterEach(cleanup);

describe('AgentRepairPanel', () => {
  it('offers a way into a conversation once the agent is connected', () => {
    const onUseInChat = vi.fn();
    render(<AgentRepairPanel agent={agentFixture('online')} onSaved={vi.fn()} onUseInChat={onUseInChat} />);

    const button = screen.getByTestId('btn-use-agent-in-chat');
    expect(button).toHaveTextContent('settings.repair.useInChat');
    // Saving env vars stays available next to it.
    expect(screen.getByText('settings.repair.saveAndTest')).toBeInTheDocument();

    fireEvent.click(button);
    expect(onUseInChat).toHaveBeenCalledTimes(1);
  });

  it('does not offer it while the agent is not connected', () => {
    render(<AgentRepairPanel agent={agentFixture('offline')} onSaved={vi.fn()} onUseInChat={vi.fn()} />);

    expect(screen.queryByTestId('btn-use-agent-in-chat')).not.toBeInTheDocument();
    expect(screen.getByText('settings.repair.saveAndTest')).toBeInTheDocument();
  });
});
