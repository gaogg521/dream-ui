/**
 * @license
 * Copyright 2026 One Work
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * 浏览器 tab 在 PreviewContext 中的行为测试。
 *
 * 这里覆盖的都是"错了会很难查"的逻辑：tab 上限触发时的复用、空白页不被误合并、
 * 后台 tab 能被更新、以及持久化时活动角标必须被重置。
 *
 * Covers the PreviewContext behaviors whose failures are hard to diagnose: tab-cap
 * reuse, blank tabs not merging into each other, background tabs being patchable,
 * and the activity badge never being restored as active.
 */

import React from 'react';
import { act, render } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const browserRequest = vi.hoisted(() => ({ listener: undefined as undefined | ((owner?: string) => void) }));
const responseStream = vi.hoisted(() => ({ listener: undefined as undefined | ((message: unknown) => void) }));
vi.mock('@/common', () => ({
  ipcBridge: {
    application: {
      agentBrowserRequested: {
        on: (fn: () => void) => {
          browserRequest.listener = fn;
          return () => {
            browserRequest.listener = undefined;
          };
        },
      },
    },
    fileStream: { contentUpdate: { on: () => () => {} } },
    preview: { open: { on: () => () => {} } },
    conversation: {
      responseStream: {
        on: (fn: (message: unknown) => void) => {
          responseStream.listener = fn;
          return () => {
            responseStream.listener = undefined;
          };
        },
      },
    },
    fs: { getFileContent: { invoke: vi.fn() }, writeFile: { invoke: vi.fn() } },
  },
}));

// 宿主（真实 webview）有自己的测试；这里只测上下文逻辑，不让 jsdom 挂载浏览器视图。
// The host (real webviews) has its own tests; this file covers context logic only.
vi.mock('@/renderer/pages/conversation/Preview/browser/BrowserHost', () => ({ default: () => null }));

// 可控的「正在生成的会话」集合 / A controllable "conversations currently generating" set.
const generating = vi.hoisted(() => ({ ids: new Set<string>() }));
vi.mock('@/renderer/pages/conversation/GroupedHistory/hooks/useConversationListSync', () => ({
  getGeneratingConversationIds: () => generating.ids,
}));

vi.mock('@/renderer/pages/conversation/Preview/browser/firstUseNotice', () => ({
  maybeNotifyFirstAgentBrowserUse: vi.fn(),
  notifyAgentOpenedBrowserPanel: vi.fn(),
}));

import {
  PreviewProvider,
  usePreviewContext,
  type PreviewContextValue,
} from '@/renderer/pages/conversation/Preview/context/PreviewContext';
import { MAX_BROWSER_TABS } from '@/renderer/pages/conversation/Preview/browser/constants';
import {
  resetCurrentConversationForTest,
  setCurrentConversation,
} from '@/renderer/pages/conversation/explorer/currentConversationStore';

let ctx: PreviewContextValue;

const Probe: React.FC = () => {
  ctx = usePreviewContext();
  return null;
};

const renderProvider = () =>
  render(
    <PreviewProvider>
      <Probe />
    </PreviewProvider>
  );

const browserTabs = () => ctx.tabs.filter((tab) => tab.content_type === 'browser');

beforeEach(() => {
  generating.ids = new Set<string>();
  localStorage.clear();
  resetCurrentConversationForTest();
});

