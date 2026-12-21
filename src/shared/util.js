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

  function escapeHtml(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    })[c]);
  }

  const isPlainObject = (v) => v != null && typeof v === 'object' && !Array.isArray(v);

  /** A bare X handle from "@name", "@ name" or a pasted x.com / twitter.com profile URL. */
  function normHandle(s) {
    return String(s == null ? '' : s).trim()
      .replace(/^(?:https?:\/\/)?(?:www\.|mobile\.)?(?:x|twitter)\.com\/([^/?#]*).*$/i, '$1')
      .replace(/^@\s*/, '').trim();
  }

  /** Split a comma/newline separated string into a clean, de-duplicated list. Handles also split on spaces. */
  function parseList(str, { handles = false } = {}) {
    const out = [];
    const seen = new Set();
    for (let item of String(str || '').split(handles ? /[\s,]+/ : /[\n,]+/)) {
      item = handles ? normHandle(item) : item.trim();
      if (!item) continue;
      const key = item.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(item);
    }
    return out;
  }

  /** Escape regex metacharacters so `s` matches literally inside a RegExp. */
  const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

  /**
   * Build a case-insensitive keyword matcher. Plain words match on word
   * boundaries (with an optional plural "s"/"es"); "crypto*" matches any word
   * starting with "crypto"; anything with symbols ("$btc", "#ai") is a substring.
   * Returns fn(text) -> array of matched terms.
   */
  function keywordMatcher(list) {
    const words = [];
    const raws = [];
    for (const k0 of list || []) {
      const k = String(k0).trim().toLowerCase();
      if (!k) continue;
      if (/^[\p{L}\p{N}_ '-]+\*?$/u.test(k)) words.push(k);
      else raws.push(k);
    }
    let re = null;
    if (words.length) {
      const alts = words.map((w) =>
        w.endsWith('*') ? escapeRe(w.slice(0, -1)) + '[\\p{L}\\p{N}_]*' : escapeRe(w) + '(?:s|es)?'
      );
      re = new RegExp('(?<![\\p{L}\\p{N}_])(' + alts.join('|') + ')(?![\\p{L}\\p{N}_])', 'gu');
    }
    const match = (text) => {
      if (!text) return [];
      const lower = String(text).toLowerCase();
      const hits = new Set();
      if (re) {
        re.lastIndex = 0;
        let m;
        while ((m = re.exec(lower))) hits.add(m[1]);
      }
      for (const r of raws) if (lower.includes(r)) hits.add(r);
      return [...hits];
    };
    match.size = words.length + raws.length;
    return match;
  }

  NS.util = { snowflakeTime, clamp, median, mean, fmtNum, fmtAge, escapeHtml, escapeRe, isPlainObject, normHandle, parseList, keywordMatcher };
  if (typeof module === 'object' && module.exports) module.exports = NS.util;
})(typeof globalThis !== 'undefined' ? globalThis : this);
