import { randomUUID, createHash } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';

export type RemoteTarget = { port: number; cookie: string; csrf: string };
export type RemoteProjects = (id: string) => Promise<
  | {
      directory: string;
      target: string;
      resolve: () => Promise<RemoteTarget | undefined>;
    }
  | undefined
>;

function session(cookie?: string) {
  const token = cookie?.match(/(?:^|;\s*)dream-session=([^;]+)/)?.[1];
  return token && createHash('sha256').update(token).digest('hex');
}

export function remoteRouter(connect: RemoteProjects, authenticated: (cookie: string) => Promise<boolean>) {
  const routes = new Map<string, { owner: string; resolve: () => Promise<RemoteTarget | undefined> }>();
  async function resolve(key: string, cookie: string) {
    const route = routes.get(key);
    if (!route || route.owner !== session(cookie) || !(await authenticated(cookie))) return;
    return route.resolve();
  }
  return {
    resolve,
    async open(req: IncomingMessage, res: ServerResponse) {
      const cookie = req.headers.cookie ?? '';
      const owner = session(cookie);
      const id = req.headers['x-one-project'];
      res.setHeader('cache-control', 'no-store');
      if (
        !owner ||
        req.method !== 'POST' ||
        typeof id !== 'string' ||
        !id ||
        id.length > 256 ||
        (req.headers['sec-fetch-site'] && req.headers['sec-fetch-site'] !== 'same-origin') ||
        !(await authenticated(cookie))
      ) {
        res.writeHead(403).end();
        return;
      }
      const project = await connect(id);
      if (!project) {
        res.writeHead(409).end();
        return;
      }
      const key = randomUUID();
      if (routes.size >= 256) routes.delete(routes.keys().next().value!);
      routes.set(key, { owner, resolve: project.resolve });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ key, directory: project.directory, target: project.target }));
    },
  };
}

// Build a fresh handshake. Local cookies, bearer tokens and any additional
// pipelined bytes must never reach a remote machine.
export function remoteHandshake(head: Buffer, target: RemoteTarget) {
  const text = head.toString('latin1');
  const key = text.match(/^sec-websocket-key:\s*([a-z0-9+/]{22}==)\r?$/im)?.[1];
  if (!key || text.indexOf('\r\n\r\n') !== text.length - 4 || !/^upgrade:\s*websocket\r?$/im.test(text)) return;
  return Buffer.from(
    [
      'GET /ws HTTP/1.1',
      'Host: 127.0.0.1:' + target.port,
      'Connection: Upgrade',
      'Upgrade: websocket',
      'Sec-WebSocket-Version: 13',
      'Sec-WebSocket-Key: ' + key,
      'Cookie: ' + target.cookie,
      '',
      '',
    ].join('\r\n'),
    'latin1'
  );
}