describe('PreviewContext browser tabs', () => {
  it('opens on the conversation’s own stream request and reopens a hidden tab without duplicating it', () => {
    // 创建面板的信号必须带会话归属（tool_group 流消息），void 的桥请求只接管不创建
    // Panel creation requires an attributed signal (tool_group stream); the void
    // bridge request may only take over, never create.
    renderProvider();
    act(() => setCurrentConversation('conv-a'));
    const browserToolCall = { type: 'tool_group', data: [{ name: 'one-browser__navigate', status: 'Executing' }] };
    act(() => responseStream.listener?.({ ...browserToolCall, conversation_id: 'conv-a' }));
    expect(browserTabs()).toHaveLength(1);
    expect(ctx.isOpen).toBe(true);
    act(() => ctx.closePreview());
    expect(ctx.isOpen).toBe(false);
    act(() => responseStream.listener?.({ ...browserToolCall, conversation_id: 'conv-a' }));
    expect(ctx.isOpen).toBe(true);
    expect(browserTabs()).toHaveLength(1);
  });
  it('opens a blank browser tab with the placeholder title', () => {
    renderProvider();
    act(() => ctx.openBrowserTab());

    expect(browserTabs()).toHaveLength(1);
    expect(browserTabs()[0].content).toBe('about:blank');
    expect(browserTabs()[0].title).toBe('New Tab');
    expect(ctx.isOpen).toBe(true);
  });

  it('toggleBrowserPanel: opens once, hides while showing, and reopens the same tab (no blank-tab pile-up)', () => {
    renderProvider();
    act(() => ctx.toggleBrowserPanel());
    expect(browserTabs()).toHaveLength(1);
    expect(ctx.isOpen).toBe(true);
    expect(ctx.activeTab?.content_type).toBe('browser');

    act(() => ctx.toggleBrowserPanel());
    expect(ctx.isOpen).toBe(false);
    expect(browserTabs()).toHaveLength(1);

    act(() => ctx.toggleBrowserPanel());
    expect(ctx.isOpen).toBe(true);
    expect(browserTabs()).toHaveLength(1);
  });

  it('toggleBrowserPanel: switches to the browser tab when another tab is active', () => {
    renderProvider();
    act(() => ctx.openBrowserTab('https://example.com'));
    const browserTabId = browserTabs()[0].id;
    act(() => ctx.openPreview('# doc', 'markdown'));
    expect(ctx.activeTab?.content_type).toBe('markdown');

    act(() => ctx.toggleBrowserPanel());
    expect(ctx.isOpen).toBe(true);
    expect(ctx.activeTabId).toBe(browserTabId);
    expect(browserTabs()).toHaveLength(1);
  });

  it('opens a browser tab at a given address', () => {
    renderProvider();
    act(() => ctx.openBrowserTab('https://example.com'));

    expect(browserTabs()[0].content).toBe('https://example.com');
  });

  it('stacks multiple blank browser tabs instead of merging them', () => {
    // 关键行为：两个新建 tab 内容和标题都相同，普通去重逻辑会把它们合成一个，
    // 用户点两次加号只会看到一个 tab。
    // Key behavior: two fresh tabs share content and title, so the normal dedupe
    // path would fold them into one and two plus-clicks would yield one tab.
    renderProvider();
    act(() => ctx.openBrowserTab());
    act(() => ctx.openBrowserTab());

    expect(browserTabs()).toHaveLength(2);
  });

  it('stacks tabs pointing at the same address', () => {
    renderProvider();
    act(() => ctx.openBrowserTab('https://example.com'));
    act(() => ctx.openBrowserTab('https://example.com'));

    expect(browserTabs()).toHaveLength(2);
  });

  it('caps the number of browser tabs and reuses the oldest one', () => {
    renderProvider();
    for (let i = 0; i < MAX_BROWSER_TABS; i += 1) {
      act(() => ctx.openBrowserTab(`https://example.com/${i}`));
    }
    expect(browserTabs()).toHaveLength(MAX_BROWSER_TABS);
    const oldestId = browserTabs()[0].id;

    act(() => ctx.openBrowserTab('https://overflow.example.com'));

    expect(browserTabs()).toHaveLength(MAX_BROWSER_TABS);
    // 最旧的 tab 被导航到新地址，而不是新增一个
    // The oldest tab is navigated to the new address rather than a tab being added.
    expect(browserTabs()[0].id).toBe(oldestId);
    expect(browserTabs()[0].content).toBe('https://overflow.example.com');
    expect(ctx.activeTabId).toBe(oldestId);
  });

  it('surfaces a signal when the cap is hit so the UI can explain the reuse', () => {
    renderProvider();
    expect(ctx.browserTabLimitHitAt).toBeNull();

    for (let i = 0; i < MAX_BROWSER_TABS + 1; i += 1) {
      act(() => ctx.openBrowserTab(`https://example.com/${i}`));
    }

    expect(ctx.browserTabLimitHitAt).toBeTypeOf('number');
  });

  it('does not hit the cap while below the limit', () => {
    renderProvider();
    for (let i = 0; i < MAX_BROWSER_TABS; i += 1) {
      act(() => ctx.openBrowserTab(`https://example.com/${i}`));
    }
    expect(ctx.browserTabLimitHitAt).toBeNull();
  });
});

