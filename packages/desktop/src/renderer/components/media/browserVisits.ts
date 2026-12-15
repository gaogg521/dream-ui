export type BrowserVisit = { url: string; title: string; time: number };

const key = (owner?: string) => 'one-browser-visits:' + JSON.stringify(owner ?? null);
const event = 'one-browser-visits-changed';

export function visitUrl(raw: string): string | undefined {
  try {
    const url = new URL(raw);
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) return;
    if (/\/(?:oauth2?|sso|callback|magic-link|reset-password)(?:\/|$)/i.test(url.pathname)) return;
    // Never save a URL carrying a login response or a signed download link.
    const params = new URLSearchParams(url.search);
    for (const name of params.keys()) {
      if (
        /token|password|secret|signature|credential|session|authorization|ticket|saml|(?:^|[_-])(?:code|key|sig|auth|jwt|otp|state)$/i.test(
          name
        )
      )
        return;
    }
    if (url.hash.includes('=') || /token|callback|oauth/i.test(url.hash)) url.hash = '';
    return url.href.length <= 4096 ? url.href : undefined;
  } catch {
    return;
  }
}

export function visits(owner?: string): BrowserVisit[] {
  try {
    const rows = JSON.parse(localStorage.getItem(key(owner)) ?? '[]');
    return Array.isArray(rows)
      ? rows
          .filter(
            (row) =>
              typeof row?.url === 'string' &&
              visitUrl(row.url) === row.url &&
              typeof row.title === 'string' &&
              Number.isFinite(row.time)
          )
          .slice(0, 200)
      : [];
  } catch {
    return [];
  }
}

function save(owner: string | undefined, rows: BrowserVisit[]) {
  try {
    if (rows.length) localStorage.setItem(key(owner), JSON.stringify(rows.slice(0, 200)));
    else localStorage.removeItem(key(owner));
    window.dispatchEvent(new CustomEvent(event, { detail: key(owner) }));
    return true;
  } catch {
    return false;
  }
}

export function recordVisit(owner: string | undefined, raw: string, title?: string) {
  const url = visitUrl(raw);
  if (!url) return;
  const rows = visits(owner);
  const existing = rows.find((row) => row.url === url);
  if (title !== undefined) {
    // Late title events must not resurrect a deleted visit.
    if (!existing || !title.trim() || title === raw || title === existing.title) return;
    existing.title = title.trim().slice(0, 200);
    save(owner, rows);
    return;
  }
  save(owner, [
    { url, title: existing?.title || new URL(url).hostname, time: Date.now() },
    ...rows.filter((row) => row.url !== url),
  ]);
}

export function removeVisits(owner?: string, url?: string) {
  return save(owner, url ? visits(owner).filter((row) => row.url !== url) : []);
}

export function watchVisits(owner: string | undefined, refresh: () => void) {
  const listener = (e: Event) => {
    if ((e as CustomEvent).detail === key(owner)) refresh();
  };
  window.addEventListener(event, listener);
  return () => window.removeEventListener(event, listener);
}
