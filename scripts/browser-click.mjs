import { appendFile, mkdir } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';

// Record only interaction geometry and a controlled reason, never URLs,
// page contents, cookies or unfiltered CDP error text.
async function recordFailure(uid, reason, { rect, viewport, visibility }) {
  const root = process.env.ONE_LOG_DIR || process.env.DREAM_LOG_DIR;
  const conversation = process.env.ONE_CONVERSATION_ID || 'shared';
  if (!root || !isAbsolute(root) || !/^[a-zA-Z0-9_-]{1,100}$/.test(conversation)) return;
  const at = new Date().toISOString();
  const directory = join(root, ...at.slice(0, 10).split('-'));
  await mkdir(directory, { recursive: true });
  const entry = JSON.stringify({
    at,
    uid: /^\d+_\d+$/.test(uid) ? uid : undefined,
    reason,
    rect,
    viewport,
    visibility,
  });
  await appendFile(join(directory, 'browser-' + conversation + '.log'), entry + '\n', { mode: 0o600 });
}

// Runs in the frame that owns the accessibility node. Never dispatch a DOM
// click from here: all input goes through the selected page's native mouse.
function inspect(node, scroll) {
  const text = node.nodeType === Node.TEXT_NODE;
  const element = text ? node.parentElement : node;
  if (!element?.isConnected || !(element instanceof Element)) return { reason: 'detached' };
  const disabled = element.closest(':disabled, [inert], [aria-disabled="true"]');
  if (scroll && !disabled) element.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
  let target = element;
  if (text) {
    target = document.createRange();
    target.selectNodeContents(node);
  }
  const rect = target.getBoundingClientRect();
  const details = {
    rect: [rect.x, rect.y, rect.width, rect.height].map(Math.round),
    viewport: [innerWidth, innerHeight],
    visibility: document.visibilityState,
  };
  if (disabled) return { ...details, reason: 'disabled' };
  if (
    getComputedStyle(element).visibility !== 'visible' ||
    (element.checkVisibility?.({ opacityProperty: true }) === false &&
      (!text || getComputedStyle(element).display !== 'contents'))
  ) {
    return { ...details, reason: 'hidden' };
  }
  const fragments = [...target.getClientRects()].filter((r) => r.width >= 1 && r.height >= 1);
  if (!fragments.length) return { ...details, reason: 'zero-size' };
  const box = fragments.find((r) => r.right > 0 && r.bottom > 0 && r.left < innerWidth && r.top < innerHeight);
  if (!box) return { ...details, reason: 'offscreen' };
  // A nested scroll container can hide a node that is geometrically inside
  // the top-level viewport. Distinguish clipping from a covering element.
  let left = Math.max(0, box.left),
    right = Math.min(innerWidth, box.right);
  let top = Math.max(0, box.top),
    bottom = Math.min(innerHeight, box.bottom);
  for (let parent = element.parentElement; parent; parent = parent.parentElement) {
    const css = getComputedStyle(parent);
    if (css.overflowY === 'visible' && css.overflowX === 'visible') continue;
    const clip = parent.getBoundingClientRect();
    if (css.overflowY !== 'visible' && parent.offsetHeight) {
      const scale = clip.height / parent.offsetHeight;
      const y = clip.top + parent.clientTop * scale;
      top = Math.max(top, y);
      bottom = Math.min(bottom, y + parent.clientHeight * scale);
    }
    if (css.overflowX !== 'visible' && parent.offsetWidth) {
      const scale = clip.width / parent.offsetWidth;
      const x = clip.left + parent.clientLeft * scale;
      left = Math.max(left, x);
      right = Math.min(right, x + parent.clientWidth * scale);
    }
  }
  if (right - left < 1 || bottom - top < 1) return { ...details, reason: 'offscreen' };
  const x = (left + right) / 2;
  const y = (top + bottom) / 2;
  for (let host = element; host; ) {
    const root = host.getRootNode();
    const hit = root.elementFromPoint(x, y);
    if (!hit || !host.contains(hit)) return { ...details, reason: 'obstructed', blocker: hit?.localName ?? 'none' };
    host = root.host;
  }
  return { ...details, x, y };
}

