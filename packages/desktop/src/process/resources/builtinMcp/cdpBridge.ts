/**
 * Copyright 2026 One Work
 */

/**
 * 单目标 CDP 通道：只把「侧边浏览器那一个 webContents」暴露给 Agent。
 *
 * 替代 Chromium 的 remote-debugging-port。那个开关是应用级的，没有 per-target ACL，
 * 一开就把主窗口（连着 preload 桥）暴露给本机任意进程。这里改成：
 *   - 只绑 127.0.0.1，且必须带口令才能连
 *   - 只服务一个目标，Target.* 由 cdpTargetProtocol 本地应答
 *   - 其余命令透传给 webContents.debugger
 *
 * Single-target CDP bridge: exposes only the in-app browser's webContents to the agent.
 * Replaces Chromium's remote-debugging-port, which is application-wide with no
 * per-target ACL and therefore also exposes the main window and its preload bridge.
 */

import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { randomBytes } from 'node:crypto';
import { WebSocketServer, type WebSocket } from 'ws';
import { webContents, type Debugger, type WebContents } from 'electron';
import {
  SINGLE_SESSION_ID,
  SINGLE_TARGET_ID,
  buildListPayload,
  buildRetargetEvents,
  buildTargetInfo,
  buildVersionPayload,
  decideCdpCommand,
  isAcceptableSessionId,
  isUnknownCdpMethodError,
  sessionIdForGeneration,
  tokensMatch,
  type CdpRequest,
} from './cdpTargetProtocol';
import { getBrowserConcurrency, isAgentControlEnabled } from '@process/utils/configureChromium';

async function withFrameDeadline<T>(command: Promise<T>, guest: WebContents): Promise<T> {
  // A minimized window may have stopped compositing this guest. Ask Electron
  // for one frame without showing the window. Only CDP's own response has
  // the requested clip, encoding and scale, so discard the wake-up frame.
  const wake = setTimeout(() => {
    // The native handle can disappear during teardown. A synchronous throw
    // from capturePage is not caught by a catch on its returned promise.
    void Promise.resolve()
      .then(() => {
        if (isAgentControlEnabled() && !guest.isDestroyed()) {
          return guest.capturePage(undefined, { stayHidden: true });
        }
      })
      .catch(() => {
        // The wake-up is optional. The original CDP command owns the response.
      });
  }, 350);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      command,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error('Screenshot timed out. Restore the One Work window and retry.')),
          15_000
        );
      }),
    ]);
  } finally {
    clearTimeout(wake);
    clearTimeout(timer);
  }
}

const IDLE_MS = 120_000;
const HOST = '127.0.0.1';
const WS_PATH = '/one-cdp';

export type CdpBridgeHandle = {
  port: number;
  token: string;
  /** 侧边浏览器的 webContents id；未附加时为 null。/ null while nothing is attached. */
  attachedWebContentsId: () => number | null;
  attach: (webContentsId: number, owner?: string, active?: boolean) => { ok: true } | { ok: false; reason: string };
  detach: () => void;
  close: () => Promise<void>;
};

type AttachedState = {
  contents: WebContents;
  dbg: Debugger;
  onMessage: (event: unknown, method: string, params: unknown, sessionId: string) => void;
  onDestroyed: () => void;
  /** 读到真实主 frame id 并采用为目标 id 之后 resolve。/ Resolves once the real main frame id is adopted. */
  identityReady: Promise<void>;
};

