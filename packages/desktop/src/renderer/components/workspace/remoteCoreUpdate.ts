import { dreamcoreVersion } from '../../../../../../package.json';

// Only a successful connection records a release. Offline projects may have
// changed since then, so the normal connect probe remains authoritative.
export function remoteCoreUpdate(slot?: string, target = dreamcoreVersion) {
  if (typeof slot !== 'string') return;
  const current = slot.replace(/-glibc-\d+\.\d+$/, '');
  const release = /^v\d+\.\d+\.\d+$/;
  if (!release.test(current) || !release.test(target)) return;
  const installed = current.slice(1).split('.').map(Number);
  const required = target.slice(1).split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    if (installed[i] !== required[i]) return installed[i] < required[i] ? { current, target } : undefined;
  }
}