// Translate frame-local coordinates to the top-level native input surface.
// An overlay in a parent document must block a click inside an iframe too.
async function pagePoint(handle, scroll) {
  let current = handle.frame;
  const frames = [];
  try {
    while (current?.parentFrame()) {
      const host = await current.frameElement();
      if (!host) return { reason: 'detached' };
      frames.push(host);
      current = current.parentFrame();
    }
    if (scroll)
      for (const host of [...frames].reverse())
        await host.evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
    const result = await handle.evaluate(inspect, scroll);
    if (result.reason) return result;
    for (const host of frames) {
      const point = await host.evaluate(
        (frame, x, y) => {
          const r = frame.getBoundingClientRect();
          const css = getComputedStyle(frame);
          const px = r.left + ((frame.clientLeft + parseFloat(css.paddingLeft) + x) * r.width) / frame.offsetWidth;
          const py = r.top + ((frame.clientTop + parseFloat(css.paddingTop) + y) * r.height) / frame.offsetHeight;
          if (px < 0 || py < 0 || px >= innerWidth || py >= innerHeight) return { reason: 'offscreen' };
          if (frame.getRootNode().elementFromPoint(px, py) !== frame) return null;
          return { x: px, y: py };
        },
        result.x,
        result.y
      );
      if (!point) return { ...result, reason: 'frame-obstructed' };
      if (point.reason) return { ...result, reason: point.reason };
      Object.assign(result, point);
    }
    return result;
  } finally {
    await Promise.all(frames.map((host) => host.dispose()));
  }
}

export async function checkedClick(page, handle, { uid, dblClick, timeout = 1200 }) {
  // Sample in Node, not requestAnimationFrame: Electron can throttle a
  // background webview. A pulse may resize continuously around a safe point.
  if (handle.frame.page() !== page) throw new Error('Page changed. Take a fresh snapshot.');
  const deadline = performance.now() + timeout;
  let info = await pagePoint(handle, false);
  let scrolled = false;
  do {
    if (info.reason === 'detached') break;
    if (!scrolled && info.reason === 'offscreen') {
      scrolled = true;
      info = await pagePoint(handle, true);
    }
    const before = info;
    if (!before.reason) await page.mouse.move(before.x, before.y);
    await new Promise((resolve) => setTimeout(resolve, before.reason ? 60 : 36));
    info = await pagePoint(handle, false);
    if (!before.reason && !info.reason) {
      if (Math.hypot(before.x - info.x, before.y - info.y) <= 1) {
        await page.mouse.click(info.x, info.y, { count: dblClick ? 2 : 1 });
        return;
      }
      if (performance.now() >= deadline) info.reason = 'unstable';
    }
  } while (performance.now() < deadline);
  const reason = info.reason ?? 'unstable';
  const hint = reason.includes('obstructed')
    ? 'Dismiss the overlay or scroll the target clear.'
    : reason === 'disabled'
      ? 'Wait until the control is enabled.'
      : 'Take a fresh snapshot and select a visible target.';
  void recordFailure(uid, reason, info).catch(() => {});
  throw new Error(reason + ' ' + JSON.stringify(info) + '. ' + hint);
}

// Keep all uids (including legitimate below-the-fold controls). Only annotate
// ambiguous names, in bounded batches so long tables cannot fan out forever.
export async function annotateDuplicates(nodes) {
  const groups = new Map();
  for (const node of nodes.values()) {
    if (!node.name || !node.elementHandle) continue;
    const key = node.role + '\0' + node.name;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(node);
  }
  const duplicates = [...groups.values()]
    .filter((group) => group.length > 1)
    .flat()
    .slice(0, 64);
  for (let i = 0; i < duplicates.length; i += 8) {
    await Promise.all(
      duplicates.slice(i, i + 8).map(async (node) => {
        let handle;
        try {
          handle = await node.elementHandle();
          if (handle) node.clickState = (await pagePoint(handle, false)).reason ?? 'visible';
        } catch {
          // A document can be replaced mid-snapshot. Do not lose the whole tree.
          node.clickState = 'unknown';
        } finally {
          await handle?.dispose().catch(() => {});
        }
      })
    );
  }
}
