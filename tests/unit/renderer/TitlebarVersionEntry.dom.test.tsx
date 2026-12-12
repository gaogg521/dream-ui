/**
 * @license
 * Copyright 2026 One Work
 * SPDX-License-Identifier: Apache-2.0
 */

import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

const navigate = vi.hoisted(() => vi.fn());

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock('react-router-dom', () => ({
  useNavigate: () => navigate,
}));

import VersionEntry from '@/renderer/components/layout/Titlebar/VersionEntry';
import { setUpdateReadyState } from '@/renderer/components/settings/updateReadyState';

beforeEach(() => {
  vi.stubGlobal('__APP_VERSION__', '3.0.23');
  setUpdateReadyState({ ready: false, available: false, version: '' });
});

afterEach(() => {
  cleanup();
  navigate.mockReset();
  vi.unstubAllGlobals();
});

describe('Titlebar VersionEntry', () => {
  it('shows the running version and opens 关于 when there is nothing to update', () => {
    render(<VersionEntry />);

    const button = screen.getByTestId('titlebar-version');
    // The mocked `t` returns the key, so assert on the version it was given.
    expect(button).toHaveAttribute('data-version', '3.0.23');
    expect(button).toHaveTextContent('update.currentVersion');

    fireEvent.click(button);
    expect(navigate).toHaveBeenCalledWith('/settings/about');
  });

  // The prompt must appear as soon as a version is found — not only once a
  // ~700 MB download has finished, which is minutes later.
  it('turns into the update prompt while the update is still downloading', () => {
    render(<VersionEntry />);

    act(() => {
      setUpdateReadyState({ ready: false, available: true, version: '3.0.24' });
    });

    expect(screen.queryByTestId('titlebar-version')).not.toBeInTheDocument();
    expect(screen.getByTestId('titlebar-update-prompt')).toHaveTextContent('update.titlebarPrompt');
  });

  it('opens the update card instead of 关于 once an update is waiting', () => {
    const listener = vi.fn();
    window.addEventListener('one-open-update-modal', listener);
    render(<VersionEntry />);

    act(() => {
      setUpdateReadyState({ ready: true, available: true, version: '3.0.24' });
    });
    fireEvent.click(screen.getByTestId('titlebar-update-prompt'));

    expect(listener).toHaveBeenCalledTimes(1);
    expect(navigate).not.toHaveBeenCalled();
    window.removeEventListener('one-open-update-modal', listener);
  });

  it('goes back to the version label when the check finds nothing', () => {
    render(<VersionEntry />);

    act(() => {
      setUpdateReadyState({ ready: false, available: true, version: '3.0.24' });
    });
    act(() => {
      setUpdateReadyState({ ready: false, available: false, version: '' });
    });

    expect(screen.getByTestId('titlebar-version')).toHaveAttribute('data-version', '3.0.23');
  });
});