// Everything Puppeteer can observe (including target announcements and events)
// is private to one conversation, even while another tab is in the foreground.
const createChannel = (requestBrowser: () => void) => {
  let attached: AttachedState | null = null;
  const sockets = new Set<WebSocket>();
  /** 每条连接已经宣布过的会话 id（换页面时据此决定要不要通知它）。/ Session ids announced per connection. */
  const announcedBySocket = new Map<WebSocket, Set<string>>();

  /**
   * 当前对外宣称的目标/会话身份。目标 id 取页面真实的主 frame id（见 cdpTargetProtocol 里
   * buildTargetInfo 的说明）；会话 id 每次换页面换代。
   *
   * The identity currently presented to clients. The target id is the page's real main frame id
   * (see buildTargetInfo in cdpTargetProtocol); the session id changes generation with each page.
   */
  let identity = { targetId: SINGLE_TARGET_ID, sessionId: SINGLE_SESSION_ID };
  let identityGeneration = 0;
  /** 当前身份对应的页面已经销毁，其销毁事件已发出。/ The page behind `identity` is gone and its destruction already announced. */
  let identityDead = false;

  let attachmentPending: Promise<void> | undefined;
  /** 上一条智能体命令的时间，用来划分「一波」操作。/ Time of the last agent command, to delimit bursts. */
  let lastAgentCommandAt = 0;
  const AGENT_BURST_GAP_MS = 30_000;

  const ensureBrowserAttached = async (): Promise<void> => {
    if (attached && !attached.contents.isDestroyed()) return;
    if (!attachmentPending) {
      attachmentPending = (async () => {
        requestBrowser?.();
        const deadline = Date.now() + 10_000;
        let lastRequestAt = Date.now();
        while (Date.now() < deadline && isAgentControlEnabled()) {
          if (attached && !attached.contents.isDestroyed()) return;
          /**
           * 请求是一次性的 void 事件，渲染进程还没订阅（应用刚启动、窗口仍在加载）时就丢了，
           * 之后干等满 10 秒。等待期间每 2 秒重发一次；渲染端处理幂等（已有 tab 只会聚焦，
           * 不会重复创建）。真机复现：dev 刚起窗口时第一条桥命令固定卡 10025ms，紧接着第二条
           * 命令（重新发起请求）立刻成功。
           *
           * The request is a one-shot void event; when the renderer has not subscribed yet (app
           * just launched, window still loading) it is lost and the loop idles the full 10 s.
           * Re-send every 2 s while waiting; the renderer side is idempotent (an existing tab is
           * only focused, never duplicated). Reproduced live: right after dev start the first
           * bridge command hangs exactly 10025 ms while the second — which re-issues the request —
           * succeeds at once.
           */
          if (Date.now() - lastRequestAt >= 2_000) {
            lastRequestAt = Date.now();
            requestBrowser?.();
          }
          await new Promise((resolve) => setTimeout(resolve, 50));
        }
      })().finally(() => {
        attachmentPending = undefined;
      });
    }
    await attachmentPending;
  };

  /**
   * 点击涟漪：Agent 每次通过桥按下鼠标时，在页面里就地画一个短促的高亮圈。
   *
   * 用户不知道"智能体在操作浏览器"的另一半原因是：面板开着，但页面上什么痕迹都
   * 没有 —— 点击发生在 webview 里，主窗口的角标看不见。涟漪直接注入页面自身
   * （Runtime.evaluate），坐标就是 CDP 事件自带的视口坐标，天然精确，任何缩放、
   * 任何 CSP 都不影响（CDP 绕过页面 CSP）。这是纯视觉反馈，失败静默忽略。
   *
   * Click ripple: every time the agent presses the mouse through the bridge, draw a
   * brief highlight ring in the page itself. The other half of "users don't know the
   * agent is driving the browser" is that with the panel open nothing on the page
   * itself shows it — clicks happen inside the webview where the main-window badge
   * can't be seen. The ripple is injected into the page (Runtime.evaluate) at the
   * exact viewport coordinates the CDP event already carries, so zoom and page CSP
   * are irrelevant (CDP bypasses page CSP). Purely visual; failures are ignored.
   */
  const RIPPLE_EXPRESSION = (x: number, y: number) =>
    `(() => { try {
    const d = document; const id = '__one_agent_click__';
    const prev = d.getElementById(id); if (prev) prev.remove();
    const e = d.createElement('div');
    e.id = id;
    e.style.cssText = 'position:fixed;z-index:2147483647;pointer-events:none;width:36px;height:36px;border-radius:50%;margin:-18px 0 0 -18px;left:${x}px;top:${y}px;box-shadow:0 0 0 3px rgba(34,211,238,.9),0 0 14px 5px rgba(34,211,238,.4);';
    (d.body || d.documentElement).appendChild(e);
    const a = e.animate([{transform:'scale(.35)',opacity:.95},{transform:'scale(1.7)',opacity:0}],{duration:600,easing:'ease-out'});
    a.addEventListener('finish', () => e.remove());
    setTimeout(() => e.remove(), 700);
  } catch {} })();`;

  const injectClickRipple = (dbg: Debugger, x: number, y: number): void => {
    dbg.sendCommand('Runtime.evaluate', { expression: RIPPLE_EXPRESSION(x, y), userGesture: true }).catch(() => {
      // Cosmetic only — a page that refuses evaluation (destroyed, crashed) just
      // misses the ripple; the click itself is unaffected.
    });
  };

  const currentTargetInfo = () => {
    if (!attached || attached.contents.isDestroyed()) return buildTargetInfo('', 'about:blank', identity.targetId);
    return buildTargetInfo(attached.contents.getTitle(), attached.contents.getURL(), identity.targetId);
  };

  /**
   * 采用新的目标 id。id 变了（或旧页面已销毁）就换代，并向已经宣布过旧会话的连接发
   * 「旧页面没了、新页面来了」。没宣布过的连接下次问 Target.* 时自然拿到新身份。
   *
   * Adopt a new target id. If it differs (or the old page is gone) the generation advances, and
   * every connection that had announced the old session is told the old page left and a new one
   * arrived. Connections that never announced it get the new identity on their next Target.* call.
   */
  const adoptTargetId = (nextTargetId: string): void => {
    if (nextTargetId === identity.targetId && !identityDead) return;
    const previous = identity;
    const previousAlive = !identityDead;
    identityGeneration += 1;
    identity = { targetId: nextTargetId, sessionId: sessionIdForGeneration(identityGeneration) };
    identityDead = false;
    const info = currentTargetInfo();
    for (const [ws, announced] of announcedBySocket) {
      if (ws.readyState !== ws.OPEN || !announced.has(previous.sessionId)) continue;
      for (const evt of buildRetargetEvents(previous, info, identity.sessionId, previousAlive)) {
        ws.send(JSON.stringify({ method: evt.method, params: evt.params }));
      }
      announced.add(identity.sessionId);
    }
  };

  /** 页面真实主 frame id；读不到时返回 undefined（调用方保持占位 id）。/ The page's real main frame id, if readable. */
  const readMainFrameId = async (dbg: Debugger): Promise<string | undefined> => {
    try {
      const tree = (await dbg.sendCommand('Page.getFrameTree')) as { frameTree?: { frame?: { id?: unknown } } };
      const id = tree?.frameTree?.frame?.id;
      return typeof id === 'string' && id.length > 0 ? id : undefined;
    } catch {
      return undefined;
    }
  };

  const broadcast = (payload: Record<string, unknown>) => {
    const text = JSON.stringify(payload);
    for (const ws of sockets) {
      if (ws.readyState === ws.OPEN) ws.send(text);
    }
  };

  const detachInternal = () => {
    if (!attached) return;
    const { contents, dbg, onMessage, onDestroyed } = attached;
    attached = null;
    try {
      dbg.removeListener('message', onMessage);
      contents.removeListener('destroyed', onDestroyed);
      if (dbg.isAttached()) dbg.detach();
    } catch {
      // 已经销毁/已分离时 Electron 会抛，忽略即可。
      // Electron throws if it is already destroyed or detached; nothing to do.
    }
  };

  /**
   * 附加到指定 webContents。
   *
   * 两道校验都必须报错而不是「尽力而为」：
   *  - getType() 必须是 webview：防止把主窗口（带 preload 桥）交出去，这正是原方案的漏洞。
   *  - debugger.attach() 会和同一个 webContents 上打开的 DevTools 冲突（Electron 限制），
   *    这时给出可读的原因，而不是抛一个原始异常。
   *
   * Both checks must fail loudly rather than degrade:
   *  - getType() must be 'webview', so the main window (with its preload bridge) can never
   *    be handed over — that is precisely the hole in the process-wide approach.
   *  - debugger.attach() conflicts with DevTools open on the same webContents (an Electron
   *    limitation); surface a readable reason instead of a raw throw.
   */
  const attachInternal = (webContentsId: number): { ok: true } | { ok: false; reason: string } => {
    const contents = webContents.fromId(webContentsId);
    if (!contents || contents.isDestroyed()) {
      return { ok: false, reason: `No live webContents with id ${webContentsId}` };
    }

    const type = contents.getType();
    if (type !== 'webview') {
      return {
        ok: false,
        reason: `Refusing to attach to webContents of type "${type}"; only the in-app browser webview may be exposed.`,
      };
    }

    if (attached?.contents.id === webContentsId) return { ok: true };
    detachInternal();

    const dbg = contents.debugger;
    try {
      if (!dbg.isAttached()) dbg.attach('1.3');
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return { ok: false, reason: `Could not attach debugger (DevTools open on this view will block it): ${message}` };
    }

    const onMessage = (_event: unknown, method: string, params: unknown, _sessionId: string) => {
      /**
       * 统一贴上我们那个固定 sessionId 再转发。
       *
       * puppeteer 用 flatten 模式，它靠 sessionId 把事件路由到对应的页面会话；不贴的话
       * 事件会被当成浏览器级的，Page/Runtime 那些事件就丢了。
       *
       * Stamp our fixed sessionId before forwarding. puppeteer runs in flatten mode and
       * routes events to the page session by sessionId; without it these would look
       * browser-level and Page/Runtime events would be dropped.
       */
      broadcast({ method, params: params ?? {}, sessionId: identity.sessionId });
      // 主 frame 的 id 变了（跨进程换页等）：puppeteer 缓存着旧 id，必须按新页面重新宣布。
      // The main frame's id changed (e.g. a cross-process swap): puppeteer caches the old one, so
      // announce the page again under the new id.
      if (method === 'Page.frameNavigated') {
        const frame = (params as { frame?: { id?: unknown; parentId?: unknown } } | undefined)?.frame;
        if (frame && !frame.parentId && typeof frame.id === 'string' && frame.id !== identity.targetId) {
          adoptTargetId(frame.id);
        }
      }
    };

    const onDestroyed = () => {
      const gone = currentTargetInfo();
      const goneSession = identity.sessionId;
      detachInternal();
      broadcast({
        method: 'Target.detachedFromTarget',
        params: { sessionId: goneSession, targetId: gone.targetId },
      });
      broadcast({ method: 'Target.targetDestroyed', params: { targetId: gone.targetId } });
      identityDead = true;
    };

    dbg.on('message', onMessage);
    contents.once('destroyed', onDestroyed);
    // 读真实主 frame id 作为目标 id；Page 域要先启用才能取到 frame 树。
    // Read the real main frame id as the target id; the Page domain must be enabled first.
    const identityReady = (async () => {
      try {
        await dbg.sendCommand('Page.enable');
      } catch {
        // The page may already be enabled by a client; getFrameTree below decides.
      }
      const frameId = await readMainFrameId(dbg);
      if (frameId && attached?.contents.id === contents.id) adoptTargetId(frameId);
    })();
    attached = { contents, dbg, onMessage, onDestroyed, identityReady };
    return { ok: true };
  };

  /**
   * 回包必须带上入站的 sessionId，否则页面级命令会永久挂起。
   *
   * puppeteer 按 sessionId 分发回包（cdp/Connection.js）：带 sessionId 的交给对应
   * CdpSession 的 CallbackRegistry，不带的交给 Connection 自己那一份。而页面级命令是
   * 用 session.send() 发的，callback 只登记在 session 的 registry 里 —— 回包一旦漏掉
   * sessionId 就会被投到 Connection 的 registry，那里查无此 id，
   * CallbackRegistry.resolve/reject 直接静默 return，Promise 永不 settle。
   *
   * 于是一个本该「立刻报错」的命令变成了挂死，最后由 puppeteer 的 protocolTimeout 抛出
   * 「XXX timed out. Increase the 'protocolTimeout' setting」—— 一条把人指向超时设置的
   * 假线索，而真实原因（比如浏览器面板没打开）被彻底吞掉。
   *
   * Replies must echo the inbound sessionId or page-level commands hang forever.
   * puppeteer routes replies by sessionId: with one it goes to that CdpSession's
   * CallbackRegistry, without one to the Connection's own. Page-level commands are sent via
   * session.send(), so the callback lives only in the session registry; a reply missing the
   * sessionId lands in the Connection registry, which has no such id, and
   * CallbackRegistry.resolve/reject silently returns — the promise never settles.
   *
   * An immediate error therefore turns into a hang that surfaces as puppeteer's
   * "... timed out. Increase the 'protocolTimeout' setting", a misleading clue that buries the
   * real cause (e.g. the browser panel was never opened).
   */
  const sendError = (ws: WebSocket, id: number | undefined, message: string, sessionId?: string) => {
    ws.send(JSON.stringify({ id: id ?? 0, error: { code: -32601, message }, sessionId }));
  };

  /**
   * announcedSessions 是**每条连接**的状态，不能提到模块作用域：一条新连接的 puppeteer
   * 手上没有任何会话对象，必须重新收到 attachedToTarget 才能建立；若跨连接共享，第二个
   * 客户端就永远等不到那个事件，browser.pages() 会一直是 0。
   *
   * announcedSessions is PER-CONNECTION state and must not be hoisted to module scope: a freshly
   * connected puppeteer holds no session objects and needs attachedToTarget to build them. Sharing
   * the set across connections would starve the second client of that event, leaving
   * browser.pages() at 0 forever.
   */
  const handleSocketMessage = async (ws: WebSocket, raw: string, announcedSessions: Set<string>) => {
    let req: CdpRequest;
    try {
      req = JSON.parse(raw) as CdpRequest;
    } catch {
      return; // 非 JSON 直接忽略 / ignore non-JSON frames
    }

    const { id, method, params, sessionId } = req;
    if (!method) return;

    if (!isAgentControlEnabled()) {
      /**
       * 用户在设置里关掉了智能体浏览器控制。所有命令（包括伪装层的元命令）一律
       * 拒绝，并且把「去哪里打开」说清楚 —— Agent 看到这条消息还能转告用户。
       *
       * The user turned agent browser control off in settings. Every command
       * (facade metadata included) is refused, with a pointer at where to re-enable
       * it so the agent can relay that to the user.
       */
      sendError(
        ws,
        id,
        'Agent browser control is turned off in One Work settings (Settings → System → Agent browser control). It must be re-enabled by the user; retrying will not succeed until then.',
        sessionId
      );
      return;
    }

    /**
     * 先确保浏览器已附加、真实 frame id 已读到，再决定怎么答。否则 Target.* 会按占位 id 应答，
     * 随后附加完成又改 id，客户端白白经历一次「页面被换掉」。等不到（面板没开）就用占位身份，
     * 页面级命令随后会明确报「未附加」。
     *
     * Make sure the browser is attached and its real frame id read before deciding how to answer.
     * Otherwise Target.* answers with the placeholder id and the id then changes on attach, putting
     * the client through a needless "page replaced". If it never attaches (panel not open) the
     * placeholder identity is used and page-level commands then say plainly it is not attached.
     */
    await ensureBrowserAttached();

    /**
     * 智能体开始新一波浏览器操作时，请界面把面板弹出来。网页视图现在由全局宿主常驻，面板收起时
     * 桥照样挂着它 —— 不再有「没挂上 → 发请求」这一步，于是智能体会在用户看不见的地方操作浏览器。
     * 以「距上次命令超过 30 秒」划分一波：用户在一波操作中途手动收起面板不会被反复弹回，
     * 下一波再弹出。首次挂载时 ensureBrowserAttached 已经发过请求，这里只管已挂载的情况。
     *
     * Ask the UI to surface the panel when the agent starts a new burst of browser work. The
     * webview is now kept alive by the global host, so with the panel collapsed the bridge stays
     * attached — there is no longer an "unattached → request" step, and the agent would drive the
     * browser where the user cannot see it. A burst is "30 s since the last command": a panel the
     * user collapses mid-burst is not fought over, the next burst surfaces it again. The first
     * attach already requested in ensureBrowserAttached; this only covers the already-attached case.
     */
    const now = Date.now();
    if (attached && !attached.contents.isDestroyed() && now - lastAgentCommandAt > AGENT_BURST_GAP_MS) {
      requestBrowser?.();
    }
    lastAgentCommandAt = now;

    if (attached && !attached.contents.isDestroyed()) {
      await Promise.race([attached.identityReady, new Promise<void>((resolve) => setTimeout(resolve, 3000))]);
    }

    // Attachment can take several seconds. The client or the user may
    // have cancelled browser control while this command was waiting.
    if (!sockets.has(ws)) return;
    if (!isAgentControlEnabled()) {
      sendError(ws, id, 'Agent browser control was turned off while attaching.', sessionId);
      return;
    }
    if (!isAcceptableSessionId(sessionId, identity.sessionId)) {
      sendError(ws, id, `Unknown sessionId: ${sessionId}`, sessionId);
      return;
    }

    const decision = decideCdpCommand(req, currentTargetInfo, () => identity.sessionId);

    if (decision.kind === 'error') {
      sendError(ws, id, decision.message, sessionId);
      return;
    }

    if (decision.kind === 'reply' || decision.kind === 'reply-and-emit') {
      const sendReply = () => ws.send(JSON.stringify({ id, result: decision.payload, sessionId }));
      if (decision.kind !== 'reply-and-emit') {
        sendReply();
        return;
      }
      /**
       * 事件相对回包的先后由 `emitFirst` 决定，**不是风格问题**：puppeteer 的
       * TargetManager 只等回包，页面注册却靠事件，顺序反了 `connect()` 就会在页面
       * 注册之前返回。详见 cdpTargetProtocol.ts 里 `emitFirst` 的说明。
       *
       * Whether events precede the reply is decided by `emitFirst` and is NOT cosmetic:
       * puppeteer's TargetManager awaits only the reply while page registration rides on the
       * event, so the wrong order lets `connect()` resolve before the page exists. See the
       * `emitFirst` docs in cdpTargetProtocol.ts.
       */
      const emitAll = () => {
        for (const evt of decision.emit) {
          /**
           * 同一个 sessionId 只宣布一次 attachedToTarget —— 重复宣布会让 puppeteer 换掉
           * 会话对象，把调用方手里的 handle 变成孤儿。
           *
           * puppeteer 的 Connection.onMessage 收到 attachedToTarget 时无条件
           * `new CdpCDPSession(...)` 再 `#sessions.set(sessionId, session)`（cdp/Connection.js）。
           * 它不检查这个 sessionId 是否已经存在，于是第二次宣布会用一个全新对象覆盖旧的，
           * 而新对象带着一份空的 CallbackRegistry。
           *
           * 这正是致命之处：setAutoAttach 已经宣布过一次，attachToTarget 再宣布一次，
           * 调用方（TargetManager / 任何持有 CDPSession 的代码）手上那个 handle 就指向了被
           * 换掉的旧对象。它 send() 出去的命令 id 登记在旧 registry 里，回包却按 sessionId
           * 被路由到新对象的 registry —— 那里查无此 id，resolve/reject 静默 return，
           * Promise 永不 settle，最后以 protocolTimeout 的形式浮现。
           *
           * 真实 Chrome 不会重复宣布已附加的会话，所以这是本伪装层特有的问题。
           *
           * Announce attachedToTarget at most once per sessionId: re-announcing makes puppeteer
           * swap out the session object and orphans handles the caller already holds.
           *
           * On attachedToTarget, puppeteer's Connection.onMessage unconditionally constructs a
           * new CdpCDPSession and does `#sessions.set(sessionId, session)` — it never checks
           * whether that sessionId already exists, so a second announcement replaces the old
           * object with a fresh one carrying an EMPTY CallbackRegistry.
           *
           * That is the fatal part: setAutoAttach already announced once, so announcing again on
           * attachToTarget leaves the caller holding the replaced object. Commands it sends
           * register their id in the old registry, while replies are routed by sessionId into the
           * new object's registry, which has no such id — resolve/reject silently returns and the
           * promise never settles, surfacing later as a protocolTimeout.
           *
           * Real Chrome does not re-announce an already-attached session, so this is specific to
           * this emulation layer.
           */
          if (evt.method === 'Target.attachedToTarget') {
            const announcedId = (evt.params as { sessionId?: string }).sessionId;
            if (typeof announcedId === 'string') {
              if (announcedSessions.has(announcedId)) continue;
              announcedSessions.add(announcedId);
            }
          }
          ws.send(JSON.stringify({ method: evt.method, params: evt.params }));
        }
      };
      if (decision.emitFirst) {
        emitAll();
        sendReply();
      } else {
        sendReply();
        emitAll();
      }
      return;
    }

    // forward (attachment was already awaited above)
    if (!attached || attached.contents.isDestroyed()) {
      /**
       * 说清楚「怎么办」，因为 Agent 侧无法自己修复：attach 只由渲染进程在 webview
       * dom-ready 时上报触发（WebviewHost.tsx），Target.createTarget 又是明确拒绝的。
       * 所以这条消息必须告诉用户去开浏览器面板，否则 Agent 只能反复撞同一面墙。
       *
       * Say what to do about it: the agent cannot fix this itself. Attachment is only
       * triggered by the renderer reporting its webContents id on dom-ready
       * (WebviewHost.tsx), and Target.createTarget is explicitly refused — so this message
       * has to point at opening the browser panel, or the agent just retries into the same wall.
       */
      sendError(
        ws,
        id,
        'The in-app browser is not currently attached. One Work opens the browser panel automatically when the agent needs it — wait a moment and retry the same call. If it still fails, ask the user to open the browser panel.',
        sessionId
      );
      return;
    }

    /**
     * Agent 按下鼠标时先在页面里画涟漪再透传点击。只有经过桥的点击才画 —— 用户
     * 自己的点击不经过桥，所以不会误标。
     *
     * Draw the ripple before forwarding the click. Only bridge-driven clicks pass
     * through here — the user's own clicks never do, so they are never mislabelled.
     */
    if (method === 'Input.dispatchMouseEvent') {
      const mouseParams = (params ?? {}) as { type?: string; x?: number; y?: number };
      if (
        mouseParams.type === 'mousePressed' &&
        typeof mouseParams.x === 'number' &&
        typeof mouseParams.y === 'number'
      ) {
        injectClickRipple(attached.dbg, mouseParams.x, mouseParams.y);
      }
    }

    try {
      const command = attached.dbg.sendCommand(method, params ?? {});
      // A minimized window may stop producing frames. A hung screenshot
      // must not keep the conversation's slot occupied indefinitely.
      const result =
        method === 'Page.captureScreenshot' ? await withFrameDeadline(command, attached.contents) : await command;
      ws.send(JSON.stringify({ id, result: result ?? {}, sessionId }));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      /**
       * 「方法不存在」按空成功应答，而不是把错误回给客户端。
       *
       * 桥对客户端伪装成一个 Chrome，客户端会按它自己认知的协议版本探测域——新版
       * puppeteer 25.10 在页面初始化时固定发 Autofill.enable / Autofill.setAddresses，
       * Electron 的 debugger 没实现这两个域，直接回错会让整个 CdpPage 创建链中途
       * 抛弃，页面永远注册不上，所有页面级工具都报 "No page selected"。真实的
       * 浏览器行为是：旧版本遇到未实现的域只影响该域本身，不会拖垮页面。
       * 所以这里对明确的「方法不存在」类错误回空结果，其他错误照常上报。
       *
       * "Method not found" errors are answered with an empty success instead of the
       * error. The bridge impersonates a Chrome, and clients probe domains per their
       * own protocol version — puppeteer 25.10 unconditionally sends
       * Autofill.enable / Autofill.setAddresses during page setup, the Electron
       * debugger has no Autofill domain, and failing that request aborts the whole
       * CdpPage creation chain: the page never registers and every page-scoped tool
       * reports "No page selected". A real browser treats an unimplemented domain as
       * a per-domain no-op, never as a page-level failure.
       *
       * 只认「方法不存在」这一种形状：CDP 回的是 `'Domain.method' wasn't found`
       * （JSON-RPC -32601）。**绝不能**放宽到裸的 `not found`——
       * `Node with given id not found`、`Target not found`、`Session not found`
       * 都是正常的业务错误，把它们改写成空成功，调用方会以为操作成功了，
       * 比直接报错更难查。见本文件测试「refuses commands it cannot honour
       * instead of pretending they worked」。
       *
       * Matches ONE shape: method-not-found, which CDP reports as
       * `'Domain.method' wasn't found` (JSON-RPC -32601). It must NOT be widened to
       * a bare `not found` — `Node with given id not found`, `Target not found` and
       * `Session not found` are ordinary operational errors, and rewriting those
       * into an empty success tells the caller the operation succeeded, which is
       * strictly harder to debug than the error it replaced.
       */
      if (isUnknownCdpMethodError(message)) {
        ws.send(JSON.stringify({ id, result: {}, sessionId }));
        return;
      }
      ws.send(JSON.stringify({ id, error: { code: -32000, message }, sessionId }));
    }
  };

  let pending = 0;
  let lastUsed = Date.now();
  return {
    currentTargetInfo,
    connected: () => sockets.size > 0,
    attach: attachInternal,
    detach: detachInternal,
    id: () => attached?.contents.id ?? null,
    releasable: () => pending === 0 && (sockets.size === 0 || Date.now() - lastUsed >= IDLE_MS),
    expiresAt: () => lastUsed + IDLE_MS,
    close: () => {
      detachInternal();
      for (const ws of sockets) ws.terminate();
      sockets.clear();
      announcedBySocket.clear();
    },
    connect: (ws: WebSocket) => {
      sockets.add(ws);
      const announced = new Set<string>();
      announcedBySocket.set(ws, announced);
      ws.on('message', (data) => {
        pending++;
        void handleSocketMessage(ws, data.toString(), announced).finally(() => {
          pending--;
          lastUsed = Date.now();
        });
      });
      const remove = () => {
        sockets.delete(ws);
        announcedBySocket.delete(ws);
      };
      ws.on('close', remove);
      ws.on('error', remove);
    },
  };
};

