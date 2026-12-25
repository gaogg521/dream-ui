/**
 * Copyright 2026 One Work
 */

import { Button, Message } from '@arco-design/web-react';
import {
  IconBook,
  IconHistory,
  IconMessage,
  IconEmail,
  IconLink,
  IconGithub,
  IconLaunch,
} from '@arco-design/web-react/icon';
import oneWorkLogo from '@renderer/assets/icons/onework-logo.png';
import SettingsSectionTitle from '../SettingsSectionTitle';
import FeedbackReportModal from './FeedbackReportModal';
import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import classNames from 'classnames';
import { useSettingsViewMode } from '../settingsViewContext';
import { isElectronDesktop, openExternalUrl } from '@/renderer/utils/platform';
import WeChatContactModal from './WeChatContactModal';
import { ipcBridge } from '@/common';
import { getIncludePrerelease, runUpdateCheck } from '@/renderer/components/settings/checkForUpdatesShared';
import { UPDATE_AVAILABLE_EVENT } from '@/renderer/components/settings/useUpdateNotificationController';
import { IS_DISCONTINUED_BUILD } from '@/renderer/utils/discontinuedBuild';
import { OPEN_MIGRATION_DIALOG_EVENT } from '@/renderer/components/settings/UpdateMigrationDialog';
import {
  getUpdateReadyState,
  setUpdateReadyState,
  subscribeUpdateReadyState,
  type UpdateReadyState,
} from '@/renderer/components/settings/updateReadyState';

// __APP_VERSION__ is injected by electron.vite.config.ts `define:` from the
// repo-root package.json. The previous `import packageJson from
// '../../../../../../package.json'` resolved to packages/desktop/package.json
// which is a workspace placeholder permanently pinned at "0.0.0".
declare const __APP_VERSION__: string;

// The repository was renamed to dream-ui; `1oneUI` 404s, so the GitHub
// icon beside the version opened a dead page.
const ABOUT_GITHUB_REPO_URL = 'https://github.com/gaogg521/dream-ui';
const ABOUT_OFFICIAL_WEBSITE_URL = 'https://1work.vip/';
/**
 * Release notes live on the site, not on GitHub Releases.
 *
 * This used to point at `${ABOUT_GITHUB_REPO_URL}/releases`, which was wrong
 * twice over: releases are published to COS and the website only (see
 * docs/release-notes/README.md), so that page carries nothing, and the repo
 * constant still names `1oneUI` — the pre-rename repository. Both links sent
 * users somewhere empty.
 */
const ABOUT_UPDATE_LOG_URL = 'https://1work.vip/updates.html';
const ABOUT_HELP_DOCS_URL = 'https://1work.vip/docs.html';

type LinkItem =
  | { title: string; url: string; icon: React.ReactNode; onClick?: never }
  | { title: string; onClick: () => void; icon: React.ReactNode; url?: never };

