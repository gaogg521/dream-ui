/**
 * Copyright 2026 One Work
 */

import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { CheckOne, Download } from '@icon-park/react';

import {
  getUpdateReadyState,
  subscribeUpdateReadyState,
  type UpdateReadyState,
} from '@/renderer/components/settings/updateReadyState';
import { IS_DISCONTINUED_BUILD } from '@/renderer/utils/discontinuedBuild';

declare const __APP_VERSION__: string;

/**
 * The build-time define, read defensively. It is injected by the renderer
 * build, but this component sits in the window chrome: a missing define must
 * cost the version label, not take the whole titlebar down with a
 * `ReferenceError` during render.
 */
const resolveAppVersion = (): string => {
  try {
    return typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : '';
  } catch {
    return '';
  }
};

/**
 * Version + update entry in the titlebar.
 *
 * 关于 was a settings row people opened for two things: which version am I on,
 * and is there a newer one. Both now live on the bar that is always visible —
 * the version as a quiet label, and, once a newer build is found, a coloured
 * prompt in its place. Clicking the prompt opens the update card (download
 * progress / install), clicking the quiet label opens 关于 for the rest
 * (release notes, help, feedback).
 *
 * Hidden on mobile: that titlebar is already tight, and the update card
 * surfaces itself there anyway. Hidden in the discontinued build, which does
 * not check for updates at all.
 */
const VersionEntry: React.FC = () => {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [updateState, setUpdateState] = useState<UpdateReadyState>(() => getUpdateReadyState());

  useEffect(() => subscribeUpdateReadyState(setUpdateState), []);

  if (IS_DISCONTINUED_BUILD) return null;

  const hasUpdate = Boolean(updateState.available || updateState.ready);

  if (hasUpdate) {
    const label = updateState.preparing
      ? t('update.preparingInstall')
      : updateState.ready
        ? t('update.installNow')
        : t('update.titlebarPrompt');
    const Icon = updateState.ready ? CheckOne : Download;
    return (
      <button
        type='button'
        data-testid='titlebar-update-prompt'
        className='app-titlebar__update-capsule'
        data-ready={updateState.ready}
        onClick={() => window.dispatchEvent(new CustomEvent('one-open-update-modal', { detail: { source: 'menu' } }))}
        aria-label={label}
        title={updateState.version ? `${label} (${updateState.version})` : label}
      >
        <Icon theme='outline' size='13' fill='currentColor' aria-hidden='true' />
        <span>{label}</span>
        {updateState.version && <small>{updateState.version}</small>}
      </button>
    );
  }

  const appVersion = resolveAppVersion();
  if (!appVersion) return null;

  // "当前版本：v3.0.23" rather than a bare "v3.0.23": on a bar of icons an
  // unlabelled version string reads as debug output.
  const versionLabel = t('update.currentVersion', { version: `v${appVersion}` });
  const tooltip = t('settings.versionAndUpdate');
  return (
    <button
      type='button'
      data-testid='titlebar-version'
      className='app-titlebar__version'
      onClick={() => {
        Promise.resolve(navigate('/settings/about')).catch((error) => {
          console.error('Navigation failed:', error);
        });
      }}
      aria-label={`${tooltip} ${versionLabel}`}
      data-version={appVersion}
      title={tooltip}
    >
      {versionLabel}
    </button>
  );
};

export default VersionEntry;
