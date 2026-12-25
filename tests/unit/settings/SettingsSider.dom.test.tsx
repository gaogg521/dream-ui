import React from 'react';
import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const navigateMock = vi.fn();
const locationMock = {
  pathname: '/settings/system',
  search: '',
};

// Drives whether the conditional 企业管理后台 (company console) row renders.
const companyIdentityMock = { company: null as { viewerRole?: string } | null, isCompanyAdmin: false };

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: { defaultValue?: string }) => options?.defaultValue ?? key,
  }),
}));

vi.mock('react-router-dom', () => ({
  useLocation: () => locationMock,
  useNavigate: () => navigateMock,
}));

vi.mock('@/renderer/utils/platform', () => ({
  isElectronDesktop: () => false,
  resolveExtensionAssetUrl: vi.fn(),
}));

vi.mock('@/renderer/hooks/system/useExtensionSettingsTabs', () => ({
  useExtensionSettingsTabs: () => [],
}));

vi.mock('@/renderer/hooks/system/useExtI18n', () => ({
  useExtI18n: () => ({
    resolveExtTabName: (tab: { id: string }) => tab.id,
  }),
}));

vi.mock('@/renderer/utils/ui/siderTooltip', () => ({
  getSiderTooltipProps: () => ({}),
}));

// The company console row is gated on these three. They are mocked so the
// "header survives a hidden group member" case can control that gate; without
// mocks they hit real network-backed hooks.
vi.mock('@/renderer/pages/enterprise/hooks/useCompanyIdentity', () => ({
  useCompanyIdentity: () => companyIdentityMock,
}));

vi.mock('@/renderer/pages/enterprise/hooks/useOrgContext', () => ({
  useOrgContext: () => ({ context: null }),
  isSystemAdminRole: (role: string | null | undefined) => role === 'system_admin',
}));

vi.mock('@renderer/hooks/enterprise/useDeploymentRole', () => ({
  useDeploymentRole: () => ({ isServer: false }),
}));

// configService fetches `/api/settings/client` on first access. jsdom's fetch
// rejects relative URLs, so without this stub the sider's transitive import of
// it surfaces as an unhandled rejection even though the assertions pass.
vi.mock('@/common/config/configService', () => ({
  configService: {
    whenReady: () => Promise.resolve(),
    get: () => undefined,
    set: () => Promise.resolve(),
  },
}));