describe('PreviewContext browser tab persistence', () => {
  const readScope = (scope: string) => JSON.parse(localStorage.getItem(`preview-ui:${scope}`) ?? '{}');

  it('persists browser tabs per project so switching projects restores the right pages', async () => {
    renderProvider();
    act(() => ctx.closePreviewIfScopeChanged('project-a'));
    act(() => ctx.openBrowserTab('https://example.com'));

    // 切换到另一个项目时，当前项目的状态被写入；浏览器 tab 属于项目而非会话
    // Switching to another project persists the current one. Browser tabs belong to
    // the project, not the conversation.
    act(() => ctx.closePreviewIfScopeChanged('project-b'));

    const stored = readScope('project-a');
    expect(stored.tabs).toHaveLength(1);
    expect(stored.tabs[0].content).toBe('https://example.com');
    expect(stored.tabs[0].content_type).toBe('browser');

    // project-b 是新项目，不该看到 project-a 的 tab
    // project-b is a different project and must not see project-a's tabs.
    expect(browserTabs()).toHaveLength(0);

    // 切回来后恢复 / Returning restores them
    act(() => ctx.closePreviewIfScopeChanged('project-a'));
    expect(browserTabs()).toHaveLength(1);
    expect(browserTabs()[0].content).toBe('https://example.com');
  });

  it('never restores the agent activity badge as active', () => {
    // 关键行为：角标是"此刻 Agent 正在操作"的实时信号。若被持久化成 true，
    // 重启后会永久亮着，用户会以为 Agent 在偷偷操作浏览器。
    // Key behavior: the badge means "the agent is acting right now". Persisted as
    // true it would stay lit forever after a restart, making the user think the
    // agent is secretly driving the browser.
    renderProvider();
    act(() => ctx.closePreviewIfScopeChanged('project-a'));
    act(() => ctx.openBrowserTab('https://example.com'));
    const tabId = browserTabs()[0].id;
    act(() => ctx.updateTab(tabId, { metadata: { agentActive: true } }));
    expect(browserTabs()[0].metadata?.agentActive).toBe(true);

    act(() => ctx.closePreviewIfScopeChanged('project-b'));

    const stored = readScope('project-a');
    expect(stored.tabs[0].metadata.agentActive).toBe(false);

    act(() => ctx.closePreviewIfScopeChanged('project-a'));
    expect(browserTabs()[0].metadata?.agentActive).toBe(false);
  });

  it('persists the favicon so restored tabs keep their site icon', () => {
    renderProvider();
    act(() => ctx.closePreviewIfScopeChanged('project-a'));
    act(() => ctx.openBrowserTab('https://example.com'));
    act(() => ctx.updateTab(browserTabs()[0].id, { metadata: { favicon: 'https://example.com/favicon.ico' } }));

    act(() => ctx.closePreviewIfScopeChanged('project-b'));
    act(() => ctx.closePreviewIfScopeChanged('project-a'));

    expect(browserTabs()[0].metadata?.favicon).toBe('https://example.com/favicon.ico');
  });
});

