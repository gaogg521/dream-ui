/** Personal and enterprise employees and scenes. Knowledge management lives in Memory. */
import React, { useCallback, useMemo, useState } from 'react';
import { Message, Spin, Tabs } from '@arco-design/web-react';
import { useTranslation } from 'react-i18next';
import { Navigate, useNavigate, useSearchParams } from 'react-router-dom';
import { ipcBridge } from '@/common';
import { isBackendHttpError } from '@/common/adapter/httpBridge';
import { useDigitalEmployees } from './hooks/useDigitalEmployees';
import AgentsTab, { type AgentCardRef } from './components/AgentsTab';
import './roster.css';
import { IconUserGroup, IconApps } from '@arco-design/web-react/icon';
import ScenesTab from './components/ScenesTab';
import CreateAgentModal from './components/CreateAgentModal';
import ManageAgentModal from './components/ManageAgentModal';
import ScheduleAgentModal from './components/ScheduleAgentModal';
import DigitalEmployeeDetailModal from './components/DigitalEmployeeDetailModal';
import { deletePersonalDigitalEmployee } from './utils/deleteDigitalEmployee';
import { startEmployeeChat } from './utils/startEmployeeChat';

const TabKey = {
  AGENTS: 'agents',
  SCENES: 'scenes',
} as const;

const SuperAssistantPage: React.FC = () => {
  const [params] = useSearchParams();
  const tab = params.get('tab');
  if (tab === 'knowledge' || tab === 'registries') {
    return <Navigate replace to='/settings/memory?tab=knowledge' />;
  }
  return <Roster />;
};

const Roster: React.FC = () => {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const activeTab = params.get('tab') === TabKey.SCENES ? TabKey.SCENES : TabKey.AGENTS;
  const { loading, agents, refresh } = useDigitalEmployees(true);

  const [createModalVisible, setCreateModalVisible] = useState(false);
  const [manageTarget, setManageTarget] = useState<AgentCardRef | null>(null);
  const [scheduleTarget, setScheduleTarget] = useState<AgentCardRef | null>(null);
  const [detailTarget, setDetailTarget] = useState<AgentCardRef | null>(null);
  const [startingChat, setStartingChat] = useState<string | null>(null);

  const manageAgentRow = useMemo(
    () => agents.find((agent) => agent.id === manageTarget?.agentId) ?? null,
    [agents, manageTarget]
  );
  const scheduleAgentRow = useMemo(
    () => agents.find((agent) => agent.id === scheduleTarget?.agentId) ?? null,
    [agents, scheduleTarget]
  );
  const detailAgentRow = useMemo(
    () => agents.find((agent) => agent.id === detailTarget?.agentId) ?? null,
    [agents, detailTarget]
  );

  const handleStartChat = useCallback(
    async (agentId: string, firstMessage?: string) => {
      setStartingChat(agentId);
      try {
        await startEmployeeChat(agentId, navigate, firstMessage);
      } catch (error) {
        Message.error(
          isBackendHttpError(error) && error.status === 404
            ? t('common.superAssistant.employeeUnavailable')
            : `${t('common.superAssistant.startChatFailed')}: ${String(error)}`
        );
      } finally {
        setStartingChat(null);
      }
    },
    [navigate, t]
  );

  const handleDelete = useCallback(
    async (ref: AgentCardRef) => {
      try {
        await deletePersonalDigitalEmployee({ agentId: ref.agentId });
        Message.success(t('common.superAssistant.deleteSuccess', { defaultValue: '已删除' }));
        void refresh();
      } catch (error) {
        Message.error(t('common.superAssistant.deleteFailed', { defaultValue: '删除失败' }) + ': ' + String(error));
      }
    },
    [refresh, t]
  );

  return (
    <div className='roster-page'>
      <div className='roster-content'>
        <h2>{t('common.superAssistant.title')}</h2>
        <Spin loading={loading} block className='w-full' style={{ display: 'block' }}>
          <Tabs
            type='rounded'
            className='roster-tabs'
            activeTab={activeTab}
            onChange={(key) => {
              const next = new URLSearchParams(params);
              next.set('tab', key);
              setParams(next, { replace: true });
            }}
          >
            <Tabs.TabPane
              key={TabKey.AGENTS}
              title={
                <span className='roster-tab'>
                  <IconUserGroup />
                  {t('common.superAssistant.tabAgents')}
                </span>
              }
            >
              <AgentsTab
                agents={agents}
                startingChatId={startingChat}
                onStartChat={(ref) => void handleStartChat(ref.agentId)}
                onCreateAgent={() => setCreateModalVisible(true)}
                onManageAgent={(ref) => setManageTarget(ref)}
                onScheduleAgent={(ref) => setScheduleTarget(ref)}
                onViewDigitalEmployeeDetail={(ref) => setDetailTarget(ref)}
                onDeleteAgent={handleDelete}
              />
            </Tabs.TabPane>
            <Tabs.TabPane
              key={TabKey.SCENES}
              title={
                <span className='roster-tab'>
                  <IconApps />
                  {t('common.scenes.tabTitle')}
                </span>
              }
            >
              <ScenesTab />
            </Tabs.TabPane>
          </Tabs>
        </Spin>
      </div>

      <CreateAgentModal
        visible={createModalVisible}
        onClose={() => {
          setCreateModalVisible(false);
        }}
        onCreated={() => void refresh()}
      />
      <ManageAgentModal
        visible={manageTarget !== null}
        agent={manageAgentRow}
        onClose={() => setManageTarget(null)}
        onSaved={() => void refresh()}
      />
      <ScheduleAgentModal
        visible={scheduleTarget !== null}
        agent={scheduleAgentRow}
        onClose={() => setScheduleTarget(null)}
        onSaved={() => void refresh()}
      />
      <DigitalEmployeeDetailModal
        visible={detailTarget !== null}
        agent={detailAgentRow}
        onClose={() => setDetailTarget(null)}
        onStartChat={(agentId, firstMessage) => {
          setDetailTarget(null);
          void handleStartChat(agentId, firstMessage);
        }}
      />
    </div>
  );
};

export default SuperAssistantPage;
