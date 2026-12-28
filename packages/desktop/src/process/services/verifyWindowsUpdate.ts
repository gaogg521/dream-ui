/** Windows update validation runs before the installer becomes actionable. */
import { parseDn } from 'builder-util-runtime';
import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
const script = `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$s = Get-AuthenticodeSignature -LiteralPath $env:ONE_UPDATE_FILE
$v = [System.Diagnostics.FileVersionInfo]::GetVersionInfo($env:ONE_UPDATE_FILE)
[pscustomobject]@{product=$v.ProductName; version=$v.ProductVersion; status=$s.Status.ToString(); path=$s.Path; subject=$s.SignerCertificate.Subject} | ConvertTo-Json -Compress
`;

export function matchesPublisher(subject: string, names: string[]): boolean {
  const actual = parseDn(subject);
  return names.some((name) => {
    const expected = parseDn(name);
    return expected.size
      ? [...expected].every(([key, value]) => actual.get(key) === value)
      : !!name && actual.get('CN') === name;
  });
}

export async function verifyWindowsUpdate(
  names: string[],
  file: string,
  expectedVersion?: string
): Promise<string | null> {
  try {
    const env = { ...process.env, ONE_UPDATE_FILE: file };
    for (const key of Object.keys(env)) {
      if (key.toLowerCase() === 'psmodulepath') Reflect.deleteProperty(env, key);
    }
    const exe = path.join(
      process.env.SystemRoot || 'C:\\Windows',
      'System32',
      'WindowsPowerShell',
      'v1.0',
      'powershell.exe'
    );
    const { stdout, stderr } = await run(exe, ['-NoProfile', '-NonInteractive', '-Command', script], {
      env,
      windowsHide: true,
      timeout: 120000,
      encoding: 'utf8',
    });
    const result = JSON.parse(stdout.trim());
    if (
      !stderr.trim() &&
      result.status === 'Valid' &&
      (!expectedVersion || (result.product === 'One Work' && result.version === expectedVersion)) &&
      path.normalize(result.path) === path.normalize(file) &&
      typeof result.subject === 'string' &&
      matchesPublisher(result.subject, names)
    )
      return null;
    return 'UPDATE_SIGNATURE_FAILED: invalid signature, path or publisher';
  } catch (error) {
    console.error('[update] Authenticode check failed', error);
    return 'UPDATE_SIGNATURE_FAILED: verification unavailable';
  }
}
