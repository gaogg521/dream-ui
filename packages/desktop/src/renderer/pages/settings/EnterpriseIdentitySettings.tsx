/**
 * Copyright 2026 One Work
 */

import React, { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Message } from '@arco-design/web-react';
import { BuildingOne } from '@icon-park/react';
import { openAdminConsole } from '@/renderer/utils/enterprise/enterpriseBrowserLogin';
import { useCompanyIdentity } from '@/renderer/pages/enterprise/hooks/useCompanyIdentity';
import EnterpriseIdentityCard from '@/renderer/pages/enterprise/components/EnterpriseIdentityCard';
import RemoteServerSection from '@/renderer/pages/enterprise/components/RemoteServerSection';
import { getEnterpriseSession, isEnterpriseModeEnabled } from '@/common/adapter/enterpriseMode';
import { DEPLOYMENT_ROLE_CHANGED_EVENT } from '@/common/config/webuiEnterpriseConfig';
import { isElectronDesktop } from '@renderer/utils/platform';
import EnterpriseServerCard from './components/EnterpriseServerCard';
import SettingsPageWrapper from './components/SettingsPageWrapper';
import EnterprisePage from '@/renderer/pages/enterprise';

const EnterpriseIdentitySettings: React.FC = () => {
  const { t } = useTranslation();
  const [connected, setConnected] = useState(isEnterpriseModeEnabled());
  const [hasSession, setHasSession] = useState(() => Boolean(getEnterpriseSession()));
  useEffect(() => {
    const sync = (): void => {
      setConnected(isEnterpriseModeEnabled());
      setHasSession(Boolean(getEnterpriseSession()));
    };
    window.addEventListener(DEPLOYMENT_ROLE_CHANGED_EVENT, sync);
    return () => window.removeEventListener(DEPLOYMENT_ROLE_CHANGED_EVENT, sync);
  }, []);
  // Login and identity only mean something once a server is connected; before
  // that the page is just the connect card, not three cards of "未启用".
  const showRemoteSection = isElectronDesktop() && connected;

  // The admin console used to be its own sider row even though it is not a
  // page in this app at all — it opens dream-en in the system browser. It
  // belongs next to the enterprise it administers, not in the navigation.
  // Same audience as before: anyone who administers a company, plus anyone
  // connected to an enterprise server (the server authorizes every call
  // anyway, and hiding the door from someone it would have let in is the
  // worse failure).
  const { company, isCompanyAdmin } = useCompanyIdentity();
  const showAdminConsole = (Boolean(company) && isCompanyAdmin) || connected;
  const openConsole = useCallback(async () => {
    const ok = await openAdminConsole();
    if (!ok) {
      Message.warning(
        t('common.enterprise.loginWebuiRequired', {
          defaultValue: '无法打开浏览器登录页，请先在设置 → 远程连接 中启动 WebUI。',
        })
      );
    }
  }, [t]);

  return (
    <SettingsPageWrapper contentClassName='max-w-960px'>
      <div className='flex h-full flex-col'>
        <div className='flex items-center gap-12px border-b border-2 px-16px py-12px'>
          <div className='flex-1 min-w-0 truncate text-16px font-600 text-t-primary'>
            {t('common.enterprise.workspaceTitle')}
          </div>
          {showAdminConsole && (
            <Button
              size='small'
              data-testid='btn-open-admin-console'
              icon={<BuildingOne theme='outline' size='14' />}
              className='!rounded-8px shrink-0'
              onClick={() => void openConsole()}
            >
              {t('common.company.title', { defaultValue: '企业管理后台' })}
            </Button>
          )}
        </div>
        <div className='flex-1 overflow-auto p-16px'>
          <p className='text-13px text-t-secondary mb-16px'>{t('common.enterprise.workspaceHint')}</p>
          {/* Two columns, not a card grid. Setup on the left — the server
              you connect to, and who connecting made you — and the project
              group, the part a member actually works with, on the right.

              A grid put these in rows, and rows align: the short setup card
              ended half a screen above the bottom of the identity card beside
              it, leaving a hole in the page, and the project group dropped
              into that hole at half width with the other half blank. Two
              independent columns stack at their own heights, so neither
              column waits for the other.

              Below the breakpoint the columns become one, in the same reading
              order someone proceeds in. */}
          <div className='flex flex-col gap-16px lg:flex-row'>
            <div className='flex min-w-0 flex-1 flex-col gap-16px'>
              <div className='min-w-0 [&>div]:mb-0'>
                <EnterpriseServerCard>
                  {showRemoteSection && <RemoteServerSection compact embedded />}
                </EnterpriseServerCard>
              </div>
              {/* Identity comes from a sign-in; before one there is only an
                  error ("无法获取企业身份信息") to show. */}
              {connected && hasSession && (
                <section className='border border-2 rd-12px p-16px min-w-0'>
                  <h2 className='text-16px font-600 mb-12px text-t-primary'>
                    {t('common.enterprise.identityTabTitle')}
                  </h2>
                  <EnterpriseIdentityCard />
                </section>
              )}
            </div>
            <section className='border border-2 rd-12px overflow-hidden min-w-0 flex-1'>
              <EnterprisePage />
            </section>
          </div>
        </div>
      </div>
    </SettingsPageWrapper>
  );
};

export default EnterpriseIdentitySettings;
