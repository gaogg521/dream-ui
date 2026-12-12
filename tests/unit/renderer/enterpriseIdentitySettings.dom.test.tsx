/**
 * @license
 * Copyright 2026 One Work
 * SPDX-License-Identifier: Apache-2.0
 *
 * Page composition, not component behaviour: "type the server address",
 * "connect" and "log in against it" are three halves of one task that used to
 * live on two different settings pages, so filling in an address left the
 * user with no visible next step. This locks them onto one page, in that
 * order.
 */

import React from 'react';
import { MemoryRouter } from 'react-router-dom';
import { render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (k: string, opts?: { defaultValue?: string; name?: string }) =>
      (opts?.defaultValue ?? k).replace('{{name}}', opts?.name ?? ''),
  }),
}));

vi.mock('@renderer/utils/platform', () => ({ isElectronDesktop: () => true }));

vi.mock('@renderer/hooks/enterprise/useDeploymentRole', () => ({
  useDeploymentRole: () => ({
    loading: false,
    role: 'client',
    serverUrl: '',
    normalizedServerUrl: null,
    serverUrlHistory: [],
    isClient: true,
    refresh: vi.fn(),
  }),
  persistDeploymentServerUrl: vi.fn(),
  clearDeploymentServerUrlHistory: vi.fn(),
}));

vi.mock('@renderer/pages/settings/components/EnterpriseServerCard', () => ({
  // Renders children: the sign-in block lives inside this card now.
  default: ({ children }: { children?: React.ReactNode }) => (
    <div data-testid='server-card'>
      企业服务器
      {children}
    </div>
  ),
}));
vi.mock('@/renderer/pages/enterprise/components/RemoteServerSection', () => ({
  default: () => <div data-testid='remote-server-section'>连接远端企业服务器</div>,
}));
vi.mock('@/renderer/pages/enterprise', () => ({
  default: () => <div data-testid='project-group'>项目组与独立协作</div>,
}));
vi.mock('@/renderer/pages/enterprise/components/EnterpriseIdentityCard', () => ({
  default: () => <div data-testid='identity-card'>企业身份信息</div>,
}));
vi.mock('@renderer/pages/settings/components/SettingsPageWrapper', () => ({
  default: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

const EnterpriseIdentitySettings = (await import('@renderer/pages/settings/EnterpriseIdentitySettings')).default;

describe('EnterpriseIdentitySettings composition', () => {
  afterEach(() => {
    localStorage.removeItem('one-enterprise:enabled');
    localStorage.removeItem('one-enterprise:session');
  });

  it('keeps project groups visible independently of the enterprise connection', async () => {
    render(<EnterpriseIdentitySettings />);

    await waitFor(() => expect(screen.getByTestId('server-card')).toBeInTheDocument());
    // Login and identity have nothing to act on yet; they used to render as a
    // stack of "未启用" / "暂无企业身份" cards that read as broken.
    expect(screen.queryByTestId('remote-server-section')).not.toBeInTheDocument();
    expect(screen.queryByTestId('identity-card')).not.toBeInTheDocument();
    expect(screen.getByTestId('project-group')).toBeInTheDocument();
  });

  it('adds the login section once connected, and identity once signed in', async () => {
    localStorage.setItem('one-enterprise:enabled', 'true');
    const { unmount } = render(<EnterpriseIdentitySettings />);

    await waitFor(() => expect(screen.getByTestId('server-card')).toBeInTheDocument());
    expect(screen.getByTestId('remote-server-section')).toBeInTheDocument();
    // Connected but not signed in: the identity card would only say
    // "无法获取企业身份信息".
    expect(screen.queryByTestId('identity-card')).not.toBeInTheDocument();
    expect(screen.getByTestId('project-group')).toBeInTheDocument();
    unmount();

    localStorage.setItem('one-enterprise:session', JSON.stringify({ token: 't', username: 'u' }));
    render(<EnterpriseIdentitySettings />);
    await waitFor(() => expect(screen.getByTestId('identity-card')).toBeInTheDocument());

    // "Connected" and "signed in as X" are two halves of one state, so the
    // login block sits inside the server card rather than in a card of its own.
    const card = screen.getByTestId('server-card');
    const login = screen.getByTestId('remote-server-section');
    expect(card.contains(login)).toBe(true);
  });
});

const RealRemoteServerSection = (
  await vi.importActual<typeof import('@/renderer/pages/enterprise/components/RemoteServerSection')>(
    '@/renderer/pages/enterprise/components/RemoteServerSection'
  )
).default;

describe('enterprise signed-in label', () => {
  afterEach(() => localStorage.removeItem('one-enterprise:session'));
  it.each([
    ['赵高', '已登录：赵高'],
    ['', '已登录：sso_test'],
  ])('uses a nonempty identity name before the account id (%s)', (name, expected) => {
    localStorage.setItem(
      'one-enterprise:session',
      JSON.stringify({ token: 'unit-test-token', username: 'sso_test', name })
    );
    render(
      <MemoryRouter>
        <RealRemoteServerSection />
      </MemoryRouter>
    );
    expect(screen.getByText(expected)).toBeInTheDocument();
  });
});
