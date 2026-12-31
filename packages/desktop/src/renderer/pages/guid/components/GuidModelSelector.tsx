import { autoGroup, autoId, setAuto, useAuto } from '@/renderer/utils/model/autoChatModel';
/**
 * Copyright 2026 One Work
 */

import type { IProvider, TProviderWithModel } from '@/common/config/storage';
import { modelKindLabelByName, modelKindLabelOf } from '@/common/utils/modelCapabilities';
import { useClaudeBridgeEnabled, useClaudeBridgeModel } from '@/renderer/hooks/agent/useClaudeBridgeStatus';
import { useCodexBridgeEnabled, useCodexBridgeModel } from '@/renderer/hooks/agent/useCodexBridgeStatus';
import { iconColors } from '@/renderer/styles/colors';
import { getModelDisplayLabel } from '@/renderer/utils/model/agentLogo';
import type { AgentRuntimeDerivedOption } from '@/renderer/utils/model/agentRuntimeCatalog';
import type { AcpModelInfo } from '../types';
import { getAvailableModels } from '../utils/modelUtils';
import { Button, Dropdown, Menu, Tooltip } from '@arco-design/web-react';
import { Brain, Down, Plus } from '@icon-park/react';
import React from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import {
  composeRuntimeSelectorLabel,
  getCurrentThoughtLevelLabel,
  RUNTIME_SUBMENU_TRIGGER_PROPS,
  RuntimeSelectorCheckedItem,
  RuntimeSelectorModelList,
  type RuntimeSelectorModelGroup,
  RuntimeSelectorSubMenuTitle,
} from '@/renderer/components/agent/runtimeSelectorOptions';

type GuidModelSelectorProps = {
  autoScope?: string;
  // Gemini model state
  isGeminiMode: boolean;
  modelList: IProvider[];
  current_model: TProviderWithModel | undefined;
  setCurrentModel: (model: TProviderWithModel) => Promise<void>;

  // ACP model state
  currentAcpCachedModelInfo: AcpModelInfo | null;
  selectedAcpModel: string | null;
  setSelectedAcpModel: React.Dispatch<React.SetStateAction<string | null>>;
  thoughtLevelOption?: AgentRuntimeDerivedOption | null;
  onThoughtLevelSelect?: (value: string) => void;
  /** Currently selected agent tab's backend (e.g. 'codex', 'claude') — used
   * to lock this pre-conversation picker the same way `AcpModelSelector`
   * locks the in-conversation one when the matching bridge is enabled. */
  backend?: string;
};

/** Composite id for a provider+model pair, so the shared flat model list can track selection. */
const providerCompositeId = (providerId: string, modelName: string) => `${providerId}::${modelName}`;

