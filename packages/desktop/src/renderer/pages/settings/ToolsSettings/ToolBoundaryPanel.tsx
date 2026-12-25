/**
 * Copyright 2026 One Work
 */

// The local blocklist narrows any existing allowlist. Older Core versions
// omit blockedHosts, so they must keep the original allowlist editor.

import './toolSettings.css';
import { IconSafe, IconInfoCircle, IconLink, IconStop } from '@arco-design/web-react/icon';
import { Button, Input, Message, Tag } from '@arco-design/web-react';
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
  icon: React.ReactNode;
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
const ListEditor: React.FC<ListEditorProps> = ({ icon, label, addLabel, hint, placeholder, values, onChange }) => {
  const [draft, setDraft] = useState('');

  const add = () => {
    const value = draft.trim();
    if (!value) return;
    onChange(normalizeEntries([...values, value]));
    setDraft('');
  };

  return (
    <div className='tool-settings-field'>
      <strong>
        {icon}
        {label}
      </strong>
      <p>{hint}</p>
      <div className='tool-settings-entry'>
        <Input aria-label={label} value={draft} placeholder={placeholder} onChange={setDraft} onPressEnter={add} />
        <Button type='secondary' onClick={add} disabled={!draft.trim()}>
          {addLabel}
        </Button>
      </div>
      <div className='tool-settings-tags'>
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
  const [blockedHosts, setBlockedHosts] = useState<string[]>();
  const [showAllowlist, setShowAllowlist] = useState(false);
  const [ready, setReady] = useState(false);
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
        const allowed = normalizeEntries(policy.allowedHosts ?? []);
        const supportsExclusions = Array.isArray(policy.blockedHosts);
        setBlockedHosts(supportsExclusions ? normalizeEntries(policy.blockedHosts ?? []) : undefined);
        setShowAllowlist(!supportsExclusions || allowed.length > 0);
        setAllowedHosts(allowed);
        setReady(true);
        setBlockedPatterns(normalizeEntries(policy.blockedCommandPatterns ?? []));
      })
      .catch(() => {
        // Never overwrite unreadable policy data with an empty form.
        if (!cancelled) setReady(false);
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
        ...(blockedHosts !== undefined && { blockedHosts: normalizeEntries(blockedHosts) }),
        allowedHosts: normalizeEntries(allowedHosts),
        blockedCommandPatterns: normalizeEntries(blockedPatterns),
      });
      if (!saved || (blockedHosts !== undefined && !Array.isArray(saved.blockedHosts))) {
        Message.error(t('settings.toolBoundary.saveFailed'));
        return;
      }
      if (blockedHosts !== undefined) setBlockedHosts(normalizeEntries(saved.blockedHosts ?? []));
      setShowAllowlist(blockedHosts === undefined || saved.allowedHosts.length > 0);

      setAllowedHosts(normalizeEntries(saved.allowedHosts ?? []));
      setBlockedPatterns(normalizeEntries(saved.blockedCommandPatterns ?? []));
      Message.success(t('settings.toolBoundary.saved'));
    } catch {
      Message.error(t('settings.toolBoundary.saveFailed'));
    } finally {
      setSaving(false);
    }
  }, [allowedHosts, blockedHosts, blockedPatterns, t]);

  if (!loading && !ready) return null;

  return (
    <section className='tool-settings-card'>
      <header>
        <span className='tool-settings-icon'>
          <IconSafe />
        </span>
        <h3>{t('settings.toolBoundary.title')}</h3>
      </header>
      <p>{t('settings.toolBoundary.description')}</p>
      <aside>
        <IconInfoCircle />
        {t('settings.toolBoundary.enforcementLimit')}
      </aside>
      <div className='tool-settings-fields'>
        {blockedHosts !== undefined && (
          <ListEditor
            icon={<IconLink />}
            label={t('settings.toolBoundary.blockedHostsLabel')}
            addLabel={t('settings.toolBoundary.allowedHostsAdd')}
            hint={t('settings.toolBoundary.blockedHostsHint')}
            placeholder='example.com'
            values={blockedHosts}
            onChange={setBlockedHosts}
          />
        )}
        {showAllowlist && (
          <ListEditor
            icon={<IconLink />}
            label={t('settings.toolBoundary.allowedHostsLabel')}
            addLabel={t('settings.toolBoundary.allowedHostsAdd')}
            hint={t('settings.toolBoundary.allowedHostsHint')}
            placeholder='bilibili.com'
            values={allowedHosts}
            onChange={setAllowedHosts}
          />
        )}
        <ListEditor
          icon={<IconStop />}
          label={t('settings.toolBoundary.blockedPatternsLabel')}
          addLabel={t('settings.toolBoundary.blockedPatternsAdd')}
          hint={t('settings.toolBoundary.blockedPatternsHint')}
          placeholder='rm -rf'
          values={blockedPatterns}
          onChange={setBlockedPatterns}
        />
      </div>
      <footer>
        <Button type='primary' loading={saving} disabled={loading} onClick={() => void save()}>
          {t('settings.toolBoundary.save')}
        </Button>
      </footer>
    </section>
  );
};

export default ToolBoundaryPanel;
