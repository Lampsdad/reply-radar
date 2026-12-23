// Shared helpers. Loaded by the content script, popup, options page and Node tests.
(function (root) {
  'use strict';
  const NS = (root.Clout = root.Clout || {});

  const TWITTER_EPOCH = 1288834974657n;

  /** Creation time (ms) encoded in an X snowflake ID (post IDs, user IDs). */
  function snowflakeTime(id) {
    if (typeof id !== 'string' && typeof id !== 'number') return null;
    const s = String(id);
    if (!/^\d{10,20}$/.test(s)) return null;
    try {
      // The low 22 bits are worker/sequence bits; the rest is ms since the Twitter epoch.
      return Number((BigInt(s) >> 22n) + TWITTER_EPOCH);
    } catch (_) {
      return null;
    }
  }

  const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));

  function median(values) {
    const a = values.filter((v) => Number.isFinite(v)).sort((x, y) => x - y);
    if (!a.length) return null;
    const mid = a.length >> 1;
    return a.length % 2 ? a[mid] : (a[mid - 1] + a[mid]) / 2;
  }

  function mean(values) {
    const a = values.filter((v) => Number.isFinite(v));
    return a.length ? a.reduce((s, v) => s + v, 0) / a.length : null;
  }

  function fmtNum(n) {
    if (n == null || !Number.isFinite(n)) return '–';
    const a = Math.abs(n);
    const trim = (s) => s.replace(/\.0$/, '');
    // Whole-number units test the rounded value, so 999.6 reads "1k", not "1000".
    if (Math.abs(Math.round(n)) < 1000) return String(Math.round(n));
    if (a < 1e4) return trim((n / 1e3).toFixed(1)) + 'k';
    if (Math.abs(Math.round(n / 1e3)) < 1000) return Math.round(n / 1e3) + 'k';
    if (a < 1e7) return trim((n / 1e6).toFixed(1)) + 'M';
    if (Math.abs(Math.round(n / 1e6)) < 1000) return Math.round(n / 1e6) + 'M';
    return trim((n / 1e9).toFixed(1)) + 'B';
  }

  function fmtAge(min) {
    if (min == null || !Number.isFinite(min)) return '–';
    if (min < 1) return 'now';
    if (Math.round(min) < 60) return Math.round(min) + 'm'; // 59.6 reads "1h", not "60m"
    const h = min / 60;
    if (Math.round(h) < 24) return (h < 10 ? h.toFixed(1).replace(/\.0$/, '') : Math.round(h)) + 'h';
    return Math.round(h / 24) + 'd';
  }

  /** "3h ago", and "just now" for the first minute. */
  const fmtAgo = (min) => (min < 1 ? 'just now' : `${fmtAge(min)} ago`);

  /** "1 view", "2 views", "1.2k views": the word follows the number as it is shown. */
  const countOf = (n, one, many = one + 's') => {
    const shown = fmtNum(n);
    return `${shown} ${shown === '1' ? one : many}`;
  };

  function escapeHtml(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    })[c]);
  }

  const isPlainObject = (v) => v != null && typeof v === 'object' && !Array.isArray(v);

  /** A bare X handle from "@name", "@ name" or a pasted x.com / twitter.com profile URL. */
  function normHandle(s) {
    if (typeof s !== 'string' && typeof s !== 'number') return ''; // a hand-edited backup can hold anything
    return String(s).trim()
      .replace(/^(?:https?:\/\/)?(?:www\.|mobile\.)?(?:x|twitter)\.com\/([^/?#]*).*$/i, '$1')
      .replace(/^@\s*/, '').trim();
  }

  /**
   * Split a comma/newline separated string into a clean, de-duplicated list. Handles also split on spaces.
   * The commas of Chinese, Japanese and Arabic keyboards (，、،) and semicolons count as commas.
   */
  function parseList(str, { handles = false } = {}) {
    const out = [];
    const seen = new Set();
    for (let item of String(str || '').split(handles ? /[\s,;，、；،]+/ : /[\n,;，、；،]+/)) {
      item = handles ? normHandle(item) : item.trim();
      if (!item) continue;
      const key = item.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(item);
    }
    return out;
  }

  let langNames; // built once: making one is slow
  /** "Indonesian" for "id" (or X's old code "in"); the code itself when the browser has no name for it. */
  function langName(code) {
    try {
      langNames = langNames || new Intl.DisplayNames(['en'], { type: 'language' });
      return langNames.of(code) || code;
    } catch (_) {
      return code;
    }
  }

  /** Escape regex metacharacters so `s` matches literally inside a RegExp. */
  const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

  // Chinese, Japanese, Korean (whose particles attach to the noun), Thai, Lao, Khmer and Burmese text
  // doesn't put spaces around every word, so for these a word boundary means nothing.
  const UNSPACED = '\\p{scx=Han}\\p{scx=Hiragana}\\p{scx=Katakana}\\p{scx=Hangul}\\p{scx=Thai}\\p{scx=Lao}\\p{scx=Khmer}\\p{scx=Myanmar}';
  const UNSPACED_START = new RegExp(`^[${UNSPACED}]`, 'u');
  const UNSPACED_END = new RegExp(`[${UNSPACED}]$`, 'u');
  // Regex source for "a word starts/ends here": the neighbour isn't a letter, digit or _ of a spaced script.
  const WORD_START = `(?<!(?![${UNSPACED}])[\\p{L}\\p{N}_])`;
  const WORD_END = `(?!(?![${UNSPACED}])[\\p{L}\\p{N}_])`;

  /**
   * One spelling for text that reads the same: lower case, composed accents, full-width letters as
   * plain ones, straight apostrophes and hyphens, single spaces.
   */
  function foldText(s) {
    return String(s == null ? '' : s).normalize('NFKC').toLowerCase()
      .replace(/[\u2018\u2019\u02BC\u2032]/g, "'").replace(/[\u2010-\u2015\u2212]/g, '-').replace(/\s+/g, ' ');
  }

  /**
   * Build a case-insensitive keyword matcher. Plain words match on word boundaries (with an optional
   * plural "s"/"es"), except in scripts written without spaces, where they match anywhere; "crypto*"
   * matches any word starting with "crypto"; the words of a phrase may also be joined or hyphenated
   * ("home baking" finds "home-baking" and "#HomeBaking"); anything with symbols ("$btc", "#ai", "c++")
   * matches as written, not inside a longer word. Returns fn(text) -> array of matched terms.
   */
  function keywordMatcher(list) {
    const words = (list || []).map((k) => foldText(k).trim()).filter((k) => k && k !== '*');
    let re = null;
    if (words.length) {
      const alts = words.map((w) => {
        const open = w.endsWith('*');
        const stem = open ? w.slice(0, -1) : w;
        const plain = /^[\p{L}\p{N}_ '-]+$/u.test(stem) && /[\p{L}\p{N}]/u.test(stem);
        const body = plain ? stem.split(/[ -]+/).filter(Boolean).map(escapeRe).join('[ -]*') : escapeRe(stem);
        const startsWord = (plain || /^[\p{L}\p{N}_]/u.test(stem)) && !UNSPACED_START.test(stem);
        const endsWord = (plain || /[\p{L}\p{N}_]$/u.test(stem)) && !UNSPACED_END.test(stem);
        const tail = open && endsWord ? '[\\p{L}\\p{N}_]*' : endsWord ? `${plain ? '(?:s|es)?' : ''}${WORD_END}` : '';
        return (startsWord ? WORD_START : '') + body + tail;
      });
      re = new RegExp('(' + alts.join('|') + ')', 'gu');
    }
    const match = (text) => {
      if (!text) return [];
      const plain = foldText(text);
      const hits = new Set();
      if (re) {
        re.lastIndex = 0;
        let m;
        while ((m = re.exec(plain))) hits.add(m[1]);
      }
      return [...hits];
    };
    match.size = words.length;
    return match;
  }

  // What takes long with a lot of data (reading it, fitting the models) is written as generators that stop every
  // few milliseconds of work. `finish` runs one to its end and returns its result.
  function finish(steps) {
    for (;;) {
      const { done, value } = steps.next();
      if (done) return value;
    }
  }
  /**
   * Run a generator a slice at a time, for X to stay usable, and resolve with its result. pause: how long the page
   * has to itself between two slices, ms; with 0 only what is waiting to be done gets its turn.
   */
  const SLICE_MS = 12;
  function paced(steps, pause = 0) {
    return new Promise((resolve, reject) => {
      const slice = () => {
        try {
          const until = performance.now() + SLICE_MS;
          let step;
          do step = steps.next(); while (!step.done && performance.now() < until);
          if (step.done) resolve(step.value);
          else nextTurn(slice, pause);
        } catch (err) {
          reject(err);
        }
      };
      slice();
    });
  }
  // Browsers hold back timers: a chain of them by 4 ms each, and in a tab in the background by a second. Not messages.
  function nextTurn(fn, ms) {
    if ((ms && !document.hidden) || typeof MessageChannel !== 'function') {
      setTimeout(fn, ms);
      return;
    }
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => {
      port1.close();
      fn();
    };
    port2.postMessage(0);
  }

  NS.util = {
    snowflakeTime, clamp, median, mean, fmtNum, countOf, fmtAge, fmtAgo, escapeHtml, langName, escapeRe, isPlainObject, normHandle, parseList,
    foldText, keywordMatcher, WORD_START, WORD_END, finish, paced,
  };
  if (typeof module === 'object' && module.exports) module.exports = NS.util;
})(typeof globalThis !== 'undefined' ? globalThis : this);
