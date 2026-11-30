/**
 * Rejoin the company server by itself once it answers again.
 *
 * After the server has been unreachable for the grace period the client drops to
 * personal mode (`recordEnterpriseReachability`). Everything that polls the
 * server stops with it, so without this nothing would ever notice the server
 * coming back — the member had to reconnect by hand, usually after wondering why
 * their company models had disappeared.
 *
 * Only that automatic fallback is undone. Disconnecting, signing out or typing
 * another address clears the pending target (`getEnterpriseReconnectTarget`).
 */

import { useEffect } from 'react';
import { Message } from '@arco-design/web-react';
import { useTranslation } from 'react-i18next';
import {
  ENTERPRISE_OFFLINE_FALLBACK_EVENT,
  getEnterpriseReconnectTarget,
  getEnterpriseSession,
  resumeEnterpriseConnection,
} from '@/common/adapter/enterpriseMode';
import { probeEnterpriseRecovery } from '@renderer/utils/enterprise/probeEnterpriseServer';
import { isElectronDesktop } from '@renderer/utils/platform';

export const ENTERPRISE_RECONNECT_INTERVAL_MS = 30 * 1000;

export function useEnterpriseAutoReconnect(): void {
  const { t } = useTranslation();

  useEffect(() => {
    if (!isElectronDesktop()) return;
    let disposed = false;
    let probing = false;

    const attempt = async (): Promise<void> => {
      const target = getEnterpriseReconnectTarget();
      if (!target || probing) return;
      probing = true;
      try {
        if (!(await probeEnterpriseRecovery(target, getEnterpriseSession()?.token))) return;
        if (disposed || !resumeEnterpriseConnection(target)) return;
        Message.success(
          t('settings.workspaceIdentity.autoReconnected', {
            defaultValue: '企业服务器已恢复，已自动重新连接企业。',
          })
        );
      } finally {
        probing = false;
      }
    };
    const run = (): void => {
      void attempt();
    };

    // On mount covers an app started after the server came back.
    run();
    const timer = window.setInterval(run, ENTERPRISE_RECONNECT_INTERVAL_MS);
    const events = ['online', 'focus'];
    events.forEach((event) => window.addEventListener(event, run));
    return () => {
      disposed = true;
      window.clearInterval(timer);
      events.forEach((event) => window.removeEventListener(event, run));
    };
  }, [t]);
}
