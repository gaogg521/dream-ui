import { localBackendBaseUrl } from '../governanceEndpoint';

/**
 * Fields `POST /api/providers` accepts, which are the same ones `GET /api/providers`
 * returns apart from the read-only `key_status` / `managed_by` / timestamps
 * (dream-core `crates/dream-core-api-types/src/provider.rs`). Copied verbatim so a
 * provider lands on the remote configured exactly as it is here, including the id,
 * which `POST` accepts precisely so a caller can preserve a known one.
 */
const copiedFields = [
  'id',
  'platform',
  'name',
  'base_url',
  'api_key',
  'models',
  'enabled',
  'capabilities',
  'context_limit',
  'model_protocols',
  'model_enabled',
  'model_health',
  'model_settings',
  'bedrock_config',
  'is_full_url',
] as const;

type Provider = Record<string, unknown> & {
  id?: unknown;
  api_key?: unknown;
  key_status?: unknown;
  managed_by?: unknown;
};

/**
 * Whether this provider may be copied to another machine.
 *
 * A company-provisioned channel is deliberately left behind: its `api_key` is a
 * revocable token issued to this client, not a vendor credential, and the remote host
 * is not enrolled in that company. A key that could not be decrypted has no plaintext
 * to copy at all — the row exists but the user has to re-enter it either way.
 */
export function copyableProvider(provider: Provider): boolean {
  return (
    typeof provider.id === 'string' &&
    provider.id.length > 0 &&
    typeof provider.api_key === 'string' &&
    provider.api_key.length > 0 &&
    provider.managed_by === undefined &&
    provider.key_status !== 'unrecoverable'
  );
}

export function providerPayload(provider: Provider): Record<string, unknown> {
  const payload: Record<string, unknown> = {};
  for (const field of copiedFields) {
    if (provider[field] !== undefined) payload[field] = provider[field];
  }
  return payload;
}

/** Providers to create remotely: copyable here, and not already present there. */
export function providersToCopy(local: Provider[], remote: Provider[]): Provider[] {
  const present = new Set(remote.map((provider) => provider.id).filter((id): id is string => typeof id === 'string'));
  return local.filter((provider) => copyableProvider(provider) && !present.has(provider.id as string));
}

async function readProviders(fetcher: () => Promise<Response>): Promise<Provider[]> {
  const response = await fetcher();
  if (!response.ok) throw new Error('providers returned HTTP ' + response.status);
  const body = (await response.json()) as { success?: boolean; data?: unknown };
  return Array.isArray(body.data) ? (body.data as Provider[]) : [];
}

/**
 * Copy this machine's model providers into a newly connected remote workspace.
 *
 * A remote Core is a bare install: it has no providers, so the remote window opens with
 * "no model configured" even though the same person has models set up right here. Only
 * providers the remote does not already have are created, so anything configured over
 * there — by this user or by someone else sharing the host — is left untouched.
 *
 * Never throws: a workspace that is otherwise connected must not fail over this.
 */
export async function syncModelProviders(
  remoteFetch: (url: string, options?: RequestInit) => Promise<Response>,
  origin: string,
  signal: AbortSignal,
  // Creating a provider is a state change, so the Core requires the CSRF token that the
  // login response set as a cookie, echoed back in this header. Without it the copy is
  // rejected with 403 CSRF_INVALID and the remote stays empty.
  csrfToken: string | undefined
): Promise<{ copied: number; skipped: number }> {
  const result = { copied: 0, skipped: 0 };
  try {
    const localBase = localBackendBaseUrl();
    if (!localBase) return result;
    const local = await readProviders(() => fetch(localBase + '/api/providers', { signal }));
    if (local.length === 0) return result;
    const remote = await readProviders(() =>
      remoteFetch(origin + '/api/providers', { credentials: 'include', signal })
    );
    const pending = providersToCopy(local, remote);
    if (pending.length > 0 && !csrfToken) throw new Error('no CSRF token for the remote workspace');
    result.skipped = local.length - pending.length;
    for (const provider of pending) {
      signal.throwIfAborted();
      const response = await remoteFetch(origin + '/api/providers', {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          ...(csrfToken ? { 'x-csrf-token': csrfToken } : {}),
        },
        body: JSON.stringify(providerPayload(provider)),
        signal,
      });
      if (response.ok) result.copied += 1;
      else console.warn('[remote-workspace] copying a model provider returned HTTP %d', response.status);
      await response.body?.cancel();
    }
  } catch (error) {
    console.warn('[remote-workspace] could not copy model providers:', error);
  }
  return result;
}
