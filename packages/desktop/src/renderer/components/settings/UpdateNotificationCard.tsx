/**
 * Copyright 2026 One Work
 */

import { useFeedback } from '@/renderer/hooks/context/FeedbackContext';
import { Button, Modal, Progress } from '@arco-design/web-react';
import { CheckOne, Close, Download, Minus } from '@icon-park/react';
import React from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import ReleaseNotesView from './ReleaseNotesView';
import { formatUpdateSize, useUpdateNotificationController } from './useUpdateNotificationController';

// Shared action-button style across every notification state: rounded corners, no leading icon.
const ACTION_BTN_CLASS = '!rounded-8px';

const renderNotificationLayer = (node: React.ReactElement) => {
  if (typeof document === 'undefined' || !document.body) return node;
  return createPortal(node, document.body);
};

const UpdateNotificationCard: React.FC = () => {
  const { t, i18n } = useTranslation();
  const { state, versionLabel, actions } = useUpdateNotificationController();
  const { openFeedback } = useFeedback();
  const verifying = state.status === 'downloading' && state.progress.percent >= 100;
  const [releaseLogVisible, setReleaseLogVisible] = React.useState(false);

  // Opening the panel is what makes the notes worth fetching — a download
  // restored from an earlier run carries none of its own.
  const openReleaseLog = () => {
    actions.ensureReleaseNotes();
    setReleaseLogVisible(true);
  };

  if (!state.visible) return null;

  if (state.presentation === 'mini') {
    if (verifying) {
      return renderNotificationLayer(
        <button
          type='button'
          data-testid='update-verifying-mini'
          onClick={actions.restore}
          className='fixed end-24px bottom-24px z-1000 bg-1 rd-12px shadow-lg px-16px py-12px text-13px text-t-primary cursor-pointer'
        >
          <span role='status'>{t('update.verifying')}</span>
        </button>
      );
    }
    const miniPercent = state.status === 'downloaded' ? 100 : state.progress.percent;
    const miniColor =
      state.status === 'downloaded'
        ? 'rgb(var(--success-6))'
        : state.status === 'error'
          ? 'rgb(var(--danger-6))'
          : 'rgb(var(--primary-6))';
    const miniContent =
      state.status === 'downloaded' ? (
        <span className='text-30px leading-none text-[rgba(var(--success-6),1)]'>✓</span>
      ) : state.status === 'error' ? (
        <span className='text-30px leading-none text-[rgba(var(--danger-6),1)]'>×</span>
      ) : (
        <span className='text-13px leading-none text-t-primary font-600'>{miniPercent}%</span>
      );

    return renderNotificationLayer(
      <button
        type='button'
        data-testid='update-notification-mini-progress'
        data-mini-status={state.status}
        data-ring-stroke-width='8'
        aria-label={t('update.restoreUpdateNotification')}
        className='fixed end-24px bottom-24px z-1000 w-52px h-52px rd-full bg-1 shadow-lg flex items-center justify-center cursor-pointer'
        onClick={actions.restore}
      >
        <Progress
          type='circle'
          percent={miniPercent}
          size='small'
          width={46}
          strokeWidth={8}
          color={miniColor}
          showText={false}
        />
        <span className='absolute inset-0 flex items-center justify-center pointer-events-none'>{miniContent}</span>
      </button>
    );
  }

  const renderProgress = (fixedPercent?: number) => {
    const percent = fixedPercent ?? state.progress.percent;
    return (
      <div className='py-8px'>
        <div className='mb-10px'>
          <Progress
            percent={percent}
            showText={false}
            strokeWidth={6}
            color={fixedPercent === 100 ? 'rgb(var(--success-6))' : undefined}
          />
        </div>
        <div className='flex justify-between gap-12px text-12px text-t-tertiary'>
          <span>{percent}%</span>
          <span>
            {formatUpdateSize(state.progress.transferred, i18n.language)} /{' '}
            {formatUpdateSize(state.progress.total, i18n.language)}
          </span>
          <span className='text-[rgba(var(--primary-6),1)] font-500'>{state.progress.speed}</span>
        </div>
      </div>
    );
  };

  const renderVersionLine = () => (
    <div className='flex items-center gap-10px text-13px text-t-secondary'>
      <span>
        {state.currentVersion} → {versionLabel}
      </span>
      <button
        type='button'
        data-testid='update-release-log-link'
        className='bg-transparent border-none p-0 cursor-pointer text-inherit underline underline-offset-2'
        onClick={openReleaseLog}
      >
        {t('update.releaseLog')}
      </button>
    </div>
  );

  const renderBody = () => {
    switch (state.status) {
      case 'checking':
        return <div className='py-16px text-13px text-t-secondary'>{t('update.checking')}</div>;
      case 'upToDate':
        return (
          <div className='py-16px flex items-center gap-10px text-13px text-t-secondary'>
            <CheckOne theme='filled' size='18' fill='rgb(var(--success-6))' />
            <span>{t('update.upToDateTitle')}</span>
          </div>
        );
      case 'available':
        return renderVersionLine();
      case 'downloading':
        // The version line stays put through the download. Since the download
        // starts by itself, this card — not the one before it — is what the
        // user actually reads, so it has to say which version is coming and
        // still offer its release notes.
        return (
          <>
            {renderVersionLine()}
            {verifying ? (
              <div role='status' className='py-12px text-13px text-t-secondary'>
                {t('update.verifying')}
              </div>
            ) : (
              renderProgress()
            )}
          </>
        );
      case 'downloaded':
        return (
          <div className='flex items-start gap-10px text-13px text-t-secondary leading-relaxed'>
            <CheckOne theme='filled' size='18' fill='rgb(var(--success-6))' className='mt-2px shrink-0' />
            <span>{t('update.readyToInstallDesc')}</span>
          </div>
        );
      case 'preparing-install':
        return (
          <div className='flex items-start gap-10px text-13px text-t-secondary leading-relaxed'>
            <CheckOne theme='filled' size='18' fill='rgb(var(--success-6))' className='mt-2px shrink-0' />
            <span>{t('update.readyToInstallDesc')}</span>
          </div>
        );
      case 'success':
        return <div className='py-16px text-13px text-t-secondary break-all'>{state.downloadPath}</div>;
      case 'error':
        return (
          <div className='py-12px text-13px text-[rgba(var(--danger-6),1)] break-words' role='alert'>
            {/UPDATE_SIGNATURE_FAILED|AuthenticodeSignature|not signed by the application owner/i.test(state.errorMsg)
              ? t('update.signatureFailed')
              : state.errorMsg}
          </div>
        );
      case 'installer-last-failure':
        return (
          <div className='py-6px text-13px text-t-secondary leading-relaxed max-w-360px'>
            <div>{t('update.installerLastFailure.description')}</div>
            {state.installerLastFailure?.logPath ? (
              <div className='mt-6px text-12px text-t-tertiary break-all'>{state.installerLastFailure.logPath}</div>
            ) : null}
          </div>
        );
      case 'idle':
        return null;
    }
  };

  // The download can finish without the user ever having read the notes: an
  // available update starts downloading on its own, so the "available" card
  // (which carries the notes link) may never have been looked at. Every state
  // that ends on a finished download therefore offers the same release log.
  const renderReleaseLogButton = () => (
    <Button size='small' data-testid='update-release-log-button' className={ACTION_BTN_CLASS} onClick={openReleaseLog}>
      {t('update.releaseLog')}
    </Button>
  );

  const renderActions = () => {
    if (state.status === 'preparing-install') {
      return (
        <Button type='primary' size='small' className={ACTION_BTN_CLASS} loading disabled>
          {t('update.preparingInstall')}
        </Button>
      );
    }
    if (state.status === 'downloaded') {
      return (
        <>
          {renderReleaseLogButton()}
          <Button size='small' className={ACTION_BTN_CLASS} onClick={() => actions.dismiss('later')}>
            {t('update.later')}
          </Button>
          <Button type='primary' size='small' className={ACTION_BTN_CLASS} onClick={actions.quitAndInstall}>
            {t('update.restartNow')}
          </Button>
        </>
      );
    }
    if (state.status === 'success') {
      return (
        <>
          {renderReleaseLogButton()}
          <Button size='small' className={ACTION_BTN_CLASS} onClick={() => actions.dismiss('later')}>
            {t('update.later')}
          </Button>
          <Button type='primary' size='small' className={ACTION_BTN_CLASS} onClick={actions.openFile}>
            {t('update.installNow')}
          </Button>
        </>
      );
    }
    if (state.status === 'error') {
      return (
        <>
          <Button size='small' className={ACTION_BTN_CLASS} onClick={() => void actions.checkForUpdates()}>
            {t('common.retry')}
          </Button>
          {state.releasePageUrl && (
            <Button type='primary' size='small' className={ACTION_BTN_CLASS} onClick={actions.openReleasePage}>
              {t('update.goToRelease')}
            </Button>
          )}
        </>
      );
    }
    if (state.status === 'installer-last-failure') {
      return (
        <>
          <Button size='small' className={ACTION_BTN_CLASS} onClick={() => void actions.checkForUpdates()}>
            {t('update.installerLastFailure.retryUpdate')}
          </Button>
          {state.installerLastFailure?.logPath && (
            <Button size='small' className={ACTION_BTN_CLASS} onClick={actions.viewInstallerLastFailureLog}>
              {t('update.installerLastFailure.viewLog')}
            </Button>
          )}
          <Button
            type='primary'
            size='small'
            className={ACTION_BTN_CLASS}
            onClick={() =>
              void openFeedback({
                module: 'installer-update',
                autoScreenshot: true,
                tags: {
                  kind: 'app-cannot-be-closed',
                  message: 'installer-last-failure',
                },
                extra: {
                  installerLastFailure: state.installerLastFailure,
                },
              })
            }
          >
            {t('settings.oneClickFeedback')}
          </Button>
        </>
      );
    }
    if (state.status === 'available') {
      return (
        <>
          <Button size='small' className={ACTION_BTN_CLASS} onClick={() => actions.dismiss('later')}>
            {t('update.later')}
          </Button>
          <Button type='primary' size='small' className={ACTION_BTN_CLASS} onClick={actions.startDownload}>
            {t('update.downloadButton')}
          </Button>
        </>
      );
    }
    return (
      <Button size='small' className={ACTION_BTN_CLASS} onClick={() => actions.dismiss('later')}>
        {t('update.later')}
      </Button>
    );
  };

  const releaseNotes = state.updateInfo?.body || state.autoUpdateInfo?.releaseNotes || '';

  return renderNotificationLayer(
    <>
      <section
        data-testid='update-notification-card'
        className='fixed end-24px bottom-24px z-1000 w-352px max-w-[calc(100vw-32px)] bg-1 border border-2 rd-8px shadow-[0_2px_16px_rgba(0,0,0,0.12)] overflow-hidden'
      >
        <div className='flex items-center gap-10px px-16px pt-12px pb-6px min-w-0'>
          <Download
            size='18'
            fill={state.status === 'installer-last-failure' ? 'rgb(var(--warning-6))' : 'rgb(var(--primary-6))'}
          />
          <div className='text-14px text-t-primary font-600 truncate flex-1'>
            {state.status === 'installer-last-failure'
              ? t('update.installerLastFailure.title')
              : state.status === 'downloaded' || state.status === 'preparing-install'
                ? t('update.downloadCompleteTitle')
                : state.status === 'error'
                  ? t('update.errorTitle')
                  : verifying
                    ? t('update.modalTitle')
                    : state.status === 'downloading'
                      ? t('update.downloadingTitle')
                      : t('update.modalTitle')}
          </div>
          {state.status === 'downloading' && (
            <div className='flex items-center gap-4px'>
              <Button
                type='text'
                size='mini'
                className='!p-0 !w-24px !h-24px !text-t-tertiary hover:!text-t-primary'
                icon={<Minus size='16' />}
                onClick={actions.minimize}
                aria-label={t('update.minimize')}
              />
              <Button
                type='text'
                size='mini'
                className='!p-0 !w-24px !h-24px !text-t-tertiary hover:!text-t-primary'
                icon={<Close size='16' />}
                onClick={actions.cancelDownload}
                aria-label={t('update.cancel')}
              />
            </div>
          )}
        </div>
        {state.status === 'downloading' ? (
          <div className='px-16px pt-6px pb-12px'>{renderBody()}</div>
        ) : (
          <>
            <div className='px-16px py-6px'>{renderBody()}</div>
            <div className='flex justify-end flex-wrap gap-8px px-16px pt-6px pb-12px'>{renderActions()}</div>
          </>
        )}
      </section>
      <Modal
        title={t('update.releaseLog')}
        visible={releaseLogVisible}
        onCancel={() => setReleaseLogVisible(false)}
        footer={null}
        autoFocus={false}
        focusLock={false}
        unmountOnExit
        // Two edition cards side by side need more than Arco's default 520px.
        style={{ width: 'min(720px, calc(100vw - 48px))' }}
      >
        <div data-testid='update-release-log' className='max-h-60vh overflow-y-auto custom-scrollbar'>
          {releaseNotes ? (
            <ReleaseNotesView>{releaseNotes}</ReleaseNotesView>
          ) : state.releaseNotesStatus === 'loading' ? (
            <span>{t('update.releaseNotesLoading')}</span>
          ) : (
            // No notes published for this version (or the fetch failed). Either
            // way the panel must say so and offer a way out — it used to sit on
            // "更新内容获取中" forever, or render the dangling "获取失败，可"
            // with no link when the release URL was missing.
            <div className='flex items-center gap-6px'>
              <span>
                {state.releaseNotesStatus === 'failed' ? t('update.releaseNotesFailed') : t('update.noReleaseNotes')}
              </span>
              <button
                type='button'
                className='bg-transparent border-none p-0 cursor-pointer text-[rgba(var(--primary-6),1)] underline underline-offset-2'
                onClick={actions.openReleasePage}
              >
                {t('update.viewRelease')}
              </button>
            </div>
          )}
        </div>
      </Modal>
    </>
  );
};

export default UpdateNotificationCard;
