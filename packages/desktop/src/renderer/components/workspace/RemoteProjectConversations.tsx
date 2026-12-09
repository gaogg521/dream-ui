import { Comment } from '@icon-park/react';
import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { readRemoteProfiles, saveRemoteProfiles, type SavedRemoteWorkspaceProfile } from './remoteWorkspaceProfiles';
import styles from './RemoteSidebarProjects.module.css';

export default function RemoteProjectConversations({
  profile,
  connected,
  onOpen,
}: {
  profile: SavedRemoteWorkspaceProfile;
  connected: boolean;
  onOpen: (id: string) => void;
}) {
  const { t } = useTranslation();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const bridge = window.remoteWorkspace;
    if (!bridge || !connected) return;
    let active = true;
    let pending = false;
    const refresh = async () => {
      if (pending) return;
      pending = true;
      try {
        const rows = await bridge.conversations(profile.id);
        if (!active) return;
        setFailed(false);
        const profiles = readRemoteProfiles();
        const current = profiles.find(({ id }) => id === profile.id);
        if (current && JSON.stringify(current.conversations) !== JSON.stringify(rows)) {
          saveRemoteProfiles(
            profiles.map((item) => (item.id === profile.id ? { ...item, conversations: rows } : item))
          );
        }
      } catch {
        if (active) setFailed(true);
      } finally {
        pending = false;
      }
    };
    setFailed(false);
    void refresh();
    const onReturn = bridge.onActiveChanged((identity) => {
      if (!identity) void refresh();
    });
    const timer = window.setInterval(() => {
      if (!document.hidden) void refresh();
    }, 30_000);
    return () => {
      active = false;
      onReturn();
      window.clearInterval(timer);
    };
  }, [connected, profile.id]);

  const cached = profile.conversations;
  return (
    <div id={'remote-conversations-' + profile.id}>
      {failed && connected && (
        <span className={styles.historyHint}>{t('guid.remoteWorkspace.conversationsUnavailable')}</span>
      )}
      {cached?.length ? (
        <ul className={styles.conversations}>
          {cached.map((conversation) => {
            const title = conversation.title || t('guid.remoteWorkspace.untitledConversation');
            return (
              <li key={conversation.id}>
                <button
                  type='button'
                  className={styles.conversation}
                  onClick={() => onOpen(conversation.id)}
                  title={title}
                >
                  <Comment size={13} aria-hidden />
                  <span>{title}</span>
                </button>
              </li>
            );
          })}
        </ul>
      ) : (
        !failed && (
          <span className={styles.historyHint}>
            {t(
              !connected && !cached
                ? 'guid.remoteWorkspace.connectForConversations'
                : cached
                  ? 'guid.remoteWorkspace.noProjectConversations'
                  : 'common.loading'
            )}
          </span>
        )
      )}
    </div>
  );
}