describe('PreviewContext focus on open', () => {
  /**
   * 回归测试：openPreview 曾把「该激活哪个 tab」的赋值写在 setTabs 的 updater 里，
   * 而 React 只在 fiber 没有待处理更新时才急切求值 updater —— 于是第一次打开正常，
   * 第二次之后打开的 tab 不会被激活。这个 bug 影响所有 tab 类型，不只是浏览器。
   *
   * Regression: openPreview used to decide the next active tab inside the setTabs
   * updater, but React only eagerly evaluates an updater while the fiber has no
   * pending update — so the first open focused correctly and every later one did
   * not. The bug affected every tab type, not just the browser.
   */
  it('focuses each newly opened tab, not only the first', () => {
    renderProvider();
    act(() => ctx.openPreview('a', 'code', { file_name: 'a.ts' }));
    const firstId = ctx.tabs[0].id;
    expect(ctx.activeTabId).toBe(firstId);

    act(() => ctx.openPreview('b', 'code', { file_name: 'b.ts' }));
    expect(ctx.tabs).toHaveLength(2);
    expect(ctx.activeTabId).toBe(ctx.tabs[1].id);

    act(() => ctx.openPreview('c', 'code', { file_name: 'c.ts' }));
    expect(ctx.tabs).toHaveLength(3);
    expect(ctx.activeTabId).toBe(ctx.tabs[2].id);
  });

  it('focuses each newly opened browser tab', () => {
    renderProvider();
    act(() => ctx.openBrowserTab('https://first.example.com'));
    act(() => ctx.openBrowserTab('https://second.example.com'));

    expect(ctx.activeTabId).toBe(browserTabs()[1].id);
  });

  // Dedup keys on ChatFileRef identity. A file name is not identity — matching on it
  // merged same-named files from different directories into one tab, where they
  // overwrote each other. Two ref-less tabs therefore stay separate.
  it('re-focuses the existing tab when the same file is opened again', () => {
    const fileRef = { kind: 'project' as const, pe_id: 'peA', relative_path: 'src/a.ts' };
    const otherRef = { kind: 'project' as const, pe_id: 'peA', relative_path: 'src/b.ts' };
    renderProvider();
    act(() => ctx.openPreview('a', 'code', { file_name: 'a.ts', fileRef }));
    const firstId = ctx.tabs[0].id;
    act(() => ctx.openPreview('b', 'code', { file_name: 'b.ts', fileRef: otherRef }));
    expect(ctx.activeTabId).not.toBe(firstId);

    act(() => ctx.openPreview('a', 'code', { file_name: 'a.ts', fileRef }));

    expect(ctx.tabs).toHaveLength(2);
    expect(ctx.activeTabId).toBe(firstId);
  });

  it('keeps ref-less tabs separate rather than merging them by name', () => {
    renderProvider();
    act(() => ctx.openPreview('a', 'code', { file_name: 'a.ts' }));
    act(() => ctx.openPreview('a', 'code', { file_name: 'a.ts' }));

    // No identity to compare, so no dedup: an extra tab is the safe outcome, while
    // a wrong merge would let two files overwrite each other.
    expect(ctx.tabs).toHaveLength(2);
  });

  /**
   * `replace` 目前没有调用方（#3821 把文件树的 `{ replace: true }` 去掉了，改成追加
   * 新 tab）。但 openPreview 仍支持它，所以这里锁住行为，避免将来重构时被静默改坏
   * 或误删——语义是"复用当前 tab"，且当前 tab 有未保存修改时必须让位、另开新 tab。
   *
   * `replace` currently has no caller (#3821 dropped `{ replace: true }` from the
   * explorer in favor of appending). openPreview still supports it, so pin the
   * behavior against silent breakage in future refactors: reuse the active tab, but
   * fall back to a new tab when the active one has unsaved edits.
   */
  it('reuses the active tab when replace is requested', () => {
    renderProvider();
    act(() => ctx.openPreview('a', 'code', { file_name: 'a.ts' }));
    const firstId = ctx.tabs[0].id;

    act(() => ctx.openPreview('b', 'code', { file_name: 'b.ts' }, { replace: true }));

    expect(ctx.tabs).toHaveLength(1);
    expect(ctx.tabs[0].id).toBe(firstId);
    expect(ctx.tabs[0].content).toBe('b');
    expect(ctx.activeTabId).toBe(firstId);
  });

  it('opens a new tab instead of replacing when the active tab has unsaved edits', () => {
    renderProvider();
    act(() => ctx.openPreview('a', 'code', { file_name: 'a.ts' }));
    act(() => ctx.updateContent('a edited'));
    expect(ctx.tabs[0].isDirty).toBe(true);

    act(() => ctx.openPreview('b', 'code', { file_name: 'b.ts' }, { replace: true }));

    // 未保存的修改不能被覆盖掉 / Unsaved edits must not be discarded
    expect(ctx.tabs).toHaveLength(2);
    expect(ctx.tabs[0].content).toBe('a edited');
  });
});

