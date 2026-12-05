/**
 * Copyright 2026 One Work
 */

import { claudeBridge, codexBridge } from '@/common/adapter/ipcBridge';
import type { IProvider } from '@/common/config/storage';
import { isEnterpriseRemoteActive } from '@/common/adapter/enterpriseMode';
import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { BUILT_IN_FREE_MODEL } from '@/renderer/pages/guid/components/trialOfferVisibility';
import { fetchProviders } from './useModelProviderList';
import {
  claimTrialModel,
  findTrialProvider,
  TRIAL_PROVIDER_ID_BY_VENDOR,
  type TrialClaimResult,
} from './useTrialModelClaim';

/** The bridge-config shape both bridge endpoints return. */
export interface BridgeConfigSnapshot {
  enabled: boolean;
  provider_id: string | null;
  model: string | null;
  configured: boolean;
}

export interface BridgeConfigApi {
  getConfig: () => Promise<BridgeConfigSnapshot>;
  setConfig: (params: { enabled: boolean; provider_id: string | null; model: string | null }) => Promise<unknown>;
}

export interface TrialBridgeDefaultDeps {
  listProviders: () => Promise<IProvider[]>;
  claimTrial: () => Promise<TrialClaimResult>;
  codex: BridgeConfigApi;
  claude: BridgeConfigApi;
}

export interface BridgeTarget {
  provider_id: string;
  model: string;
}

const TRIAL_PROVIDER_ID = TRIAL_PROVIDER_ID_BY_VENDOR.openrouter;

/** First model the user has left enabled on a provider, if any. */
function usableModel(provider: IProvider, preferred?: string): string | undefined {
  const enabled = (model: string) => provider.model_enabled?.[model] !== false;
  if (preferred && provider.models?.includes(preferred) && enabled(preferred)) return preferred;
  return provider.models?.find(enabled);
}

/**
 * The model a bridge should default to.
 *
 * A model the user added themselves always wins. The trial model is only the
 * fallback for a user who has nothing usable of their own.
 */
export function pickBridgeTarget(providers: IProvider[]): BridgeTarget | null {
  const userProvider = providers.find(
    (p) => p.id !== TRIAL_PROVIDER_ID && p.enabled !== false && usableModel(p) !== undefined
  );
  if (userProvider) {
    return { provider_id: userProvider.id, model: usableModel(userProvider)! };
  }

  const trial = findTrialProvider(providers, 'openrouter');
  if (trial && trial.enabled !== false) {
    const model = usableModel(trial, BUILT_IN_FREE_MODEL);
    if (model) return { provider_id: trial.id, model };
  }
  return null;
}

/**
 * Whether a bridge's current setting is one we may rewrite.
 *
 * Never configured: yes. Pointing at the trial fallback and switched on: yes,
 * so a user's own model added later takes over. Anything else the user chose
 * or switched off is theirs to keep.
 */
function isAutoManaged(config: BridgeConfigSnapshot): boolean {
  if (!config.configured) return true;
  return config.enabled && config.provider_id === TRIAL_PROVIDER_ID;
}

async function syncBridge(api: BridgeConfigApi, target: BridgeTarget): Promise<void> {
  const config = await api.getConfig();
  if (!isAutoManaged(config)) return;
  if (config.enabled && config.provider_id === target.provider_id && config.model === target.model) return;
  await api.setConfig({ enabled: true, provider_id: target.provider_id, model: target.model });
}

/**
 * Claims the trial once and points the Codex and Claude bridges at a usable
 * model, so neither agent needs the user to sign in.
 *
 * Failures are swallowed on purpose: a missing broker, a spent allowance or a
 * transient error must not surface at launch. The next launch retries.
 */
export async function applyTrialBridgeDefaults(deps: TrialBridgeDefaultDeps): Promise<void> {
  let providers = await deps.listProviders();

  if (!findTrialProvider(providers, 'openrouter')) {
    const claimed = await deps.claimTrial();
    if (claimed.provider) providers = [...providers, claimed.provider];
  }

  const target = pickBridgeTarget(providers);
  if (!target) return;

  await syncBridge(deps.codex, target);
  await syncBridge(deps.claude, target);
}

/**
 * Runs once per app session. Enterprise-connected installs are skipped: the
 * company governs which providers and models those agents may use.
 */
export function useTrialBridgeDefault(): void {
  const { t } = useTranslation();
  const ranRef = useRef(false);

  useEffect(() => {
    if (ranRef.current) return;
    ranRef.current = true;
    if (isEnterpriseRemoteActive()) return;

    const displayName = t('settings.trialVendor.openrouter.providerName');
    void applyTrialBridgeDefaults({
      listProviders: fetchProviders,
      claimTrial: () => claimTrialModel('openrouter', displayName),
      codex: {
        getConfig: () => codexBridge.getConfig.invoke(),
        setConfig: (params) => codexBridge.setConfig.invoke(params),
      },
      claude: {
        // The Claude bridge reports no `configured` flag. A saved config
        // always names a provider, so a null provider means never configured.
        getConfig: async () => {
          const config = await claudeBridge.getConfig.invoke();
          return { ...config, configured: config.provider_id !== null };
        },
        setConfig: (params) => claudeBridge.setConfig.invoke(params),
      },
    }).catch(() => {
      // Best-effort startup default; see applyTrialBridgeDefaults.
    });
  }, [t]);
}
