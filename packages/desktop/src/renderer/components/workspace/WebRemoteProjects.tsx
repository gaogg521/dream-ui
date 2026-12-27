import React, { useEffect, useState } from 'react';
import { Server, Comment } from '@icon-park/react';
import { useTranslation } from 'react-i18next';
import type { RemoteProjectSummary } from '@/common/config/clientSettings';
import { getClientBusinessSetting, setClientBusinessSetting } from '@/renderer/services/clientBusinessSettings';
import {
  readRemotePreferences,
  readRemoteProfiles,
  remotePreferencesChanged,
  remoteProfilesChanged,
} from './remoteWorkspaceProfiles';
import { summarizeRemoteProjects, isRemoteProjectSummary } from './remoteProjectSummary';
import styles from './RemoteSidebarProjects.module.css';

const key = 'remote.projectSummaries';
let publishing = Promise.resolve();

export function usePublishRemoteProjects() {
  useEffect(() => {
    if (!window.remoteWorkspace || window.remoteWorkspaceIdentity) return;
    const publish = () => {
      const snapshot = summarizeRemoteProjects(readRemoteProfiles(), readRemotePreferences().hideDeviceNameOnProjects);
      // Preserve write order when a history refresh races with deleting a project.
      publishing = publishing.then(() => setClientBusinessSetting(key, snapshot)).catch(() => {});
    };
    publish();
    window.addEventListener(remoteProfilesChanged, publish);
    window.addEventListener(remotePreferencesChanged, publish);
    window.addEventListener('online', publish);
    return () => {
      window.removeEventListener(remoteProfilesChanged, publish);
      window.removeEventListener(remotePreferencesChanged, publish);
      window.removeEventListener('online', publish);
    };
  }, []);
}

// Remote conversation ids only resolve inside their own Core. Never route
// them through the local conversation page or expose SSH controls here.
export default function WebRemoteProjects() {
  const { t } = useTranslation();
  const [projects, setProjects] = useState<RemoteProjectSummary[]>([]);
  useEffect(() => {
    let active = true;
    let pending = false;
    const refresh = async () => {
      if (pending || document.hidden) return;
      pending = true;
      try {
        const rows = await getClientBusinessSetting(key);
        if (active) setProjects(Array.isArray(rows) ? rows.filter(isRemoteProjectSummary) : []);
      } catch {
        if (active) setProjects([]);
      } finally {
        pending = false;
      }
    };
    void refresh();
    const timer = window.setInterval(refresh, 30000);
    document.addEventListener('visibilitychange', refresh);
    window.addEventListener('focus', refresh);
    return () => {
      active = false;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
      window.removeEventListener('focus', refresh);
    };
  }, []);
  if (!projects.length) return null;
  const label = t('guid.remoteWorkspace.remoteProjects');
  return (
    <section className={styles.section} aria-label={label}>
      <details open>
        <summary className={styles.heading}>{label}</summary>
        <ul className={styles.projects}>
          {projects.map(({ name, device, protocol, titles }, index) => (
            <li key={JSON.stringify([device, name, index])}>
              <details open>
                <summary
                  className={styles.project}
                  aria-label={t('guid.remoteWorkspace.projectConversations', { project: name })}
                >
                  <Server size={15} aria-hidden />
                  <span className={styles.label}>
                    <strong>{name}</strong>
                    <span>{[protocol, device].filter(Boolean).join(' · ')}</span>
                  </span>
                  <span aria-hidden>{titles.length}</span>
                </summary>
                <ul className={styles.conversations}>
                  {titles.map((title, i) => (
                    <li key={i} className={styles.webTitle} title={title}>
                      <Comment size={13} aria-hidden />
                      <span>{title || t('guid.remoteWorkspace.untitledConversation')}</span>
                    </li>
                  ))}
                </ul>
              </details>
            </li>
          ))}
        </ul>
        <span className={styles.historyHint}>{t('guid.remoteWorkspace.desktopRequired')}</span>
      </details>
    </section>
  );
}