const writeJson = (res: ServerResponse, body: unknown) => {
  const text = JSON.stringify(body);
  res.writeHead(200, { 'Content-Type': 'application/json; charset=UTF-8', 'Content-Length': Buffer.byteLength(text) });
  res.end(text);
};

/**
 * 启动通道。返回 handle 供主进程在浏览器 tab 切换时改附加目标。
 *
 * 口令只加在 WebSocket 段，不加在 HTTP 发现段 —— 这是被实测逼出来的设计：
 * puppeteer 拿 browserURL 后执行 `new URL('/json/version', browserURL)`，绝对路径会
 * 把 query 整段丢掉，所以口令放在 browserURL 的 ?token= 上根本传不到服务端，
 * 只会让 puppeteer 被自己的 403 挡死。
 *
 * 于是分两层：
 *  - HTTP 发现段（/json/version、/json/list）不校验口令，响应里带着含口令的 ws 地址。
 *  - WebSocket 段强制校验口令，所有实际控制都走这里。
 *
 * ⚠️ 威胁模型要说实话：因为发现段不鉴权且会吐出口令，同机同用户的任意进程扫到这个端口后
 * 一个 GET 就能取回口令再连 WS。所以口令的作用是**阻止盲连**（不知道端口/没读过发现段
 * 的连接一律 403），**不是身份证明** —— 它无法证明对端就是我们 spawn 的那个 MCP。
 * 对本机进程而言，真实屏障只有「listen(0) 随机分配的临时端口」这一层。
 *
 * 这与 Chrome 原生 remote-debugging-port 的 /json/version 是同一水平，不是回归；本方案真正
 * 的收益在别处：只暴露侧边浏览器那一个 webview，绝不暴露主窗口（见 attachInternal 的
 * getType() 校验）。把「同用户本机进程」算作可信边界是这里的显式假设。
 *
 * The token guards only the WebSocket leg, not HTTP discovery — a design forced by testing:
 * puppeteer runs `new URL('/json/version', browserURL)`, and an absolute path discards the
 * entire query string, so a token on browserURL never reaches the server and would only make
 * puppeteer trip over its own 403.
 *
 * Hence two tiers:
 *  - HTTP discovery (/json/version, /json/list) is unauthenticated and its response carries
 *    a tokened ws address.
 *  - The WebSocket enforces the token; all actual control flows there.
 *
 * ⚠️ Be honest about the threat model: because discovery is unauthenticated and hands the
 * token out, any process running as the same user can scan this port and retrieve the token
 * with one GET, then connect. The token therefore **prevents blind connections** (anything
 * that has not read discovery gets a 403); it is **not proof of identity** and cannot show
 * the peer is the MCP we spawned. Against local processes the only real barrier is the
 * ephemeral, OS-assigned listen(0) port.
 *
 * This matches Chrome's own remote-debugging-port /json/version and is not a regression. The
 * real gain of this design lies elsewhere: only the in-app browser webview is exposed and the
 * main window never is (see the getType() check in attachInternal). Treating same-user local
 * processes as inside the trust boundary is an explicit assumption here.
 */
