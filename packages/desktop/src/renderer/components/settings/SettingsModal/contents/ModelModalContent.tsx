/**
 * Copyright 2026 One Work
 */

import { useCurrentProviderOnly, setCurrentProviderOnly } from '@/renderer/utils/model/autoChatModel';
import { ENTERPRISE_CONNECTION_CHANGED_EVENT, getEnterpriseConnectionScope } from '@/common/adapter/enterpriseMode';
import { probeModelHealth } from '@/renderer/utils/model/providerHealth';
import { ipcBridge } from '@/common';
import type { IProvider } from '@/common/config/storage';
import ModelKindTag from '@/renderer/components/settings/ModelKindTag';
import {
  inferredModelKinds,
  isChatCapableModel,
  modelKindLabelOf,
  supportsOpenAiApiMode,
} from '@/common/utils/modelCapabilities';
import { Button, Divider, Message, Popconfirm, Collapse, Tag, Switch, Tooltip } from '@arco-design/web-react';
import {
  CheckOne,
  DeleteFour,
  Heartbeat,
  Info,
  Minus,
  Plus,
  PreviewClose,
  PreviewOpen,
  SettingTwo,
  Write,
} from '@icon-park/react';
import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { formatDateTime } from '@/renderer/services/i18n/format';
import AddModelModal from '@/renderer/pages/settings/components/AddModelModal';
import AddPlatformModal from '@/renderer/pages/settings/components/AddPlatformModal';
import { isNewApiPlatform, NEW_API_PROTOCOL_OPTIONS } from '@/renderer/utils/model/modelPlatforms';
import EditModeModal from '@/renderer/pages/settings/components/EditModeModal';
import DreamScrollArea from '@/renderer/components/base/DreamScrollArea';
import TalkToButlerButton from '@/renderer/components/base/TalkToButlerButton';
import { useModelProviderList, useProvidersQuery } from '@/renderer/hooks/agent/useModelProviderList';
import { useTalkToButler } from '@/renderer/hooks/assistant/useTalkToButler';
import { trialVendorOfProviderId } from '@/renderer/hooks/agent/useTrialModelClaim';
import TrialQuotaBadge from '@/renderer/pages/settings/components/TrialQuotaBadge';
import { useSettingsViewMode } from '../settingsViewContext';
import SettingsPageHeader from '@/renderer/pages/settings/components/SettingsPageHeader';
import { consumePendingDeepLink } from '@/renderer/hooks/system/useDeepLink';
import { consumeModelSettingsHighlight } from '@/renderer/hooks/media/mediaSettingsHighlight';
import '../model-provider.css';
import '@/renderer/pages/settings/components/settings.css';

/**
 * 获取协议显示标签颜色
 * Get protocol badge color
 */
const getProtocolColor = (protocol: string): string => {
  switch (protocol) {
    case 'gemini':
      return 'blue';
    case 'anthropic':
      return 'orange';
    case 'openai':
    default:
      return 'green';
  }
};

/**
 * 获取协议显示名称
 * Get protocol display name
 */
const getProtocolLabel = (protocol: string): string => {
  return NEW_API_PROTOCOL_OPTIONS.find((p) => p.value === protocol)?.label || 'OpenAI';
};

/**
 * 获取下一个协议（循环切换）
 * Get next protocol (cycle through options)
 */
const getNextProtocol = (current: string): string => {
  const idx = NEW_API_PROTOCOL_OPTIONS.findIndex((p) => p.value === current);
  const nextIdx = (idx + 1) % NEW_API_PROTOCOL_OPTIONS.length;
  return NEW_API_PROTOCOL_OPTIONS[nextIdx].value;
};

// Calculate API Key count
const getApiKeyCount = (api_key: string): number => {
  if (!api_key) return 0;
  return api_key.split(/[,\n]/).filter((k) => k.trim().length > 0).length;
};

/**
 * 获取供应商的启用状态（全选/半选/全不选）
 * Get provider enable state (all/partial/none)
 */
const getProviderState = (platform: IProvider): { checked: boolean; indeterminate: boolean } => {
  if (!platform.model_enabled) {
    // 没有 model_enabled 记录，默认全部启用
    return { checked: true, indeterminate: false };
  }

  const models = platform.models ?? [];
  const enabledCount = models.filter((model) => platform.model_enabled?.[model] !== false).length;
  const totalCount = models.length;

  if (enabledCount === 0) {
    return { checked: false, indeterminate: false }; // 全不选
  } else if (enabledCount === totalCount) {
    return { checked: true, indeterminate: false }; // 全选
  } else {
    return { checked: true, indeterminate: true }; // 半选（有模型开启，显示为开启状态）
  }
};

