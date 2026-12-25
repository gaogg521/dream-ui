/**
 * @license
 * Copyright 2026 One Work
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * Regression for the skills-panel search input dying mid-typing during an active
 * conversation. The send box (and this component) re-render on every streamed
 * token; a00660a0 moved the attach panels into render functions so Arco only
 * builds them while open — that fixed the closed-state cost, but while the panel
 * IS open Arco still calls the function on every parent render, rebuilding the
 * 120-skill grid (a Tooltip per skill) each frame. That starved the panel's
 * search input until keystrokes dropped and IME composition broke, while the
 * same panel typed fine in a fresh conversation, where nothing streams.
 *
 * The panel element is now memoized, so React skips the whole subtree while the
 * element is referentially equal. These tests pin both the behaviour (node,
 * focus and query survive streaming re-renders) and the mechanism (a stable
 * element across unrelated parent re-renders; a new one when the query changes).
 */

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import FileAttachButton from '@/renderer/components/media/FileAttachButton';

const popupProbe = vi.hoisted(() => ({
  lastElement: null as unknown,
  calls: 0,
  // Real react-i18next hands out a stable t; the mock must too, or every render
  // would legitimately rebuild the memoized panel and defeat what we are pinning.
  tMock: (key: string, options?: { defaultValue?: string }) => options?.defaultValue ?? key,
}));

vi.mock('@/common', () => ({
  ipcBridge: {
    fs: {
      listAvailableSkills: {
        invoke: vi.fn().mockResolvedValue([
          { name: 'manga-shot', display_name: '漫剧镜头生成', description: '漫剧分镜', icon_file: '' },
          { name: 'ai-drama', display_name: 'AI短剧剧本', description: '短剧脚本', icon_file: '' },
          { name: 'tiktok-shop', display_name: 'TikTok店铺经营分析', description: '店铺分析', icon_file: '' },
        ]),
      },
    },
  },
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: popupProbe.tMock }),
}));

vi.mock('react-router-dom', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useNavigate: () => vi.fn(),
}));

vi.mock('@/renderer/utils/platform', () => ({
  isElectronDesktop: () => false,
  resolveExtensionAssetUrl: (path: string) => path,
}));

vi.mock('@/renderer/services/FileService', () => ({
  FileService: { processDroppedFiles: vi.fn().mockResolvedValue([]) },
}));

vi.mock('@/renderer/pages/knowledge/attach/KnowledgeAttachPicker', () => ({ default: () => null }));
vi.mock('@/renderer/pages/knowledge/attach/libraryAttachments', () => ({ uploadLibraryDocuments: vi.fn() }));

vi.mock('@icon-park/react', () => {
  const Icon = () => <span aria-hidden='true' />;
  return {
    BookOpen: Icon,
    FolderOpen: Icon,
    Lightning: Icon,
    Paperclip: Icon,
    Plus: Icon,
    Right: Icon,
    Shield: Icon,
    UploadOne: Icon,
  };
});

// A Trigger stub with the Arco contract that matters here: a controlled trigger
// mounts `popup` content — calling a render-function form on every render —
// while visible, and records what the function returned so the tests can pin
// that the panel element is referentially stable across parent re-renders.
vi.mock('@arco-design/web-react', async () => {
  const { createPortal } = await import('react-dom');
  const Trigger = ({
    popup,
    popupVisible,
    onVisibleChange,
    trigger = 'click',
    children,
  }: {
    popup: React.ReactNode | (() => React.ReactNode);
    popupVisible?: boolean;
    onVisibleChange?: (visible: boolean) => void;
    trigger?: string;
    children?: React.ReactNode;
  }) => {
    if (popupVisible) {
      const content = typeof popup === 'function' ? popup() : popup;
      popupProbe.lastElement = content;
      popupProbe.calls += 1;
      return (
        <>
          {children}
          {createPortal(content, document.body)}
        </>
      );
    }
    const open = () => onVisibleChange?.(true);
    return trigger === 'click' ? (
      <span onClick={open}>{children}</span>
    ) : (
      <span onMouseEnter={open}>{children}</span>
    );
  };
  const Button = ({ icon, children, ...rest }: { icon?: React.ReactNode; children?: React.ReactNode }) => (
    <button type='button' {...rest}>
      {icon}
      {children}
    </button>
  );
  const Message: ReturnType<typeof Object.assign> = Object.assign(() => null, {
    error: vi.fn(),
    success: vi.fn(),
    info: vi.fn(),
  });
  return { Button, Message, Trigger };
});

const SKILLS = ['manga-shot', 'ai-drama', 'tiktok-shop'];

const mount = () => render(<FileAttachButton openFileSelector={vi.fn()} loadedSkills={[...SKILLS]} />);
// Streamed tokens re-render the send box with fresh (non-identical) props each time.
const rerenderStreaming = (view: ReturnType<typeof mount>) =>
  view.rerender(<FileAttachButton openFileSelector={vi.fn()} loadedSkills={[...SKILLS]} />);

const openPanel = async () => {
  fireEvent.click(screen.getByTestId('dream-engine-attach-folder-btn'));
  fireEvent.mouseEnter(screen.getByText(/Selected skills/));
  const input = (await screen.findByTestId('conversation-skill-search')) as HTMLInputElement;
  // Wait for the SWR skill index so display-name filtering is in play.
  await waitFor(() => expect(screen.getByTestId('conversation-skill-cell-manga-shot')).toBeInTheDocument());
  return input;
};

describe('skills panel search input during streamed-token re-renders', () => {
  afterEach(() => {
    cleanup();
    popupProbe.calls = 0;
    popupProbe.lastElement = null;
  });

  it('keeps the input node, focus and query while the parent re-renders per streamed token', async () => {
    const view = mount();
    const input = await openPanel();
    fireEvent.change(input, { target: { value: 'ai' } });
    expect(screen.getByTestId('conversation-skills-grid').children.length).toBe(1);
    expect(screen.getByTestId('conversation-skill-cell-ai-drama')).toBeInTheDocument();
    input.focus();

    act(() => {
      rerenderStreaming(view);
      rerenderStreaming(view);
    });

    expect(screen.getByTestId('conversation-skill-search')).toBe(input);
    expect(document.activeElement).toBe(input);
    expect((screen.getByTestId('conversation-skill-search') as HTMLInputElement).value).toBe('ai');
    expect(screen.getByTestId('conversation-skills-grid').children.length).toBe(1);
  });

  it('returns a referentially stable panel element when nothing relevant changed', async () => {
    const view = mount();
    await openPanel();
    const before = popupProbe.lastElement;
    expect(before).not.toBeNull();

    act(() => rerenderStreaming(view));

    expect(popupProbe.lastElement).toBe(before);
  });

  it('rebuilds the panel and re-filters when the query actually changes', async () => {
    const view = mount();
    const input = await openPanel();
    const before = popupProbe.lastElement;

    fireEvent.change(input, { target: { value: '漫' } });

    expect(popupProbe.lastElement).not.toBe(before);
    expect(screen.getByTestId('conversation-skill-cell-manga-shot')).toBeInTheDocument();
    expect(screen.queryByTestId('conversation-skill-cell-ai-drama')).not.toBeInTheDocument();
    expect(screen.queryByTestId('conversation-skill-cell-tiktok-shop')).not.toBeInTheDocument();
  });
});
