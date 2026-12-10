/**
 * Copyright 2026 One Work
 */

import React, { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Popover, Tooltip } from '@arco-design/web-react';
import { IconMoonFill, IconSunFill } from '@arco-design/web-react/icon';
import { CloseOne, SettingTwo } from '@icon-park/react';
import classNames from 'classnames';
import { iconColors } from '@renderer/styles/colors';
import WorkspaceIdentityEntry from '../WorkspaceIdentityEntry';
import type { ThemeAppearance } from '@/common/theme/types';
import type { SiderTooltipProps } from '@renderer/utils/ui/siderTooltip';
import {
  applyOneThemePreset,
  findOneThemePresetById,
  readStoredOneThemePresetId,
  resolvePresetForLightDarkToggle,
  type OneThemePreset,
} from '@renderer/utils/theme/applyOneThemePreset';

interface SiderFooterProps {
  isMobile: boolean;
  isSettings: boolean;
  collapsed?: boolean;
  theme: string;
  siderTooltipProps: SiderTooltipProps;
  onSettingsClick: () => void;
  onThemeToggle: () => void;
  onThemePresetApplied?: (preset: OneThemePreset) => void;
  showLogout?: boolean;
  onLogoutClick?: () => void;
}

type ThemeSwatch = OneThemePreset & {
  label: string;
  gradient: string;
};

const THEME_SWATCHES: ThemeSwatch[] = [
  {
    ...findOneThemePresetById('default-dark'),
    label: '暗夜默认',
    gradient: 'linear-gradient(135deg, #2a2a2a 0%, #4d9fff 50%, #1a1a1a 100%)',
  },
  {
    ...findOneThemePresetById('cyber-blue'),
    label: '赛博蓝',
    gradient: 'radial-gradient(circle at 30% 30%, #22d3ee 0%, #0b1d3a 55%, #061126 100%)',
  },
  {
    ...findOneThemePresetById('volcanic'),
    label: '熔岩橙',
    gradient: 'radial-gradient(circle at 30% 30%, #fb923c 0%, #2a1810 55%, #140c06 100%)',
  },
  {
    ...findOneThemePresetById('deep-forest'),
    label: '深林绿',
    gradient: 'radial-gradient(circle at 30% 30%, #34d399 0%, #112c22 55%, #071a10 100%)',
  },
  {
    ...findOneThemePresetById('aurora'),
    label: '极光紫',
    gradient: 'radial-gradient(circle at 30% 30%, #a78bfa 0%, #160f30 45%, #e879f9 80%, #080616 100%)',
  },
  {
    ...findOneThemePresetById('moonlight'),
    label: '月光银',
    gradient: 'linear-gradient(135deg, #f3f6fb 0%, #bbc7e0 40%, #0369a1 100%)',
  },
];

/** Square icon affordance shared by every action in the footer row. */
const FOOTER_ACTION_CLASS =
  'size-28px shrink-0 flex items-center justify-center rd-0.5rem cursor-pointer transition-colors';

