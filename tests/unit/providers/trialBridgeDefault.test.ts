/**
 * @license
 * Copyright 2026 One Work
 * SPDX-License-Identifier: Apache-2.0
 */

import { describe, expect, it, vi } from 'vitest';
import type { IProvider } from '@/common/config/storage';

vi.mock('@/common/adapter/ipcBridge', () => ({ codexBridge: {}, claudeBridge: {} }));
vi.mock('@/common/adapter/enterpriseMode', () => ({ isEnterpriseRemoteActive: () => false }));
vi.mock('@/renderer/hooks/agent/useModelProviderList', () => ({ fetchProviders: vi.fn() }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

import {
  applyTrialBridgeDefaults,
  pickBridgeTarget,
  type BridgeConfigApi,
  type BridgeConfigSnapshot,
} from '@/renderer/hooks/agent/useTrialBridgeDefault';

const TRIAL_ID = 'trial-openrouter';

function provider(id: string, models: string[], extra: Partial<IProvider> = {}): IProvider {
  return {
    id,
    platform: 'custom',
    name: id,
    base_url: 'https://x',
    api_key: 'k',
    models,
    enabled: true,
    ...extra,
  } as IProvider;
}

function bridgeApi(initial: BridgeConfigSnapshot) {
  let state = { ...initial };
  const setConfig = vi.fn(async (params: { enabled: boolean; provider_id: string | null; model: string | null }) => {
    state = { ...params, configured: true };
    return state;
  });
  const api: BridgeConfigApi = { getConfig: async () => ({ ...state }), setConfig };
  return { api, setConfig, read: () => state };
}

const UNCONFIGURED: BridgeConfigSnapshot = { enabled: false, provider_id: null, model: null, configured: false };

describe('pickBridgeTarget', () => {
  it('prefers a model the user added over the trial model', () => {
    const target = pickBridgeTarget([provider(TRIAL_ID, ['openrouter/free']), provider('my-openai', ['gpt-x'])]);
    expect(target).toEqual({ provider_id: 'my-openai', model: 'gpt-x' });
  });

  it('falls back to the trial free model when the user has nothing usable', () => {
    const target = pickBridgeTarget([provider(TRIAL_ID, ['other', 'openrouter/free'])]);
    expect(target).toEqual({ provider_id: TRIAL_ID, model: 'openrouter/free' });
  });

  it('skips disabled providers and disabled models', () => {
    const target = pickBridgeTarget([
      provider('off', ['a'], { enabled: false }),
      provider('partly', ['b', 'c'], { model_enabled: { b: false } }),
    ]);
    expect(target).toEqual({ provider_id: 'partly', model: 'c' });
  });

  it('returns null when no usable model exists anywhere', () => {
    expect(pickBridgeTarget([])).toBeNull();
  });
});

describe('applyTrialBridgeDefaults', () => {
  it('claims the trial at startup when it is not held yet', async () => {
    const claimTrial = vi.fn(async () => ({
      outcome: 'claimed' as const,
      provider: provider(TRIAL_ID, ['openrouter/free']),
    }));
    const codex = bridgeApi(UNCONFIGURED);
    const claude = bridgeApi(UNCONFIGURED);

    await applyTrialBridgeDefaults({ listProviders: async () => [], claimTrial, codex: codex.api, claude: claude.api });

    expect(claimTrial).toHaveBeenCalledTimes(1);
    expect(codex.read()).toEqual({ enabled: true, provider_id: TRIAL_ID, model: 'openrouter/free', configured: true });
    expect(claude.read()).toEqual({ enabled: true, provider_id: TRIAL_ID, model: 'openrouter/free', configured: true });
  });

  it('does not claim again when the trial is already held', async () => {
    const claimTrial = vi.fn();
    const codex = bridgeApi(UNCONFIGURED);
    const claude = bridgeApi(UNCONFIGURED);

    await applyTrialBridgeDefaults({
      listProviders: async () => [provider(TRIAL_ID, ['openrouter/free'])],
      claimTrial,
      codex: codex.api,
      claude: claude.api,
    });

    expect(claimTrial).not.toHaveBeenCalled();
  });

  it('points the bridges at the user model, not the trial, when the user has their own', async () => {
    const codex = bridgeApi(UNCONFIGURED);
    const claude = bridgeApi(UNCONFIGURED);

    await applyTrialBridgeDefaults({
      listProviders: async () => [provider(TRIAL_ID, ['openrouter/free']), provider('my-openai', ['gpt-x'])],
      claimTrial: vi.fn(),
      codex: codex.api,
      claude: claude.api,
    });

    expect(codex.read()).toMatchObject({ provider_id: 'my-openai', model: 'gpt-x' });
    expect(claude.read()).toMatchObject({ provider_id: 'my-openai', model: 'gpt-x' });
  });

  it('switches a bridge off the trial fallback once the user adds their own model', async () => {
    const codex = bridgeApi({ enabled: true, provider_id: TRIAL_ID, model: 'openrouter/free', configured: true });
    const claude = bridgeApi(UNCONFIGURED);

    await applyTrialBridgeDefaults({
      listProviders: async () => [provider(TRIAL_ID, ['openrouter/free']), provider('my-openai', ['gpt-x'])],
      claimTrial: vi.fn(),
      codex: codex.api,
      claude: claude.api,
    });

    expect(codex.read()).toMatchObject({ provider_id: 'my-openai', model: 'gpt-x' });
  });

  it('leaves a bridge alone when the user chose it or switched it off', async () => {
    const userChoice = bridgeApi({ enabled: true, provider_id: 'my-openai', model: 'gpt-y', configured: true });
    const switchedOff = bridgeApi({
      enabled: false,
      provider_id: TRIAL_ID,
      model: 'openrouter/free',
      configured: true,
    });

    await applyTrialBridgeDefaults({
      listProviders: async () => [provider(TRIAL_ID, ['openrouter/free']), provider('my-openai', ['gpt-x'])],
      claimTrial: vi.fn(),
      codex: userChoice.api,
      claude: switchedOff.api,
    });

    expect(userChoice.setConfig).not.toHaveBeenCalled();
    expect(switchedOff.setConfig).not.toHaveBeenCalled();
  });

  it('does nothing when there is no usable model at all', async () => {
    const codex = bridgeApi(UNCONFIGURED);
    const claude = bridgeApi(UNCONFIGURED);

    await applyTrialBridgeDefaults({
      listProviders: async () => [],
      claimTrial: vi.fn(async () => ({ outcome: 'unavailable' as const })),
      codex: codex.api,
      claude: claude.api,
    });

    expect(codex.setConfig).not.toHaveBeenCalled();
    expect(claude.setConfig).not.toHaveBeenCalled();
  });
});
