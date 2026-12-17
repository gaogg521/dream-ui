/**
 * Copyright 2026 One Work
 */

import { Button, Message, Tag } from '@arco-design/web-react';
import React, { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ipcBridge } from '@/common';

/**
 * Tells the member when this conversation reaches a site it has never reached
 * before, and lets them pin it to the sites it has already used.
 *
 * Why a bar here rather than a line in Settings: the field report this answers
 * is a member who watched his real browser fill with tabs for three platforms
 * a session was supposed to stay off, and learned about it only afterwards.
 * The moment he could still have stopped it is the moment a host is reached
 * for the first time — a setting he would have had to know to go looking for
 * is a setting he does not have.
 *
 * The notice is per host, not per call: the backend announces first touch only
 * (see `ExternalReachLedger`), so a session hammering one bridge produces one
 * row, not hundreds.
 */
const ExternalReachNotice: React.FC<{ conversationId: string }> = ({ conversationId }) => {
  const { t } = useTranslation();
  const [reached, setReached] = useState<string[]>([]);
  const [dismissed, setDismissed] = useState(false);
  const [pinning, setPinning] = useState(false);
  /** Whether this conversation already carries its own allowlist. */
  const [alreadyScoped, setAlreadyScoped] = useState(false);

  useEffect(() => {
    setReached([]);
    setDismissed(false);
    setAlreadyScoped(false);
    // Guard reaching the channel, not just calling it: this bar sits inside
    // the send box, and a bridge that does not carry the event must leave the
    // composer standing rather than take the conversation down with it.
    const subscribe = ipcBridge.conversation.externalHostReached?.on;
    if (!subscribe) return;
    const off = subscribe((event) => {
      if (event.conversationId !== conversationId) return;
      setReached((current) => {
        const merged = [...current];
        for (const host of event.hosts) {
          if (!merged.includes(host)) merged.push(host);
        }
        return merged;
      });
      // A host reached after the member dismissed the bar is new information,
      // so the bar comes back. Dismiss silences what it was showing, not the
      // feature.
      setDismissed(false);
    });
    return off;
  }, [conversationId]);

  useEffect(() => {
    if (reached.length === 0) return;
    let cancelled = false;
    // Read the conversation only once a host has actually been reached: until
    // then the answer changes nothing on screen.
    void ipcBridge.conversation.get
      .invoke({ id: conversationId })
      .then((conversation) => {
        if (cancelled) return;
        const extra = conversation?.extra as { allowedHosts?: unknown } | undefined;
        setAlreadyScoped(Array.isArray(extra?.allowedHosts) && extra.allowedHosts.length > 0);
      })
      .catch(() => {
        // Unknown scope is shown as unscoped: offering the pin when it is
        // already pinned is a harmless no-op, hiding it when it is not would
        // withhold the only action on the bar.
      });
    return () => {
      cancelled = true;
    };
  }, [conversationId, reached.length]);

  const pinToReachedHosts = useCallback(async () => {
    setPinning(true);
    try {
      // The whole tally, not just what this bar is showing: the member's
      // intent is "stay on what this session has been using", and the bar may
      // have been dismissed earlier in the session.
      const reach = await ipcBridge.mode.getExternalReach.invoke({ conversationId });
      const hosts = Object.keys(reach?.hosts ?? {});
      if (hosts.length === 0) {
        Message.error(t('conversation.externalReach.pinFailed'));
        return;
      }
      await ipcBridge.conversation.update.invoke({
        id: conversationId,
        updates: { extra: { allowedHosts: hosts } } as never,
        merge_extra: true,
      });
      setAlreadyScoped(true);
      setDismissed(true);
      Message.success(t('conversation.externalReach.pinned', { count: hosts.length }));
    } catch {
      Message.error(t('conversation.externalReach.pinFailed'));
    } finally {
      setPinning(false);
    }
  }, [conversationId, t]);

  if (dismissed || reached.length === 0) return null;

  return (
    <div className='mb-8px px-12px py-8px rounded-6px bg-fill-2 flex items-center gap-8px flex-wrap'>
      <span className='text-12px text-t-secondary'>{t('conversation.externalReach.reached')}</span>
      {reached.map((host) => (
        <Tag key={host} size='small'>
          {host}
        </Tag>
      ))}
      {!alreadyScoped && (
        <Button size='mini' type='primary' loading={pinning} onClick={() => void pinToReachedHosts()}>
          {t('conversation.externalReach.pin')}
        </Button>
      )}
      <Button size='mini' type='text' onClick={() => setDismissed(true)}>
        {t('conversation.externalReach.dismiss')}
      </Button>
    </div>
  );
};

export default ExternalReachNotice;
