/**
 * Copyright 2026 One Work
 */

/**
 * CLI bridges — Codex and Claude Code on one page.
 *
 * They were two sider rows for what is the same decision ("which model should
 * the bundled CLI talk to"), on a sider that had grown past one screen. The
 * two panels are unchanged; only the way in is.
 *
 * `?tab=` carries the selection so the old `/settings/codex-bridge` and
 * `/settings/claude-bridge` links (menus, docs, anything a user bookmarked)
 * can redirect onto the right panel instead of a generic landing page.
 */

import React from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router-dom';
import ClaudeBridgeModalContent from '../ClaudeBridgeSettings/ClaudeBridgeModalContent';
import CodexBridgeModalContent from '../CodexBridgeSettings/CodexBridgeModalContent';
import SettingsPageHeader from '../components/SettingsPageHeader';
import SettingsPageWrapper from '../components/SettingsPageWrapper';

export const BRIDGE_TAB_PARAM = 'tab';
const CLAUDE_TAB = 'claude';
const CODEX_TAB = 'codex';

const BridgeSettings: React.FC = () => {
  const { t } = useTranslation();
  const [searchParams, setSearchParams] = useSearchParams();
  const activeTab = searchParams.get(BRIDGE_TAB_PARAM) === CLAUDE_TAB ? CLAUDE_TAB : CODEX_TAB;

  const handleTabChange = (key: string): void => {
    const next = new URLSearchParams(searchParams);
    next.set(BRIDGE_TAB_PARAM, key);
    // Replace: switching panels is not a place to come back to with Back.
    setSearchParams(next, { replace: true });
  };

  return (
    <SettingsPageWrapper>
      <div className='flex h-full min-h-0 flex-col gap-12px'>
        <SettingsPageHeader
          data-testid='bridge-settings-header'
          title={t('settings.bridges.title')}
          description={t('settings.bridges.description')}
          tabs={[
            { key: CODEX_TAB, label: t('settings.codexBridge.title') },
            { key: CLAUDE_TAB, label: t('settings.claudeBridge.title') },
          ]}
          activeTab={activeTab}
          onTabChange={handleTabChange}
        />
        {activeTab === CLAUDE_TAB ? <ClaudeBridgeModalContent /> : <CodexBridgeModalContent />}
      </div>
    </SettingsPageWrapper>
  );
};

export default BridgeSettings;
