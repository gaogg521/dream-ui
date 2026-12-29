import { remoteCoreUpdate } from './remoteCoreUpdate';
import { Message } from '@arco-design/web-react';
import React, { useEffect, useState } from 'react';
import { Server, Comment } from '@icon-park/react';
import { useTranslation } from 'react-i18next';
import type { RemoteProjectSummary } from '@/common/config/clientSettings';
import { getClientBusinessSetting, setClientBusinessSetting } from '@/renderer/services/clientBusinessSettings';
import {
  saveRemoteProfiles,
  readRemotePreferences,
  readRemoteProfiles,
  remotePreferencesChanged,
  remoteProfilesChanged,
} from './remoteWorkspaceProfiles';
import { summarizeRemoteProjects, isRemoteProjectSummary } from './remoteProjectSummary';
import styles from './RemoteSidebarProjects.module.css';

const catalogKey = 'remote.projectSummaries';
let publishing = Promise.resolve();

export function usePublishRemoteProjects() {
  useEffect(() => {
    if (!window.remoteWorkspace || window.remoteWorkspaceIdentity) return;
    const publish = () => {
      window.remoteWorkspace?.publishProjects?.(readRemoteProfiles());
      const snapshot = summarizeRemoteProjects(readRemoteProfiles(), readRemotePreferences().hideDeviceNameOnProjects);
      // Preserve write order when a history refresh races with deleting a project.
      publishing = publishing.then(() => setClientBusinessSetting(catalogKey, snapshot)).catch(() => {});
    };
    // Connections initiated by WebUI bypass the renderer's connection task.
    // Main only reports ready ids after checking the exact pinned Core version.
    const unsubscribe = window.remoteWorkspace.onWindowsChanged((ids) => {
      let changed = false;
      const profiles = readRemoteProfiles().map((profile) => {
        const update = remoteCoreUpdate(profile.device?.coreVersion);
        if (!update || !ids.includes(profile.id)) return profile;
        changed = true;
        return { ...profile, device: { ...profile.device, coreVersion: update.target } };
      });
      if (changed) saveRemoteProfiles(profiles);
    });
    publish();
    window.addEventListener(remoteProfilesChanged, publish);
    window.addEventListener(remotePreferencesChanged, publish);
    window.addEventListener('online', publish);
    return () => {
      unsubscribe();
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
        const rows = await getClientBusinessSetting(catalogKey);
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
  const [pending, setPending] = useState('');
  async function open(id: string, conversation?: string) {
    if (pending) return;
    setPending(id);
    try {
      const response = await fetch('/remote-projects/open', { method: 'POST', headers: { 'x-one-project': id } });
      if (!response.ok) throw new Error();
      const { key, directory, target } = await response.json();
      sessionStorage.setItem('remote:' + key, JSON.stringify({ directory, target }));
      window.location.assign(
        '/?project=' + key + '#/' + (conversation ? 'conversation/' + encodeURIComponent(conversation) : 'guid')
      );
    } catch {
      Message.error(t('guid.remoteWorkspace.error', { step: t('guid.remoteWorkspace.connect') }));
    } finally {
      setPending('');
    }
  }
  if (!projects.length) return null;
  const label = t('guid.remoteWorkspace.remoteProjects');
  return (
    <section className={styles.section} aria-label={label}>
      <details open>
        <summary className={styles.heading}>{label}</summary>
        <ul className={styles.projects}>
          {projects.map(({ id, sessions, name, device, protocol, titles, coreUpdate }, index) => (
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
                  {coreUpdate && <span className={styles.update}>{t('guid.remoteWorkspace.coreUpdate')}</span>}
                  <span aria-hidden>{titles.length}</span>
                </summary>
                <button type='button' className={styles.task} disabled={!!pending} onClick={() => void open(id)}>
                  {t(
                    pending === id
                      ? 'guid.remoteWorkspace.connectionProgress'
                      : coreUpdate
                        ? 'guid.remoteWorkspace.updateConnect'
                        : 'guid.remoteWorkspace.connect'
                  )}
                </button>
                <ul className={styles.conversations}>
                  {titles.map((title, i) => (
                    <li key={i}>
                      <button
                        type='button'
                        className={styles.conversation}
                        disabled={!!pending}
                        title={title}
                        onClick={() => void open(id, sessions[i])}
                      >
                        <Comment size={13} aria-hidden />
                        <span>{title || t('guid.remoteWorkspace.untitledConversation')}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              </details>
            </li>
          ))}
        </ul>
      </details>
    </section>
  );
}
