/** @vitest-environment jsdom */
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import ToolBoundaryPanel from '@/renderer/pages/settings/ToolsSettings/ToolBoundaryPanel';

const api = vi.hoisted(() => ({ read: vi.fn(), write: vi.fn() }));
vi.mock('@/common', () => ({
  ipcBridge: { mode: { getLocalToolPolicy: { invoke: api.read }, setLocalToolPolicy: { invoke: api.write } } },
}));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('@arco-design/web-react', async (original) => ({
  ...(await original<typeof import('@arco-design/web-react')>()),
  Message: { success: vi.fn(), error: vi.fn() },
}));

describe('local tool policy', () => {
  afterEach(() => {
    cleanup();
    vi.resetAllMocks();
  });
  const allowed = 'settings.toolBoundary.allowedHostsLabel';
  const blocked = 'settings.toolBoundary.blockedHostsLabel';
  const policy = { allowedHosts: [], blockedCommandPatterns: [] };
  it('starts with no exclusions on a personal installation', async () => {
    api.read.mockResolvedValue({ ...policy, blockedHosts: [] });
    api.write.mockImplementation(async (value) => value);
    render(<ToolBoundaryPanel />);
    const input = await screen.findByLabelText(blocked);
    expect(screen.queryByLabelText(allowed)).toBeNull();
    fireEvent.change(input, { target: { value: 'example.org' } });
    fireEvent.keyDown(input, { key: 'Enter', keyCode: 13 });
    fireEvent.click(screen.getByText('settings.toolBoundary.save'));
    await waitFor(() => expect(api.write).toHaveBeenCalledWith({ ...policy, blockedHosts: ['example.org'] }));
  });
  it('keeps both lists separate when upgrading', async () => {
    const original = {
      allowedHosts: ['example.org'],
      blockedHosts: ['private.example.org'],
      blockedCommandPatterns: ['example command'],
    };
    api.read.mockResolvedValue(original);
    api.write.mockResolvedValue(original);
    render(<ToolBoundaryPanel />);
    expect(await screen.findByLabelText(allowed)).toBeVisible();
    expect(screen.getByLabelText(blocked)).toBeVisible();
    fireEvent.click(screen.getByText('settings.toolBoundary.save'));
    await waitFor(() => expect(api.write).toHaveBeenCalledWith(original));
  });
  it('does not offer exclusions on an older Core', async () => {
    api.read.mockResolvedValue(policy);
    render(<ToolBoundaryPanel />);
    expect(await screen.findByLabelText(allowed)).toBeVisible();
    expect(screen.queryByLabelText(blocked)).toBeNull();
  });
});
