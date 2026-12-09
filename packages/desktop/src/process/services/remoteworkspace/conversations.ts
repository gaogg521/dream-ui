import { posix as path } from 'node:path';
import type { RemoteWorkspaceConversation } from '@/common/types/remoteWorkspace';

type Row = {
  id: string;
  name?: string;
  project_id?: string;
  created_at?: number;
  modified_at?: number;
  extra?: {
    workspace?: string;
    sidebar_project_workspace?: string;
    is_health_check?: boolean;
    team_id?: string;
    teamId?: string;
  };
};

type List = { items: Row[]; has_more: boolean };
type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

function normalize(directory: string | undefined) {
  if (typeof directory !== 'string' || !directory.startsWith('/')) return undefined;
  return path.normalize(directory).replace(/\/$/, '') || '/';
}

export async function listProjectConversations(
  fetch: Fetch,
  origin: string,
  directory: string
): Promise<RemoteWorkspaceConversation[]> {
  const signal = AbortSignal.timeout(15_000);
  const get = async <T>(suffix: string): Promise<T> => {
    const result = await fetch(origin + suffix, { credentials: 'include', redirect: 'error', signal });
    if (!result.ok) throw new Error('Remote conversation history unavailable');
    const json = await result.json();
    return (json.data ?? json) as T;
  };
  const rows: Row[] = [];
  const cursors = new Set<string>();
  let cursor: string | undefined;
  do {
    const params = new URLSearchParams({ limit: '1000' });
    if (cursor) params.set('cursor', cursor);
    const page = await get<List>('/api/conversations?' + params);
    rows.push(...page.items);
    cursor = page.has_more ? page.items.at(-1)?.id : undefined;
    if (cursor && cursors.has(cursor)) throw new Error('Remote conversation cursor did not advance');
    if (cursor) cursors.add(cursor);
  } while (cursor);

  const projectDirectory = normalize(directory);
  const paths = new Map<string, string>();
  const candidates = rows.filter(
    ({ id, extra }) => typeof id === 'string' && id && !extra?.is_health_check && !extra?.team_id && !extra?.teamId
  );
  for (const row of candidates) {
    const workspace = normalize(row.extra?.workspace);
    if (row.project_id && workspace) paths.set(row.project_id, workspace);
  }
  const missing = [
    ...new Set(
      candidates
        .filter(
          (row) =>
            !normalize(row.extra?.workspace) &&
            !normalize(row.extra?.sidebar_project_workspace) &&
            row.project_id &&
            !paths.has(row.project_id)
        )
        .map((row) => row.project_id!)
    ),
  ];
  for (let offset = 0; offset < missing.length; offset += 8) {
    await Promise.all(
      missing.slice(offset, offset + 8).map(async (id) => {
        const project = await get<{ explorer?: { entries?: Array<{ role: string; display_path: string }> } }>(
          '/api/projects/' + encodeURIComponent(id)
        ).catch((): undefined => undefined);
        const workspace = normalize(project?.explorer?.entries?.find(({ role }) => role === 'workspace')?.display_path);
        if (workspace) paths.set(id, workspace);
      })
    );
  }

  const visible = new Map<string, RemoteWorkspaceConversation>();
  for (const row of candidates) {
    const workspace =
      normalize(row.extra?.sidebar_project_workspace) ??
      normalize(row.extra?.workspace) ??
      (row.project_id ? paths.get(row.project_id) : undefined);
    if (workspace !== projectDirectory) continue;
    visible.set(row.id, {
      id: row.id,
      title: row.name?.trim() ?? '',
      updatedAt: row.modified_at ?? row.created_at ?? 0,
    });
  }
  return [...visible.values()].sort((a, b) => b.updatedAt - a.updatedAt);
}