const SiderFooter: React.FC<SiderFooterProps> = ({
  isMobile,
  isSettings,
  collapsed = false,
  theme,
  siderTooltipProps,
  onSettingsClick,
  onThemeToggle,
  onThemePresetApplied,
  showLogout = false,
  onLogoutClick,
}) => {
  const { t } = useTranslation();
  const [themePanelOpen, setThemePanelOpen] = useState(false);

  const [currentTheme, setCurrentTheme] = useState<ThemeSwatch>(() => {
    const saved = readStoredOneThemePresetId();
    const preset = findOneThemePresetById(saved ?? 'cyber-blue');
    return THEME_SWATCHES.find((item) => item.id === preset.id) ?? THEME_SWATCHES[1];
  });

  const applySwatch = useCallback(
    (swatch: ThemeSwatch, options?: { notifyParent?: boolean }) => {
      applyOneThemePreset(swatch);
      setCurrentTheme(swatch);
      if (options?.notifyParent !== false) {
        onThemePresetApplied?.(swatch);
      }
    },
    [onThemePresetApplied]
  );

  const handleSelectTheme = useCallback(
    (swatch: ThemeSwatch) => {
      applySwatch(swatch);
      if (swatch.theme === 'light' && theme === 'dark') {
        onThemeToggle();
      } else if (swatch.theme === 'dark' && theme === 'light') {
        onThemeToggle();
      }
    },
    [applySwatch, onThemeToggle, theme]
  );

  useEffect(() => {
    // The preset may override an older saved appearance. Keep React's mode in
    // sync with the actual document before the first light/dark toggle.
    applySwatch(currentTheme);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleLightDarkClick = useCallback(() => {
    const nextTheme: ThemeAppearance = theme === 'dark' ? 'light' : 'dark';
    const nextPreset = resolvePresetForLightDarkToggle(currentTheme, nextTheme);
    const swatch = THEME_SWATCHES.find((item) => item.id === nextPreset.id) ?? THEME_SWATCHES[1];
    applySwatch(swatch);
    onThemeToggle();
  }, [applySwatch, currentTheme, onThemeToggle, theme]);

  const appearanceLabel = theme === 'dark' ? t('settings.darkMode') : t('settings.lightMode');
  const appearanceToggleLabel = theme === 'dark' ? t('settings.lightMode') : t('settings.darkMode');
  const themeTooltip = `${t('settings.theme')} · ${appearanceLabel}`;

  // Theme picker: the light/dark switch plus the preset swatches used to be a
  // permanently expanded row of their own at the bottom of the sidebar. They
  // are a once-in-a-while choice, so they live behind this single icon now and
  // the footer gets back the vertical space.
  const themePanel = (
    <div className='flex flex-col gap-10px' style={{ minWidth: 172 }}>
      <div
        role='button'
        tabIndex={0}
        onClick={() => {
          handleLightDarkClick();
          setThemePanelOpen(false);
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            handleLightDarkClick();
            setThemePanelOpen(false);
          }
        }}
        className='h-30px flex items-center gap-8px px-6px rd-0.5rem cursor-pointer transition-colors hover:bg-fill-3 active:bg-fill-4'
        aria-label={appearanceToggleLabel}
      >
        {theme === 'dark' ? (
          <IconSunFill style={{ fontSize: 16, color: 'rgb(var(--primary-6))' }} />
        ) : (
          <IconMoonFill style={{ fontSize: 16, color: 'rgb(var(--primary-6))' }} />
        )}
        <span className='text-13px text-t-primary'>{appearanceToggleLabel}</span>
      </div>
      <div className='flex items-center gap-6px px-6px pb-2px'>
        {THEME_SWATCHES.map((th) => (
          <Tooltip key={th.id} content={th.label} position='top' mini>
            <div
              onClick={() => handleSelectTheme(th)}
              data-theme-swatch={th.id}
              style={{
                width: 16,
                height: 16,
                borderRadius: '50%',
                background: th.gradient,
                cursor: 'pointer',
                border:
                  currentTheme.id === th.id
                    ? `2px solid ${th.theme === 'light' ? 'rgba(0,0,0,0.6)' : 'rgba(255,255,255,0.9)'}`
                    : `2px solid rgba(128,128,128,0.2)`,
                boxShadow:
                  currentTheme.id === th.id ? `0 0 0 1px rgba(255,255,255,0.2), 0 0 6px rgba(255,255,255,0.2)` : 'none',
                transition: 'all 0.15s ease',
                flexShrink: 0,
              }}
              onMouseEnter={(e) => {
                (e.currentTarget as HTMLElement).style.transform = 'scale(1.25)';
              }}
              onMouseLeave={(e) => {
                (e.currentTarget as HTMLElement).style.transform = 'scale(1)';
              }}
            />
          </Tooltip>
        ))}
      </div>
    </div>
  );

  return (
    <div className='shrink-0 sider-footer mt-auto px-6px py-4px border-t border-solid border-[var(--color-border-2)] border-l-0 border-r-0 border-b-0'>
      <div className={classNames('flex gap-2px', collapsed ? 'flex-col items-center' : 'items-center')}>
        <WorkspaceIdentityEntry collapsed={collapsed} />

        <Popover
          content={themePanel}
          trigger='click'
          position={collapsed ? 'right' : 'tr'}
          popupVisible={themePanelOpen}
          onVisibleChange={setThemePanelOpen}
        >
          <div
            role='button'
            tabIndex={0}
            aria-label={themeTooltip}
            title={themeTooltip}
            data-testid='sider-footer-theme'
            className={classNames(
              FOOTER_ACTION_CLASS,
              'text-t-secondary hover:bg-fill-3 active:bg-fill-4',
              isMobile && 'sider-footer-btn-mobile'
            )}
          >
            {theme === 'dark' ? (
              <IconSunFill style={{ fontSize: 16, color: 'rgb(var(--primary-6))' }} />
            ) : (
              <IconMoonFill style={{ fontSize: 16, color: 'rgb(var(--primary-6))' }} />
            )}
          </div>
        </Popover>

        <Tooltip {...siderTooltipProps} content={t('common.settings')} position='top'>
          <div
            onClick={onSettingsClick}
            role='button'
            tabIndex={0}
            aria-label={t('common.settings')}
            data-testid='sider-footer-settings'
            className={classNames(
              FOOTER_ACTION_CLASS,
              'text-t-secondary',
              isSettings ? 'bg-fill-3 text-t-primary' : 'hover:bg-fill-3 active:bg-fill-4',
              isMobile && 'sider-footer-btn-mobile'
            )}
          >
            <SettingTwo
              theme='outline'
              size='16'
              fill='currentColor'
              className='block leading-none'
              style={{ lineHeight: 0 }}
            />
          </div>
        </Tooltip>

        {showLogout && onLogoutClick && (
          <Tooltip {...siderTooltipProps} content={t('settings.googleLogout')} position='top'>
            <div
              onClick={onLogoutClick}
              role='button'
              tabIndex={0}
              aria-label={t('settings.googleLogout')}
              data-testid='sider-footer-logout'
              className={classNames(
                FOOTER_ACTION_CLASS,
                'hover:bg-[rgba(var(--primary-6),0.14)] active:bg-fill-2',
                isMobile && 'sider-footer-btn-mobile'
              )}
            >
              <CloseOne
                theme='outline'
                size='16'
                fill={iconColors.primary}
                className='block leading-none'
                style={{ lineHeight: 0 }}
              />
            </div>
          </Tooltip>
        )}
      </div>
    </div>
  );
};

export default SiderFooter;
