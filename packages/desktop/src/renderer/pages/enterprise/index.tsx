/**
 * Project-group (项目组) page — the desktop app's own enterprise surface.
 *
 * This page used to carry the admin tabs too (members, invites, org tree,
 * audit, runtime, integrations, platform). Those moved to the standalone admin
 * console (the `dream-en` repo), for two reasons: shipping them here put the
 * full management UI in every personal-edition install, and the only thing
 * standing between a member and that UI was a client-side role check.
 *
 * What remains is what a *member* legitimately does from their own machine:
 * see which project group they belong to, join one, create one, or leave. The
 * console entry point below hands administration off to the browser.
 */

import React from 'react';
import { Spin } from '@arco-design/web-react';
import { useTranslation } from 'react-i18next';
import { useOrgContext } from './hooks/useOrgContext';
import OverviewTab from './components/OverviewTab';

const EnterprisePage: React.FC = () => {
  const { t } = useTranslation();
  const { loading, context, error, unauthorized, refresh } = useOrgContext();
  // The admin-console entry lives on the page header above this section now —
  // two buttons for the same browser hand-off on one screen was one too many.

  return (
    <div className='flex h-full flex-col'>
      <div className='flex items-center justify-between border-b border-2 px-16px py-12px'>
        <div className='text-16px font-600 text-t-primary'>
          {context?.tenantId === 'enterprise'
            ? t('common.enterprise.defaultCompanyWorkspace')
            : t('common.enterprise.title', { defaultValue: '项目组' })}
        </div>
      </div>
      <div className='flex-1 overflow-auto p-16px'>
        <Spin loading={loading}>
          <OverviewTab context={context} error={error} unauthorized={unauthorized} onChanged={() => void refresh()} />
        </Spin>
      </div>
    </div>
  );
};

export default EnterprisePage;
