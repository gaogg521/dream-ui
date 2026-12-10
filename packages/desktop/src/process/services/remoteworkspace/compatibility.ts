export const standardGlibc = {
  'x86_64-unknown-linux-gnu': '2.35',
  'aarch64-unknown-linux-gnu': '2.30',
} as const;

type LinuxTarget = keyof typeof standardGlibc;
const versionPattern = /^\d{1,3}\.\d{1,3}$/;

function versionNumber(version: string): number {
  const [major, minor] = version.split('.').map(Number);
  return major * 1000 + minor;
}

export function suitableGlibc(host: string, minimum: string): boolean {
  return versionPattern.test(minimum) && versionNumber(host) >= versionNumber(minimum);
}

/** A name the host reported about itself: shown as-is, so keep it short and plain. */
function reportedName(value: string | undefined): string | undefined {
  return value && /^[\w.@-]{1,64}$/.test(value) ? value : undefined;
}

export function parseRuntime(output: string): {
  target: LinuxTarget;
  glibc?: string;
  distribution?: string;
  hostname?: string;
  user?: string;
  deviceId?: string;
  installed: string[];
} {
  const [target, libc, osRelease, hostname, user, deviceId, ...installed] = output.split(/\r?\n/);
  if (target !== 'x86_64-unknown-linux-gnu' && target !== 'aarch64-unknown-linux-gnu') {
    throw new Error('Unsupported remote target');
  }
  const glibc = /^glibc (\d{1,3}\.\d{1,3})(?:\.\d{1,3})?$/.exec(libc)?.[1];
  const distribution = /^[a-z0-9_-]{1,32}:[a-z0-9._-]{0,32}$/i.test(osRelease)
    ? osRelease.replace(/:$/, '')
    : undefined;
  return {
    target,
    glibc,
    distribution,
    hostname: reportedName(hostname),
    user: reportedName(user),
    deviceId: /^[a-f0-9]{32}$/.test(deviceId ?? '') ? deviceId : undefined,
    // A host with no readable machine-id still reports the line, as a blank one.
    installed: installed.filter((name) => name.length > 0),
  };
}

export function newestBaseline(baselines: string[], host: string): string | undefined {
  return baselines
    .filter((baseline) => suitableGlibc(host, baseline))
    .sort((a, b) => versionNumber(b) - versionNumber(a))[0];
}

export type CompatibilityBuild = { glibc: string; checksum: string };

export function selectCompatibilityBuild(
  catalog: string,
  version: string,
  target: LinuxTarget,
  host: string
): CompatibilityBuild | undefined {
  const prefix = 'dreamcore-' + version + '-' + target + '-glibc-';
  const checksums = new Map<string, string>();
  for (const line of catalog.split(/\r?\n/)) {
    const [checksum, filename] = line.trim().split(/\s+/);
    if (!/^[a-f0-9]{64}$/.test(checksum) || !filename?.startsWith(prefix) || !filename.endsWith('.tar.gz')) continue;
    const glibc = filename.slice(prefix.length, -'.tar.gz'.length);
    if (checksums.has(glibc)) throw new Error('Duplicate Dream Core compatibility asset');
    checksums.set(glibc, checksum);
  }
  const glibc = newestBaseline([...checksums.keys()], host);
  const checksum = glibc && checksums.get(glibc);
  return glibc && checksum ? { glibc, checksum } : undefined;
}