const AboutModalContent: React.FC = () => {
  const { t } = useTranslation();
  const viewMode = useSettingsViewMode();
  const isPageMode = viewMode === 'page';
  const isElectron = isElectronDesktop();

  const [showFeedback, setShowFeedback] = useState(false);
  const [showWeChatModal, setShowWeChatModal] = useState(false);
  const [updateReadyState, setLocalUpdateReadyState] = useState<UpdateReadyState>(() => getUpdateReadyState());
  const [checking, setChecking] = useState(false);

  useEffect(() => subscribeUpdateReadyState(setLocalUpdateReadyState), []);

  const openLink = async (url: string) => {
    try {
      await openExternalUrl(url);
    } catch (error) {
      console.log('Failed to open link:', error);
    }
  };

  const checkUpdate = async () => {
    // Discontinued build: guide to the DreamPro website instead of any in-app
    // version detection. Dead-branched out of normal builds by the flag.
    if (IS_DISCONTINUED_BUILD) {
      window.dispatchEvent(new CustomEvent(OPEN_MIGRATION_DIALOG_EVENT));
      return;
    }

    if (updateReadyState.ready) {
      if (updateReadyState.preparing) return;
      if (updateReadyState.filePath) {
        void ipcBridge.shell.openFile.invoke(updateReadyState.filePath);
        return;
      }
      setUpdateReadyState({ ...updateReadyState, preparing: true });
      void ipcBridge.autoUpdate.quitAndInstall.invoke().catch(() => {
        Message.error(t('update.errors.prepareInstallFailed'));
        setUpdateReadyState({ ...updateReadyState, preparing: false });
      });
      return;
    }

    if (checking) return;
    setChecking(true);
    try {
      const outcome = await runUpdateCheck({
        includePrerelease: getIncludePrerelease(),
        fallbackVersion: __APP_VERSION__,
        checkFailedLabel: t('update.checkFailed'),
      });
      if (outcome.kind === 'available') {
        // Only reveal the bottom-right card once an update is confirmed; hand
        // over the already-fetched outcome so the card skips the checking flash.
        window.dispatchEvent(new CustomEvent(UPDATE_AVAILABLE_EVENT, { detail: outcome }));
      } else if (outcome.kind === 'upToDate') {
        Message.info(t('update.alreadyLatest'));
      } else {
        Message.error(outcome.message || t('update.checkFailed'));
      }
    } finally {
      setChecking(false);
    }
  };

  const linkItems: LinkItem[] = [
    {
      title: t('settings.helpDocumentation'),
      url: ABOUT_HELP_DOCS_URL,
      icon: <IconBook />,
    },
    {
      title: t('settings.updateLog'),
      url: ABOUT_UPDATE_LOG_URL,
      icon: <IconHistory />,
    },
    {
      title: t('settings.bugReport'),
      onClick: () => setShowFeedback(true),
      icon: <IconMessage />,
    },
    {
      title: t('settings.contactMe'),
      onClick: () => setShowWeChatModal(true),
      icon: <IconEmail />,
    },
    {
      title: t('settings.officialWebsite'),
      url: ABOUT_OFFICIAL_WEBSITE_URL,
      icon: <IconLink />,
    },
    { title: 'GitHub', url: ABOUT_GITHUB_REPO_URL, icon: <IconGithub /> },
  ];

  return (
    <div className={classNames(!isPageMode && 'h-full overflow-y-auto px-24px pb-16px')}>
      <section className='settings-section settings-product'>
        <SettingsSectionTitle
          icon={<img src={oneWorkLogo} alt='' width={32} height={32} />}
          action={
            isElectron && (
              <Button
                type='primary'
                className='settings-product-update'
                loading={checking || updateReadyState.preparing}
                disabled={updateReadyState.preparing}
                onClick={() => void checkUpdate()}
              >
                {updateReadyState.preparing
                  ? t('update.preparingInstall')
                  : updateReadyState.ready
                    ? t('settings.updateReadyInstall', { version: updateReadyState.version })
                    : checking
                      ? t('settings.checkingForUpdates')
                      : t('settings.checkForUpdates')}
              </Button>
            )
          }
        >
          One Work <span className='settings-product-version'>v{__APP_VERSION__}</span>
        </SettingsSectionTitle>
        <div className='settings-product-links'>
          {linkItems.map((item) => (
            <button
              type='button'
              key={item.title}
              onClick={() => (item.url !== undefined ? void openLink(item.url) : item.onClick())}
            >
              {item.icon}
              <span>{item.title}</span>
              {item.url && <IconLaunch aria-hidden='true' />}
            </button>
          ))}
        </div>
      </section>
      {showFeedback && <FeedbackReportModal visible onCancel={() => setShowFeedback(false)} />}
      <WeChatContactModal visible={showWeChatModal} onCancel={() => setShowWeChatModal(false)} />
    </div>
  );
};

export default AboutModalContent;
