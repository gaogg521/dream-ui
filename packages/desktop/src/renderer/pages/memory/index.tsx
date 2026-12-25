/**
 * Copyright 2026 One Work
 */

import React from 'react';
import { useSearchParams } from 'react-router-dom';
import RagSection from '../superAssistant/registries/RagSection';
import { Tabs } from '@arco-design/web-react';
import { useTranslation } from 'react-i18next';
import { useLayoutContext } from '@/renderer/hooks/context/LayoutContext';
import AgentMemoryTab from './AgentMemoryTab';
import EngineMemoryTab from './EngineMemoryTab';
import EnterpriseMemoryTab from './EnterpriseMemoryTab';
import MemoryExportButton from './MemoryExportButton';
import styles from './index.module.css';

const MemoryPage: React.FC = () => {
  const { t } = useTranslation();
  const layout = useLayoutContext();
  const isMobile = layout?.isMobile ?? false;
  const [params, setParams] = useSearchParams();
  const tab = params.get('tab');
  const activeTab = tab === 'agents' || tab === 'enterprise' || tab === 'engine' ? tab : 'knowledge';

  return (
    <div
      className={styles.page}
      style={{
        padding: isMobile ? '12px 16px' : 'clamp(16px, 3.5%, 40px)',
        height: '100%',
        display: 'flex',
        flexDirection: 'column',
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: 10,
          marginBottom: 20,
        }}
      >
        <h2 className={styles.pageTitle}>{t('memory.title')}</h2>
        {activeTab !== 'knowledge' && <MemoryExportButton />}
      </div>

      <Tabs
        type='rounded'
        activeTab={activeTab}
        onChange={(key) => {
          const next = new URLSearchParams(params);
          next.set('tab', key);
          setParams(next, { replace: true });
        }}
        style={{ flex: 1 }}
        lazyload
      >
        <Tabs.TabPane key='knowledge' title={t('common.superAssistant.tabKnowledge')}>
          <div className={styles.knowledge}>
            <RagSection />
          </div>
        </Tabs.TabPane>
        <Tabs.TabPane key='engine' title={t('memory.tabEngine')}>
          <EngineMemoryTab />
        </Tabs.TabPane>

        <Tabs.TabPane key='agents' title={t('memory.tabAgents')}>
          <AgentMemoryTab />
        </Tabs.TabPane>

        <Tabs.TabPane key='enterprise' title={t('memory.tabEnterprise')}>
          <div style={{ marginBottom: 12, fontSize: 12, color: 'var(--color-text-3)' }}>{t('memory.entHint')}</div>
          <EnterpriseMemoryTab />
        </Tabs.TabPane>
      </Tabs>
    </div>
  );
};

export default MemoryPage;
