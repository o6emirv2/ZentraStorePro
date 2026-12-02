const MAX_REPORTS = 10;
// A failed asset is reported only after it stays failed: loads aborted by a reload or
// navigation, images recovered by a fallback source and short network drops are not
// problems with the site and must not reach the error log.
const ASSET_SETTLE_MS = 2500;
const OWN_PATH = /^\/(?:public\/|admin\/|script\.js|style\.css)/;
// External hosts the pages load the Firebase SDK or product images from (the same
// hosts the content security policy allows); only the host name is reported.
const EXTERNAL_HOSTS = new Set(['www.gstatic.com', 'encrypted-tbn0.gstatic.com', 'firebasestorage.googleapis.com']);
let installed = false;
// "/public/..." is one of our files; "//host" is an external host.
const ownFile = (source) => /^\/(?!\/)/.test(source);
// What kind of failure it was, never its message: the error's name and a provider code
// such as "FirebaseError:auth/network-request-failed", or the type of a non-error value.
function reasonOf(value) {
  if (value === null || value === undefined) return 'empty';
  if (typeof value !== 'object') return typeof value;
  const name = String(value.name || '');
  const code = String(value.code || '');
  return (/^[A-Za-z][A-Za-z0-9]{0,39}$/.test(name) ? name : 'Object')
    + (/^[A-Za-z0-9][A-Za-z0-9/_.-]{0,59}$/.test(code) ? ':' + code : '');
}

function target(source) {
  try {
    const url = new URL(source, window.location.href);
    if (OWN_PATH.test(url.pathname)) return { url: url.href, source: url.pathname.slice(0, 160) };
    if (url.origin !== window.location.origin && EXTERNAL_HOSTS.has(url.hostname)) return { url: url.href, source: '//' + url.hostname };
  } catch (_) {}
  return { url: '', source: '' };
}

export function installErrorReporter() {
  if (installed) return;
  installed = true;
  let sent = 0;
  let leaving = false;
  const seen = new Set();
  window.addEventListener('pagehide', () => { leaving = true; });
  window.addEventListener('beforeunload', () => { leaving = true; });
  window.addEventListener('pageshow', () => { leaving = false; });
  const report = (code, source = '', line = 0, column = 0, reason = '') => {
    const signature = `${code}:${source}:${line}:${column}:${reason}`;
    if (seen.has(signature) || sent >= MAX_REPORTS) return;
    seen.add(signature);
    sent += 1;
    const base = window.__ZENTRA_RUNTIME__?.apiBase || window.ZENTRA_ADMIN_AUTH?.apiUrl?.('')
      || document.querySelector('meta[name="zentra-api-origin"]')?.content || '';
    fetch(`${String(base).replace(/\/$/, '')}/api/client-errors`, {
      method: 'POST', credentials: 'omit', keepalive: true,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code, source, line: Number(line) || 0, column: Number(column) || 0, ...(reason ? { reason } : {}) })
    }).catch(() => {});
  };
  const assetFailed = (asset) => {
    const failed = target(asset.currentSrc || asset.src || asset.href || '');
    if (leaving || !failed.source) return;
    setTimeout(async () => {
      if (leaving || document.visibilityState === 'hidden' || !asset.isConnected) return;
      if (asset instanceof HTMLImageElement && asset.complete && asset.naturalWidth > 0) return;
      if (ownFile(failed.source)) {
        // Our own file: report it only when the server confirms it is unavailable.
        const available = await fetch(failed.url, { method: 'HEAD', cache: 'no-store', credentials: 'omit' })
          .then((response) => response.ok, () => null);
        if (available !== false || leaving) return;
      }
      report('BROWSER_ASSET_FAILED', failed.source);
    }, ASSET_SETTLE_MS);
  };
  window.addEventListener('error', (event) => {
    const asset = event.target;
    if (asset instanceof HTMLImageElement || asset instanceof HTMLScriptElement || asset instanceof HTMLLinkElement) {
      assetFailed(asset);
    } else {
      const source = target(event.filename || '').source;
      report('BROWSER_RUNTIME_ERROR', ownFile(source) ? source : '', event.lineno, event.colno, reasonOf(event.error));
    }
  }, true);
  window.addEventListener('unhandledrejection', (event) => {
    // The first stack frame from our own files makes the report actionable.
    const frame = String(event.reason?.stack || '').match(/(https?:\/\/[^\s)]+?):(\d+):(\d+)/);
    const source = target(frame?.[1] || '').source;
    const reason = reasonOf(event.reason);
    if (ownFile(source)) report('BROWSER_PROMISE_REJECTION', source, frame[2], frame[3], reason);
    else report('BROWSER_PROMISE_REJECTION', '', 0, 0, reason);
  });
}