vi.mock('@arco-design/web-react', () => ({
  Tooltip: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

vi.mock('@icon-park/react', () => ({
  // Fork-only: the enterprise-identity entry in the settings sider.
  BuildingOne: () => <span>BuildingOne</span>,
  Brain: () => <span>Brain</span>,
  CheckOne: () => <span>CheckOne</span>,
  Communication: () => <span>Communication</span>,
  Components: () => <span>Components</span>,
  Computer: () => <span>Computer</span>,
  Earth: () => <span>Earth</span>,
  FileCabinet: () => <span>FileCabinet</span>,
  IdCard: () => <span>IdCard</span>,
  Info: () => <span>Info</span>,
  Lightning: () => <span>Lightning</span>,
  LinkCloud: () => <span>LinkCloud</span>,
  Peoples: () => <span>Peoples</span>,
  Puzzle: () => <span>Puzzle</span>,
  Robot: () => <span>Robot</span>,
  Speed: () => <span>Speed</span>,
  System: () => <span>System</span>,
}));

import SettingsSider from '@/renderer/pages/settings/components/SettingsSider';

/** Labels/headers in the order they appear in the rendered sider. */
const renderedOrder = (container: HTMLElement): string[] =>
  Array.from(container.querySelectorAll('.settings-sider__group-header, .settings-sider__item-label')).map(
    (node) => node.textContent ?? ''
  );

describe('SettingsSider', () => {
  beforeEach(() => {
    navigateMock.mockReset();
    locationMock.pathname = '/settings/system';
    locationMock.search = '';
    companyIdentityMock.company = { viewerRole: 'admin' };
    companyIdentityMock.isCompanyAdmin = true;
  });

  it('renders the four groups with their members in order', () => {
    const { container } = render(<SettingsSider />);

    expect(renderedOrder(container)).toEqual([
      'settings.groupAiCore',
      'Agents',
      'settings.model',
      '我的技能',
      'MCP 服务',
      '知识库与记忆',
      'settings.groupApp',
      '超级助手',
      'settings.webui',
      // The two CLI bridges are one row now; 企业管理后台 moved onto the
      // enterprise page (it opened the system browser, never a page here) and
      // 关于 became a section of 系统.
      'settings.bridges.title',
      'settings.groupEnterprise',
      'common.enterprise.workspaceTitle',
      'settings.groupAbout',
      'settings.system',
    ]);
  });

  // /settings/about still resolves (the app menu points at it) but has no row
  // of its own any more; the row that absorbed it has to light up instead.
  it('highlights 系统 when a path it absorbed is open', () => {
    locationMock.pathname = '/settings/about';

    const { container } = render(<SettingsSider />);

    const systemRow = container.querySelector('[data-settings-id="system"]');
    expect(systemRow?.className).toContain('!bg-fill-3');
  });

  it('no longer offers the merged Capabilities entry', () => {
    render(<SettingsSider />);

    expect(screen.queryByText('Capabilities')).not.toBeInTheDocument();
    // Its two halves each keep their own entry.
    expect(screen.getByText('我的技能')).toBeInTheDocument();
  });

  it('keeps AI core entries visible on every settings route', () => {
    // A previous revision hid this group while on /settings/capabilities. That
    // page is gone; no route may make the group vanish.
    locationMock.pathname = '/settings/skills';

    render(<SettingsSider />);

    expect(screen.getByText('Agents')).toBeInTheDocument();
    expect(screen.getByText('settings.model')).toBeInTheDocument();
  });

  /**
   * Both rows are server-scoped, so they only exist once the client is pointed
   * at a company. Worth asserting because the default in this file is the
   * personal case, which means neither row is exercised anywhere else — the
   * approvals entry shipped with its icon missing from the mock above and every
   * test in this file failed on it, without any of them being about approvals.
   */
  it('shows the server-scoped enterprise rows once a company is connected', () => {
    localStorage.setItem('one-enterprise:enabled', 'true');
    try {
      const { container } = render(<SettingsSider />);
      const order = renderedOrder(container);

      expect(order).toContain('文件保险箱');
      expect(order).toContain('我的审批');
      // Project groups live on the server, so the row exists only now.
      expect(order).toContain('common.enterprise.workspaceTitle');
      expect(order).not.toContain('企业身份');
      // Under the Enterprise header, not appended after 关于.
      expect(order.indexOf('我的审批')).toBeLessThan(order.indexOf('settings.groupAbout'));
    } finally {
      localStorage.removeItem('one-enterprise:enabled');
    }
  });

  it('keeps the Enterprise header when its first member is hidden', () => {
    // Non-admins do not get the company console row. The header must slide down
    // to 项目组 rather than disappear — otherwise the remaining enterprise rows
    // silently read as part of the previous group.
    companyIdentityMock.company = null;
    companyIdentityMock.isCompanyAdmin = false;

    const { container } = render(<SettingsSider />);
    const order = renderedOrder(container);

    expect(order).not.toContain('企业管理后台');
    expect(order).toContain('settings.groupEnterprise');
    expect(order.indexOf('settings.groupEnterprise')).toBe(order.indexOf('common.enterprise.workspaceTitle') - 1);
  });

  it('offers one unified enterprise entry before a server is connected', () => {
    // The page can only show a membership the server holds; before connecting
    // it was an empty "join with an invite code" form that always failed.
    const { container } = render(<SettingsSider />);
    const order = renderedOrder(container);

    expect(order).not.toContain('项目组');
    expect(order).toContain('common.enterprise.workspaceTitle');
  });
});
