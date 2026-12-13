import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';

const profile = vi.hoisted(() => ({ path: '' }));
vi.mock('electron', () => ({ app: { getPath: () => profile.path, isPackaged: true } }));
vi.mock('@/common/platform', () => ({ configureAppDataProfile: vi.fn() }));
vi.mock('@process/utils/gpuRecovery', () => ({ applyGpuRecoveryFlags: vi.fn() }));
vi.mock('@process/utils/devtoolsCdp', () => ({ resolveDevtoolsCdpPort: () => null }));

afterEach(() => {
  vi.resetModules();
  if (profile.path) rmSync(profile.path, { recursive: true, force: true });
});

it('defaults to five, validates settings and restores the limit without changing the control switch', async () => {
  profile.path = mkdtempSync(join(tmpdir(), 'browser-concurrency-'));
  const config = await import('@process/utils/configureChromium');
  expect(config.getBrowserConcurrency()).toBe(5);
  config.updateCdpConfig({ enabled: false });
  config.updateCdpConfig({ browserConcurrency: 8 });
  expect(config.getBrowserConcurrency()).toBe(8);
  for (const value of [0, 11, 2.5, NaN]) {
    expect(() => config.updateCdpConfig({ browserConcurrency: value })).toThrow();
  }
  vi.resetModules();
  const restored = await import('@process/utils/configureChromium');
  expect(restored.getCdpStatus()).toMatchObject({ browserConcurrency: 8, configEnabled: false });
  writeFileSync(join(profile.path, 'cdp.config.json'), '{"browserConcurrency": 42}');
  vi.resetModules();
  expect((await import('@process/utils/configureChromium')).getBrowserConcurrency()).toBe(5);
});
