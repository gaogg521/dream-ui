import { Button, Message, Spin } from '@arco-design/web-react';
import { Check, CloseSmall } from '@icon-park/react';
import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { RemoteWorkspaceStage } from '@/common/types/remoteWorkspace';
import { remoteFailureMessage, remoteStageKeys, type RemoteConnectionLog } from './remoteWorkspaceProfiles';
import styles from './RemoteWorkspaceDialog.module.css';

const steps = Object.keys(remoteStageKeys) as RemoteWorkspaceStage[];

export default function RemoteConnectionProgress({
  stage,
  logs,
  address,
  directory,
}: {
  stage?: RemoteWorkspaceStage;
  logs: RemoteConnectionLog[];
  address?: string;
  directory?: string;
}) {
  const { t, i18n } = useTranslation();
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!stage) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [stage]);
  const clock = new Intl.DateTimeFormat(i18n.language, { timeStyle: 'medium' });
  const lines = logs.map((entry) => {
    const label =
      'stage' in entry
        ? t(remoteStageKeys[entry.stage])
        : entry.result === 'success'
          ? t('guid.remoteWorkspace.connectedDevices')
          : entry.result === 'cancelled'
            ? t('common.cancel')
            : remoteFailureMessage(t, entry.result);
    return clock.format(entry.at) + '  ' + label;
  });
  const elapsed = new Intl.NumberFormat(i18n.language, { style: 'unit', unit: 'second', unitDisplay: 'short' });
  const copy = async () => {
    await navigator.clipboard.writeText(lines.join('\n'));
    Message.success(t('common.copySuccess'));
  };

  return (
    <div className={styles.connectionProgress}>
      {stage && (
        <>
          <div className={styles.progressDestination}>
            <strong>{address}</strong>
            <span title={directory}>{directory}</span>
          </div>
          <ol className={styles.progressSteps} aria-label={t('guid.remoteWorkspace.connectionProgress')}>
            {steps.map((step, index) => {
              const recorded = logs.findIndex((entry) => 'stage' in entry && entry.stage === step);
              const current = step === stage;
              const done = recorded !== -1 && !current;
              const skipped = !current && !done && index < steps.indexOf(stage);
              const started = logs[recorded]?.at ?? now;
              const finished = logs[recorded + 1]?.at ?? now;
              return (
                <li key={step} data-current={current || undefined} aria-current={current ? 'step' : undefined}>
                  <span className={styles.progressMark} aria-hidden>
                    {current ? (
                      <Spin size={14} />
                    ) : done ? (
                      <Check size={14} />
                    ) : skipped ? (
                      <CloseSmall size={13} />
                    ) : (
                      '·'
                    )}
                  </span>
                  <span role={current ? 'status' : undefined}>{t(remoteStageKeys[step])}</span>
                  {recorded !== -1 && (
                    <time>{elapsed.format(Math.max(0, Math.floor((finished - started) / 1000)))}</time>
                  )}
                  {skipped && <span className={styles.skippedStage}>{t('guid.remoteWorkspace.stageSkipped')}</span>}
                </li>
              );
            })}
          </ol>
        </>
      )}
      {!!lines.length && (
        <details className={styles.progressLog}>
          <summary>
            {t('guid.remoteWorkspace.viewRecentLogs')} · {lines.length}
          </summary>
          <div className={styles.progressLogBody}>
            <Button
              type='text'
              size='mini'
              onClick={() => void copy().catch(() => Message.error(t('common.copyFailed')))}
            >
              {t('common.copy')}
            </Button>
            <pre>{lines.join('\n')}</pre>
          </div>
        </details>
      )}
    </div>
  );
}
