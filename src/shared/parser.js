// Extracts post and user records from X GraphQL responses, and the entries of
// the notifications feed (extractNotifications).
// Instead of hard-coding each timeline's shape (HomeTimeline, TweetDetail,
// SearchTimeline, UserTweets, ...), it walks the whole JSON tree and picks out
// anything shaped like a Tweet or a User, so it keeps working when X reshuffles
// the wrappers around them.
(function (root) {
  'use strict';
  const NS = (root.Clout = root.Clout || {});

  // full_text arrives HTML-escaped; X's index ranges count the unescaped text.
  const decodeEntities = (s) => s.replace(/&(amp|lt|gt);/g, (_, e) => ({ amp: '&', lt: '<', gt: '>' })[e]);

  const num = (v) => {
    if (v == null || v === '') return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  };

  // Post ids key stored objects (postLog, replyLog, curveTracks, ...), and page
  // scripts can forge payloads: only real numeric ids, never "__proto__".
  const ID_RE = /^\d{1,20}$/;
  const postId = (v) => (typeof v === 'string' && ID_RE.test(v) ? v : null);
  const str = (v) => (typeof v === 'string' && v ? v : null);

  function isTweetNode(n) {
    if (n.__typename && n.__typename !== 'Tweet') return false;
    return (
      postId(n.rest_id) !== null &&
      n.legacy && typeof n.legacy === 'object' &&
      n.legacy.favorite_count !== undefined &&
      n.core && n.core.user_results
    );
  }

  function isUserNode(n) {
    if (n.__typename === 'User') return true;
    return n.__typename === undefined && typeof n.rest_id === 'string' &&
      ((n.relationship_counts && n.relationship_counts.followers !== undefined) ||
        (n.legacy && n.legacy.followers_count !== undefined));
  }

  // X moved follower counts from legacy.followers_count to
  // relationship_counts.followers in 2026; read both.
  function userFollowers(u, L) {
    const rc = u.relationship_counts;
    return num(rc && rc.followers) ?? num(L.followers_count);
  }

  function hasReplyLimit(lar) {
    const list = lar && lar.limited_actions;
    return Array.isArray(list) && list.some((a) => a && a.action === 'Reply');
  }

  const HANDLE_RE = /^[A-Za-z0-9_]{1,15}$/;

  // X moved several user fields (screen_name, name, following, ...) out of
  // `legacy` in 2025, and counts in 2026; read both the new and old locations.
  function parseUser(u) {
    if (!u || typeof u !== 'object' || (u.__typename && u.__typename !== 'User')) return null;
    const L = u.legacy || {};
    const C = u.core || {};
    const handle = C.screen_name || L.screen_name;
    // A real X handle only: a page script can send forged data, and a handle that isn't a string
    // would break scoring and the panel for every later post.
    if (typeof handle !== 'string' || !HANDLE_RE.test(handle)) return null;
    const rel = u.relationship_perspectives || {};
    return {
      id: u.rest_id || L.id_str || null,
      handle,
      name: String(C.name || L.name || handle),
      avatar: (u.avatar && u.avatar.image_url) || L.profile_image_url_https || null,
      followers: userFollowers(u, L),
      verified: !!(u.is_blue_verified || L.verified || (u.verification && u.verification.verified)),
      // Partial user objects omit these; don't read "not Premium" into a missing field.
      hasVerification: u.is_blue_verified !== undefined || L.verified !== undefined || !!u.verification,
      bio: String(L.description || (u.profile_bio && u.profile_bio.description) || ''),
      youFollow: !!(rel.following ?? L.following),
      followsYou: !!(rel.followed_by ?? L.followed_by),
      protected: !!((u.privacy && u.privacy.protected) ?? L.protected),
    };
  }

  // Replies start with "@someone " in full_text; display_text_range (in code
  // points) marks the part the author actually wrote.
  function displayText(text, range) {
    if (!Array.isArray(range) || range.length !== 2) return text;
    return Array.from(text).slice(range[0], range[1]).join('');
  }

  // full_text holds every link as t.co/…; this maps each to what X shows in its place: the address
  // (shortened by X), or nothing for attached pictures and the post you quoted.
  function linkText(entities, media, isQuote, quotedId) {
    const out = {};
    for (const m of media) if (m && str(m.url)) out[m.url] = '';
    for (const u of entities.urls || []) {
      if (!u || !str(u.url)) continue;
      const quoted = isQuote && quotedId && POST_URL_RE.test(u.expanded_url || '') && u.expanded_url.includes('/status/' + quotedId);
      out[u.url] = quoted ? '' : str(u.display_url) || str(u.expanded_url) || u.url;
    }
    return out;
  }

  /** The text as X shows it, with t.co links replaced by what they stand for. */
  function readable(text, links) {
    return String(text == null ? '' : text)
      .replace(/https?:\/\/t\.co\/\w+/g, (u) => (links && Object.prototype.hasOwnProperty.call(links, u) ? links[u] : u)).trim();
  }

  function hostOf(url) {
    try { return new URL(url).hostname.toLowerCase(); } catch (_) { return null; }
  }

  // A link to a post on X: https://x.com/<handle>/status/<id> (or twitter.com, www.).
  const POST_URL_RE = /^https?:\/\/(?:www\.)?(?:x\.com|twitter\.com)\/[^/]+\/status\/\d+/i;

  function quotedRestId(qsr) {
    const r = qsr && qsr.result;
    if (!r) return null;
    return r.rest_id || (r.tweet && r.tweet.rest_id) || null;
  }

  function parseTweet(n, promoted, limited) {
    const L = n.legacy;
    if (L.retweeted_status_result) return null; // repost wrapper; the original is visited separately
    const user = parseUser(n.core.user_results.result);
    if (!user) return null;
    const id = n.rest_id || L.id_str;
    const note = n.note_tweet && n.note_tweet.note_tweet_results && n.note_tweet.note_tweet_results.result;
    const media = (L.extended_entities && L.extended_entities.media) || (L.entities && L.entities.media) || [];
    const cc = L.conversation_control || n.conversation_control;
    const fullText = decodeEntities(String((note && note.text) || L.full_text || ''));
    const entities = (note && note.entity_set) || L.entities || {};
    // X includes the quoted post's own URL as an entity. It isn't an external
    // link in your commentary, and shouldn't make every quote a "link post".
    const urls = (entities.urls || []).filter((u) => !POST_URL_RE.test(u.expanded_url || u.url || ''));
    const isQuote = !!L.is_quote_status;
    const quotedId = postId(L.quoted_status_id_str) || postId(quotedRestId(n.quoted_status_result));
    return {
      id,
      source: 'gql',
      authorId: user.id || L.user_id_str || null,
      handle: user.handle,
      name: user.name,
      avatar: user.avatar,
      followers: user.followers,
      verified: user.verified,
      bio: user.bio,
      youFollow: user.youFollow,
      followsYou: user.followsYou,
      createdAt: NS.util.snowflakeTime(id) || Date.parse(L.created_at) || null,
      text: fullText,
      displayText: note ? fullText : displayText(fullText, L.display_text_range),
      links: linkText(entities, media, isQuote, quotedId),
      urlCount: urls.length,
      linkDomains: urls.map((u) => hostOf(u.expanded_url || u.url)).filter(Boolean),
      hashtagCount: (entities.hashtags || []).length,
      mentionCount: (entities.user_mentions || []).length,
      mediaTypes: media.map((m) => m && m.type).filter(Boolean),
      isNote: !!note,
      lang: typeof L.lang === 'string' ? L.lang : null,
      likes: num(L.favorite_count) || 0,
      retweets: num(L.retweet_count) || 0,
      replies: num(L.reply_count) || 0,
      quotes: num(L.quote_count) || 0,
      bookmarks: num(L.bookmark_count),
      views: num(n.views && n.views.count),
      inReplyToId: postId(L.in_reply_to_status_id_str),
      inReplyToUserId: str(L.in_reply_to_user_id_str),
      inReplyToHandle: typeof L.in_reply_to_screen_name === 'string' && HANDLE_RE.test(L.in_reply_to_screen_name) ? L.in_reply_to_screen_name : null,
      conversationId: postId(L.conversation_id_str),
      isQuote,
      quotedId,
      hasMedia: media.length > 0,
      promoted: !!promoted,
      replyLimited: !!(limited || hasReplyLimit(n.limitedActionResults)),
      replyPolicy: (cc && cc.policy) || null,
    };
  }

  /** @returns {{tweets: object[], users: object[]}} */
  function extract(json) {
    const tweets = new Map();
    const users = new Map();

    const addTweet = (t) => {
      const prev = tweets.get(t.id);
      if (prev) t.promoted = prev.promoted && t.promoted; // organic sighting wins
      tweets.set(t.id, t);
    };

    const visit = (node, promoted, limited) => {
      if (!node || typeof node !== 'object') return;
      if (Array.isArray(node)) {
        for (let i = 0; i < node.length; i++) visit(node[i], false, false);
        return;
      }
      if (node.promotedMetadata || (typeof node.entryId === 'string' && node.entryId.startsWith('promoted'))) {
        promoted = true;
      }
      if (node.__typename === 'TweetWithVisibilityResults' && node.tweet) {
        visit(node.tweet, promoted, limited || hasReplyLimit(node.limitedActionResults));
        return;
      }
      if (isTweetNode(node)) {
        try {
          const t = parseTweet(node, promoted, limited);
          if (t) addTweet(t);
        } catch (err) { // one post in a form X hasn't used before shouldn't cost the rest of the response
          console.debug('[Reply Radar] skipped a post it could not read', err);
        }
        // Quoted / reposted posts nested inside are separate, non-promoted posts.
        for (const k of Object.keys(node)) {
          const v = node[k];
          if (v && typeof v === 'object') visit(v, false, false);
        }
        return;
      }
      if (isUserNode(node)) {
        const u = parseUser(node);
        if (u) {
          const key = u.handle.toLowerCase();
          const prev = users.get(key);
          if (prev && u.followers == null) u.followers = prev.followers;
          users.set(key, u);
        }
      }
      for (const k of Object.keys(node)) {
        const v = node[k];
        if (v && typeof v === 'object') visit(v, promoted, false);
      }
    };

    visit(json, false, false);
    return { tweets: [...tweets.values()], users: [...users.values()] };
  }

  /**
   * Best-effort reader for the notifications feed ("X liked your reply").
   * @returns {Array<{kind: 'like'|'other', text, targetIds: string[], fromUserIds: string[], fromHandles: string[]}>}
   */
  function extractNotifications(json) {
    const out = [];
    const handles = new Map();
    const visit = (node) => {
      if (!node || typeof node !== 'object') return;
      if (Array.isArray(node)) {
        for (const v of node) visit(v);
        return;
      }
      if (typeof node.screen_name === 'string' && (node.id_str || node.id)) handles.set(String(node.id_str || node.id), node.screen_name);
      if (isUserNode(node)) {
        const u = parseUser(node);
        if (u && u.id) handles.set(String(u.id), u.handle);
      }
      const agg = node.template && node.template.aggregateUserActionsV1;
      if (agg) {
        const text = (node.message && node.message.text) || '';
        const icon = (node.icon && node.icon.id) || '';
        out.push({
          kind: /heart|like/i.test(icon) || /\bliked\b/i.test(text) ? 'like' : 'other',
          text,
          targetIds: (agg.targetObjects || []).map((o) => o && o.tweet && o.tweet.id && postId(String(o.tweet.id))).filter(Boolean),
          fromUserIds: (agg.fromUsers || []).map((o) => o && o.user && o.user.id && String(o.user.id)).filter(Boolean),
        });
      }
      for (const k of Object.keys(node)) {
        const v = node[k];
        if (v && typeof v === 'object') visit(v);
      }
    };
    visit(json);
    for (const n of out) n.fromHandles = n.fromUserIds.map((id) => handles.get(id)).filter(Boolean);
    return out;
  }

  NS.parser = { extract, extractNotifications, parseUser, readable };
  if (typeof module === 'object' && module.exports) module.exports = NS.parser;
})(typeof globalThis !== 'undefined' ? globalThis : this);
