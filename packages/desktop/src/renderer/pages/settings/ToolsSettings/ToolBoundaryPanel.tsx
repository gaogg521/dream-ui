/**
 * Copyright 2026 One Work
 */

/**
 * The rules this machine's own user sets for what the agent's commands may do.
 *
 * Why this exists at all: the enforcement point has been compiled into the
 * personal build for a while — every ACP permission request runs through a
 * gate that sees the command text, whether it reaches the network, and whether
 * it is a terminal tool. But the only thing that could ever put a rule into
 * that gate was an enterprise policy sync. A standalone install therefore ran
 * with an empty policy forever, which reads from the outside as "this product
 * has no tool-call boundary at all". The capability was there; nobody could
 * get to it. (Same shape as `WebSearchProviderConfig` in this directory.)
 *
 * Two fields, because they answer two different questions:
 *
 * - **Allowed hosts** is an allowlist, the only one here. A blocklist cannot
 *   express "this machine only talks to bilibili.com" — you would have to
 *   enumerate the internet. Leaving it empty means no host restriction; it has
 *   to be opt-in, or every existing install would lose the network the moment
 *   it upgraded.
 * - **Blocked command text** is the familiar blocklist, in the user's own
 *   words, kept separate from the company's list so a sync cannot drop it.
 *
 * The stated limit is in the UI, not only in a doc: only URLs carrying a scheme
 * are inspected. A bare `member.bilibili.com` in a shell line cannot be told
 * apart from `config.release.json` without guessing at TLDs, and a guardrail
 * that refuses a command because it mentioned a filename is worse than one
 * whose blind spot is written down.
 */

import { Button, Input, Message, Tag, Typography } from '@arco-design/web-react';
import React, { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ipcBridge } from '@/common';

/** Trim, drop blanks, and keep the first of any duplicate. */
function normalizeEntries(entries: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of entries) {
    const value = raw.trim();
    if (!value || seen.has(value)) continue;
    seen.add(value);
    out.push(value);
  }
  return out;
}

type ListEditorProps = {
  /** What the field is — the heading above it. */
  label: string;
  /** What the add button says. Separate from `label`: a heading that reads
   *  "Add host" tells the reader nothing about what the list holds. */
  addLabel: string;
  hint: string;
  placeholder: string;
  values: string[];
  onChange: (values: string[]) => void;
};

/** A labelled tag list with one add field. Arco's `InputTag` would do most of
 *  this, but it commits on blur as well as on Enter, which silently turns a
 *  half-typed hostname into a rule. */
const ListEditor: React.FC<ListEditorProps> = ({ label, addLabel, hint, placeholder, values, onChange }) => {
  const [draft, setDraft] = useState('');

  const add = () => {
    const value = draft.trim();
    if (!value) return;
    onChange(normalizeEntries([...values, value]));
    setDraft('');
  };

  return (
    <div className='mb-16px'>
      <div className='text-14px font-medium text-t-primary mb-4px'>{label}</div>
      <div className='text-12px text-t-tertiary mb-8px'>{hint}</div>
      <div className='flex gap-8px mb-8px'>
        <Input value={draft} placeholder={placeholder} onChange={setDraft} onPressEnter={add} style={{ flex: 1 }} />
        <Button type='secondary' onClick={add} disabled={!draft.trim()}>
          {addLabel}
        </Button>
      </div>
      <div className='flex flex-wrap gap-6px'>
        {values.map((value) => (
          <Tag key={value} closable onClose={() => onChange(values.filter((entry) => entry !== value))}>
            {value}
          </Tag>
        ))}
      </div>
    </div>
  );
};

const ToolBoundaryPanel: React.FC = () => {
  const { t } = useTranslation();
  const [allowedHosts, setAllowedHosts] = useState<string[]>([]);
  const [blockedPatterns, setBlockedPatterns] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let cancelled = false;
    // Reaching the channel is itself guarded, not just the call: this panel is
    // one section of the Tools settings page, and a bridge that does not carry
    // `mode` must leave the rest of that page standing rather than take the
    // whole modal down with it.
    const read = ipcBridge.mode?.getLocalToolPolicy?.invoke;
    if (!read) {
      setLoading(false);
      return;
    }
    void read()
      .then((policy) => {
        if (cancelled || !policy) return;
        setAllowedHosts(normalizeEntries(policy.allowedHosts ?? []));
        setBlockedPatterns(normalizeEntries(policy.blockedCommandPatterns ?? []));
      })
      .catch(() => {
        // A policy that cannot be read is shown as empty rather than as an
        // error wall: the fields are still editable, and saving overwrites.
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const save = useCallback(async () => {
    setSaving(true);
    try {
      const saved = await ipcBridge.mode.setLocalToolPolicy.invoke({
        allowedHosts: normalizeEntries(allowedHosts),
        blockedCommandPatterns: normalizeEntries(blockedPatterns),
      });
      if (saved) {
        setAllowedHosts(normalizeEntries(saved.allowedHosts ?? []));
        setBlockedPatterns(normalizeEntries(saved.blockedCommandPatterns ?? []));
      }
      Message.success(t('settings.toolBoundary.saved'));
    } catch {
      Message.error(t('settings.toolBoundary.saveFailed'));
    } finally {
      setSaving(false);
    }
  }, [allowedHosts, blockedPatterns, t]);

  return (
    <div className='mb-24px'>
      <Typography.Title heading={6} style={{ marginTop: 0 }}>
        {t('settings.toolBoundary.title')}
      </Typography.Title>
      <div className='text-12px text-t-tertiary mb-8px'>{t('settings.toolBoundary.description')}</div>
      {/* Said on the panel, not only in the docs: a guardrail whose reach is
       *  narrower than it looks is worse than none, because the member stops
       *  watching. Refusal rides on `session/request_permission`, and a
       *  session whose mode auto-approves tools never sends one. */}
      <div className='mb-16px rounded-6px bg-fill-2 px-10px py-6px text-12px lh-18px text-t-secondary'>
        {t('settings.toolBoundary.enforcementLimit')}
      </div>

      <ListEditor
        label={t('settings.toolBoundary.allowedHostsLabel')}
        addLabel={t('settings.toolBoundary.allowedHostsAdd')}
        hint={t('settings.toolBoundary.allowedHostsHint')}
        placeholder='bilibili.com'
        values={allowedHosts}
        onChange={setAllowedHosts}
      />
      <ListEditor
        label={t('settings.toolBoundary.blockedPatternsLabel')}
        addLabel={t('settings.toolBoundary.blockedPatternsAdd')}
        hint={t('settings.toolBoundary.blockedPatternsHint')}
        placeholder='rm -rf'
        values={blockedPatterns}
        onChange={setBlockedPatterns}
      />

      <Button type='primary' loading={saving} disabled={loading} onClick={() => void save()}>
        {t('settings.toolBoundary.save')}
      </Button>
    </div>
  );
};

export default ToolBoundaryPanel;
