/**
 * Copyright 2026 One Work
 */

import { Button } from '@arco-design/web-react';
import React from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { useConversationContextSafe } from '@/renderer/hooks/context/ConversationContext';

/**
 * "Connect" affordance under a `USER_AGENT_AUTH_REQUIRED` error. A Codex
 * conversation can run without an account through the Codex bridge, so it
 * opens the bridge settings. Other conversations open Agent settings, where
 * the agent's status and sign-in guidance live. The conversation context
 * carries no backend name, so a Claude conversation also lands on Agent
 * settings rather than the Claude bridge page.
 */
const AgentConnectCta: React.FC = () => {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const conversation = useConversationContextSafe();
  const target = conversation?.type === 'codex' ? '/settings/bridges?tab=codex' : '/settings/agent';

  return (
    <Button size='small' type='primary' onClick={() => void navigate(target)}>
      {t('conversation.agentError.connectAction')}
    </Button>
  );
};

export default AgentConnectCta;