describe('PreviewContext updateTab', () => {
  it('patches title, address and metadata of a specific tab', () => {
    renderProvider();
    act(() => ctx.openBrowserTab());
    const tabId = browserTabs()[0].id;

    act(() =>
      ctx.updateTab(tabId, {
        title: 'Example Domain',
        content: 'https://example.com',
        metadata: { favicon: 'https://example.com/favicon.ico' },
      })
    );

    const tab = browserTabs()[0];
    expect(tab.title).toBe('Example Domain');
    expect(tab.content).toBe('https://example.com');
    expect(tab.metadata?.favicon).toBe('https://example.com/favicon.ico');
  });

  it('updates a background tab without stealing focus', () => {
    // 关键行为：后台 tab 的页面标题也会变化，更新它不能把用户拽到那个 tab 上
    // Key behavior: a background tab's page title still changes, and updating it
    // must not drag the user over to that tab.
    renderProvider();
    act(() => ctx.openBrowserTab('https://first.example.com'));
    const firstId = browserTabs()[0].id;
    act(() => ctx.openBrowserTab('https://second.example.com'));
    const secondId = browserTabs()[1].id;

    act(() => ctx.updateTab(firstId, { title: 'First' }));

    expect(ctx.activeTabId).toBe(secondId);
    expect(browserTabs()[0].title).toBe('First');
  });

  it('merges metadata instead of replacing it', () => {
    renderProvider();
    act(() => ctx.openBrowserTab());
    const tabId = browserTabs()[0].id;

    act(() => ctx.updateTab(tabId, { metadata: { favicon: 'a.ico' } }));
    act(() => ctx.updateTab(tabId, { metadata: { agentActive: true } }));

    expect(browserTabs()[0].metadata?.favicon).toBe('a.ico');
    expect(browserTabs()[0].metadata?.agentActive).toBe(true);
  });

  it('ignores an empty title so a blank page cannot erase a good one', () => {
    renderProvider();
    act(() => ctx.openBrowserTab());
    const tabId = browserTabs()[0].id;
    act(() => ctx.updateTab(tabId, { title: 'Real Title' }));

    act(() => ctx.updateTab(tabId, { title: '' }));

    expect(browserTabs()[0].title).toBe('Real Title');
  });

  it('is a no-op for an unknown tab id and for an empty id', () => {
    renderProvider();
    act(() => ctx.openBrowserTab());
    const before = browserTabs()[0];

    act(() => ctx.updateTab('does-not-exist', { title: 'Nope' }));
    act(() => ctx.updateTab('', { title: 'Nope' }));

    expect(browserTabs()[0]).toEqual(before);
  });

  it('allows clearing the address to an empty string', () => {
    // content 用 typeof 检查而非真值检查，空字符串是合法的清空操作
    // content is checked with typeof rather than truthiness, so clearing is valid.
    renderProvider();
    act(() => ctx.openBrowserTab('https://example.com'));
    const tabId = browserTabs()[0].id;

    act(() => ctx.updateTab(tabId, { content: '' }));

    expect(browserTabs()[0].content).toBe('');
  });
});

