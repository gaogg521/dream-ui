/**
 * Copyright 2026 One Work
 */

import type { AcpConfigSetStatus, AcpDerivedOption } from '@/renderer/hooks/agent/useAcpConfigOptions';
import type { ModelKind } from '@/common/config/storage';
import DreamInlineSearchInput from '@/renderer/components/base/DreamInlineSearchInput';
import ModelKindTag from '@/renderer/components/settings/ModelKindTag';
import { Menu, Tooltip } from '@arco-design/web-react';
import { SettingTwo } from '@icon-park/react';
import React, { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

/** Above this option count a dropdown list gains a search box. Shared by every searchable dropdown. */
export const DROPDOWN_SEARCH_THRESHOLD = 5;

/** Trigger props for a Menu.SubMenu: fly out to the left, auto-flip when there is no room. */
export const RUNTIME_SUBMENU_TRIGGER_PROPS = { position: 'lt', autoFitPosition: true } as const;

/**
 * `kind` is the user's declaration from model settings. It rides along on the
 * option so the send box shows the same coloured tag the settings list does —
 * a provider list mixes chat, image and video models under names that rarely
 * say which is which, and the picker is where that costs the user something.
 */
type RuntimeSelectorModel = {
  id: string;
  label?: string;
  description?: string;
  /**
   * What this model produces.
   *
   * Inferred kinds are shown here too. An earlier version withheld them on the
   * grounds that everything in a chat picker is a chat model anyway, so a muted
   * "text?" on every row would be noise — but that reasoning only holds for the
   * rows it is right about. The same list carries `gemini-3-pro-image`, which
   * chats *and* returns pictures, and a name alone does not say so. Withholding
   * the label from every row to avoid repeating it on most of them took the
   * signal out with the noise.
   *
   * The tag appears only while choosing. Once a model is picked, the collapsed
   * trigger shows the name alone — at that point the kind has done its job and
   * would just crowd the send box.
   */
  kind?: ModelKind;
  /** True when `kind` was read off the name; renders muted with a `?`. */
  inferred?: boolean;
};

/** A titled group of models (e.g. one provider), used by the grouped model list. */
export type RuntimeSelectorModelGroup = { key: string; title: string; models: RuntimeSelectorModel[] };

const matchesModelQuery = (model: RuntimeSelectorModel, keyword: string): boolean =>
  (model.label || model.id).toLowerCase().includes(keyword);

export const getCurrentThoughtLevelLabel = (thoughtLevel: AcpDerivedOption | null | undefined): string => {
  if (!thoughtLevel) return '';
  return (
    thoughtLevel.options.find((item) => item.value === thoughtLevel.currentValue)?.label ||
    thoughtLevel.currentValue ||
    ''
  );
};

export const composeRuntimeSelectorLabel = ({
  modelLabel,
  thoughtLevel,
}: {
  modelLabel: string;
  thoughtLevel?: AcpDerivedOption | null;
}): string => {
  const thoughtLevelLabel = getCurrentThoughtLevelLabel(thoughtLevel);
  if (!thoughtLevelLabel) return modelLabel;
  return `${modelLabel} · ${thoughtLevelLabel}`;
};

export const isConfigSetting = (setStatus?: AcpConfigSetStatus): boolean => setStatus?.state === 'setting';

export const RuntimeSelectorCheckedItem: React.FC<{
  selected: boolean;
  description?: React.ReactNode;
  trailing?: React.ReactNode;
  children: React.ReactNode;
}> = ({ selected, description, trailing, children }) => {
  const content = (
    <div className='flex items-center gap-8px w-full min-w-0'>
      <span aria-hidden='true' className='w-16px shrink-0 text-primary'>
        {selected ? '\u2713' : ''}
      </span>
      <span className='min-w-0 truncate'>{children}</span>
      {trailing ? <span className='ml-auto shrink-0 flex items-center'>{trailing}</span> : null}
    </div>
  );

  return description ? (
    <Tooltip content={description} position='right'>
      {content}
    </Tooltip>
  ) : (
    content
  );
};

/**
 * Title row for a first-level entry in the two-level runtime selector:
 * `Label ............ currentValue`. Menu.SubMenu renders its own expand arrow,
 * so we must not add another chevron here.
 */
export const RuntimeSelectorSubMenuTitle: React.FC<{ label: string; value: string }> = ({ label, value }) => (
  <div className='flex items-center justify-between gap-8px w-full min-w-0'>
    <span className='shrink-0'>{label}</span>
    <span className='min-w-0 truncate text-t-tertiary'>{value}</span>
  </div>
);

/**
 * Model options with search + fixed-height scroll. Reused by:
 * - the direct dropdown (no thought level) and the model submenu — flat via `models`;
 * - the dream selector — provider-grouped via `groups`.
 * Search box shows only when the total model count exceeds DROPDOWN_SEARCH_THRESHOLD;
 * filtering is client-side, case-insensitive on label/id, and spans all groups.
 */
export const RuntimeSelectorModelList: React.FC<{
  models?: RuntimeSelectorModel[];
  groups?: RuntimeSelectorModelGroup[];
  currentModelId?: string | null;
  disabled?: boolean;
  onOpenSettings?: () => void;
  onSelect: (modelId: string) => void;
}> = ({ models, groups, currentModelId, disabled = false, onSelect, onOpenSettings }) => {
  const { t } = useTranslation();
  const [query, setQuery] = useState('');

  const totalCount = groups ? groups.reduce((sum, group) => sum + group.models.length, 0) : (models?.length ?? 0);
  const showSearch = totalCount > DROPDOWN_SEARCH_THRESHOLD;
  const keyword = query.trim().toLowerCase();

  const filteredModels = useMemo(() => {
    if (!models) return [];
    if (!keyword) return models;
    return models.filter((model) => matchesModelQuery(model, keyword));
  }, [models, keyword]);

  const filteredGroups = useMemo(() => {
    if (!groups) return [];
    return groups
      .map((group) => ({
        ...group,
        models: keyword ? group.models.filter((m) => matchesModelQuery(m, keyword)) : group.models,
      }))
      .filter((group) => group.models.length > 0);
  }, [groups, keyword]);

  const renderRow = (model: RuntimeSelectorModel) => (
    <Menu.Item
      key={model.id}
      className={model.id === currentModelId ? 'bg-2!' : ''}
      onClick={() => {
        if (!disabled) onSelect(model.id);
      }}
    >
      <RuntimeSelectorCheckedItem
        selected={model.id === currentModelId}
        description={model.description}
        trailing={<ModelKindTag kind={model.kind} inferred={model.inferred} />}
      >
        {model.label || model.id}
      </RuntimeSelectorCheckedItem>
    </Menu.Item>
  );

  const isEmpty = groups ? filteredGroups.length === 0 : filteredModels.length === 0;

  // Layout: a fixed (non-scrolling) search box on top, and a single scroll
  // container below for the list (`.dropdown-search-scroll`). The host Arco popup's
  // own scroll/height cap is disabled via a CSS override keyed off
  // `:has(.dropdown-search-scroll)`, so there is exactly one scrollbar — this one.
  // The search box lives outside it, so it never moves or leaves a gap, and
  // provider group titles pin to the top of the scroll container cleanly.
  return (
    <>
      {showSearch || onOpenSettings ? (
        <div className='flex items-center gap-6px px-6px pt-4px pb-6px' style={{ background: 'var(--color-bg-popup)' }}>
          {showSearch && (
            <div className='flex-1 min-w-0'>
              <DreamInlineSearchInput
                value={query}
                onChange={setQuery}
                placeholder={t('agent.model.searchPlaceholder', { defaultValue: 'Search models' })}
                data-testid='runtime-selector-model-search'
              />
            </div>
          )}
          {onOpenSettings && (
            <button
              type='button'
              className='flex items-center gap-4px shrink-0 h-28px px-6px rounded-8px text-12px text-t-secondary hover:bg-hover hover:text-t-primary bg-transparent border-none cursor-pointer'
              onClick={onOpenSettings}
            >
              <SettingTwo size={15} aria-hidden='true' />
              {t('agent.model.settings')}
            </button>
          )}
        </div>
      ) : null}
      <div className='dropdown-search-scroll max-h-280px overflow-y-auto'>
        {isEmpty ? (
          <div className='px-12px py-10px text-12px text-t-tertiary text-center'>
            {t('agent.model.noResults', { defaultValue: 'No matching models' })}
          </div>
        ) : groups ? (
          filteredGroups.map((group) => (
            <Menu.ItemGroup key={group.key} title={group.title}>
              {group.models.map(renderRow)}
            </Menu.ItemGroup>
          ))
        ) : (
          filteredModels.map(renderRow)
        )}
      </div>
    </>
  );
};
