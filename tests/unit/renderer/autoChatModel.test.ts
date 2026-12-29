import { it, expect } from 'vitest';
import type { IProvider } from '@/common/config/storage';
import { pickChatModel } from '@/renderer/utils/model/autoChatModel';
const provider = {
  id: 'local',
  platform: 'openai',
  name: 'Local',
  base_url: '',
  api_key: '',
  models: ['demo-pro', 'demo-flash', 'demo-standard'],
} as IProvider;
const current = { ...provider, use_model: 'demo-pro' };
const available = (p: IProvider) => p.models;
it.each([
  ['你好', 'demo-flash'],
  ['对比两段代码', 'demo-standard'],
  ['排查并发故障根因', 'demo-pro'],
  ['继续', 'demo-pro'],
  ['x'.repeat(1300), 'demo-pro'],
])('routes %s', (text, expected) => {
  expect(pickChatModel([provider], available, current, text, [])?.name).toBe(expected);
});
it('filters disabled, unusable, trial, enterprise and non-chat candidates', () => {
  const disabled = { ...provider, model_enabled: { 'demo-flash': false } };
  const extra = [
    { enabled: false },
    { key_status: 'unrecoverable' },
    { id: 'trial-baoyun' },
    { managed_by: 'enterprise' },
    { model_settings: { 'demo-flash': { model_kind: 'video' } } },
  ];
  const providers = extra.map((fields, i) => ({
    ...provider,
    id: String(i),
    models: ['demo-flash'],
    ...fields,
  })) as IProvider[];
  expect(pickChatModel([...providers, disabled], available, current, 'hello', [])?.name).toBe('demo-standard');
});
it('prefers explicit vision and respects image-input opt-out', () => {
  const vision = {
    ...provider,
    model_settings: { 'demo-pro': { image_input: 'supported' }, 'demo-flash': { image_input: 'unsupported' } },
  } as IProvider;
  expect(pickChatModel([vision], available, current, '看图', [{ kind: 'upload', path: 'a.png' }])?.name).toBe(
    'demo-pro'
  );
});
it('returns only concrete enabled models or no match', () => {
  expect(pickChatModel([], available, current, 'hello', [])).toBeUndefined();
  expect(pickChatModel([{ ...provider, models: ['only'] }], available, current, '继续', [])?.name).toBe('only');
});

it('passes ranked alternates without credentials', () => {
  expect(pickChatModel([provider], available, current, 'hello', [])?.fallback).toEqual({
    providerId: 'local',
    providerName: 'Local',
    primaryProviderName: 'Local',
    currentProviderOnly: false,
    model: 'demo-standard',
    remaining: [{ providerId: 'local', providerName: 'Local', model: 'demo-pro' }],
  });
  expect(pickChatModel([{ ...provider, models: ['only'] }], available, current, 'hello', [])?.fallback).toBeUndefined();
});

it('visits new providers first, then rotates and exhausts distinct pairs', () => {
  const b = { ...provider, id: 'b', name: 'B', models: ['b-pro', 'b-pro', 'b-lite'], api_key: 'secret' };
  const c = { ...provider, id: 'c', name: 'C', models: ['c-standard'] };
  const choice = pickChatModel([provider, b, c], available, current, '继续', [], false)!;
  const f = choice.fallback!;
  expect([f, ...f.remaining].map((x) => x.providerId)).toEqual(['b', 'c', 'local', 'b', 'local']);
  expect(JSON.stringify(f)).not.toContain('secret');
});
it('restricts both selection and failover even if another provider scores higher', () => {
  const b = { ...provider, id: 'b', models: ['b-flash'] };
  const a = { ...provider, models: ['demo-pro', 'demo-standard'] };
  const choice = pickChatModel([a, b], available, current, 'hi', [], true)!;
  expect(choice.provider.id).toBe('local');
  expect(choice.fallback).toMatchObject({ providerId: 'local', currentProviderOnly: true, remaining: [] });
  expect(pickChatModel([b], available, current, 'hi', [], true)).toBeUndefined();
});