const GuidModelSelector: React.FC<GuidModelSelectorProps> = ({
  autoScope,
  isGeminiMode,
  modelList,
  current_model,
  setCurrentModel,
  currentAcpCachedModelInfo,
  selectedAcpModel,
  setSelectedAcpModel,
  thoughtLevelOption,
  onThoughtLevelSelect,
  backend,
}) => {
  const { t, i18n } = useTranslation();
  const automatic = useAuto(autoScope ?? '') && !!autoScope;
  const navigate = useNavigate();
  const defaultModelLabel = t('common.defaultModel');
  const codexBridgeEnabled = useCodexBridgeEnabled();
  const claudeBridgeEnabled = useClaudeBridgeEnabled();
  const codexBridgeModel = useCodexBridgeModel();
  const claudeBridgeModel = useClaudeBridgeModel();
  const isCodexBridgeLocked = backend === 'codex' && codexBridgeEnabled;
  const isClaudeBridgeLocked = backend === 'claude' && claudeBridgeEnabled;
  const isBridgeLocked = isCodexBridgeLocked || isClaudeBridgeLocked;
  const bridgeLockedLabelKey = backend === 'codex' ? 'agent.model.codexBridgeLocked' : 'agent.model.claudeBridgeLocked';
  const bridgeLockedTooltipKey =
    backend === 'codex' ? 'agent.model.codexBridgeLockedTooltip' : 'agent.model.claudeBridgeLockedTooltip';
  // Same staleness fix as AcpModelSelector: prefer the bridge's own
  // configured model over the ACP session's snapshot-at-spawn advertised name.
  const bridgeConfiguredModel = isCodexBridgeLocked
    ? codexBridgeModel
    : isClaudeBridgeLocked
      ? claudeBridgeModel
      : null;

  // 过滤掉被禁用的 provider
  const enabledModelList = React.useMemo(() => {
    return modelList.filter((p) => p.enabled !== false);
  }, [modelList]);

  const geminiSelectedLabel = React.useMemo(() => {
    if (!current_model?.use_model) return '';
    return current_model.use_model;
  }, [current_model?.use_model]);

  const geminiButtonLabel = React.useMemo(() => {
    return getModelDisplayLabel({
      selected_value: current_model?.use_model,
      selectedLabel: geminiSelectedLabel,
      defaultModelLabel,
      fallbackLabel: defaultModelLabel,
    });
  }, [current_model?.use_model, defaultModelLabel, geminiSelectedLabel]);

  // The ACP list comes from the CLI session, not from a provider, so the kind
  // can only be recovered by matching the model name against what the user
  // declared elsewhere — and only when that match is unambiguous.
  const acpModelsWithKind = React.useMemo(
    () =>
      (currentAcpCachedModelInfo?.available_models ?? []).map((model) => ({
        ...model,
        ...modelKindLabelByName(enabledModelList, model.id),
      })),
    [currentAcpCachedModelInfo?.available_models, enabledModelList]
  );

  const acpSelectedLabel = React.useMemo(() => {
    return (
      currentAcpCachedModelInfo?.available_models?.find((m) => m.id === selectedAcpModel)?.label ||
      currentAcpCachedModelInfo?.current_model_label ||
      currentAcpCachedModelInfo?.current_model_id ||
      ''
    );
  }, [
    currentAcpCachedModelInfo?.available_models,
    currentAcpCachedModelInfo?.current_model_id,
    currentAcpCachedModelInfo?.current_model_label,
    selectedAcpModel,
  ]);

  const acpButtonLabel = React.useMemo(() => {
    return getModelDisplayLabel({
      selected_value: selectedAcpModel || currentAcpCachedModelInfo?.current_model_id,
      selectedLabel: acpSelectedLabel,
      defaultModelLabel,
      fallbackLabel: defaultModelLabel,
    });
  }, [acpSelectedLabel, currentAcpCachedModelInfo?.current_model_id, defaultModelLabel, selectedAcpModel]);
  const selectedThoughtLevelValue = thoughtLevelOption?.currentValue || thoughtLevelOption?.options[0]?.value || '';
  const normalizedThoughtLevelOption =
    thoughtLevelOption && thoughtLevelOption.options.length > 0
      ? {
          ...thoughtLevelOption,
          currentValue: selectedThoughtLevelValue || null,
        }
      : null;
  const combinedAcpButtonLabel = composeRuntimeSelectorLabel({
    modelLabel: acpButtonLabel,
    thoughtLevel: normalizedThoughtLevelOption,
  });
  // Same staleness fix as AcpModelSelector: the ACP session's advertised model
  // name is a snapshot from spawn time and can lag the bridge's actual
  // (currently saved) model, so prefer the bridge's own config for the model
  // portion when locked while still composing with the live thought level.
  const lockedCombinedAcpButtonLabel = bridgeConfiguredModel
    ? composeRuntimeSelectorLabel({ modelLabel: bridgeConfiguredModel, thoughtLevel: normalizedThoughtLevelOption })
    : combinedAcpButtonLabel;

  if (isGeminiMode) {
    // Provider-grouped models (e.g. dream). Build groups + a composite-id lookup
    // so the shared model list can search across providers and map back on select.
    const providerModelGroups: RuntimeSelectorModelGroup[] = [];
    const providerModelLookup = new Map<string, { provider: IProvider; modelName: string }>();
    for (const provider of enabledModelList) {
      const available_models = getAvailableModels(provider);
      if (available_models.length === 0) continue;
      providerModelGroups.push({
        key: provider.id,
        title: provider.name,
        models: available_models.map((modelName) => {
          const id = providerCompositeId(provider.id, modelName);
          providerModelLookup.set(id, { provider, modelName });
          return Object.assign({ id, label: modelName }, modelKindLabelOf(provider, modelName));
        }),
      });
    }
    if (autoScope && providerModelGroups.length)
      providerModelGroups.unshift(autoGroup(i18n?.language?.startsWith('zh') ?? false));
    const currentProviderModelId = automatic
      ? autoId
      : current_model
        ? providerCompositeId(current_model.id, current_model.use_model || '')
        : null;
    const addModelItem = (
      <Menu.Item key='add-model' className='text-12px text-t-secondary' onClick={() => navigate('/settings/model')}>
        <Plus theme='outline' size='12' />
        {t('settings.addModel')}
      </Menu.Item>
    );

    return (
      <Dropdown
        trigger='hover'
        droplist={
          <Menu selectedKeys={currentProviderModelId ? [currentProviderModelId] : []}>
            {providerModelGroups.length === 0
              ? [
                  <Menu.Item
                    key='no-models'
                    className='px-12px py-12px text-t-secondary text-14px text-center flex justify-center items-center'
                    disabled
                  >
                    {t('settings.noAvailableModels')}
                  </Menu.Item>,
                  addModelItem,
                ]
              : [
                  <RuntimeSelectorModelList
                    key='model-list'
                    groups={providerModelGroups}
                    onOpenSettings={() => navigate('/settings/model')}
                    currentModelId={currentProviderModelId}
                    onSelect={(id) => {
                      if (autoScope) setAuto(autoScope, id === autoId);
                      if (id === autoId) return;
                      const entry = providerModelLookup.get(id);
                      if (!entry) return;
                      setCurrentModel({ ...entry.provider, use_model: entry.modelName } as TProviderWithModel).catch(
                        (error) => {
                          console.error('Failed to set current model:', error);
                        }
                      );
                    }}
                  />,
                ]}
          </Menu>
        }
      >
        <Button
          className={'sendbox-model-btn guid-config-btn'}
          shape='round'
          size='small'
          data-testid='guid-model-selector'
        >
          <span className='flex items-center gap-6px min-w-0'>
            <Brain theme='outline' size='14' fill={iconColors.secondary} className='shrink-0' />
            <span className='guid-model-label'>{automatic ? 'Auto' : geminiButtonLabel}</span>
            <Down theme='outline' size='12' fill={iconColors.secondary} className='shrink-0' />
          </span>
        </Button>
      </Dropdown>
    );
  }

  // ACP cached model selector
  if (currentAcpCachedModelInfo && currentAcpCachedModelInfo.available_models?.length > 0) {
    if (isBridgeLocked) {
      return (
        <Tooltip content={t(bridgeLockedTooltipKey)} position='top'>
          <Button
            className={'sendbox-model-btn guid-config-btn'}
            shape='round'
            size='small'
            style={{ cursor: 'default' }}
            data-testid='guid-model-selector-bridge-locked'
          >
            <span className='flex items-center gap-6px min-w-0'>
              <Brain theme='outline' size='14' fill={iconColors.secondary} className='shrink-0' />
              <span className='guid-model-label'>
                {lockedCombinedAcpButtonLabel} · {t(bridgeLockedLabelKey)}
              </span>
            </span>
          </Button>
        </Tooltip>
      );
    }

    if (currentAcpCachedModelInfo.available_models.length > 0) {
      const modelListNode = (
        <RuntimeSelectorModelList
          models={acpModelsWithKind}
          currentModelId={selectedAcpModel}
          onSelect={(modelId) => setSelectedAcpModel(modelId)}
        />
      );

      return (
        <Dropdown
          trigger='click'
          droplist={
            <Menu selectedKeys={selectedAcpModel ? [selectedAcpModel] : []}>
              {normalizedThoughtLevelOption ? (
                <>
                  {/* Two-level layout: model row on top, thought-level row below;
                      each expands into a left-side submenu. */}
                  <Menu.SubMenu
                    key='model'
                    triggerProps={RUNTIME_SUBMENU_TRIGGER_PROPS}
                    title={
                      <RuntimeSelectorSubMenuTitle
                        label={t('common.model', { defaultValue: 'Model' })}
                        value={acpButtonLabel}
                      />
                    }
                  >
                    {modelListNode}
                  </Menu.SubMenu>
                  <Menu.SubMenu
                    key='thought-level'
                    triggerProps={RUNTIME_SUBMENU_TRIGGER_PROPS}
                    title={
                      <RuntimeSelectorSubMenuTitle
                        label={t('agent.thoughtLevel.label')}
                        value={getCurrentThoughtLevelLabel(normalizedThoughtLevelOption)}
                      />
                    }
                  >
                    {normalizedThoughtLevelOption.options.map((item) => (
                      <Menu.Item
                        key={item.value}
                        className={item.value === normalizedThoughtLevelOption.currentValue ? '!bg-2' : ''}
                        onClick={() => onThoughtLevelSelect?.(item.value)}
                      >
                        <RuntimeSelectorCheckedItem
                          selected={item.value === normalizedThoughtLevelOption.currentValue}
                          description={item.description}
                        >
                          {item.label}
                        </RuntimeSelectorCheckedItem>
                      </Menu.Item>
                    ))}
                  </Menu.SubMenu>
                </>
              ) : (
                modelListNode
              )}
            </Menu>
          }
        >
          <Button className={'sendbox-model-btn guid-config-btn'} shape='round' size='small'>
            <span className='flex items-center gap-6px min-w-0'>
              <Brain theme='outline' size='14' fill={iconColors.secondary} className='shrink-0' />
              <span className='guid-model-label'>{combinedAcpButtonLabel}</span>
              <Down theme='outline' size='12' fill={iconColors.secondary} className='shrink-0' />
            </span>
          </Button>
        </Dropdown>
      );
    }

    return (
      <Tooltip content={t('conversation.welcome.modelSwitchNotSupported')} position='top'>
        <Button
          className={'sendbox-model-btn guid-config-btn'}
          shape='round'
          size='small'
          style={{ cursor: 'default' }}
        >
          <span className='flex items-center gap-6px min-w-0'>
            <Brain theme='outline' size='14' fill={iconColors.secondary} className='shrink-0' />
            <span className='guid-model-label'>{acpButtonLabel}</span>
          </span>
        </Button>
      </Tooltip>
    );
  }

  // Fallback: no model switching
  return (
    <Tooltip content={t('conversation.welcome.modelSwitchNotSupported')} position='top'>
      <Button className={'sendbox-model-btn guid-config-btn'} shape='round' size='small' style={{ cursor: 'default' }}>
        <span className='flex items-center gap-6px min-w-0'>
          <Brain theme='outline' size='14' fill={iconColors.secondary} className='shrink-0' />
          <span className='guid-model-label'>{defaultModelLabel}</span>
        </span>
      </Button>
    </Tooltip>
  );
};

export default GuidModelSelector;
