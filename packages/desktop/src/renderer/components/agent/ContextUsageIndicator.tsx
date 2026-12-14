/**
 * Copyright 2026 One Work
 */

import { Button, Popover, Tooltip } from '@arco-design/web-react';
import React, { useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import type { TokenUsageCost, TokenUsageData } from '@/common/config/storage';
import { formatCurrency, formatNumber } from '@/renderer/services/i18n/format';

interface ContextUsageIndicatorProps {
  tokenUsage: TokenUsageData | null;
  /**
   * Agent-reported context window size. Without it (<= 0) the ring stays a
   * hollow track and the popover shows the raw token count instead of a
   * percentage — never a percentage against a guessed denominator.
   */
  context_limit: number;
  className?: string;
  size?: number;
  /** Uses the normal send path, which owns error presentation. */
  onCompact?: () => Promise<void> | void;
  /**
   * Whether the host has established yet that this conversation can be
   * compacted. `undefined` means the host does not probe and `onCompact`
   * alone is the answer.
   *
   * ACP conversations learn their slash commands from the bridged CLI after
   * the session is up, and the list is emptied on every conversation switch.
   * Reading "no compact command" off that empty list produced a confident
   * "this conversation cannot be compacted — start a new one" for the whole
   * startup window, and permanently whenever the lookup failed. Starting a new
   * conversation throws away the context the user was trying to keep, so the
   * wrong verdict here is worse than no verdict.
   */
  compactSupportStatus?: 'pending' | 'ready' | 'failed';
  compactDisabled?: boolean;
}

const ContextUsageIndicator: React.FC<ContextUsageIndicatorProps> = ({
  tokenUsage,
  context_limit,
  className = '',
  size = 20,
  onCompact,
  compactSupportStatus,
  compactDisabled = false,
}) => {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const compactRequest = useRef(false);
  const [requestingCompact, setRequestingCompact] = useState(false);
  // Only claim the conversation cannot be compacted once something actually
  // checked. `undefined` keeps the old behaviour for hosts that never probe.
  const compactSupportUnknown = !onCompact && compactSupportStatus !== undefined && compactSupportStatus !== 'ready';
  const unavailableHint = compactSupportUnknown
    ? compactSupportStatus === 'failed'
      ? t('conversation.contextUsage.compactSupportUnknown')
      : t('conversation.contextUsage.compactSupportPending')
    : t('conversation.contextUsage.compactUnavailable');
  const compactHint = !onCompact
    ? unavailableHint
    : compactDisabled
      ? t('conversation.contextUsage.compactBusy')
      : t('conversation.contextUsage.compactActionHint');
  const requestCompact = async () => {
    if (!onCompact || compactDisabled || compactRequest.current) return;
    compactRequest.current = true;
    setRequestingCompact(true);
    try {
      await onCompact();
    } catch {
      // The normal send path already presents the concrete failure reason.
    } finally {
      compactRequest.current = false;
      setRequestingCompact(false);
    }
  };

  const hasWindow = context_limit > 0;

  const { percentage, displayTotal, displayLimit, isWarning, isDanger } = useMemo(() => {
    if (!tokenUsage) {
      return {
        percentage: 0,
        displayTotal: '0',
        displayLimit: '0',
        isWarning: false,
        isDanger: false,
      };
    }

    const total = tokenUsage.total_tokens;
    if (!hasWindow) {
      return {
        percentage: 0,
        displayTotal: formatTokenCount(total, locale),
        displayLimit: '0',
        isWarning: false,
        isDanger: false,
      };
    }

    const pct = (total / context_limit) * 100;

    return {
      percentage: pct,
      displayTotal: formatTokenCount(total, locale),
      displayLimit: formatTokenCount(context_limit, locale, true),
      isWarning: pct > COMPACT_REMINDER_PCT,
      isDanger: pct > DANGER_PCT,
    };
  }, [tokenUsage, context_limit, hasWindow, locale]);

  /**
   * Past this point the conversation is close enough to the window that the
   * user should act, so the indicator stops being a hover-only detail and says
   * so in the toolbar. Gated on `hasWindow` because a percentage against an
   * unknown denominator is not a fact — that case shows the raw count instead.
   */
  const shouldRemindCompact = hasWindow && percentage > COMPACT_REMINDER_PCT;

  if (!tokenUsage) {
    return null;
  }

  // 计算圆环参数
  const strokeWidth = 2;
  const radius = (size - strokeWidth) / 2;
  const circumference = 2 * Math.PI * radius;
  const strokeDashoffset = circumference - (percentage / 100) * circumference;

  // 根据状态获取颜色
  const getStrokeColor = () => {
    if (isDanger) return 'rgb(var(--danger-6))';
    if (isWarning) return 'rgb(var(--warning-6))';
    return 'rgb(var(--primary-6))';
  };

  // 背景圆环颜色 - 适配深浅主题
  const getTrackColor = () => {
    return 'var(--color-fill-3)';
  };

  const breakdown = tokenUsage.breakdown;
  const breakdownParts: string[] = [];
  if (breakdown) {
    if (typeof breakdown.input_tokens === 'number') {
      breakdownParts.push(
        `${t('conversation.contextUsage.input', 'Input')} ${formatTokenCount(breakdown.input_tokens, locale)}`
      );
    }
    if (typeof breakdown.output_tokens === 'number') {
      breakdownParts.push(
        `${t('conversation.contextUsage.output', 'Output')} ${formatTokenCount(breakdown.output_tokens, locale)}`
      );
    }
    if (breakdown.cached_read_tokens) {
      breakdownParts.push(
        `${t('conversation.contextUsage.cachedRead', 'Cache read')} ${formatTokenCount(breakdown.cached_read_tokens, locale)}`
      );
    }
    if (breakdown.cached_write_tokens) {
      breakdownParts.push(
        `${t('conversation.contextUsage.cachedWrite', 'Cache write')} ${formatTokenCount(breakdown.cached_write_tokens, locale)}`
      );
    }
    if (breakdown.thought_tokens) {
      breakdownParts.push(
        `${t('conversation.contextUsage.thought', 'Thinking')} ${formatTokenCount(breakdown.thought_tokens, locale)}`
      );
    }
  }

  /**
   * Share of prompt tokens that came from cache rather than being re-sent.
   *
   * `cached_read + input` is the denominator because `input_tokens` in this
   * breakdown is the FRESH input — what cache did not cover. Anything else
   * (dividing by the session total, say) would fold output and thinking tokens
   * into a prompt-side ratio and quietly understate it.
   *
   * Null unless there was cache activity at all: 0% against a backend that does
   * not use prompt caching reads as a problem rather than as "not applicable".
   */
  const cacheHitRate = useMemo(() => {
    const read = breakdown?.cached_read_tokens;
    const fresh = breakdown?.input_tokens;
    if (typeof read !== 'number' || read <= 0) return null;
    if (typeof fresh !== 'number' || fresh < 0) return null;
    const denominator = read + fresh;
    if (denominator <= 0) return null;
    return (read / denominator) * 100;
  }, [breakdown?.cached_read_tokens, breakdown?.input_tokens]);

  const details = (
    <>
      {cacheHitRate !== null && (
        // Its own line rather than another entry in the breakdown chain: it is
        // the one figure here that is a ratio instead of a count, and it answers
        // "is this conversation still cheap to continue" at a glance.
        <div className='text-12px text-t-secondary mt-4px'>
          {t('conversation.contextUsage.cacheHitRate', 'Cache hit rate')} {cacheHitRate.toFixed(1)}%
        </div>
      )}
      {tokenUsage.cost && (
        <div className='text-12px text-t-secondary mt-4px'>
          {t('conversation.contextUsage.sessionCost', 'Session cost')} ≈ {formatCostAmount(tokenUsage.cost, locale)}
        </div>
      )}
      {breakdownParts.length > 0 && (
        <div className='text-12px text-t-secondary mt-4px'>{breakdownParts.join(' · ')}</div>
      )}
    </>
  );

  // Percentages are only honest against an agent-reported window size —
  // never substitute a hardcoded per-model default here. Without a window
  // the popover reports the raw count and says the window is unknown.
  const popoverContent = hasWindow ? (
    <div className='p-8px min-w-160px'>
      <div className='text-14px font-medium text-t-primary'>
        {formatPercentage(percentage, locale)} · {displayTotal} / {displayLimit}{' '}
        {t('conversation.contextUsage.contextUsed', 'context used')}
      </div>
      {shouldRemindCompact && (
        <div className='text-12px mt-4px' style={{ color: getStrokeColor() }}>
          {onCompact
            ? t('conversation.contextUsage.compactReminder', {
                threshold: COMPACT_REMINDER_PCT,
                defaultValue:
                  'Context is over {{threshold}}% full. Choose Compact context to continue, or start a new conversation.',
              })
            : unavailableHint}
        </div>
      )}
      {details}
    </div>
  ) : (
    <div className='p-8px min-w-160px'>
      <div className='text-14px font-medium text-t-primary'>
        {t('conversation.contextUsage.tokensUsed', '{{tokens}} tokens used', { tokens: displayTotal })}
      </div>
      <div className='text-12px text-t-secondary mt-4px'>
        {t('conversation.contextUsage.windowUnknown', 'Context window size unknown')}
      </div>
      {details}
    </div>
  );

  return (
    <div className='inline-flex items-center gap-4px'>
      <Popover content={popoverContent} position='top' trigger={['hover', 'click']} className='context-usage-popover'>
        <div
          className={`context-usage-indicator cursor-pointer flex items-center justify-center gap-4px ${className}`}
          style={{
            height: 32,
            width: shouldRemindCompact ? undefined : 32,
            paddingInline: shouldRemindCompact ? 6 : 0,
          }}
        >
          <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} style={{ transform: 'rotate(-90deg)' }}>
            {/* 背景圆环 */}
            <circle
              cx={size / 2}
              cy={size / 2}
              r={radius}
              fill='none'
              stroke={getTrackColor()}
              strokeWidth={strokeWidth}
            />
            {/* 进度圆环 — only when the denominator is known; otherwise the hollow track alone signals "count available, window unknown" */}
            {hasWindow && (
              <circle
                cx={size / 2}
                cy={size / 2}
                r={radius}
                fill='none'
                stroke={getStrokeColor()}
                strokeWidth={strokeWidth}
                strokeLinecap='round'
                strokeDasharray={circumference}
                strokeDashoffset={strokeDashoffset}
                style={{ transition: 'stroke-dashoffset 0.3s ease, stroke 0.3s ease' }}
              />
            )}
          </svg>
          {/* The reminder itself: a ring that quietly changes colour is easy to
            miss, and by the time the engine blocks the turn outright the user
            has already lost the thread they were on. */}
          {shouldRemindCompact && (
            <span className='text-11px whitespace-nowrap leading-none' style={{ color: getStrokeColor() }}>
              {formatPercentage(percentage, locale)}
              {!onCompact && <> · {t('conversation.contextUsage.compactBadge', 'compact soon')}</>}
            </span>
          )}
        </div>
      </Popover>
      <Tooltip content={compactHint}>
        <span>
          <Button
            size='mini'
            type={shouldRemindCompact ? 'primary' : 'text'}
            disabled={!onCompact || compactDisabled}
            loading={requestingCompact}
            onClick={() => void requestCompact()}
            aria-label={t('conversation.contextUsage.compactAction')}
            aria-description={compactHint}
            data-testid='context-compact-action'
          >
            {t('conversation.contextUsage.compactAction')}
          </Button>
        </span>
      </Tooltip>
    </div>
  );
};

