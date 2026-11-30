import { transport } from './transport.js';
const account = document.querySelector('[data-account]'),
  logout = document.querySelector('#sd-signout');
const pair = /^#pair=(\d{6})$/.exec(location.hash);
if (!logout) {
  // Fragments never leave the browser. Keep a scanned code through hosted login in this tab only.
  const remember = () => {
    const current = /^#pair=(\d{6})$/.exec(location.hash);
    if (current)
      try {
        sessionStorage.setItem(
          'sd2:pending',
          JSON.stringify({ code: current[1], until: Date.now() + 120000 })
        );
      } catch {}
  };
  remember();
  addEventListener('hashchange', remember);
} else {
  try {
    const res = await fetch('/api/session', { cache: 'no-store', mode: 'same-origin', redirect: 'error' });
    if (res.status === 401) {
      location.reload();
    } else if (!res.ok) throw Error();
    else {
      const s = await res.json();
      if (!s.signedIn || typeof s.scope !== 'string') throw Error();
      const exit = new URL(s.logoutURL, location.origin);
      if (
        exit.origin !== location.origin ||
        exit.pathname !== '/auth/logout' ||
        exit.username ||
        exit.password
      )
        throw Error();
      if (s.picture) {
        const u = new URL(s.picture, location.origin);
        if (
          u.origin === location.origin &&
          !u.username &&
          !u.password &&
          /^(?:\/auth\/avatar|\/_holm\/members\/[^/]+\/avatar)$/.test(u.pathname)
        ) {
          const img = new Image();
          img.alt = '';
          img.width = 30;
          img.height = 30;
          img.referrerPolicy = 'no-referrer';
          img.onerror = () => img.remove();
          img.src = u.href;
          account.append(img);
        }
      }
      try {
        const saved = JSON.parse(sessionStorage.getItem('sd2:pending'));
        sessionStorage.removeItem('sd2:pending');
        if (!pair && saved?.until > Date.now() && /^\d{6}$/.test(saved.code))
          history.replaceState(null, '', location.pathname + location.search + '#pair=' + saved.code);
      } catch {}
      const port = (window.ShareDropHolm = transport(s));
      const authBus = typeof BroadcastChannel === 'function' ? new BroadcastChannel('sd2:account') : null;
      if (authBus)
        authBus.onmessage = (event) => {
          if (event.data === s.scope) {
            void port.shutdown();
            location.reload();
          }
        };
      logout.onclick = async () => {
        logout.disabled = true;
        try {
          await port.shutdown();
          const r = await fetch(exit, {
            method: 'POST',
            headers: { Accept: 'application/json' },
            mode: 'same-origin',
            redirect: 'error',
            signal: AbortSignal.timeout(10000),
          });
          if (!r.ok) throw Error();
          authBus?.postMessage(s.scope);
          location.replace('/');
        } catch {
          logout.disabled = false;
          status('Disconnected. Sign-out was not confirmed; try Sign out again.');
        }
      };
      addEventListener('pagehide', () => void port.shutdown());
      addEventListener('pageshow', (e) => {
        if (e.persisted) location.reload();
      });
      await import('/js/sharedrop-holm.js');
    }
  } catch {
    status('Could not open ShareDrop. Check your connection, then reload.');
  }
}
function status(text) {
  const p = document.getElementById('sd-status');
  p.hidden = false;
  p.textContent = text;
}
