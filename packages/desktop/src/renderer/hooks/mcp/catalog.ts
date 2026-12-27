import { getEnterpriseConnectionScope } from '@/common/adapter/enterpriseMode';
import { mcpService } from '@/common/adapter/ipcBridge';
import {
  BUILTIN_IMAGE_GEN_LEGACY_NAMES,
  BUILTIN_IMAGE_GEN_NAME,
  type IMcpServer,
  type IMcpServerTransport,
  type ISessionMcpServer,
} from '@/common/config/storage';
import { getClientBusinessSetting, setClientBusinessSetting } from '@/renderer/services/clientBusinessSettings';

type BackendMcpTransport = Exclude<IMcpServerTransport, { type: 'streamable_http' }>;

type BackendMcpPayload = {
  name: string;
  description?: string;
  transport: BackendMcpTransport;
  original_json: string;
  builtin?: boolean;
};

const isBuiltinServer = (server: IMcpServer) => server.builtin === true;

const normalizeServerName = (name: string) => name.trim().toLowerCase();

const getCatalogServerKey = (server: Pick<IMcpServer, 'id' | 'name' | 'builtin'>) => {
  const normalizedName = normalizeServerName(server.name);
  if (server.builtin === true) {
    return `builtin:${normalizedName || server.id}`;
  }
  return `user:${normalizedName || server.id}`;
};

const dedupeServers = (servers: IMcpServer[]) => {
  const seen = new Set<string>();
  const deduped: IMcpServer[] = [];

  for (const server of servers) {
    const key = getCatalogServerKey(server);
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    deduped.push(server);
  }

  return deduped;
};

const normalizeTransportForBackend = (transport: IMcpServerTransport): BackendMcpTransport => {
  if (transport.type === 'streamable_http') {
    return {
      type: 'http',
      url: transport.url,
      headers: transport.headers,
    };
  }
  return transport;
};

export const toBackendMcpPayload = (
  server: Pick<IMcpServer, 'name' | 'description' | 'transport' | 'original_json' | 'builtin'>
): BackendMcpPayload => ({
  name: server.name,
  description: server.description,
  transport: normalizeTransportForBackend(server.transport),
  original_json: server.original_json || '{}',
  builtin: Boolean(server.builtin),
});

export const toSessionMcpServer = (server: Pick<IMcpServer, 'id' | 'name' | 'transport'>): ISessionMcpServer => ({
  id: server.id,
  name: server.name,
  transport: server.transport,
});

const isBuiltinMediaMcp = (server: Pick<IMcpServer, 'name'>): boolean =>
  server.name === BUILTIN_IMAGE_GEN_NAME || (BUILTIN_IMAGE_GEN_LEGACY_NAMES as readonly string[]).includes(server.name);

/** Keep the session snapshot in sync with the user's media tool setting. */
export const withBuiltinMediaMcp = (
  snapshot: ISessionMcpServer[],
  available: IMcpServer[] | undefined
): ISessionMcpServer[] => {
  const media = available?.find((server) => server.builtin && isBuiltinMediaMcp(server));
  if (!media) return snapshot;
  if (media.enabled === false) return snapshot.filter((entry) => entry.id !== media.id);
  if (snapshot.some((entry) => entry.id === media.id)) return snapshot;
  return [...snapshot, toSessionMcpServer(media)];
};

export const ensureBackendMcpCatalog = async (): Promise<{
  userServers: IMcpServer[];
  builtinServers: IMcpServer[];
  allServers: IMcpServer[];
}> => {
  const localServers = ((await getClientBusinessSetting('mcp.config').catch((): IMcpServer[] => [])) ||
    []) as IMcpServer[];
  const builtinServers = dedupeServers(localServers.filter(isBuiltinServer));
  const userServers = dedupeServers(await mcpService.listServers.invoke());

  const allServers = dedupeServers([...userServers, ...builtinServers]);

  return {
    userServers,
    builtinServers,
    allServers,
  };
};

type EnabledChangeListener = (id: string, enabled: boolean) => void;
const enabledChangeListeners = new Set<EnabledChangeListener>();

export function subscribeMcpEnabledChanges(listener: EnabledChangeListener): () => void {
  enabledChangeListeners.add(listener);
  return () => {
    enabledChangeListeners.delete(listener);
  };
}

const publishEnabledChange = (id: string, enabled: boolean) => {
  for (const listener of enabledChangeListeners) listener(id, enabled);
};

// Serialize updates from switches and scene confirmations in this renderer.
let enabledStateWrite = Promise.resolve();

export function setMcpServersEnabled(ids: readonly string[], enabled: boolean): Promise<void> {
  const scope = getEnterpriseConnectionScope();
  const checkScope = () => {
    if (getEnterpriseConnectionScope() !== scope) throw new Error('MCP_SCOPE_CHANGED');
  };
  const write = enabledStateWrite.then(async () => {
    if (!ids.length) return;
    checkScope();
    const { allServers, userServers } = await ensureBackendMcpCatalog();
    const backendIds = new Set(userServers.map((server) => server.id));
    const targets = [...new Set(ids)].map((id) => {
      const server = allServers.find((entry) => entry.id === id);
      if (!server?.transport) throw new Error('MCP_SERVER_UNAVAILABLE');
      return server;
    });
    const localIds = new Set<string>();

    for (const server of targets) {
      checkScope();
      if (server.enabled === enabled) {
        publishEnabledChange(server.id, enabled);
        continue;
      }
      if (backendIds.has(server.id)) {
        const updated = await mcpService.toggleServer.invoke({ id: server.id });
        checkScope();
        if (updated?.enabled !== enabled) throw new Error('MCP_ENABLE_STATE_NOT_SAVED');
        publishEnabledChange(server.id, enabled);
      } else {
        localIds.add(server.id);
      }
    }

    if (localIds.size === 0) return;
    checkScope();
    const config = await getClientBusinessSetting('mcp.config');
    checkScope();
    if (!config || config.filter((entry) => entry.builtin && localIds.has(entry.id)).length !== localIds.size) {
      throw new Error('MCP_SERVER_UNAVAILABLE');
    }
    await setClientBusinessSetting(
      'mcp.config',
      config.map((entry) => (entry.builtin && localIds.has(entry.id) ? { ...entry, enabled } : entry))
    );
    checkScope();
    for (const id of localIds) publishEnabledChange(id, enabled);
  });
  enabledStateWrite = write.catch(() => {});
  return write;
}

/** Providers can be added after the desktop bootstrap has already run. */
export async function enableConfiguredMediaTool(): Promise<void> {
  const scope = getEnterpriseConnectionScope();
  const [preference, servers] = await Promise.all([
    getClientBusinessSetting('tools.agentMediaGeneration'),
    mcpService.listServers.invoke(),
  ]);
  if (preference === false || scope !== getEnterpriseConnectionScope()) return;
  const media = servers.find((server) => server.builtin && isBuiltinMediaMcp(server));
  if (media?.enabled === false) await setMcpServersEnabled([media.id], true);
}