export const startCdpBridge = async (
  onBrowserRequested?: (owner?: string) => void,
  onIdle?: (owner: string) => void
): Promise<CdpBridgeHandle> => {
  const legacy = createChannel(() => onBrowserRequested?.());
  const channels = new Map<string, ReturnType<typeof createChannel>>();
  const pages = new Map<string, Set<number>>();
  const owners = new Map<number, string>();
  // A reader opens a short-lived socket per call. Free its slot on
  // disconnect, but keep the parked webview until its actual idle deadline.
  const expiry = new Map<string, number>();
  const collect = () => {
    for (const [owner, channel] of channels) {
      if (!channel.releasable()) continue;
      channels.delete(owner);
      expiry.set(owner, channel.expiresAt());
      channel.close();
    }
    for (const [owner, deadline] of expiry) {
      if (Date.now() < deadline) continue;
      expiry.delete(owner);
      onIdle?.(owner);
    }
  };
  const acquire = (owner: string) => {
    collect();
    // Older Core builds don't identify the conversation. Only use the
    // unambiguous single-owner case, never borrow a scoped debugger.
    if (!owner) {
      if (!channels.size && pages.size === 1 && !legacy.id()) {
        const id = pages.values().next().value?.values().next().value;
        if (id !== undefined) legacy.attach(id);
      }
      return legacy;
    }
    if (legacy.id() && owners.get(legacy.id()!) !== '') legacy.detach();
    const existing = channels.get(owner);
    if (existing) return existing;
    if (channels.size >= getBrowserConcurrency()) return;
    const channel = createChannel(() => onBrowserRequested?.(owner));
    expiry.delete(owner);
    channels.set(owner, channel);
    for (const id of pages.get(owner) ?? []) {
      if (channel.attach(id).ok) break;
    }
    return channel;
  };
  const token = randomBytes(24).toString('hex');

  const httpServer: Server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? '/', `http://${HOST}`);
    const wsUrl = `ws://${HOST}:${port}${WS_PATH}?token=${token}`;
    const info = legacy.currentTargetInfo();

    if (url.pathname === '/json/version') {
      writeJson(res, buildVersionPayload(wsUrl, process.versions.chrome ?? '0.0.0.0'));
      return;
    }
    if (url.pathname === '/json/list' || url.pathname === '/json') {
      writeJson(res, buildListPayload(wsUrl, info.title, info.url, info.targetId));
      return;
    }
    res.writeHead(404).end('not found');
  });

  const wss = new WebSocketServer({ noServer: true });

  httpServer.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url ?? '/', `http://${HOST}`);
    if (url.pathname !== WS_PATH || !tokensMatch(token, url.searchParams.get('token') ?? '')) {
      socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
      socket.destroy();
      return;
    }
    const owner = url.searchParams.get('owner') ?? '';
    const deadline = Date.now() + 10_000;
    const accept = () => {
      if (socket.destroyed || !httpServer.listening) return socket.destroy();
      const channel = acquire(owner);
      if (channel) {
        wss.handleUpgrade(req, socket, head, channel.connect);
      } else if (Date.now() < deadline) {
        setTimeout(accept, 200);
      } else {
        socket.end('HTTP/1.1 503 Browser concurrency limit reached\r\nConnection: close\r\n\r\n');
      }
    };
    accept();
  });

  const port = await new Promise<number>((resolve, reject) => {
    httpServer.once('error', reject);
    // 端口 0 = 让系统分配空闲端口，避免和别的服务撞。
    // Port 0 lets the OS pick a free port so we cannot collide with another service.
    httpServer.listen(0, HOST, () => {
      const addr = httpServer.address();
      if (addr && typeof addr === 'object') resolve(addr.port);
      else reject(new Error('Could not determine bridge port'));
    });
  });

  const sweep = setInterval(collect, 10_000);
  sweep.unref();
  return {
    port,
    token,
    attachedWebContentsId: legacy.id,
    attach: (id, owner, active) => {
      const registered = owners.get(id);
      if (registered !== undefined && registered !== (owner ?? '')) {
        return { ok: false, reason: 'Browser page already belongs to another conversation' };
      }
      const contents = webContents.fromId(id);
      if (!contents || contents.isDestroyed() || contents.getType() !== 'webview') {
        return { ok: false, reason: 'Expected a live browser webview' };
      }
      if (registered === undefined) {
        owners.set(id, owner ?? '');
        contents.once('destroyed', () => owners.delete(id));
      }
      if (!owner) return legacy.attach(id);
      const ids = pages.get(owner) ?? new Set<number>();
      if (!ids.has(id)) {
        ids.add(id);
        pages.set(owner, ids);
        contents.once('destroyed', () => {
          ids.delete(id);
          if (!ids.size) pages.delete(owner);
          queueMicrotask(() => {
            const channel = channels.get(owner);
            const next = ids.values().next().value;
            if (channel && !channel.id() && next !== undefined) channel.attach(next);
          });
        });
      }
      if (active) {
        const ordered = [id, ...ids];
        ids.clear();
        for (const page of ordered) ids.add(page);
      }
      const channel = channels.get(owner);
      if (channel && (active || !channel.id())) return channel.attach(id);
      if (!channels.size && legacy.connected()) {
        if (pages.size === 1 && (active || !legacy.id())) return legacy.attach(id);
        if (pages.size > 1 && legacy.id() && owners.get(legacy.id()!) !== '') legacy.detach();
      }
      return { ok: true };
    },
    detach: () => {
      legacy.detach();
      for (const channel of channels.values()) channel.detach();
    },
    close: async () => {
      clearInterval(sweep);
      legacy.close();
      for (const channel of channels.values()) channel.close();
      channels.clear();
      expiry.clear();
      pages.clear();
      owners.clear();
      await new Promise<void>((resolve) => {
        wss.close(() => httpServer.close(() => resolve()));
      });
    },
  };
};
