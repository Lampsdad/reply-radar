// Runs in the page's MAIN world at document_start, before X's own scripts.
// It mirrors X's GraphQL responses and its REST notifications feed (data the X
// web app already downloads to render the page) to the extension's isolated
// content script.
// Strictly read-only: requests and responses are passed through untouched.
(() => {
  'use strict';
  const FLAG = Symbol.for('clout.replyRadar.hooked');
  if (window[FLAG]) return;
  window[FLAG] = true;

  const OP_RE = /\/graphql\/[^/?#]+\/([A-Za-z0-9_]+)/;
  const PRIVATE_RE = /^dm|chat|inbox|message|conversation(?!timeline)/i; // private messages and chats: never passed on (a post's ConversationTimeline is public)
  const NOTIF_RE = /\/i\/api\/2\/notifications\/([a-z_]+)\.json/;
  const MAX_QUEUE = 40; // responses held until the content script says it is ready; oldest dropped first
  let ready = false;
  const queue = [];

  // Payload is "<OperationName>\0<raw JSON text>" so only a string crosses worlds.
  function deliver(detail) {
    document.dispatchEvent(new CustomEvent('clout:payload', { detail }));
  }

  // GraphQL operations ("HomeTimeline", "TweetDetail", ...) plus the REST
  // notifications feed, which is where "X liked your reply" shows up.
  function opName(url) {
    const g = OP_RE.exec(url);
    if (g) return PRIVATE_RE.test(g[1]) ? null : g[1];
    const n = NOTIF_RE.exec(url);
    return n ? 'Notifications_' + n[1] : null;
  }

  function emit(url, text) {
    if (typeof text !== 'string' || text.charCodeAt(0) !== 123 /* { */) return;
    const op = opName(url);
    if (!op) return;
    const detail = op + '\u0000' + text;
    if (ready) {
      deliver(detail);
    } else {
      queue.push(detail);
      if (queue.length > MAX_QUEUE) queue.shift();
    }
  }

  document.addEventListener('clout:content-ready', () => {
    ready = true;
    while (queue.length) deliver(queue.shift());
  });

  function urlOf(input) {
    if (typeof input === 'string') return input;
    if (input instanceof URL) return input.href;
    if (input && typeof input.url === 'string') return input.url;
    return '';
  }

  const origFetch = window.fetch;
  if (typeof origFetch === 'function') {
    window.fetch = function (input) {
      const promise = origFetch.apply(this, arguments);
      let url = '';
      try { url = urlOf(input); } catch (_) { /* ignore */ }
      if (url && opName(url)) {
        promise.then(
          (res) => {
            if (res && res.ok) res.clone().text().then((t) => emit(url, t), () => {});
          },
          () => {}
        );
      }
      return promise;
    };
  }

  const xhrUrls = new WeakMap();
  const xhrHooked = new WeakSet(); // X can reuse an XHR: one load listener each, reading the current URL
  const XP = XMLHttpRequest.prototype;
  const origOpen = XP.open;
  const origSend = XP.send;

  XP.open = function (method, url) {
    try { xhrUrls.set(this, String(url)); } catch (_) { /* ignore */ }
    return origOpen.apply(this, arguments);
  };

  XP.send = function () {
    const url = xhrUrls.get(this);
    if (url && opName(url) && !xhrHooked.has(this)) {
      xhrHooked.add(this);
      this.addEventListener('load', function () {
        try {
          const url = xhrUrls.get(this);
          if (!url || !opName(url) || this.status < 200 || this.status >= 300) return;
          let text = null;
          if (this.responseType === '' || this.responseType === 'text') text = this.responseText;
          else if (this.responseType === 'json' && this.response) text = JSON.stringify(this.response);
          if (text) emit(url, text);
        } catch (_) { /* ignore */ }
      });
    }
    return origSend.apply(this, arguments);
  };

  document.dispatchEvent(new CustomEvent('clout:hook-ready'));
})();
