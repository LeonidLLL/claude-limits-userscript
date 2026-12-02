// Claude Limits — passive listener. Runs in the page's own JS world (MAIN) so it
// can see the page's fetch calls. It never sends a request of its own: it only
// reads a copy of the /usage response that claude.ai itself asked for, and hands
// that copy to the extension's isolated content script via window.postMessage.
(function () {
  'use strict';
  if (window.__cltHooked) return;
  window.__cltHooked = true;

  const USAGE_RE = /\/api\/organizations\/[0-9a-f-]{36}\/usage(\?|$)/i;
  const TAG = 'claude-limits/usage';
  const READY = 'claude-limits/ready';
  const origFetch = window.fetch;
  let last = null;   // last captured body, re-sent once the widget says it's listening

  function post(data) { window.postMessage({ source: TAG, data }, window.location.origin); }

  // The widget runs in another JS world and may start listening a moment after
  // the page's own /usage call resolves; it announces itself, we replay.
  window.addEventListener('message', ev => {
    if (ev.source === window && ev.data && ev.data.source === READY && last) post(last);
  });

  window.fetch = function (input) {
    const p = origFetch.apply(this, arguments);
    try {
      const url = (typeof input === 'string') ? input : (input && input.url) || '';
      if (USAGE_RE.test(url)) {
        p.then(r => {
          if (!r.ok) return;
          r.clone().json().then(data => { last = data; post(data); }).catch(() => {});
        }).catch(() => {});
      }
    } catch (e) { /* never break the page's own fetch */ }
    return p;
  };
})();