/**
 * 检查模型是否启用
 * Check if model is enabled
 */
const isModelEnabled = (platform: IProvider, model: string): boolean => {
  if (!platform.model_enabled) return true; // 默认启用
  return platform.model_enabled[model] !== false;
};

const ModelModalContent: React.FC = () => {
  const { t, i18n } = useTranslation();
  const restricted = useCurrentProviderOnly();
  const zh = i18n?.language?.startsWith('zh') ?? false;
  const scopeLabel = zh ? 'Auto · 限制当前供应商' : 'Auto · Limit to current provider';
  const viewMode = useSettingsViewMode();
  const isPageMode = viewMode === 'page';
  const [collapseKey, setCollapseKey] = useState<Record<string, boolean>>({});
  const [healthCheckLoading, setHealthCheckLoading] = useState<Record<string, boolean>>({});
  const [enterpriseHealth, setEnterpriseHealth] = useState<
    Record<string, NonNullable<IProvider['model_health']>[string]>
  >({});
  const healthScopeRef = useRef(0);
  useEffect(() => {
    const reset = () => {
      healthScopeRef.current += 1;
      setEnterpriseHealth({});
      setHealthCheckLoading({});
    };
    window.addEventListener(ENTERPRISE_CONNECTION_CHANGED_EVENT, reset);
    return () => {
      healthScopeRef.current += 1;
      window.removeEventListener(ENTERPRISE_CONNECTION_CHANGED_EVENT, reset);
    };
  }, []);
  const { data, mutate } = useProvidersQuery();
  const { providers: chatProviders } = useModelProviderList();
  const talkToButler = useTalkToButler();
  const [message, messageContext] = Message.useMessage();

  /**
   * Create when the provider id is new, update otherwise.
   * The caller is expected to have mutated the id-bearing record already.
   */
  const persistPlatform = async (platform: IProvider): Promise<void> => {
    const existing = (data || []).some((item) => item.id === platform.id);
    if (existing) {
      const { id, ...body } = platform;
      await ipcBridge.mode.updateProvider.invoke({ id, ...body });
    } else {
      await ipcBridge.mode.createProvider.invoke(platform);
    }
  };

  const updatePlatform = (platform: IProvider, success: () => void) => {
    const existing = (data || []).find((item) => item.id === platform.id);
    const nextArray = existing
      ? (data || []).map((item) => (item.id === platform.id ? { ...item, ...platform } : item))
      : [...(data || []), platform];

    // Optimistic update
    void mutate(nextArray, false);

    persistPlatform(platform)
      .then(() => {
        void mutate();
        success();
      })
      .catch((error) => {
        void mutate();
        console.error('Failed to save provider:', error);
        // 409 Conflict — duplicate id (rare pre-launch); different toast
        const msg = error instanceof Error ? error.message : String(error);
        if (msg.includes('409')) {
          message.error(t('settings.providerIdConflict', { defaultValue: 'Provider id already exists, retry.' }));
        } else {
          message.error(t('settings.saveModelConfigFailed'));
        }
      });
  };

  const removePlatform = (id: string) => {
    const nextArray = (data ?? []).filter((item: IProvider) => item.id !== id);
    void mutate(nextArray, false);
    ipcBridge.mode.deleteProvider
      .invoke({ id })
      .then(() => {
        void mutate();
      })
      .catch((error) => {
        void mutate();
        console.error('Failed to delete provider:', error);
        message.error(t('settings.saveModelConfigFailed'));
      });
  };

  // 切换供应商启用状态（全选 ↔ 全不选）
  const toggleProviderEnabled = (platform: IProvider) => {
    const { checked } = getProviderState(platform);
    const newState = !checked; // 切换状态

    // 批量更新所有模型状态
    const model_enabled: Record<string, boolean> = {};
    (platform.models ?? []).forEach((model) => {
      model_enabled[model] = newState;
    });

    const updated = {
      ...platform,
      model_enabled,
    };
    updatePlatform(updated, () => {});
  };

  // 切换模型启用状态
  const toggleModelEnabled = (platform: IProvider, model: string, enabled: boolean) => {
    const model_enabled = { ...platform.model_enabled };
    model_enabled[model] = enabled;

    const updated = {
      ...platform,
      model_enabled,
    };

    updatePlatform(updated, () => {});
  };

  /**
   * Promote every inferred kind on this provider into a real declaration.
   *
   * Deliberately writes only `model_kind`, leaving any other per-model setting
   * untouched — this is the user agreeing with a reading of the name, not a
   * reset of what they configured. Each one stays individually editable
   * afterwards, which is what makes accepting them in bulk safe.
   */
  const acceptInferredKinds = (platform: IProvider) => {
    const entries = inferredModelKinds(platform);
    if (!entries.length) return;
    const model_settings = { ...platform.model_settings };
    for (const { model, kind } of entries) {
      model_settings[model] = { ...model_settings[model], model_kind: kind };
    }
    updatePlatform({ ...platform, model_settings }, () => {
      Message.success(t('settings.acceptInferredKindsDone', { count: entries.length }));
    });
  };

  const performHealthCheck = async (platform: IProvider, modelName: string) => {
    const loadingKey = `${platform.id}-${modelName}`;
    const scope = healthScopeRef.current;
    const connection = getEnterpriseConnectionScope();
    const isCurrent = () => healthScopeRef.current === scope && getEnterpriseConnectionScope() === connection;
    setHealthCheckLoading((prev) => ({ ...prev, [loadingKey]: true }));

    try {
      await probeModelHealth(
        platform,
        modelName,
        (health) => {
          if (platform.managed_by === 'enterprise') {
            const key = JSON.stringify([platform.id, modelName]);
            setEnterpriseHealth((prev) => ({ ...prev, [key]: health }));
          }
          if (health.status === 'healthy') {
            message.success(`${platform.name} - ${modelName}: ${t('common.success')} (${health.latency}ms)`);
          } else {
            message.error(`${platform.name} - ${modelName}: ${t('common.failed')} - ${health.error}`);
          }
        },
        isCurrent,
        t('common.unknownError')
      );
      if (isCurrent() && platform.managed_by !== 'enterprise') await mutate();
    } catch (error) {
      if (isCurrent()) {
        console.error('Failed to save health check result:', error);
        message.error(t('settings.saveModelConfigFailed'));
      }
    } finally {
      if (isCurrent()) setHealthCheckLoading((prev) => ({ ...prev, [loadingKey]: false }));
    }
  };

  const clearAllHealthData = () => {
    if (!data) return;
    setEnterpriseHealth({});
    // A company-delivered channel is read-only here (the server refuses the write), so it is skipped
    // rather than failing the whole clear.
    const editable = data.filter((platform: IProvider) => platform.managed_by !== 'enterprise');
    const nextArray: IProvider[] = data.map((platform: IProvider) =>
      platform.managed_by === 'enterprise'
        ? platform
        : { ...platform, model_health: undefined as IProvider['model_health'] }
    );
    void mutate(nextArray, false);

    Promise.all(editable.map((platform) => ipcBridge.mode.updateProvider.invoke({ id: platform.id, model_health: {} })))
      .then(() => {
        void mutate();
        Message.success({
          content: t('settings.healthStatusCleared'),
          duration: 2000,
        });
      })
      .catch((error) => {
        void mutate();
        console.error('Failed to clear health status:', error);
        message.error(t('settings.saveModelConfigFailed'));
      });
  };

  const [addPlatformModalCtrl, addPlatformModalContext] = AddPlatformModal.useModal({
    onSubmit(platform) {
      updatePlatform(platform, () => {
        setCollapseKey((prev) => ({ ...prev, [platform.id]: true }));
        addPlatformModalCtrl.close();
      });
    },
  });

  // Consume pending deep-link data on mount (set by useDeepLink hook before navigation)
  useEffect(() => {
    const pending = consumePendingDeepLink();
    if (pending) {
      addPlatformModalCtrl.open({ deepLinkData: pending });
    }
  }, [addPlatformModalCtrl]);

  // A failed media job card can send the user here to fix a bad
  // media_endpoint choice — expand and scroll to that provider once its data
  // has loaded (see mediaSettingsHighlight.ts).
  useEffect(() => {
    if (!data) return;
    const providerId = consumeModelSettingsHighlight();
    if (!providerId || !data.some((item) => item.id === providerId)) return;
    setCollapseKey((prev) => ({ ...prev, [providerId]: true }));
    requestAnimationFrame(() => {
      document.getElementById(`provider-card-${providerId}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    });
  }, [data]);

  const [addModelModalCtrl, addModelModalContext] = AddModelModal.useModal({
    onSubmit(platform) {
      updatePlatform(platform, () => {
        setCollapseKey((prev) => ({ ...prev, [platform.id]: true }));
        addModelModalCtrl.close();
      });
    },
  });

  const [editModalCtrl, editModalContext] = EditModeModal.useModal({
    onChange(platform) {
      updatePlatform(platform, () => editModalCtrl.close());
    },
  });

  const headerActions = (
    <>
      <Button type='text' size='small' onClick={clearAllHealthData} className='!text-t-secondary hover:!text-t-primary'>
        {t('settings.clearStatus')}
      </Button>
      <TalkToButlerButton
        label={t('settings.addModel')}
        chatLabel={t('settings.talkToButler.addViaChat', { defaultValue: 'Add via chat' })}
        onChat={() => {
          if (!chatProviders.length) {
            Message.warning({ content: t('settings.modelChatRequiresSetup'), duration: 6000 });
            addPlatformModalCtrl.open();
            return;
          }
          void talkToButler({ prompt: t('settings.talkToButler.prompt.addModel') });
        }}
        onManual={() => addPlatformModalCtrl.open()}
        manualLabel={t('settings.talkToButler.addManually', { defaultValue: 'Add manually' })}
        prompt={t('settings.talkToButler.prompt.addModel', {
          defaultValue: 'Help me add a new LLM provider and API key, then set it as the default model.',
        })}
      />
    </>
  );

  const supportNote = (
    <div
      className='rd-8px px-12px py-8px text-12px leading-5 border border-solid'
      style={{
        borderColor: 'rgba(var(--primary-6),0.32)',
        backgroundColor: 'rgba(var(--primary-6),0.08)',
        color: 'rgb(var(--primary-6))',
      }}
    >
      {t('settings.customModelSupportNote')}
    </div>
  );

  return (
    <div
      className={
        isPageMode
          ? 'flex flex-col gap-16px'
          : 'flex flex-col bg-2 rd-16px px-16px md:px-24px lg:px-28px py-16px md:py-18px'
      }
    >
      {messageContext}
      {addPlatformModalContext}
      {editModalContext}
      {addModelModalContext}

      {isPageMode ? (
        <SettingsPageHeader
          data-testid='model-header'
          title={t('settings.model')}
          description={t('settings.modelDescription', {
            defaultValue: 'Configure LLM providers and API keys for use across all assistants.',
          })}
          actions={headerActions}
        />
      ) : (
        /* Modal mode keeps its compact self-contained header. */
        <div className='flex-shrink-0 border-b border-[var(--color-border-2)] pb-12px mb-14px flex flex-col gap-10px'>
          <div className='flex items-center justify-between gap-8px flex-wrap'>
            <div className='text-20px font-600 text-t-primary leading-34px'>{t('settings.model')}</div>
            <div className='flex items-center gap-8px flex-wrap'>{headerActions}</div>
          </div>
          {supportNote}
        </div>
      )}

      <div className='flex items-center justify-between gap-16px mb-16px px-16px py-12px rd-12px bg-fill-2'>
        <div>
          <div className='text-14px font-500 text-t-primary'>{scopeLabel}</div>
          <div className='text-12px text-t-secondary mt-4px'>
            {restricted
              ? zh
                ? '自动选模和故障切换仅使用当前供应商。要更换供应商，请先手动选模型，再开启 Auto。'
                : 'Selection and failover stay within the current provider. Pick a model manually before re-enabling Auto to change providers.'
              : zh
                ? '自动选模和故障切换可使用其他已启用的供应商。对话和附件可能发送给这些供应商。'
                : 'Auto may send messages and attachments to other enabled providers for selection and failover.'}
          </div>
        </div>
        <Switch
          data-testid='auto-provider-scope'
          aria-label={scopeLabel}
          checked={restricted}
          onChange={setCurrentProviderOnly}
        />
      </div>
      {/* Content Area */}
      <DreamScrollArea className='flex-1 min-h-0' disableOverflow={isPageMode}>
        {!data || data.length === 0 ? (
          <div className='flex flex-col items-center justify-center py-40px'>
            <Info theme='outline' size='48' className='text-t-secondary mb-16px' />
            <h3 className='text-16px font-500 text-t-primary mb-8px'>{t('settings.noConfiguredModels')}</h3>
            <p className='text-14px text-t-secondary text-center max-w-400px'>
              {t('settings.needHelpConfigGuide')}
              <a
                href='https://1work.vip/docs-providers.html'
                target='_blank'
                rel='noopener noreferrer'
                className='text-[rgba(var(--primary-6),1)] hover:text-[rgba(var(--primary-5),1)] underline ms-4px'
              >
                {t('settings.configGuide')}
              </a>
              {t('settings.configGuideSuffix')}
            </p>
          </div>
        ) : (
          <div className='space-y-16px'>
            {(data || []).map((platform: IProvider) => {
              const key = platform.id;
              const isExpanded = collapseKey[platform.id] ?? false;
              const managed = platform.managed_by === 'enterprise';
              return (
                <div key={key} id={`provider-card-${platform.id}`}>
                  <Collapse
                    activeKey={isExpanded ? ['image-generation'] : []}
                    onChange={(_, activeKeys) => {
                      const expanded = activeKeys.includes('image-generation');
                      setCollapseKey((prev) => ({ ...prev, [platform.id]: expanded }));
                    }}
                    bordered
                    expandIconPosition='left'
                    className={`[&_.arco-collapse-item]:!border-0 [&_.arco-collapse-item]:!rounded-12px [&_.arco-collapse-item]:!overflow-hidden [&_.arco-collapse-item]:!bg-[var(--color-bg-2)] [&_.arco-collapse-item-header]:!bg-[var(--fill-0)] [&_.arco-collapse-item-header]:!ps-36px [&_.arco-collapse-item-header]:!pe-12px [&_.arco-collapse-item-header]:!py-8px [&_.arco-collapse-item-header]:transition-colors [&_.arco-collapse-item-header]:hover:!bg-[var(--color-bg-2)] [&_.arco-collapse-item-header]:!gap-8px [&_.arco-collapse-item-header-title]:!min-w-0 [&_.arco-collapse-item-header-icon]:!text-2 [&_.arco-collapse-item-header:hover_.arco-collapse-item-header-icon]:!text-1 [&_.arco-collapse-item-content]:!bg-fill-1 [&_.arco-collapse-item-content-box]:!px-10px [&_.arco-collapse-item-content-box]:!py-8px [&_.arco-collapse-item-content]:!border-t [&_.arco-collapse-item-content]:!border-[var(--color-border-2)] ${
                      isExpanded
                        ? '[&_.arco-collapse-item-header]:!rounded-t-12px [&_.arco-collapse-item-header]:!rounded-b-0 [&_.arco-collapse-item-content]:!rounded-b-12px'
                        : '[&_.arco-collapse-item-header]:!rounded-12px'
                    }`}
                  >
                    <Collapse.Item
                      name='image-generation'
                      className='[&_.arco-collapse-item-header-title]:flex-1 group'
                      header={
                        <div className='group flex items-center justify-between w-full min-h-32px gap-8px min-w-0'>
                          {/* Name and its status tags stay together on the left; only the
                              actions group is pushed to the far right. */}
                          <div className='flex items-center gap-8px min-w-0 flex-1'>
                            <span
                              className={`text-14px font-500 truncate min-w-0 transition-colors ${isExpanded ? 'text-t-primary' : 'text-2 group-hover:text-1'}`}
                            >
                              {platform.name}
                            </span>
                            {platform.managed_by === 'enterprise' && (
                              <Tooltip content={t('settings.enterpriseChannelTip')}>
                                <Tag color='arcoblue' size='small' className='shrink-0'>
                                  {t('settings.enterpriseChannel')}
                                </Tag>
                              </Tooltip>
                            )}
                            {platform.key_status === 'unrecoverable' && (
                              <Tooltip content={t('settings.apiKeyUnrecoverableTip')}>
                                <Tag
                                  color='red'
                                  size='small'
                                  className='shrink-0 cursor-pointer'
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    editModalCtrl.open({ data: platform });
                                  }}
                                >
                                  {t('settings.apiKeyUnrecoverable')}
                                </Tag>
                              </Tooltip>
                            )}
                            {(() => {
                              const trialVendor = trialVendorOfProviderId(platform.id);
                              return trialVendor ? <TrialQuotaBadge vendor={trialVendor} /> : null;
                            })()}
                          </div>
                          <div
                            className='flex items-center gap-8px shrink-0'
                            onClick={(e) => {
                              e.stopPropagation();
                            }}
                            onMouseDown={(e) => {
                              e.stopPropagation();
                            }}
                          >
                            <span className='text-12px text-t-secondary whitespace-nowrap hidden md:inline-flex items-center overflow-hidden max-w-0 opacity-0 group-hover:max-w-320px group-hover:opacity-100 transition-all duration-180'>
                              <span
                                className='cursor-pointer hover:text-t-primary transition-colors'
                                onClick={() => setCollapseKey((prev) => ({ ...prev, [platform.id]: !isExpanded }))}
                              >
                                {t('settings.modelCount')}（{(platform.models ?? []).length}）
                              </span>
                              <span className='mx-6px'>|</span>
                              <span
                                className={
                                  managed ? undefined : 'cursor-pointer hover:text-t-primary transition-colors'
                                }
                                onClick={managed ? undefined : () => editModalCtrl.open({ data: platform })}
                              >
                                {t('settings.apiKeyCount')}（{getApiKeyCount(platform.api_key)}）
                              </span>
                            </span>
                            <span className='text-12px text-t-secondary whitespace-nowrap md:hidden'>
                              {(platform.models ?? []).length} / {getApiKeyCount(platform.api_key)}
                            </span>
                            {/* 供应商启用开关 / Provider enable switch */}
                            <Switch
                              className='settings-switch-on'
                              size='small'
                              checked={getProviderState(platform).checked}
                              disabled={managed}
                              onChange={() => toggleProviderEnabled(platform)}
                            />
                            {/* A company-provisioned channel is not this member's
                              to edit: the sync would restore whatever they
                              changed, so offering the buttons would only
                              produce edits that silently revert. The backend
                              refuses these writes too — this just stops the
                              user from being invited to make them.
                              ⚠️ Not rendered at all rather than hidden with a
                              class: `hidden` next to `flex` does nothing, because
                              both are single-class specificity and UnoCSS emits
                              `.flex{display:flex}` after `.hidden{display:none}`.
                              Real-machine CDP caught that — the class was on the
                              element and `display` still computed to `flex`. */}
                            {platform.managed_by !== 'enterprise' && (
                              <div className='flex items-center gap-4px'>
                                {/* Only offered when this provider actually has
                                guesses to settle — a permanently visible button
                                for a list with nothing inferred is a puzzle. */}
                                {inferredModelKinds(platform).length > 0 && (
                                  <Popconfirm
                                    title={t('settings.acceptInferredKindsConfirm', {
                                      count: inferredModelKinds(platform).length,
                                    })}
                                    onOk={() => acceptInferredKinds(platform)}
                                  >
                                    <Tooltip content={t('settings.acceptInferredKinds')}>
                                      <Button
                                        size='mini'
                                        className='model-provider-action-btn !w-28px !h-28px !min-w-28px text-t-secondary hover:text-t-primary'
                                        aria-label={t('settings.acceptInferredKinds')}
                                        data-testid='accept-inferred-kinds'
                                        icon={<CheckOne size='14' />}
                                      />
                                    </Tooltip>
                                  </Popconfirm>
                                )}
                                <Button
                                  size='mini'
                                  className='model-provider-action-btn !w-28px !h-28px !min-w-28px text-t-secondary hover:text-t-primary'
                                  icon={<Plus size='14' />}
                                  onClick={() => addModelModalCtrl.open({ data: platform })}
                                />
                                <Popconfirm
                                  title={t('settings.deleteAllModelConfirm')}
                                  onOk={() => removePlatform(platform.id)}
                                >
                                  <Button
                                    size='mini'
                                    className='model-provider-action-btn !w-28px !h-28px !min-w-28px text-t-secondary hover:text-t-primary'
                                    icon={<Minus size='14' />}
                                  />
                                </Popconfirm>
                                <Button
                                  size='mini'
                                  className='model-provider-action-btn !w-28px !h-28px !min-w-28px text-t-secondary hover:text-t-primary'
                                  icon={<Write size='14' />}
                                  onClick={() => editModalCtrl.open({ data: platform })}
                                />
                              </div>
                            )}
                          </div>
                        </div>
                      }
                    >
                      {(platform.models ?? []).map((model: string, index: number, arr: string[]) => {
                        const isNewApiProvider = isNewApiPlatform(platform.platform);
                        const modelProtocol = platform.model_protocols?.[model] || 'openai';
                        const modelSettings = platform.model_settings?.[model];
                        const modelKindLabel = modelKindLabelOf(platform, model);
                        const imageInput = modelSettings?.image_input ?? 'auto';
                        const showOpenAiApiMode = supportsOpenAiApiMode(platform.platform, modelProtocol);
                        const model_health = managed
                          ? enterpriseHealth[JSON.stringify([platform.id, model])]
                          : platform.model_health?.[model];
                        const healthStatus = model_health?.status || 'unknown';
                        // Health check probes via a chat completion. Form A/C image and
                        // video models have no chat endpoint at all — probing them always
                        // 404s even though the dedicated generation endpoint works fine.
                        const canHealthCheck = isChatCapableModel(platform, model);

                        return (
                          <div key={`${model}:${index}`}>
                            <div className='flex items-center justify-between gap-8px px-8px py-12px transition-colors hover:bg-[var(--fill-0)]'>
                              <div className='flex min-w-0 flex-1 items-center gap-8px'>
                                {/* 健康状态指示器 / Health status indicator */}
                                {healthStatus !== 'unknown' && canHealthCheck && (
                                  <Tooltip
                                    content={
                                      <div>
                                        <div className='flex items-center gap-4px'>
                                          <span>{healthStatus === 'healthy' ? '✅' : '❌'}</span>
                                          <span>
                                            {healthStatus === 'healthy' ? t('common.success') : t('common.failed')}
                                          </span>
                                        </div>
                                        {model_health?.latency && (
                                          <div className='text-12px mt-4px'>
                                            {t('settings.latency')}: {model_health.latency}ms
                                          </div>
                                        )}
                                        {model_health?.error && (
                                          <div className='text-12px mt-4px'>{model_health.error}</div>
                                        )}
                                        {model_health?.last_check && (
                                          <div className='text-12px mt-4px'>
                                            {t('mcp.lastCheck')}: {new Date(model_health.last_check).toLocaleString()}
                                          </div>
                                        )}
                                      </div>
                                    }
                                  >
                                    <div
                                      className={`h-8px w-8px shrink-0 rounded-full ${healthStatus === 'healthy' ? 'bg-green-500' : 'bg-red-500'}`}
                                    />
                                  </Tooltip>
                                )}

                                <span className='min-w-0 truncate text-14px text-t-primary'>{model}</span>
                                {/* Declaration → catalog → a reading of the name. The last of
                                  those renders muted with a "?" so a guess never passes for
                                  a fact, while still leaving the list legible at a glance. */}
                                {/* Clickable here, and only here: this is the one
                                  screen where the kind can actually be changed,
                                  so the tag doubles as the way in. That is what
                                  lets the tag elsewhere state a reading plainly
                                  instead of hedging with a "?". */}
                                <ModelKindTag
                                  {...modelKindLabel}
                                  showUndeclared
                                  onClick={
                                    managed ? undefined : () => addModelModalCtrl.open({ data: platform, model })
                                  }
                                />
                                <span className='flex-1' />

                                {/* New API 协议标签（点击循环切换）/ New API protocol badge (click to cycle) */}
                                {isNewApiProvider && (
                                  <Tag
                                    size='small'
                                    color={getProtocolColor(modelProtocol)}
                                    className={managed ? 'shrink-0' : 'shrink-0 cursor-pointer select-none'}
                                    onClick={
                                      managed
                                        ? undefined
                                        : () => {
                                            const nextProtocol = getNextProtocol(modelProtocol);
                                            const newProtocols = { ...platform.model_protocols };
                                            newProtocols[model] = nextProtocol;
                                            updatePlatform({ ...platform, model_protocols: newProtocols }, () => {});
                                          }
                                    }
                                  >
                                    {getProtocolLabel(modelProtocol)}
                                  </Tag>
                                )}

                                <Tooltip
                                  content={
                                    imageInput === 'supported'
                                      ? t('settings.imageInputSupported')
                                      : imageInput === 'unsupported'
                                        ? t('settings.imageInputUnsupported')
                                        : t('settings.imageInputAuto')
                                  }
                                >
                                  <span
                                    className={`inline-flex h-20px w-20px shrink-0 items-center justify-center ${
                                      imageInput === 'supported' ? 'text-success-6' : 'text-t-secondary'
                                    }`}
                                  >
                                    {imageInput !== 'unsupported' ? (
                                      <PreviewOpen theme='outline' size='15' />
                                    ) : (
                                      <PreviewClose theme='outline' size='15' />
                                    )}
                                  </span>
                                </Tooltip>

                                {showOpenAiApiMode && (
                                  <Tag size='small' className='hidden shrink-0 md:inline-flex'>
                                    {modelSettings?.openai_api_mode === 'responses'
                                      ? t('settings.openAiApiModeResponses')
                                      : modelSettings?.openai_api_mode === 'chat_completions'
                                        ? t('settings.openAiApiModeChatCompletions')
                                        : t('settings.openAiApiModeAuto')}
                                  </Tag>
                                )}

                                {/* 模型启用开关 / Model enable switch */}
                                <Switch
                                  className='shrink-0 settings-switch-on'
                                  size='small'
                                  checked={isModelEnabled(platform, model)}
                                  disabled={managed}
                                  onChange={(checked) => toggleModelEnabled(platform, model, checked)}
                                />
                              </div>

                              <div className='flex items-center gap-6px shrink-0'>
                                <Tooltip content={t('settings.configureModel')}>
                                  <Button
                                    size='mini'
                                    className='!w-28px !h-28px !min-w-28px !bg-[var(--color-bg-1)] text-t-secondary hover:text-t-primary hover:!bg-[var(--fill-0)]'
                                    disabled={managed}
                                    icon={<SettingTwo theme='outline' size='16' />}
                                    onClick={
                                      managed ? undefined : () => addModelModalCtrl.open({ data: platform, model })
                                    }
                                  />
                                </Tooltip>

                                {/* 心跳检测按钮 / Health check button — only for chat-capable
                                    models; Form A/C image and video models have no chat
                                    endpoint to probe. */}
                                {canHealthCheck && (
                                  <Tooltip content={t('settings.healthCheck')}>
                                    <Button
                                      size='mini'
                                      className='!w-28px !h-28px !min-w-28px !bg-[var(--color-bg-1)] text-t-secondary hover:text-t-primary hover:!bg-[var(--fill-0)]'
                                      icon={<Heartbeat theme='outline' size='16' />}
                                      loading={healthCheckLoading[`${platform.id}-${model}`]}
                                      onClick={() => performHealthCheck(platform, model)}
                                    />
                                  </Tooltip>
                                )}

                                {!managed && (
                                  <Popconfirm
                                    title={t('settings.deleteModelConfirm')}
                                    onOk={() => {
                                      const newModels = platform.models.filter((item: string) => item !== model);
                                      // 同时清理模型相关状态，避免删除后重加模型时复用脏状态
                                      // Clean all per-model state to avoid stale state on re-add.
                                      const newProtocols = { ...platform.model_protocols };
                                      const newModelEnabled = { ...platform.model_enabled };
                                      const newModelHealth = { ...platform.model_health };
                                      const newModelSettings = { ...platform.model_settings };
                                      delete newProtocols[model];
                                      delete newModelEnabled[model];
                                      delete newModelHealth[model];
                                      delete newModelSettings[model];

                                      updatePlatform(
                                        {
                                          ...platform,
                                          models: newModels,
                                          model_protocols:
                                            Object.keys(newProtocols).length > 0 ? newProtocols : undefined,
                                          model_enabled:
                                            Object.keys(newModelEnabled).length > 0 ? newModelEnabled : undefined,
                                          model_health:
                                            Object.keys(newModelHealth).length > 0 ? newModelHealth : undefined,
                                          model_settings: newModelSettings,
                                        },
                                        () => {}
                                      );
                                    }}
                                  >
                                    <Button
                                      size='mini'
                                      className='!w-28px !h-28px !min-w-28px !bg-[var(--color-bg-1)] text-t-secondary hover:text-t-primary hover:!bg-[var(--fill-0)]'
                                      icon={<DeleteFour theme='outline' size='18' strokeWidth={2} />}
                                    />
                                  </Popconfirm>
                                )}
                              </div>
                            </div>
                            {index < arr.length - 1 && <Divider className='!my-0 !border-[var(--color-border-2)]/70' />}
                          </div>
                        );
                      })}
                    </Collapse.Item>
                  </Collapse>
                </div>
              );
            })}
          </div>
        )}
      </DreamScrollArea>
    </div>
  );
};

export default ModelModalContent;
