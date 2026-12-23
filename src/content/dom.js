// Reads posts straight from X's rendered page. Used to match badges to posts and
// as a fallback record when no API data was captured for a post. Also reads the account
// logged in (pageViewer) and your follower count off your profile header (profileFollowers).
(function (root) {
  'use strict';
  const NS = (root.Clout = root.Clout || {});
  const U = NS.util;

  const STATUS_RE = /^\/([A-Za-z0-9_]{1,15})\/status\/(\d+)/;
  // "1.2K replies": [1] the number, [2] an optional K/M/B suffix, [3] which count it is.
  // A suffix can't run into a word: "40 Me gusta" is 40, not 40M.
  const METRIC_RE = /(\d[\d,.]*)\s*(?:([KMB])(?![a-z]))?\s+(repl(?:y|ies)|reposts?|retweets?|likes?|bookmarks?|views?)\b/gi;

  /** The post's own permalink is the status link wrapping its timestamp. */
  function tweetIdentity(article) {
    for (const a of article.querySelectorAll('a[href*="/status/"]')) {
      if (!a.querySelector('time')) continue;
      const m = STATUS_RE.exec(a.getAttribute('href') || '');
      if (m) return { handle: m[1], id: m[2] };
    }
    return null;
  }

  // Counts on the page are written the way X's UI language writes them: "1,234" and "1.2K" in
  // English, but "1.234" in German, "1 234" in French, "12,5 k" or "1,2 Mio." elsewhere. Only an
  // English page is read; elsewhere a page count stays unknown rather than misread (X's own data,
  // the main source, still supplies it).
  const englishPage = (doc) => /^en(?:-|$)/i.test((doc && doc.documentElement && doc.documentElement.lang) || 'en');

  function parseCount(numStr, suffix) {
    const n = parseFloat(String(numStr).replace(/,/g, ''));
    if (!Number.isFinite(n)) return null;
    const mult = { K: 1e3, M: 1e6, B: 1e9 }[String(suffix || '').toUpperCase()] || 1;
    return Math.round(n * mult);
  }

  function firstCount(str) {
    const m = /(\d[\d,.]*)\s*(?:([KMB])(?![a-z]))?/i.exec(str || '');
    return m ? parseCount(m[1], m[2]) : null;
  }

  function buttonCount(article, testId) {
    const b = article.querySelector(`[data-testid="${testId}"]`);
    return b ? firstCount(b.getAttribute('aria-label')) : null;
  }

  /** Engagement counts from the action bar ("12 replies, 3 reposts, 40 likes, 900 views"). */
  function readMetrics(article) {
    const out = { replies: null, retweets: null, likes: null, bookmarks: null, views: null };
    if (!englishPage(article.ownerDocument)) return out;
    const group = article.querySelector('[role="group"][aria-label]');
    const label = group ? group.getAttribute('aria-label') : '';
    if (label) {
      METRIC_RE.lastIndex = 0;
      let m;
      while ((m = METRIC_RE.exec(label))) {
        const v = parseCount(m[1], m[2]);
        const k = m[3].toLowerCase();
        if (k.startsWith('repl')) out.replies = v;
        else if (k.startsWith('repost') || k.startsWith('retweet')) out.retweets = v;
        else if (k.startsWith('like')) out.likes = v;
        else if (k.startsWith('bookmark')) out.bookmarks = v;
        else if (k.startsWith('view')) out.views = v;
      }
    }
    if (out.replies == null) out.replies = buttonCount(article, 'reply');
    if (out.retweets == null) out.retweets = buttonCount(article, 'retweet') ?? buttonCount(article, 'unretweet');
    if (out.likes == null) out.likes = buttonCount(article, 'like') ?? buttonCount(article, 'unlike');
    if (out.views == null) {
      const a = article.querySelector('a[href$="/analytics"]');
      if (a) out.views = firstCount(a.getAttribute('aria-label') || a.textContent);
    }
    if (label) {
      // The label omits zero counts.
      for (const k of ['replies', 'retweets', 'likes']) if (out[k] == null) out[k] = 0;
    }
    return out;
  }

  /** X marks an ad with the word "Ad" on an element of its own. */
  function isPromoted(article) {
    for (const s of article.querySelectorAll('span')) {
      const t = s.textContent;
      if ((t === 'Ad' || t === 'Promoted') && !s.closest('[data-testid="tweetText"]')) return true;
    }
    return false;
  }

  /** Follower count from a profile header link ("1,234 Followers"), or null if it isn't shown. */
  function profileFollowers(doc, handle) {
    const h = String(handle || '').toLowerCase();
    if (!h || !englishPage(doc)) return null;
    for (const a of doc.querySelectorAll('a[href$="/followers"], a[href$="/verified_followers"]')) {
      const m = /^\/([A-Za-z0-9_]{1,15})\/(?:verified_)?followers$/.exec(a.getAttribute('href') || '');
      if (!m || m[1].toLowerCase() !== h) continue;
      const n = firstCount(a.textContent);
      if (n != null) return n;
    }
    return null;
  }

  function fromArticle(article, ident) {
    const createdAt = U.snowflakeTime(ident.id);
    if (!createdAt) return null;
    const m = readMetrics(article);
    const textEl = article.querySelector('[data-testid="tweetText"]');
    const avatar = article.querySelector('[data-testid="Tweet-User-Avatar"] img');
    return {
      id: ident.id,
      source: 'dom',
      authorId: null,
      handle: ident.handle,
      name: ident.handle,
      avatar: avatar ? avatar.src : null,
      followers: null,
      verified: !!article.querySelector('[data-testid="User-Name"] [data-testid="icon-verified"]'),
      bio: '',
      youFollow: false,
      followsYou: false,
      createdAt,
      text: textEl ? textEl.textContent || '' : '',
      lang: textEl ? textEl.getAttribute('lang') : null,
      likes: m.likes || 0,
      retweets: m.retweets || 0,
      replies: m.replies || 0,
      quotes: 0,
      bookmarks: m.bookmarks || 0,
      views: m.views,
      inReplyToId: null,
      inReplyToUserId: null,
      inReplyToHandle: null,
      conversationId: null,
      isQuote: false,
      hasMedia: !!article.querySelector('[data-testid="tweetPhoto"], [data-testid="videoPlayer"]'),
      promoted: isPromoted(article),
      replyLimited: false,
      replyPolicy: null,
      capturedAt: Date.now(),
    };
  }

  /** The handle of the account logged in on this page, from the Profile link in X's side bar. */
  function accountHandle(doc) {
    const a = doc.querySelector('a[data-testid="AppTabBar_Profile_Link"]');
    const m = a && /^\/([A-Za-z0-9_]{1,15})$/.exec(a.getAttribute('href') || '');
    return m ? m[1] : null;
  }

  // The first JSON object in a script's text, from its opening brace to the one that closes it.
  function firstObject(text) {
    const start = text.indexOf('{');
    let depth = 0;
    let quoted = false;
    for (let i = start; i >= 0 && i < text.length; i++) {
      const c = text[i];
      if (quoted) {
        if (c === '\\') i++;
        else if (c === '"') quoted = false;
      } else if (c === '"') {
        quoted = true;
      } else if (c === '{') {
        depth++;
      } else if (c === '}' && --depth === 0) {
        return text.slice(start, i + 1);
      }
    }
    return null;
  }

  /**
   * The account logged in, as X wrote it into the page it sent: a user record like parser.js makes, with the
   * follower count and Premium status that X's later responses only carry once you open your profile.
   * Null when nobody is logged in or X has changed that part of the page.
   */
  function pageViewer(doc) {
    try {
      for (const s of doc.querySelectorAll('script:not([src])')) {
        const text = s.textContent || '';
        if (!text.startsWith('window.__INITIAL_STATE__=')) continue;
        const state = JSON.parse(firstObject(text));
        const id = state.session && state.session.user_id;
        const u = id && state.entities.users.entities[id];
        if (!u || typeof u.screen_name !== 'string' || !/^[A-Za-z0-9_]{1,15}$/.test(u.screen_name)) return null;
        const count = Number(u.followers_count);
        return {
          id: String(id),
          handle: u.screen_name,
          name: String(u.name || u.screen_name),
          avatar: typeof u.profile_image_url_https === 'string' ? u.profile_image_url_https : null,
          followers: u.followers_count != null && Number.isFinite(count) ? count : null,
          verified: !!(u.is_blue_verified || u.verified),
          hasVerification: u.is_blue_verified !== undefined,
        };
      }
    } catch (_) { /* not the shape we know */ }
    return null;
  }

  /** Is something of X's own on top of the page: a photo or video opened from a post, or a dialog? */
  function overlayOpen(doc, pathname) {
    return /\/status\/\d+\/(?:photo|video)\/\d+/.test(pathname || '') ||
      !!doc.querySelector('#layers [aria-modal="true"], #layers [data-testid="mask"]');
  }

  // Grok and Chat in the bottom right corner. Closed, each is just a round button.
  const DRAWERS = '[data-testid="GrokDrawer"], [data-testid="chat-drawer-root"], [data-testid="DMDrawer"]';
  const DRAWER_MIN = 120;

  /** Is Grok or Chat open in the bottom right corner? */
  function drawerOpen(doc) {
    return [...doc.querySelectorAll(DRAWERS)].some((el) => el.offsetHeight > DRAWER_MIN);
  }

  /**
   * What the panel has to keep clear of: the window (less its scrollbars), the left and right edge of X's column of
   * posts (null if there is none), and the top of X's own buttons in the bottom right corner (vh if there are none).
   */
  function columns(doc) {
    const { clientWidth: vw, clientHeight: vh } = doc.documentElement;
    const column = doc.querySelector('[data-testid="primaryColumn"]');
    const { left = 0, right = 0 } = column ? column.getBoundingClientRect() : {};
    let corner = vh;
    for (const el of doc.querySelectorAll(DRAWERS)) {
      const r = el.getBoundingClientRect();
      if (r.height > 0 && r.height <= DRAWER_MIN) corner = Math.min(corner, Math.round(r.top));
    }
    const page = { vw, vh, posts: right > left ? { left: Math.round(left), right: Math.round(right) } : null, corner: Math.max(0, corner) };
    return doc.documentElement.dir === 'rtl' ? { ...page, rtl: true } : page;
  }

  /** X's pages without posts, which use their whole width (and the corner the panel sits in) for something else. */
  const noPosts = (pathname) => /^\/(?:messages|settings|jobs|compose\/articles|i\/(?:grok|chat|calls|money|flow|jobs|account_analytics|premium\w*))(?:\/|$)/i.test(pathname || '');

  NS.dom = { tweetIdentity, readMetrics, fromArticle, isPromoted, profileFollowers, accountHandle, pageViewer, overlayOpen, drawerOpen, columns, noPosts };
  if (typeof module === 'object' && module.exports) module.exports = NS.dom;
})(typeof globalThis !== 'undefined' ? globalThis : this);
