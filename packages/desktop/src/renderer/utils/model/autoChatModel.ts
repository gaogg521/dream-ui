import { useSyncExternalStore } from 'react';
import type { IProvider, TProviderWithModel } from '@/common/config/storage';
import { hasSpecificModelCapability, isChatCapableModel } from '@/common/utils/modelCapabilities';
import { chatFileRefPath, type ChatFileRef } from '@/common/types/chatFile';

export const autoId = 'one:auto-chat';
const key = (id: string) => autoId + ':' + id;
export const autoEnabled = (id: string) =>
  typeof window !== 'undefined' && window.localStorage.getItem(key(id)) === '1';
export function setAuto(id: string, value: boolean) {
  if (value) window.localStorage.setItem(key(id), '1');
  else window.localStorage.removeItem(key(id));
  window.dispatchEvent(new Event(autoId));
}
function subscribe(listener: () => void) {
  window.addEventListener(autoId, listener);
  window.addEventListener('storage', listener);
  return () => {
    window.removeEventListener(autoId, listener);
    window.removeEventListener('storage', listener);
  };
}
export const useAuto = (id: string) =>
  useSyncExternalStore(
    subscribe,
    () => autoEnabled(id),
    () => false
  );
const scopeKey = autoId + ':current-provider-only';
export const currentProviderOnly = () =>
  typeof window !== 'undefined' && window.localStorage?.getItem(scopeKey) === '1';
export const useCurrentProviderOnly = () => useSyncExternalStore(subscribe, currentProviderOnly, () => false);
export function setCurrentProviderOnly(value: boolean) {
  if (value) window.localStorage.setItem(scopeKey, '1');
  else window.localStorage.removeItem(scopeKey);
  window.dispatchEvent(new Event(autoId));
}
export const autoGroup = (zh: boolean) => ({
  key: autoId,
  title: zh ? '自动选择' : 'Automatic selection',
  models: [
    {
      id: autoId,
      label: zh ? 'Auto · 按任务复杂度选择' : 'Auto · Match task complexity',
      description: currentProviderOnly()
        ? zh
          ? '仅在当前供应商内选模和故障切换。'
          : 'Selection and failover stay within the current provider.'
        : zh
          ? '每轮可在已启用的模型及服务商之间切换。选择具体模型即可关闭。'
          : 'May switch between enabled providers each turn. Pick a model to turn off.',
    },
  ],
});

function strength(name: string) {
  if (/(?:^|[-_/. ])(?:nano|mini|lite|flash|haiku|fast|turbo|instant|small)(?:[-_/. ]|$)/i.test(name)) return 0;
  if (/(?:^|[-_/. ])(?:pro|opus|reasoner|reasoning|thinking|r1|o[134]|max|ultra|large)(?:[-_/. ]|$)/i.test(name))
    return 2;
  return 1;
}
export function pickChatModel(
  providers: IProvider[],
  available: (p: IProvider) => string[],
  current: TProviderWithModel,
  input: string,
  files: ChatFileRef[],
  restricted = currentProviderOnly()
) {
  const text = input.trim();
  const vision = files.some((f) => /\.(png|jpe?g|webp|gif|bmp|avif)$/i.test(chatFileRefPath(f)));
  const complex =
    files.length >= 3 ||
    text.length >= 1000 ||
    /架构|根因|重构|排查|调试|推导|证明|审计|端到端|深度分析|复杂度|并发|迁移方案|故障|修复|debug|refactor|root cause|architecture|prove\b|investigate|stack trace|\x60{3}/i.test(
      text
    ) ||
    (text.match(/(?:^|\n)\s*\d+[.、)）]|\bthen\b|然后|接着|最后|同时/gi)?.length ?? 0) >= 2;
  const desired = complex
    ? 2
    : text.length > 100 || files.length || /分析|实现|编写|设计|对比|代码|开发|implement|compare|analy[sz]e/i.test(text)
      ? 1
      : 0;
  const managed = providers.find((p) => p.id === current.id)?.managed_by ?? current.managed_by;
  const choices = providers
    .filter(
      (p) =>
        (!restricted || p.id === current.id) &&
        p.managed_by === managed &&
        p.key_status !== 'unrecoverable' &&
        (!p.id.startsWith('trial-') || p.id === current.id) &&
        p.enabled !== false &&
        !p.platform?.includes('gemini-with-google-auth')
    )
    .flatMap((provider) =>
      available(provider)
        .filter(
          (name) =>
            provider.model_enabled?.[name] !== false &&
            isChatCapableModel(provider, name) &&
            !/(?:embedding|rerank|whisper|(?:^|-)tts(?:-|$))/i.test(name)
        )
        .map((name) => {
          const selected = provider.id === current.id && name === current.use_model;
          const image = provider.model_settings?.[name]?.image_input;
          const visionRank =
            image === 'unsupported'
              ? -1
              : image === 'supported' || hasSpecificModelCapability(provider, name, 'vision')
                ? 1
                : 0;
          const tier = strength(name);
          const score =
            (vision ? visionRank * 100 : 0) -
            Math.abs(tier - desired) * 10 +
            (selected ? 2 : provider.id === current.id ? 1 : 0);
          return { provider, name, score, selected, visionRank };
        })
    )
    .filter((c) => !vision || c.visionRank >= 0);
  const ranked = choices.sort((a, b) => b.score - a.score);
  const continuation =
    !files.length && /^(继续|接着|再试一次|好的?|可以|按这个做|continue|go on|retry|yes|ok)[吧啊。.!！ ]*$/i.test(text);
  const first = (continuation && ranked.find((c) => c.selected)) || ranked[0];
  if (!first) return undefined;
  if (managed) return { ...first, fallback: undefined };
  // Keep score order within each provider. Prefer untried providers, then
  // alternate providers whenever possible, exhausting each distinct pair once.
  const pools = new Map<string, Set<string>>();
  const labels = new Map<string, string>();
  for (const { provider, name } of ranked) {
    if (provider.id === first.provider.id && name === first.name) continue;
    if (!pools.has(provider.id)) pools.set(provider.id, new Set());
    pools.get(provider.id)!.add(name);
    labels.set(provider.id, provider.name || provider.id);
  }
  let previous = first.provider.id;
  const tried = new Set([previous]);
  const queue = [];
  while (pools.size) {
    const ids = [...pools.keys()];
    const providerId = ids.find((id) => !tried.has(id)) ?? ids.find((id) => id !== previous) ?? ids[0];
    const models = pools.get(providerId)!;
    const model = models.values().next().value!;
    queue.push({ providerId, model, providerName: labels.get(providerId)! });
    models.delete(model);
    if (!models.size) pools.delete(providerId);
    tried.add(providerId);
    previous = providerId;
  }
  const [backup, ...remaining] = queue;
  return {
    ...first,
    fallback: backup
      ? {
          ...backup,
          remaining,
          primaryProviderName: first.provider.name || first.provider.id,
          currentProviderOnly: restricted,
        }
      : undefined,
  };
}
