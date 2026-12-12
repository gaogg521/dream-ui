/**
 * @license
 * Copyright 2026 One Work
 * SPDX-License-Identifier: Apache-2.0
 */

import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

const searchParamsMock = vi.hoisted(() => ({ value: new URLSearchParams(), set: vi.fn() }));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock('react-router-dom', () => ({
  useSearchParams: () => [searchParamsMock.value, searchParamsMock.set],
}));

vi.mock('@/renderer/pages/settings/components/SettingsPageWrapper', () => ({
  default: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

vi.mock('@/renderer/pages/settings/CodexBridgeSettings/CodexBridgeModalContent', () => ({
  default: () => <div data-testid='codex-panel' />,
}));

vi.mock('@/renderer/pages/settings/ClaudeBridgeSettings/ClaudeBridgeModalContent', () => ({
  default: () => <div data-testid='claude-panel' />,
}));

import BridgeSettings from '@/renderer/pages/settings/BridgeSettings';

afterEach(() => {
  cleanup();
  searchParamsMock.value = new URLSearchParams();
  searchParamsMock.set.mockReset();
});

describe('BridgeSettings', () => {
  it('shows the Codex panel by default', () => {
    render(<BridgeSettings />);

    expect(screen.getByTestId('codex-panel')).toBeInTheDocument();
    expect(screen.queryByTestId('claude-panel')).not.toBeInTheDocument();
  });

  // The old /settings/claude-bridge route redirects here with ?tab=claude, so
  // a bookmark or menu item must land on the panel it used to open, not on a
  // generic landing page.
  it('opens the Claude panel when the url asks for it', () => {
    searchParamsMock.value = new URLSearchParams('tab=claude');
    render(<BridgeSettings />);

    expect(screen.getByTestId('claude-panel')).toBeInTheDocument();
    expect(screen.queryByTestId('codex-panel')).not.toBeInTheDocument();
  });

  it('writes the chosen tab back to the url without a history entry', () => {
    render(<BridgeSettings />);

    fireEvent.click(screen.getByText('settings.claudeBridge.title'));

    expect(searchParamsMock.set).toHaveBeenCalledTimes(1);
    const [params, options] = searchParamsMock.set.mock.calls[0] as [URLSearchParams, { replace?: boolean }];
    expect(params.get('tab')).toBe('claude');
    expect(options).toEqual({ replace: true });
  });
});
