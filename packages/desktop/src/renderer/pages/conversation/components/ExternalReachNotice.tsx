/**
 * Copyright 2026 One Work
 */

import { Alert, Button, Message, Tag, Tooltip } from '@arco-design/web-react';
import React, { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ipcBridge } from '@/common';

/**
 * Tells the member when this conversation reaches a site it has never reached
 * before, and lets them lock the conversation to the sites already in use.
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
 *
 * The primary action EXCLUDES the host(s) this very alert is naming, rather
 * than including them. The call that just reached a new host was not refused
 * — nothing was restricting it yet — so it sits in the backend's tally as a
 * normal, successful visit alongside everything else. A button that pinned
 * the whole tally would therefore pin in the exact site the alert exists to
 * flag: the one response offered to "this went somewhere it shouldn't have"
 * would have been to retroactively bless that somewhere. Restricting to what
 * was already established before this alert, instead, can never make things
 * worse than leaving the conversation unrestricted — at worst (nothing
 * established yet) it is a no-op, which is why it is disabled rather than
 * silently doing nothing in that case. A member who really does want this new
 * host allowed still has that option, just not as the one-click default next
 * to a security notice.
 */
const ExternalReachNotice: React.FC<{ conversationId: string }> = ({ conversationId }) => {
  const { t } = useTranslation();
  const [reached, setReached] = useState<string[]>([]);
  const [dismissed, setDismissed] = useState(false);
  const [restricting, setRestricting] = useState(false);
  const [trusting, setTrusting] = useState(false);
  /** Whether this conversation already carries its own allowlist. */
  const [alreadyScoped, setAlreadyScoped] = useState(false);
  /** Hosts the tally holds that are NOT in `reached` — what "restrict" would
   *  actually keep. `null` while unknown (nothing to disable on yet). */
  const [establishedHosts, setEstablishedHosts] = useState<string[] | null>(null);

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

  /** The full tally, read fresh each time rather than assembled from `reached`
   *  alone: the bar may have been dismissed and reopened since this session
   *  started, so what it is currently showing is not necessarily everything
   *  the conversation has ever touched. */
  const readTally = useCallback(async (): Promise<string[]> => {
    const reach = await ipcBridge.mode.getExternalReach.invoke({ conversationId });
    return Object.keys(reach?.hosts ?? {});
  }, [conversationId]);

  // Know, before the member clicks anything, whether "restrict" would do
  // something or nothing — a disabled button with an explanation beats a
  // button that quietly does nothing when pressed.
  useEffect(() => {
    if (reached.length === 0) {
      setEstablishedHosts(null);
      return;
    }
    let cancelled = false;
    void readTally().then((all) => {
      if (cancelled) return;
      setEstablishedHosts(all.filter((host) => !reached.includes(host)));
    });
    return () => {
      cancelled = true;
    };
  }, [reached, readTally]);

  const writeAllowedHosts = useCallback(
    async (hosts: string[]) => {
      await ipcBridge.conversation.update.invoke({
        id: conversationId,
        updates: { extra: { allowedHosts: hosts } } as never,
        merge_extra: true,
      });
      setAlreadyScoped(true);
      setDismissed(true);
      Message.success(t('conversation.externalReach.pinned', { count: hosts.length }));
    },
    [conversationId, t]
  );

  /** Restrict to whatever this conversation had already reached before this
   *  alert — excluding the very host(s) the alert is naming. */
  const restrictToEstablished = useCallback(async () => {
    setRestricting(true);
    try {
      const all = await readTally();
      const established = all.filter((host) => !reached.includes(host));
      if (established.length === 0) return; // disabled in this state; defensive only
      await writeAllowedHosts(established);
    } catch {
      Message.error(t('conversation.externalReach.pinFailed'));
    } finally {
      setRestricting(false);
    }
  }, [reached, readTally, writeAllowedHosts, t]);

  /** The explicit, deliberate opt-in: lock to the full tally, the newly
   *  flagged host(s) included. */
  const trustIncludingNew = useCallback(async () => {
    setTrusting(true);
    try {
      const all = await readTally();
      if (all.length === 0) {
        Message.error(t('conversation.externalReach.pinFailed'));
        return;
      }
      await writeAllowedHosts(all);
    } catch {
      Message.error(t('conversation.externalReach.pinFailed'));
    } finally {
      setTrusting(false);
    }
  }, [readTally, writeAllowedHosts, t]);

  if (dismissed || reached.length === 0) return null;

  // `null` (not yet known) renders as enabled-but-not-yet-clickable-feeling is
  // wrong too — treat "still loading" the same as "nothing established" for
  // the disabled state, since a click during that window could only ever hit
  // the empty case once the read resolves anyway.
  const canRestrict = (establishedHosts?.length ?? 0) > 0;

  return (
    <Alert
      className='mb-8px !rounded-8px'
      type='warning'
      closable
      onClose={() => setDismissed(true)}
      content={
        // Label and hosts on one line: a title above the hosts cost the send
        // box a second row for what is usually one short hostname.
        <div className='flex items-center gap-8px flex-wrap'>
          <span>{t('conversation.externalReach.reached')}</span>
          {reached.map((host) => (
            <Tag key={host} size='small'>
              {host}
            </Tag>
          ))}
        </div>
      }
      action={
        !alreadyScoped && (
          <div className='flex items-center gap-8px'>
            <Tooltip
              content={t(
                canRestrict
                  ? 'conversation.externalReach.restrictHint'
                  : 'conversation.externalReach.restrictDisabledHint'
              )}
            >
              {/* Tooltip needs a focusable child even while disabled, or the
               *  explanation for WHY it is disabled can never be read. */}
              <span>
                <Button
                  size='mini'
                  type='primary'
                  status='warning'
                  disabled={!canRestrict}
                  loading={restricting}
                  onClick={() => void restrictToEstablished()}
                >
                  {t('conversation.externalReach.restrict')}
                </Button>
              </span>
            </Tooltip>
            <Button size='mini' type='text' loading={trusting} onClick={() => void trustIncludingNew()}>
              {t('conversation.externalReach.trustNew')}
            </Button>
          </div>
        )
      }
    />
  );
};

export default ExternalReachNotice;