/**
 * Percentage of the context window at which the indicator starts telling the
 * user to compact.
 *
 * Kept in step with the engine's own `AUTOCOMPACT_THRESHOLD_PCT` (dream-core,
 * `manager/dream_engine/agent.rs`): the point the user is told about is the
 * point autocompact starts working on it, so the warning never appears after
 * the fact or long before anything happens.
 */
const COMPACT_REMINDER_PCT = 80;

/** Past this the ring turns red: little room left before the engine blocks the turn. */
const DANGER_PCT = 90;

/**
 * Smallest amount that four fraction digits can still render honestly. Below
 * it, rounding to 4dp yields 0, and the currency's own minimum fraction digits
 * (2 for USD) then print it as "$0.00".
 */
const SUB_UNIT_PRECISION_FLOOR = 0.0001;

/**
 * Format an agent-reported cumulative session cost in the app language,
 * e.g. "$0.42" (en-US) or "0,42 $" (de-DE).
 *
 * Four fraction digits suit an ordinary session cost, but a single cheap turn
 * can bill fractions of a cent, and at that size `maximumFractionDigits: 4`
 * rounds to zero and renders "$0.00" — indistinguishable from free. Amounts
 * below the floor therefore switch to significant digits, which keeps the
 * charge visible ("$0.00003") without turning "$1,234.5678" into "$1,200" the
 * way significant digits would if applied across the whole range.
 *
 * Falls back to "0.4200 USD" when the currency code is not renderable.
 */
