/**
 * Copyright 2026 One Work
 */

import React, { useEffect, useRef } from 'react';
import { useLocation } from 'react-router-dom';
import SystemModalContent from '@/renderer/components/settings/SettingsModal/contents/SystemModalContent';
import AboutModalContent from '@/renderer/components/settings/SettingsModal/contents/AboutModalContent';
import SettingsPageWrapper from './components/SettingsPageWrapper';

export const ABOUT_SECTION_ID = 'settings-about';

/**
 * System settings, with 关于 as a section at the bottom rather than a second
 * sider row — the sider had grown past one screen and these two are the only
 * pages nobody opens twice.
 *
 * `/settings/about` still resolves here (the app menu's 关于 item and old
 * links point at it) and scrolls to that section instead of landing the user
 * at the top of an unrelated page.
 */
const SystemSettings: React.FC = () => {
  const { pathname } = useLocation();
  const aboutRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (pathname !== '/settings/about') return;
    // After the page has painted: the section is below the fold, so it has no
    // offset to scroll to until the system panel above it has laid out.
    const frame = requestAnimationFrame(() => {
      aboutRef.current?.scrollIntoView({ block: 'start' });
    });
    return () => cancelAnimationFrame(frame);
  }, [pathname]);

  return (
    <SettingsPageWrapper>
      <div className='flex flex-col'>
        <SystemModalContent />
        <div id={ABOUT_SECTION_ID} ref={aboutRef} className='mt-8px border-t border-2 pt-8px'>
          <AboutModalContent />
        </div>
      </div>
    </SettingsPageWrapper>
  );
};

export default SystemSettings;
