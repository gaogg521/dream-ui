/**
 * Copyright 2026 One Work
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const notificationInfo = vi.fn();

vi.mock('@arco-design/web-react', () => ({
  Notification: { info: (...args: unknown[]) => notificationInfo(...args) },
}));

vi.mock('i18next', () => ({
  default: { t: (key: string) => key },
}));

describe('firstUseNotice', () => {
  beforeEach(() => {
    vi.resetModules();
    notificationInfo.mockClear();
    localStorage.clear();
  });

  afterEach(() => {
    localStorage.clear();
  });

  it('shows the generic first-use notice once', async () => {
    const { maybeNotifyFirstAgentBrowserUse } =
      await import('@/renderer/pages/conversation/Preview/browser/firstUseNotice');

    maybeNotifyFirstAgentBrowserUse();
    maybeNotifyFirstAgentBrowserUse();

    expect(notificationInfo).toHaveBeenCalledTimes(1);
  });

  it('consumes the first-use flag so the panel-auto-opened notice is never followed by the generic one', async () => {
    const { notifyAgentOpenedBrowserPanel, maybeNotifyFirstAgentBrowserUse } =
      await import('@/renderer/pages/conversation/Preview/browser/firstUseNotice');

    // This is exactly the real call sequence at the agent's first-ever browser use:
    // the panel is freshly auto-opened, so both functions are invoked back to back.
    notifyAgentOpenedBrowserPanel();
    maybeNotifyFirstAgentBrowserUse();

    // Only the auto-opened notice should have fired — not two overlapping toasts.
    expect(notificationInfo).toHaveBeenCalledTimes(1);
    expect(notificationInfo).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'preview.browser.agentAutoOpened' })
    );
  });

  it('still shows the auto-opened notice on every call (caller throttles separately)', async () => {
    const { notifyAgentOpenedBrowserPanel } =
      await import('@/renderer/pages/conversation/Preview/browser/firstUseNotice');

    notifyAgentOpenedBrowserPanel();
    notifyAgentOpenedBrowserPanel();

    expect(notificationInfo).toHaveBeenCalledTimes(2);
  });
});