export function formatCostAmount(cost: TokenUsageCost, locale?: string): string {
  const isVisibleAtFourDigits = cost.amount === 0 || Math.abs(cost.amount) >= SUB_UNIT_PRECISION_FLOOR;
  const options: Intl.NumberFormatOptions = isVisibleAtFourDigits
    ? { maximumFractionDigits: 4 }
    : { maximumSignificantDigits: 2 };
  return formatCurrency(cost.amount, cost.currency, locale, options);
}

/**
 * Format the context-usage percentage in the app language, e.g. "4.8%" (en-US)
 * or "4,8 %" (fr-FR).
 */
export function formatPercentage(value: number, locale?: string): string {
  return formatNumber(value / 100, locale, {
    style: 'percent',
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  });
}

/**
 * Format a token count as a compact "12.6K" / "1.2M" string.
 *
 * The K/M suffixes stay as-is — `Intl` compact notation is unusable here
 * (de-DE renders 12600 as "12.600", indistinguishable from a grouped integer) —
 * but the decimal separator follows the app language, so the popover does not
 * mix "0,42 $" with "12.6K".
 *
 * @param count token count
 * @param locale app language (`i18n.language`)
 * @param hideZeroDecimals drop a trailing zero decimal (1.0M → 1M), default false
 */
export function formatTokenCount(count: number, locale?: string, hideZeroDecimals = false): string {
  const withSuffix = (value: number, suffix: string): string => {
    // Keep the original rounding rule: a value that renders as "x.0" at one
    // decimal collapses to the floored integer.
    if (hideZeroDecimals && value.toFixed(1).endsWith('.0')) {
      return `${formatNumber(Math.floor(value), locale, { maximumFractionDigits: 0 })}${suffix}`;
    }
    return `${formatNumber(value, locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 })}${suffix}`;
  };

  if (count >= 1_000_000) return withSuffix(count / 1_000_000, 'M');
  if (count >= 1_000) return withSuffix(count / 1_000, 'K');
  return formatNumber(count, locale, { maximumFractionDigits: 0 });
}

export default ContextUsageIndicator;
