/** @vitest-environment jsdom */
import React from 'react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import MemoryPage from '@/renderer/pages/memory';
import SuperAssistantPage from '@/renderer/pages/superAssistant';
import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const hooks = vi.hoisted(() => ({ context: null as unknown, ragProps: vi.fn() }));

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('@/renderer/pages/superAssistant/registries/RagSection', () => ({
  default: (props: Record<string, never>) => {
    hooks.ragProps(props);
    return <div data-testid='rag-section' />;
  },
}));

import SiderKnowledgeEntry from '@/renderer/components/layout/Sider/SiderNav/SiderKnowledgeEntry';
import KnowledgePage from '@/renderer/pages/knowledge';

describe('SiderKnowledgeEntry', () => {
  it('is a door labelled with the knowledge base that opens it on click', () => {
    const onClick = vi.fn();
    render(
      <SiderKnowledgeEntry
        isMobile={false}
        isActive={false}
        collapsed={false}
        siderTooltipProps={{}}
        onClick={onClick}
      />
    );
    expect(screen.getByText('common.superAssistant.tabKnowledge')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('sider-knowledge'));
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it('is still there, as an icon, when the sidebar is collapsed', () => {
    const onClick = vi.fn();
    render(<SiderKnowledgeEntry isMobile={false} isActive collapsed siderTooltipProps={{}} onClick={onClick} />);
    expect(screen.queryByText('common.superAssistant.tabKnowledge')).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('sider-knowledge'));
    expect(onClick).toHaveBeenCalledTimes(1);
  });
});

describe('KnowledgePage', () => {
  beforeEach(() => hooks.ragProps.mockClear());

  it('shows the knowledge section; what a member may change is decided inside it', () => {
    hooks.context = { isEnterprise: true, role: 'member' };
    render(<KnowledgePage />);
    expect(screen.getByTestId('rag-section')).toBeInTheDocument();
    expect(hooks.ragProps).toHaveBeenLastCalledWith({ renderLibrary: expect.any(Function) });
  });
});

vi.mock('@/renderer/hooks/context/LayoutContext', () => ({ useLayoutContext: () => ({ isMobile: false }) }));
vi.mock('@/renderer/pages/memory/AgentMemoryTab', () => ({ default: () => null }));
vi.mock('@/renderer/pages/memory/EnterpriseMemoryTab', () => ({ default: () => null }));
vi.mock('@/renderer/pages/memory/EngineMemoryTab', () => ({ default: () => <div>engine-panel</div> }));
vi.mock('@/renderer/pages/memory/MemoryExportButton', () => ({ default: () => <div>memory-export</div> }));
vi.mock('@/renderer/pages/superAssistant/hooks/useDigitalEmployees', () => ({
  useDigitalEmployees: () => ({ agents: [], loading: false, refresh: vi.fn() }),
}));
vi.mock('@/renderer/pages/superAssistant/components/AgentsTab', () => ({ default: () => null }));
vi.mock('@/renderer/pages/superAssistant/components/ScenesTab', () => ({ default: () => null }));
vi.mock('@/renderer/pages/superAssistant/components/CreateAgentModal', () => ({ default: () => null }));
vi.mock('@/renderer/pages/superAssistant/components/ManageAgentModal', () => ({ default: () => null }));
vi.mock('@/renderer/pages/superAssistant/components/ScheduleAgentModal', () => ({ default: () => null }));
vi.mock('@/renderer/pages/superAssistant/components/DigitalEmployeeDetailModal', () => ({ default: () => null }));

describe('Knowledge and memory navigation', () => {
  function open(path: string) {
    render(
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path='/settings/super-assistant' element={<SuperAssistantPage />} />
          <Route path='/settings/memory' element={<MemoryPage />} />
        </Routes>
      </MemoryRouter>
    );
  }
  it.each(['knowledge', 'registries'])('redirects the previous %s tab to knowledge management', async (tab) => {
    open('/settings/super-assistant?tab=' + tab);
    expect(await screen.findByTestId('rag-section')).toBeInTheDocument();
    expect(screen.queryByText('memory-export')).toBeNull();
    fireEvent.click(screen.getByText('memory.tabEngine'));
    expect(await screen.findByText('engine-panel')).toBeInTheDocument();
    expect(screen.getByText('memory-export')).toBeInTheDocument();
  });
  it('retains both roster tabs without a knowledge tab', () => {
    open('/settings/super-assistant');
    expect(screen.getByText('common.superAssistant.tabAgents')).toBeInTheDocument();
    expect(screen.getByText('common.scenes.tabTitle')).toBeInTheDocument();
    expect(screen.queryByText('common.superAssistant.tabKnowledge')).toBeNull();
  });
});