describe('browser tabs follow their conversation', () => {
  it('stamps a new browser tab with the owning conversation', () => {
    renderProvider();
    act(() => setCurrentConversation('conv-a'));
    act(() => ctx.openBrowserTab('https://example.com'));

    expect(browserTabs()[0].metadata?.ownerConversationId).toBe('conv-a');
    expect(ctx.visibleTabs).toHaveLength(1);
  });

  it('hides another conversation’s browser tab and auto-collapses the panel, restoring on return', () => {
    // 核心场景（用户反馈）：A 打开网站后切到 B，A 的浏览器内容不能出现在 B；
    // 回到 A 时面板与 tab 原样还原。
    // The reported scenario: a site opened in A must not appear in B; returning
    // to A restores the panel and the tab verbatim.
    renderProvider();
    act(() => setCurrentConversation('conv-a'));
    act(() => ctx.openBrowserTab('https://example.com'));
    expect(ctx.isOpen).toBe(true);

    act(() => setCurrentConversation('conv-b'));
    expect(ctx.visibleTabs).toHaveLength(0);
    expect(ctx.activeTab).toBeNull();
    expect(ctx.isOpen).toBe(false);

    act(() => setCurrentConversation('conv-a'));
    expect(ctx.isOpen).toBe(true);
    expect(ctx.activeTabId).toBe(browserTabs()[0].id);
    expect(ctx.visibleTabs).toHaveLength(1);
  });

  it('moves the active tab to a visible one instead of collapsing when one exists', () => {
    renderProvider();
    act(() => setCurrentConversation('conv-a'));
    act(() => ctx.openBrowserTab('https://example.com'));
    act(() => ctx.openPreview('const x = 1', 'code', { language: 'ts' }));
    const codeTabId = ctx.activeTabId;

    act(() => setCurrentConversation('conv-b'));
    // 文档类 tab 不受归属影响，仍随作用域共享；激活 tab 挪到它而不是收面板
    // Document tabs ignore ownership and keep following the scope; the active tab
    // moves to the visible one instead of collapsing the panel.
    expect(ctx.isOpen).toBe(true);
    expect(ctx.activeTabId).toBe(codeTabId);
    expect(ctx.visibleTabs.map((tab) => tab.content_type)).toEqual(['code']);
  });

  it('keeps unowned (legacy) browser tabs visible in every conversation', () => {
    renderProvider();
    // 无会话时打开 → 无归属（存量数据同型）→ 任何会话都可见
    // Opened with no conversation → unowned (legacy shape) → visible everywhere.
    act(() => ctx.openBrowserTab('https://example.com'));
    expect(browserTabs()[0].metadata?.ownerConversationId).toBeUndefined();

    act(() => setCurrentConversation('conv-x'));
    expect(ctx.visibleTabs).toHaveLength(1);
    expect(ctx.activeTab).not.toBeNull();
  });

  it('opens an owned, visible tab when the same address is opened from another conversation', () => {
    // 浏览器 tab 刻意不去重（见「stacks tabs pointing at the same address」），
    // 所以同地址在 B 打开会得到新 tab：归属 B、对 B 可见；A 的 tab 保持隐藏。
    // Browser tabs deliberately never dedupe (see the stacking tests), so opening
    // the same address in B yields a new tab: owned by B, visible in B, while A's
    // stays hidden.
    renderProvider();
    act(() => setCurrentConversation('conv-a'));
    act(() => ctx.openBrowserTab('https://dup.example'));
    const tabAId = browserTabs()[0].id;

    act(() => setCurrentConversation('conv-b'));
    act(() => ctx.openBrowserTab('https://dup.example'));

    expect(browserTabs()).toHaveLength(2);
    expect(ctx.isOpen).toBe(true);
    expect(ctx.activeTabId).not.toBe(tabAId);
    expect(ctx.activeTab?.metadata?.ownerConversationId).toBe('conv-b');
    expect(ctx.visibleTabs).toHaveLength(1);
  });

  it('does not pop the panel for an agent request when all browser tabs belong elsewhere', () => {
    renderProvider();
    act(() => setCurrentConversation('conv-a'));
    act(() => ctx.openBrowserTab('https://example.com'));

    act(() => setCurrentConversation('conv-b'));
    expect(ctx.isOpen).toBe(false);

    // B 会话里收到 Agent 的浏览器请求：tab 都属于 A，不在 B 弹面板、不建新 tab
    // A browser request arrives while in B: every tab belongs to A — no panel, no new tab.
    act(() => browserRequest.listener?.());
    expect(browserTabs()).toHaveLength(1);
    expect(browserTabs()[0].metadata?.ownerConversationId).toBe('conv-a');
    expect(ctx.isOpen).toBe(false);
  });

  it('creates a panel from the bridge request when no browser tab exists anywhere', () => {
    // dream 引擎发裸工具名，流路径认不出浏览器调用；桥请求时若一个浏览器 tab 都没有，
    // webview 未挂载、Agent 无法自救（等满 10 秒报 not attached），必须在当前会话新建。
    // The core streams bare tool names so the stream path never fires; with no browser
    // tab anywhere the webview is unmounted and the agent cannot recover, so the bridge
    // request must create one in the current conversation.
    renderProvider();
    act(() => setCurrentConversation('conv-b'));

    act(() => browserRequest.listener?.());
    expect(browserTabs()).toHaveLength(1);
    expect(browserTabs()[0].metadata?.ownerConversationId).toBe('conv-b');
    expect(ctx.isOpen).toBe(true);
  });

  it('anchors the tab to the generating conversation without touching the viewed one', () => {
    // 用户在看 A，B 的智能体首次请求浏览器：页签归 B、后台创建，A 的画面不动。
    // The user views A while B's agent first asks for the browser: the tab is owned by B and
    // created in the background, leaving A's view alone.
    renderProvider();
    act(() => setCurrentConversation('conv-a'));
    generating.ids = new Set(['conv-b']);

    act(() => browserRequest.listener?.());

    expect(browserTabs()).toHaveLength(1);
    expect(browserTabs()[0].metadata?.ownerConversationId).toBe('conv-b');
    expect(ctx.isOpen).toBe(false);
    expect(ctx.activeTabId).toBeNull();
    expect(ctx.visibleTabs).toHaveLength(0);
  });

  it('opens the background tab’s panel when the user switches to its conversation', () => {
    renderProvider();
    act(() => setCurrentConversation('conv-a'));
    generating.ids = new Set(['conv-b']);
    act(() => browserRequest.listener?.());
    const tabId = browserTabs()[0].id;

    act(() => setCurrentConversation('conv-b'));

    expect(ctx.isOpen).toBe(true);
    expect(ctx.activeTabId).toBe(tabId);
    expect(ctx.visibleTabs).toHaveLength(1);
  });

  it('keeps ownership with the current conversation when it is the one generating', () => {
    renderProvider();
    act(() => setCurrentConversation('conv-a'));
    generating.ids = new Set(['conv-a', 'conv-b']);

    act(() => browserRequest.listener?.());

    expect(browserTabs()[0].metadata?.ownerConversationId).toBe('conv-a');
    expect(ctx.isOpen).toBe(true);
  });

  it('carries the background tab across a project-scope switch into its owning conversation', () => {
    // 预览状态按项目作用域存放：B 在另一个项目里，切过去时作用域切换会用 B 的已存状态替换页签，
    // 后台页签必须被带走，否则用户一切过去页签和智能体正在驱动的网页一起消失。
    // Preview state is stored per project scope; B lives in another project, so the switch
    // replaces the tabs with B's stored state — the background tab has to be carried over or
    // it vanishes, with the page the agent is driving, the moment the user switches.
    renderProvider();
    act(() => setCurrentConversation('conv-a'));
    act(() => ctx.closePreviewIfScopeChanged('project_a', 'conv-a'));
    generating.ids = new Set(['conv-b']);
    act(() => browserRequest.listener?.());
    const tabId = browserTabs()[0].id;
    expect(ctx.isOpen).toBe(false);

    act(() => setCurrentConversation('conv-b'));
    act(() => ctx.closePreviewIfScopeChanged('project_b', 'conv-b'));

    expect(browserTabs().map((tab) => tab.id)).toEqual([tabId]);
    expect(ctx.isOpen).toBe(true);
    expect(ctx.activeTabId).toBe(tabId);
    expect(ctx.visibleTabs).toHaveLength(1);
  });

  it('routes simultaneous browser requests by owner and retains live pages across projects', () => {
    renderProvider();
    act(() => setCurrentConversation('a'));
    act(() => ctx.closePreviewIfScopeChanged('first', 'a'));
    act(() => {
      browserRequest.listener?.('a');
      browserRequest.listener?.('a');
      browserRequest.listener?.('b');
      browserRequest.listener?.('c');
    });
    const ids = browserTabs().map((tab) => tab.id);
    expect(browserTabs().map((tab) => tab.metadata?.ownerConversationId)).toEqual(['a', 'b', 'c']);
    expect(ctx.activeTabId).toBe(ids[0]);
    act(() => browserRequest.listener?.('c'));
    expect(browserTabs()).toHaveLength(3);
    act(() => setCurrentConversation('b'));
    act(() => ctx.closePreviewIfScopeChanged('second', 'b'));
    expect(ctx.activeTabId).toBe(ids[1]);
    expect(ctx.visibleTabs.map((tab) => tab.id)).toEqual([ids[1]]);
    expect(
      browserTabs()
        .map((tab) => tab.id)
        .sort()
    ).toEqual(ids.sort());
  });

  it('keeps a live background navigation when returning to the original project', () => {
    renderProvider();
    act(() => setCurrentConversation('a'));
    act(() => ctx.closePreviewIfScopeChanged('first', 'a'));
    act(() => browserRequest.listener?.('a'));
    const id = ctx.activeTabId!;
    act(() => ctx.updateTab(id, { content: 'https://example.com/start' }));
    act(() => setCurrentConversation('b'));
    act(() => ctx.closePreviewIfScopeChanged('second', 'b'));
    act(() => ctx.updateTab(id, { content: 'https://example.com/finished' }));
    act(() => setCurrentConversation('a'));
    act(() => ctx.closePreviewIfScopeChanged('first', 'a'));
    expect(browserTabs().map((tab) => tab.content)).toEqual(['https://example.com/finished']);
  });

  it('does not switch the selected page on a browser tool stream event', () => {
    renderProvider();
    act(() => setCurrentConversation('a'));
    act(() => ctx.openBrowserTab('https://example.com/first'));
    act(() => ctx.openBrowserTab('https://example.com/second'));
    const selected = ctx.activeTabId;
    act(() =>
      responseStream.listener?.({
        type: 'tool_group',
        data: [{ name: 'one-browser__navigate', status: 'Executing' }],
        conversation_id: 'a',
      })
    );
    expect(ctx.activeTabId).toBe(selected);
  });

  it('retains a newly selected tab when a live conversation switches projects', () => {
    renderProvider();
    act(() => setCurrentConversation('a'));
    act(() => ctx.closePreviewIfScopeChanged('first', 'a'));
    act(() => browserRequest.listener?.('a'));
    act(() => ctx.openBrowserTab('https://example.com/chosen'));
    const selected = ctx.activeTabId;
    act(() => setCurrentConversation('b'));
    act(() => ctx.closePreviewIfScopeChanged('second', 'b'));
    expect(browserTabs().map((tab) => tab.id)).toContain(selected);
    act(() => setCurrentConversation('a'));
    act(() => ctx.closePreviewIfScopeChanged('first', 'a'));
    expect(ctx.activeTabId).toBe(selected);
  });

  it('does not carry another conversation’s browser tab into the new scope', () => {
    renderProvider();
    act(() => setCurrentConversation('conv-a'));
    act(() => ctx.closePreviewIfScopeChanged('project_a', 'conv-a'));
    act(() => ctx.openBrowserTab('https://example.com'));

    act(() => setCurrentConversation('conv-c'));
    act(() => ctx.closePreviewIfScopeChanged('project_c', 'conv-c'));

    expect(browserTabs()).toHaveLength(0);
  });

  it('auto-opens a panel owned by the current conversation from its own stream activity', () => {
    renderProvider();
    act(() => setCurrentConversation('conv-b'));

    const browserEntry = { name: 'one-browser__navigate', status: 'Executing' };
    act(() => responseStream.listener?.({ type: 'tool_group', data: [browserEntry], conversation_id: 'conv-b' }));
    expect(browserTabs()).toHaveLength(1);
    expect(browserTabs()[0].metadata?.ownerConversationId).toBe('conv-b');
    expect(ctx.isOpen).toBe(true);
  });

  it('ignores another conversation’s browser activity on the stream but reacts to its own', () => {
    renderProvider();
    act(() => setCurrentConversation('conv-b'));

    const browserEntry = { name: 'one-browser__navigate', status: 'Executing' };
    act(() => responseStream.listener?.({ type: 'tool_group', data: [browserEntry], conversation_id: 'conv-a' }));
    // 别的会话的 Agent 在跑浏览器：当前会话无感知 / Another conversation's agent: nothing surfaces here.
    expect(ctx.isOpen).toBe(false);
    expect(browserTabs()).toHaveLength(0);

    act(() => responseStream.listener?.({ type: 'tool_group', data: [browserEntry], conversation_id: 'conv-b' }));
    expect(browserTabs()).toHaveLength(1);
    expect(browserTabs()[0].metadata?.ownerConversationId).toBe('conv-b');
    expect(ctx.isOpen).toBe(true);
  });
});
