// Content-script entry point: receives captured API data, keeps a cache of
// posts you have scrolled past, scores them, decorates the page, and collects
// the datasets the learning models are fitted on.
(function () {
  'use strict';
  // Firefox's browser namespace provides promises; older Chromium uses chrome.
  const ext = globalThis.browser ?? globalThis.chrome;
  const NS = globalThis.Clout;
  const {
    settings: Settings, parser: Parser, scoring: Scoring, learn: Learn, dom: Dom, ui: UI,
    curves: Curves, field: Field, relevance: Relevance, coach: Coach,
  } = NS;

  const MAX_CACHE = 2500;
  const MAX_AUTHORS = 3000;
  const MAX_MY_POSTS = 1500;
  const MAX_POST_SAMPLES = 12;
  const MAX_REPLIERS = 100;
  const MAX_FEEDBACK = 2000;
  const MAX_SEEN = 20000;
  const RECENT_PER_AUTHOR = 30; // post ids remembered per author so posting hours aren't double-counted
  const MAX_BG_IDS = 3000;
  const MAX_POS_IDS = 3000; // replies already counted as "posts like this", across tabs and sessions
  // Settings that change what the learned models are; other settings only need a repaint.
  const MODEL_SETTINGS = ['useLearning', 'useRelevance', 'lifespanMin', 'replyShare', 'competitionK', 'competitionExp', 'premiumCompetitionFactor', 'myHandle', 'nicheKeywords', 'topicFocus', 'myFollowersOverride'];
  const MAX_FOLLOWER_POINTS = 5000;
  const RENDER_DEBOUNCE_MS = 200;
  const RESCORE_INTERVAL_MS = 30 * 1000;
  const PANEL_INTERVAL_MS = 15 * 1000;
  const REFIT_INTERVAL_MS = 10 * 60 * 1000;
  const PANEL_SIZE = 10;
  const LATE_SNAPSHOT_MS = 10 * 60 * 1000;
  // One follower reading per 2h. Coach.followerAttribution skips readings under 1h
  // apart, so every logged point is usable, and MAX_FOLLOWER_POINTS spans at least a year.
  const FOLLOWER_LOG_GAP_MS = 2 * 3600 * 1000;
  const MAX_PENDING = 60; // page payloads held while boot loads storage
  // Catch-up: "#rr-catchup=<days>" on your Replies tab or profile scrolls it for you. X's Replies
  // tab lists only replies (and posts you continued in a thread), so a Replies-tab catch-up goes
  // on to your Posts tab; "&after=<replies>.<rebuilt>" carries its counts into that one's summary.
  const CATCHUP_RE = /^#rr-catchup(?:=(\d{1,4}))?(?:&after=(\d{1,6})\.(\d{1,6}))?(?:&k=([a-z0-9]{8,40}))?$/;
  // Import: "#rr-import=<days>" on any X page finds the account logged in, then catches up on it.
  const IMPORT_RE = /^#rr-import(?:=(\d{1,4}))?(?:&k=([a-z0-9]{8,40}))?$/;
  // Either link carries a one-time key (&k=) that the popup, the insights page or this script saved
  // just before opening it (Settings.authorizeLink). A link from anywhere else, such as a web page or
  // a post, has no valid key: it asks before it scrolls anything or changes your handle.
  const IMPORT_FIND_MS = 20000; // how long to wait for X's side bar to name the account
  const IMPORT_POLL_MS = 500;
  const CATCHUP_DEFAULT_DAYS = 30;
  const CATCHUP_START_MS = 2500; // let X render the first page before scrolling
  const CATCHUP_STEP_MS = 1800; // one scroll per step, about the pace of reading
  const CATCHUP_IDLE_STEPS = 8; // steps in a row without a new post of yours: X has nothing older
  const CATCHUP_MAX_MS = 20 * 60 * 1000;
  const BG_SAMPLE_RATE = 15; // 1 in 15 newly seen posts is a background example for the interest model

  const store = NS.store.createStore({
    defaults: {
      replyLog: {}, authorStats: {}, curveTracks: {}, threadObs: {},
      followerLog: [], postLog: {}, myPosts: {}, relevance: Relevance.empty(),
    },
    delays: { curveTracks: 30000, threadObs: 30000, relevance: 10000 },
  });
  const D = store.data;

  // Read at document_start, before X's router runs, then dropped from the address so a reload
  // doesn't start again. The insights page and popup link here; see the catch-up section.
  const hashRequest = (() => {
    const hash = location.hash || '';
    const imp = hash.startsWith('#rr-import');
    const m = imp ? IMPORT_RE.exec(hash) : CATCHUP_RE.exec(hash);
    if (!m) return null;
    try { history.replaceState(history.state, '', location.pathname + location.search); } catch (_) { /* keep going */ }
    return {
      kind: imp ? 'import' : 'catchup',
      days: Math.min(3650, Math.max(1, Number(m[1]) || CATCHUP_DEFAULT_DAYS)),
      after: !imp && m[2] != null ? { replies: Number(m[2]), rebuilt: Number(m[3]) } : null,
      key: (imp ? m[2] : m[4]) || null,
      trusted: false, // set at boot if the key matches the one saved in storage
    };
  })();

  const state = {
    ready: false,
    pending: [],
    settings: Settings.normalize(),
    profile: {},
    onboarding: null, // { done, how, at } once the first-run import was made or skipped
    pageFollowers: null, // { handleL, n }: the follower count this tab last read off its own page
    models: Learn.emptyModels(),
    cache: new Map(), // post id -> record, oldest first
    replied: new Set(), // ids of posts you replied to
    seen: new Set(), // post ids seen this session
    batches: 0,
  };

  const alive = () => {
    try { return !!(ext.runtime && ext.runtime.id); } catch (_) { return false; }
  };
  async function storageSet(obj) {
    if (!alive()) return;
    try { await ext.storage.local.set(obj); } catch (_) { /* extension reloaded */ }
  }
  async function storageRemove(key) {
    if (!alive()) return;
    try { await ext.storage.local.remove(key); } catch (_) { /* extension reloaded */ }
  }
  function saveSettings(patch) {
    state.settings = Settings.normalize({ ...state.settings, ...patch });
    storageSet({ settings: state.settings });
  }

  const me = () => Settings.effectiveMe(state.settings, state.profile);
  const ctx = (now = Date.now()) => ({
    settings: state.settings,
    me: me(),
    now,
    models: { ...state.models, relevance: state.settings.useRelevance ? D.relevance : null },
    authorStats: D.authorStats,
    replied: state.replied,
    feedback: feedbackMap(),
  });

  const hasOwn = (o, k) => !!o && Object.prototype.hasOwnProperty.call(o, k);
  const ownGet = (o, k) => (hasOwn(o, k) ? o[k] : undefined);
  // Handles key plain objects; "__proto__" (a valid X handle) must never be one.
  const safeKey = (k) => typeof k === 'string' && k !== '__proto__';
  const feedbackMap = () => (D.relevance && D.relevance.fb) || {};

  function refreshReplied() {
    state.replied = new Set(Object.values(D.replyLog).map((e) => e && e.parentId).filter(Boolean));
  }

  let refitTimer = 0;
  function scheduleRefit(delay = 3000) {
    clearTimeout(refitTimer);
    refitTimer = setTimeout(refit, delay);
  }
  function refit() {
    refitTimer = 0;
    try {
      state.models = Learn.fitAll(D, state.settings);
    } catch (err) {
      console.debug('[Reply Radar] refit failed', err);
    }
    repaintAll();
  }

  // --------------------------------------------- bridge from the page hook --

  document.addEventListener('clout:payload', (e) => {
    if (typeof e.detail !== 'string' || !checkAlive()) return;
    if (state.ready) {
      ingest(e.detail);
    } else {
      state.pending.push(e.detail);
      if (state.pending.length > MAX_PENDING) state.pending.shift();
    }
  });
  const announce = () => document.dispatchEvent(new CustomEvent('clout:content-ready'));
  document.addEventListener('clout:hook-ready', announce);
  announce();

  // ------------------------------------------------- captured API payloads --

  /** One captured response, as sent by src/inject/hook.js: operation name + NUL + raw JSON text. */
  function ingest(detail) {
    const sep = detail.indexOf('\u0000');
    if (sep <= 0) return;
    const op = detail.slice(0, sep);
    let json;
    try {
      json = JSON.parse(detail.slice(sep + 1));
    } catch (_) {
      return;
    }
    try {
      if (op.startsWith('Notifications')) handleNotifications(json);
      const out = Parser.extract(json);
      for (const u of out.users) noteUser(u);
      if (!out.tweets.length) return;
      const now = Date.now();
      const batch = new Map();
      // Each post's cached copy from before this response. A reply's snapshot needs
      // its parent as it was before you replied; this response may carry a later copy.
      const earlier = new Map();
      for (const t of out.tweets) {
        t.capturedAt = now;
        batch.set(t.id, t);
        const prev = state.cache.get(t.id);
        if (prev) earlier.set(t.id, prev);
        remember(t);
      }
      learnFromBatch(op, batch, now, earlier);
    } catch (err) {
      console.debug('[Reply Radar] could not process', op, err);
      return;
    }
    scheduleRender();
    schedulePanel();
  }

  function remember(t) {
    const prev = state.cache.get(t.id);
    if (prev) {
      state.cache.delete(t.id);
      if (prev.source === 'gql' && t.source !== 'gql') t = prev; // never downgrade to page-only data
      else if (prev.source === 'gql') {
        t.promoted = prev.promoted && t.promoted;
        if (t.followers == null) t.followers = prev.followers;
      }
    }
    state.cache.set(t.id, t);
    if (state.cache.size > MAX_CACHE) {
      let drop = state.cache.size - MAX_CACHE + 200;
      for (const k of state.cache.keys()) {
        if (drop-- <= 0) break;
        state.cache.delete(k);
      }
    }
  }

  /** Keep a follower history for attribution (readings at least FOLLOWER_LOG_GAP_MS apart). */
  function logFollowers(n) {
    const now = Date.now();
    const last = D.followerLog[D.followerLog.length - 1];
    if (last && now - last[0] < FOLLOWER_LOG_GAP_MS) return;
    store.mutate('followerLog', (log) => {
      const l = log[log.length - 1];
      if (!l || now - l[0] >= FOLLOWER_LOG_GAP_MS) log.push([now, n]);
      if (log.length > MAX_FOLLOWER_POINTS) log.splice(0, log.length - MAX_FOLLOWER_POINTS);
    });
  }

  /** Auto-detect your follower count and Premium status; keep a follower history. */
  function noteUser(u) {
    const handleL = state.settings.myHandle.toLowerCase();
    if (!handleL || u.handle.toLowerCase() !== handleL) return;
    const p = state.profile || {};
    const same = p.handleL === handleL;
    const followers = u.followers ?? (same ? p.followers : null);
    const followersFrom = u.followers != null ? 'api' : same ? p.followersFrom : undefined;
    const premium = u.hasVerification ? u.verified : same ? p.premium : u.verified;
    if (u.followers != null) logFollowers(u.followers);
    const avatar = u.avatar || p.avatar || null;
    if (same && p.followers === followers && p.followersFrom === followersFrom && p.premium === premium && p.avatar === avatar) return;
    state.profile = {
      handleL, handle: u.handle, id: u.id, name: u.name, avatar,
      followers, followersFrom, premium, updatedAt: Date.now(),
    };
    storageSet({ profile: state.profile });
    schedulePanel();
  }

  /** Fallback for when X's data carries no follower count: read it off your profile header. */
  function noteFollowersFromPage() {
    const handleL = state.settings.myHandle.toLowerCase();
    if (!handleL || location.pathname.split('/')[1].toLowerCase() !== handleL) return;
    const p = state.profile && state.profile.handleL === handleL ? state.profile : { handleL, handle: state.settings.myHandle };
    if (p.followers != null && p.followersFrom !== 'page') return; // an exact API count wins
    const n = Dom.profileFollowers(document, handleL);
    if (n == null) return;
    logFollowers(n);
    // Only a new reading is written. Another tab's page may show a different count,
    // and re-asserting ours over each of its writes would loop between the tabs.
    const last = state.pageFollowers;
    if (last && last.handleL === handleL && last.n === n) return;
    state.pageFollowers = { handleL, n };
    if (p.followers === n && p.followersFrom === 'page') return;
    state.profile = { ...p, followers: n, followersFrom: 'page', updatedAt: Date.now() };
    storageSet({ profile: state.profile });
    schedulePanel();
  }

  // ------------------------------------------------------ learning signals --

  const hashId = (id) => parseInt(String(id).slice(-6), 10) || 0;

  function touchAuthor(stats, handleL, now) {
    const a = hasOwn(stats, handleL) ? stats[handleL] : (stats[handleL] = {});
    a.updatedAt = now;
    return a;
  }

  function pruneAuthors(stats) {
    const handles = Object.keys(stats);
    if (handles.length <= MAX_AUTHORS + 200) return;
    handles.sort((a, b) => (stats[a].updatedAt || 0) - (stats[b].updatedAt || 0));
    for (const h of handles.slice(0, handles.length - MAX_AUTHORS)) delete stats[h];
  }

  // On your topic: one of your niche keywords is in the post or, with the optional AI and
  // research topic switched on, the built-in classifier says it is about AI or academia.
  let nicheMatch = { list: null, match: null };
  function onYourTopic(t) {
    const S = state.settings;
    if (nicheMatch.list !== S.nicheKeywords) nicheMatch = { list: S.nicheKeywords, match: NS.util.keywordMatcher(S.nicheKeywords) };
    if (nicheMatch.match.size && nicheMatch.match(t.text || '').length) return true;
    return S.topicFocus !== 'off' && NS.topic.classifyText(t.text || '', t.linkDomains).p >= 0.5;
  }

  // What the reply-target list needs to know about a post's author. Worked out now as
  // plain values because the store replays the authorStats edit later, at flush.
  function authorInfo(t) {
    const info = { handle: t.handle, name: t.name, followers: t.followers, onTopic: onYourTopic(t) };
    if (t.bio) { // page-only records and partial user objects carry no bio; keep what's stored
      const a = NS.topic.classifyAuthor(t.bio);
      info.tier = a.tier;
      info.tierLabel = a.label;
    }
    return info;
  }

  function learnFromBatch(op, batch, now, earlier = new Map()) {
    const meL = state.settings.myHandle.toLowerCase();
    const isCreate = /^Create(Note)?Tweet$/.test(op);
    const prune = ++state.batches % 20 === 0;
    const curveRecs = [];
    const fresh = [];
    const engaged = [];

    for (const t of batch.values()) {
      if (t.handle.toLowerCase() === meL && !t.inReplyToId) recordMyPost(t, batch, isCreate);
    }
    const repliersSeen = [];
    const mineAt = []; // when each of your posts in this batch was made, for the catch-up's position

    for (const t of batch.values()) {
      const handleL = t.handle.toLowerCase();
      const isNew = !state.seen.has(t.id);
      state.seen.add(t.id);
      // Copy by value: the cached record keeps changing before the op is replayed at flush.
      if (t.views > 0 && !t.promoted) {
        curveRecs.push({ id: t.id, createdAt: t.createdAt, capturedAt: t.capturedAt, views: t.views, followers: t.followers });
      }

      if (handleL === meL) {
        if (catchup.active) {
          noteCatchup(t);
          if (t.createdAt) mineAt.push(t.createdAt);
        }
        if (!t.inReplyToId) continue; // logged above
        if ((t.inReplyToHandle || '').toLowerCase() === meL || (t.inReplyToUserId && t.inReplyToUserId === t.authorId)) noteThreadPart(t);
        else {
          recordMyReply(t, isCreate, batch, earlier);
          noteOwnConversationReply(t); // answering a commenter under one of your posts
        }
        continue;
      }
      // Someone replying directly to one of your posts.
      if (t.inReplyToId && t.inReplyToId === t.conversationId && ownGet(D.postLog, t.conversationId)) {
        repliersSeen.push([t.conversationId, handleL]);
      }
      if (isNew && !t.promoted && safeKey(handleL)) fresh.push({ id: t.id, handleL, createdAt: t.createdAt, text: t.text, author: authorInfo(t) });

      // The author answered one of your replies.
      const mine = t.inReplyToId && ownGet(D.replyLog, t.inReplyToId);
      if (mine && (mine.parentHandle || '').toLowerCase() === handleL && !mine.replyBack) {
        store.mutate('replyLog', (log) => { if (log[mine.id]) log[mine.id].replyBack = true; });
        noteReplyBack(handleL, mine.id);
      }
      // The author replying to someone inside their own conversation: they engage with repliers.
      if (t.inReplyToId && t.conversationId && t.conversationId !== t.id && t.inReplyToUserId !== t.authorId) {
        const rootPost = batch.get(t.conversationId) || state.cache.get(t.conversationId);
        if (rootPost && rootPost.authorId && rootPost.authorId === t.authorId && safeKey(handleL)) {
          const cur = ownGet(D.authorStats, handleL);
          if (!cur || !(cur.convos || []).includes(t.conversationId)) engaged.push([handleL, t.conversationId]);
        }
      }
    }

    if (mineAt.length) catchupPosition(mineAt);

    if (repliersSeen.length) {
      store.mutate('postLog', (log) => {
        for (const [postId, handleL] of repliersSeen) {
          const e = ownGet(log, postId);
          if (!e) continue;
          e.repliers = e.repliers || [];
          if (!e.repliers.includes(handleL) && e.repliers.length < MAX_REPLIERS) e.repliers.push(handleL);
        }
      });
    }

    if (curveRecs.length) {
      store.mutate('curveTracks', (tracks) => {
        for (const t of curveRecs) Curves.addSample(tracks, t, now);
        if (prune) Curves.prune(tracks, { now });
      });
    }

    // A root post cached long ago has stale views relative to its replies, so only use recent ones.
    const rows = Field.collect(batch, (id) => {
      const root = state.cache.get(id);
      return root && now - root.capturedAt < 10 * 60000 ? root : undefined;
    });
    if (rows.length) store.mutate('threadObs', (s) => Field.merge(s, rows));

    if (fresh.length || engaged.length) {
      store.mutate('authorStats', (stats) => {
        for (const t of fresh) {
          const a = touchAuthor(stats, t.handleL, now);
          const info = t.author;
          a.handle = info.handle;
          if (info.name) a.name = info.name;
          if (info.followers != null) a.followers = info.followers;
          if (info.tier !== undefined) {
            a.tier = info.tier;
            a.tierLabel = info.tierLabel;
          }
          // Remembered per author (in storage) so reloads and other tabs don't count a post twice.
          a.recent = a.recent || [];
          if (a.recent.includes(t.id)) continue;
          a.recent.push(t.id);
          a.n = (a.n || 0) + 1; // posts seen, and how many were on your topic
          if (info.onTopic) a.nTopic = (a.nTopic || 0) + 1;
          if (a.recent.length > RECENT_PER_AUTHOR) a.recent.splice(0, a.recent.length - RECENT_PER_AUTHOR);
          const hour = new Date(t.createdAt).getUTCHours();
          a.hours = a.hours || {};
          a.hours[hour] = (a.hours[hour] || 0) + 1;
        }
        for (const [handleL, convId] of engaged) {
          const a = touchAuthor(stats, handleL, now);
          a.convos = [...new Set([...(a.convos || []), convId])].slice(-5);
        }
        pruneAuthors(stats);
      });
    }

    const background = fresh.filter((t) => hashId(t.id) % BG_SAMPLE_RATE === 0);
    if (background.length && state.settings.useRelevance) {
      const docs = background.map((t) => [t.id, Relevance.tokenize(t.text)]);
      store.mutate('relevance', (m) => {
        m.bgIds = m.bgIds || [];
        for (const [id, tokens] of docs) {
          if (m.bgIds.includes(id)) continue; // already sampled in another tab or session
          m.bgIds.push(id);
          Relevance.add(m, tokens, 'bg');
        }
        if (m.bgIds.length > MAX_BG_IDS) m.bgIds.splice(0, m.bgIds.length - MAX_BG_IDS);
        if (prune) Relevance.prune(m);
      });
    }
    if (state.seen.size > MAX_SEEN) {
      let drop = state.seen.size - MAX_SEEN + 2000;
      for (const id of state.seen) {
        if (drop-- <= 0) break;
        state.seen.delete(id);
      }
    }
  }

  // ------------------------------------------ your replies and reply-backs --

  function noteReplyBack(handleL, replyId) {
    if (!safeKey(handleL)) return;
    const cur = ownGet(D.authorStats, handleL);
    if (cur && (cur.replyBacks || []).includes(replyId)) return;
    const now = Date.now();
    store.mutate('authorStats', (stats) => {
      const a = touchAuthor(stats, handleL, now);
      a.replyBacks = [...new Set([...(a.replyBacks || []), replyId])].slice(-10);
    });
  }

  /** "X liked your reply" in the notifications feed, where X is the author you replied to. */
  function handleNotifications(json) {
    for (const n of Parser.extractNotifications(json)) {
      if (n.kind !== 'like') continue;
      const from = new Set(n.fromHandles.map((h) => h.toLowerCase()));
      for (const id of n.targetIds) {
        const e = ownGet(D.replyLog, id);
        const parentL = e && (e.parentHandle || '').toLowerCase();
        if (!e || e.authorLiked || !from.has(parentL)) continue;
        store.mutate('replyLog', (log) => { if (log[id]) log[id].authorLiked = true; });
        noteReplyBack(parentL, id);
      }
    }
  }

  function recordMyReply(t, isCreate, batch, earlier = new Map()) {
    const prev = ownGet(D.replyLog, t.id);
    const parent = batch.get(t.inReplyToId) || state.cache.get(t.inReplyToId);
    const text = t.displayText != null ? t.displayText : t.text || '';
    const patch = {
      id: t.id,
      parentId: t.inReplyToId,
      parentHandle: t.inReplyToHandle,
      createdAt: t.createdAt,
      text: String(text).slice(0, 280),
      style: Coach.styleOf(text, { hasMedia: t.hasMedia, urlCount: t.urlCount || 0 }),
      metrics: { views: t.views, likes: t.likes, replies: t.replies, retweets: t.retweets, observedAt: t.capturedAt },
    };
    if (parent && !(prev && prev.parent)) {
      patch.parent = { handle: parent.handle, followers: parent.followers, verified: parent.verified };
    }
    if (!(prev && prev.snapshot)) {
      const snapshot = replySnapshot(t, parent, earlier.get(t.inReplyToId), isCreate);
      if (snapshot) patch.snapshot = snapshot;
      if (snapshot && snapshot.est && catchup.active) catchup.rebuilt++;
    }
    // Replying is the strongest "I want posts like this" signal.
    if (!prev && parent && state.settings.useRelevance) {
      const tokens = Relevance.tokenize(parent.text);
      const id = t.id;
      store.mutate('relevance', (m) => {
        // Two tabs can both see this reply before either has saved it: count it once.
        m.posIds = Array.isArray(m.posIds) ? m.posIds : [];
        if (m.posIds.includes(id)) return;
        m.posIds.push(id);
        if (m.posIds.length > MAX_POS_IDS) m.posIds.splice(0, m.posIds.length - MAX_POS_IDS);
        Relevance.add(m, tokens, 'pos', parent.handle, 1);
      });
    }
    store.mutate('replyLog', (log) => {
      log[t.id] = Learn.mergeReply(log[t.id], patch);
      Learn.pruneLog(log);
    });
    if (patch.parentId) state.replied.add(patch.parentId);
    if (!prev || patch.snapshot) {
      // The first capture (snapshot, interest signal) is never retaken: save it
      // now rather than on the delayed timer, in case the tab closes soon.
      store.flush(['replyLog', 'relevance']);
      scheduleRefit();
    }
  }

  /**
   * What the model predicted at the moment you replied, from the best copy of the post there is.
   * Only a copy from before you replied shows it as you saw it (later ones count your reply and others):
   * this response's copy, or else the one cached before it arrived. Display filters such as the
   * post-age limit don't apply, since you replied anyway.
   *   - live: a copy from before the reply, and the reply seen as you posted it (or within 10 minutes);
   *   - est 'sighting' / 'curve': a reply seen later, e.g. one posted from the X app. The post is
   *     rebuilt as of your reply from an earlier sighting, or wound back along its view curve
   *     from the later one (Scoring.asOf). Its outcome is partly known, so it is marked as estimated.
   */
  function replySnapshot(t, parent, earlierCopy, isCreate) {
    const at = t.createdAt;
    if (!at) return null;
    const fresh = isCreate || Date.now() - at < LATE_SNAPSHOT_MS;
    const before = [parent, earlierCopy].find((p) => p && p.capturedAt <= at + 60000);
    if (before && fresh) return Scoring.scoreTweet(before, { ...ctx(at), forSnapshot: true }).snapshot;
    const then = before ? { ...before, rebuilt: 'sighting' }
      : Scoring.asOf(parent, at, state.models, state.settings, ownGet(D.curveTracks, t.inReplyToId));
    if (!then) return null;
    // Author answers found since the reply weren't known when you made it.
    const res = Scoring.scoreTweet(then, { ...ctx(at), forSnapshot: true, authorStats: authorStatsBefore(then.handle, at) });
    if (!res.snapshot) return null;
    return { ...res.snapshot, est: then.rebuilt, seenAgeMin: Math.round((((parent || then).capturedAt) - then.createdAt) / 60000) };
  }

  // authorStats with one author's reply-backs limited to replies you made before `at`.
  function authorStatsBefore(handle, at) {
    const key = String(handle || '').toLowerCase();
    const a = ownGet(D.authorStats, key);
    if (!a || !(a.replyBacks || []).length) return D.authorStats;
    const replyBacks = a.replyBacks.filter((id) => (NS.util.snowflakeTime(id) || Infinity) < at);
    return Object.assign(Object.create(null), D.authorStats, { [key]: { ...a, replyBacks } });
  }

  // -------------------------------------------------------- your own posts --

  // Keep up to MAX_POST_SAMPLES [ageMin, views, likes, replies, reposts, quotes, bookmarks]
  // readings per post: a new one every 10+ min, otherwise refresh the latest. Over the
  // cap, the reading closest to the one before it goes, sparing the first and latest,
  // the first at 30–120 min with views, and the first at 24–72h (reach.MIN_AGE–MAX_AGE).
  function addPostSample(samples, sample) {
    const last = samples[samples.length - 1];
    const crossesMaturity = last && last[0] < NS.reach.MIN_AGE && sample[0] >= NS.reach.MIN_AGE;
    const firstMature = samples.find((s) => s[0] >= NS.reach.MIN_AGE && s[0] <= NS.reach.MAX_AGE);
    const firstEarly = samples.find((s) => s[0] >= 30 && s[0] <= 120 && s[1] > 0);
    const entersEarly = !firstEarly && sample[0] >= 30 && sample[0] <= 120 && sample[1] > 0;
    if (!last || sample[0] >= last[0] + 10 || crossesMaturity || entersEarly ||
        ((last === firstMature || last === firstEarly) && sample[0] > last[0])) samples.push(sample);
    else if (sample[0] >= last[0] && sample[1] >= last[1]) samples[samples.length - 1] = sample;
    else return;
    while (samples.length > MAX_POST_SAMPLES) {
      let at = -1;
      const mature = samples.find((s) => s[0] >= NS.reach.MIN_AGE && s[0] <= NS.reach.MAX_AGE);
      const early = samples.find((s) => s[0] >= 30 && s[0] <= 120 && s[1] > 0);
      for (let i = 1; i < samples.length - 1; i++) {
        if (samples[i] === mature || samples[i] === early) continue;
        if (at < 0 || samples[i][0] - samples[i - 1][0] < samples[at][0] - samples[at - 1][0]) at = i;
      }
      if (at < 0) break;
      samples.splice(at, 1);
    }
  }

  /** Your own original or quote post: features, metrics over time, and (for quotes) the quoted post. */
  function recordMyPost(t, batch, isCreate) {
    const text = t.displayText != null ? t.displayText : t.text || '';
    const mediaTypes = t.mediaTypes || [];
    const style = Coach.styleOf(text, { hasMedia: mediaTypes.length > 0, urlCount: t.urlCount || 0 });
    const base = {
      id: t.id,
      kind: t.isQuote ? 'quote' : 'post',
      createdAt: t.createdAt,
      text: String(text).slice(0, 4000),
      len: style.len,
      mediaTypes,
      urlCount: t.urlCount || 0,
      hashtagCount: t.hashtagCount || 0,
      mentionCount: t.mentionCount || 0,
      isNote: !!t.isNote,
      question: style.question,
      emoji: style.emoji,
      topics: Relevance.tokenize(text).slice(0, 15),
    };
    const metrics = {
      views: t.views, likes: t.likes, replies: t.replies, reposts: t.retweets,
      quotes: t.quotes, bookmarks: t.bookmarks, observedAt: t.capturedAt,
    };
    const age = Math.round(((t.capturedAt - t.createdAt) / 60000) * 10) / 10;
    const sample = Number.isFinite(t.views) && t.views >= 0 ? [age, t.views, t.likes, t.replies, t.retweets, t.quotes, t.bookmarks] : null;

    // What the quoted post looked like when you quoted it. A later sighting has
    // more views than you saw, so only a capture from before the quote counts.
    let quoted = null;
    const src = t.isQuote && t.quotedId ? batch.get(t.quotedId) || state.cache.get(t.quotedId) : null;
    if (src) {
      quoted = { id: src.id, handle: src.handle, followers: null, views: null, replies: null, ageMin: (t.createdAt - src.createdAt) / 60000, remaining: null, atQuote: false };
      const fresh = isCreate || Date.now() - t.createdAt < LATE_SNAPSHOT_MS;
      if (fresh && src.capturedAt <= t.createdAt + 60000 && src.capturedAt >= t.createdAt - LATE_SNAPSHOT_MS) {
        const res = Scoring.scoreTweet(src, { ...ctx(t.createdAt), forSnapshot: true }); // you quoted it, so display filters don't apply
        quoted.views = src.views;
        quoted.atQuote = true;
        quoted.followers = src.followers;
        quoted.replies = src.replies;
        quoted.remaining = res.model ? res.model.remaining : null;
      }
    }

    store.mutate('postLog', (log) => {
      const prev = ownGet(log, t.id);
      const e = prev ? { ...prev, ...base } : { ...base, threadIds: [], threadLen: 0, engagedIds: [], firstEngageMin: null, repliers: [], samples: [] };
      if ((!prev || !prev.metrics || prev.metrics.observedAt <= metrics.observedAt) && (sample || !(prev && prev.metrics))) e.metrics = metrics;
      if (quoted && !(prev && prev.quoted && prev.quoted.atQuote)) e.quoted = quoted;
      if (e.followersAtPost == null && age >= 0 && age <= 10 && t.followers > 0) e.followersAtPost = t.followers;
      e.samples = e.samples || [];
      if (sample) addPostSample(e.samples, sample);
      log[t.id] = e;
      const ids = Object.keys(log);
      if (ids.length > MAX_MY_POSTS) {
        ids.sort((a, b) => (log[a].createdAt || 0) - (log[b].createdAt || 0));
        for (const id of ids.slice(0, ids.length - MAX_MY_POSTS)) delete log[id];
      }
    });
  }

  /** A follow-up post in your own thread. */
  function noteThreadPart(t) {
    const rootId = t.conversationId;
    if (!rootId || rootId === t.id || !ownGet(D.postLog, rootId)) return;
    store.mutate('postLog', (log) => {
      const e = ownGet(log, rootId);
      if (!e) return;
      e.threadIds = e.threadIds || [];
      if (!e.threadIds.includes(t.id) && e.threadIds.length < MAX_REPLIERS) e.threadIds.push(t.id);
      e.threadLen = e.threadIds.length;
    });
  }

  /** You answered a commenter under one of your own posts. */
  function noteOwnConversationReply(t) {
    const rootId = t.conversationId;
    if (!rootId || !ownGet(D.postLog, rootId)) return;
    store.mutate('postLog', (log) => {
      const e = ownGet(log, rootId);
      if (!e) return;
      e.engagedIds = e.engagedIds || [];
      if (e.engagedIds.includes(t.id)) return;
      if (e.engagedIds.length < MAX_REPLIERS) e.engagedIds.push(t.id);
      const mins = Math.max(0, (t.createdAt - e.createdAt) / 60000);
      e.firstEngageMin = e.firstEngageMin == null ? mins : Math.min(e.firstEngageMin, mins);
    });
  }

  // -------------------------------------------------------------- feedback --

  function onFeedback(id, action) {
    const t = state.cache.get(id);
    if (action === 'favorite' || action === 'ignore') {
      if (!t) return;
      const key = action === 'favorite' ? 'favoriteAuthors' : 'ignoredAuthors';
      saveSettings({ [key]: [...state.settings[key], t.handle] });
      repaintAll();
      return;
    }
    const prev = feedbackMap()[id];
    const v = action === 'up' ? 1 : action === 'down' ? -1 : 0;
    if ((prev ? prev.v : 0) === v) return;
    if (!t && !prev) return; // post no longer cached and nothing to undo
    const entry = v ? { v, t: Date.now(), h: t ? t.handle : prev.h, tok: t ? Relevance.tokenize(t.text) : prev.tok || [] } : null;
    // The vote and its effect on the counts live in one key, and the change is
    // worked out against the stored vote at replay, so tabs can't double-apply it.
    // 👍/👎 count double compared to the implicit signal of replying.
    store.mutate('relevance', (m) => {
      m.fb = m.fb || {};
      const old = hasOwn(m.fb, id) ? m.fb[id] : null;
      if ((old ? old.v : 0) === v) return;
      if (old) Relevance.remove(m, old.tok || [], old.v > 0 ? 'pos' : 'neg', old.h, 2);
      if (entry) {
        Relevance.add(m, entry.tok, v > 0 ? 'pos' : 'neg', entry.h, 2);
        m.fb[id] = entry;
      } else {
        delete m.fb[id];
      }
      const ids = Object.keys(m.fb);
      if (ids.length > MAX_FEEDBACK) {
        ids.sort((a, b) => m.fb[a].t - m.fb[b].t);
        for (const k of ids.slice(0, ids.length - MAX_FEEDBACK)) delete m.fb[k];
      }
    });
    store.flush(['relevance']); // a vote shouldn't wait out the 10s relevance delay
    repaintAll();
  }

  // ------------------------------------------------------------- rendering --

  let renderTimer = 0;
  function scheduleRender() {
    if (!renderTimer) renderTimer = setTimeout(() => { renderTimer = 0; render(); }, RENDER_DEBOUNCE_MS);
  }

  /** Force every badge and the panel to repaint (after settings/model/feedback changes). */
  function repaintAll() {
    for (const b of document.querySelectorAll('.clout-badge')) delete b.dataset.key;
    scheduleRender();
    schedulePanel();
  }

  function recordFor(article, ident) {
    const rec = state.cache.get(ident.id);
    if (!rec) {
      const fromPage = Dom.fromArticle(article, ident);
      if (fromPage) remember(fromPage);
      return fromPage;
    }
    // Counts on the page can be fresher than the captured API response. capturedAt
    // dates the view count, so it only moves when the views do (liking a post bumps
    // its like count on the page without fresh views).
    const m = Dom.readMetrics(article);
    if (m.views != null && rec.views != null && m.views > rec.views) {
      rec.views = m.views;
      rec.capturedAt = Date.now();
    }
    if (m.replies > rec.replies) rec.replies = m.replies;
    if (m.likes > rec.likes) rec.likes = m.likes;
    if (m.retweets != null && m.retweets > rec.retweets) rec.retweets = m.retweets;
    return rec;
  }

  function render() {
    if (!state.ready || !document.body || !checkAlive()) return;
    noteFollowersFromPage();
    if (holdUi()) return; // first run: the welcome prompt comes before badges
    const c = ctx();
    for (const article of document.querySelectorAll('article[data-testid="tweet"]')) {
      if (state.settings.showCopyButton) UI.addCopyButton(article);
      const ident = Dom.tweetIdentity(article);
      if (!ident) continue;
      const rec = recordFor(article, ident);
      if (!rec) continue;
      const res = Scoring.scoreTweet(rec, c);
      if (!res.excluded) res.quoteHistory = NS.reach.estimateQuote(state.models.quote, rec, c.now);
      UI.decorate(article, rec, res, state.settings);
    }
  }

  /** Best posts seen so far, plus one "wildcard" from territory the model knows little about. */
  function topList(limit) {
    const c = ctx();
    const scored = [];
    for (const t of state.cache.values()) {
      if (state.replied.has(t.id)) continue;
      const r = Scoring.scoreTweet(t, c);
      if (!r.excluded) scored.push({ t, r });
    }
    // Small accounts saturate at 100 often; break ties by the value-weighted estimate the score is built from.
    const value = (r) => r.est * ((r.model && r.model.valueMult) || 1);
    scored.sort((a, b) => b.r.score - a.r.score || value(b.r) - value(a.r));
    let items = scored.slice(0, limit);
    if (state.settings.exploration && scored.length > limit) {
      // The wildcard takes the last slot: a post scoring 30+ whose author-size × reply-count
      // cell you have replied in fewer than 3 times, ranked by score plus a shrinking bonus.
      const cells = state.models.explore || {}; // cell -> your replies there (Learn.cellOf)
      let best = null;
      for (const it of scored.slice(limit - 1)) {
        if (it.r.score < 30) break; // sorted, so the rest score lower too
        const key = Learn.cellOf(it.t.followers, it.t.replies);
        const n = key ? cells[key] || 0 : null;
        if (n == null || n >= 3) continue; // followers or replies unknown, or cell already explored
        const ucb = it.r.score + 25 / Math.sqrt(1 + n); // optimism for untried territory: +25, +18, +14
        if (!best || ucb > best.ucb) best = { it, ucb };
      }
      if (best) items = [...scored.slice(0, limit - 1), { ...best.it, wildcard: true }];
    }
    return { items, candidates: scored.length };
  }

  let panelTimer = 0;
  function schedulePanel() {
    if (!panelTimer) panelTimer = setTimeout(() => { panelTimer = 0; updatePanel(); }, 1000);
  }

  function updatePanel() {
    if (!state.ready || !UI.panel.el) return;
    UI.panel.apply(state.settings);
    if (holdUi()) {
      UI.panel.el.style.display = 'none'; // first run: the welcome prompt comes before the panel
      return;
    }
    if (!state.settings.showPanel || state.settings.panelCollapsed || document.hidden) return;
    const { items, candidates } = topList(PANEL_SIZE);
    UI.panel.update(items, { candidates, tracked: state.cache.size, models: state.models });
  }

  // ---------------------------------------------- panel and badge handlers --

  function findArticle(id) {
    for (const a of document.querySelectorAll('article[data-testid="tweet"]')) {
      const ident = Dom.tweetIdentity(a);
      if (ident && ident.id === id) return a;
    }
    return null;
  }

  const handlers = {
    onCollapse(collapsed) {
      saveSettings({ panelCollapsed: collapsed });
      UI.panel.apply(state.settings);
    },
    onMove(pos) {
      saveSettings({ panelPos: pos });
    },
    onSelect(id, handle, ev) {
      const article = findArticle(id);
      if (article && !ev.metaKey && !ev.ctrlKey) {
        article.scrollIntoView({ block: 'center', behavior: 'smooth' });
        UI.flash(article);
      } else {
        window.open(`https://x.com/${encodeURIComponent(handle)}/status/${encodeURIComponent(id)}`, '_blank', 'noopener');
      }
    },
    onFeedback,
  };

  // -------------------------------------------------------------- catch-up --
  // Reading your history without scrolling by hand: on your own Replies tab or profile, scroll
  // down at a reading pace so X loads older posts, until they are `days` old, X has nothing
  // older, 20 minutes pass, or you press Stop. X makes the same requests as when you scroll
  // yourself. Each reply read this way gets its views and, from the post it answers, a
  // rebuilt reply-time score (replySnapshot); your posts get their latest views.
  // The Replies tab doesn't list your standalone posts, so once it is done the same catch-up
  // runs on your Posts tab (the profile itself), and that pass reports both.

  const catchup = { active: false, ids: new Set(), replies: 0, posts: 0, rebuilt: 0, oldest: null, idle: 0, lastCount: 0, timer: 0, after: null };
  const REPLIES_TAB = '/with_replies';
  const onRepliesTab = () => catchup.path.toLowerCase().endsWith(REPLIES_TAB);

  function noteCatchup(t) {
    if (catchup.ids.has(t.id)) return;
    catchup.ids.add(t.id);
    if (t.inReplyToId) catchup.replies++;
    else catchup.posts++;
  }

  // How far back the scroll has got: the median age of your posts in the newest batch. A pinned
  // post, or an old post of yours shown above a new reply in its thread, is older than the rest
  // of its page; the median ignores it, where the oldest post would end the catch-up at once.
  function catchupPosition(times) {
    const at = NS.util.median(times);
    if (catchup.oldest == null || at < catchup.oldest) catchup.oldest = at;
  }

  const fmtDay = (t) => new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });

  // Replies come from the Replies tab, posts from the Posts tab: a pass reports only what its tab lists
  // (the Replies tab also shows a few posts, and the Posts tab a few thread replies, which would double up).
  function catchupSummary() {
    const replies = catchup.after ? catchup.after.replies : catchup.replies;
    const rebuiltN = catchup.rebuilt + (catchup.after ? catchup.after.rebuilt : 0);
    const parts = [];
    if (onRepliesTab() || catchup.after) parts.push(`${replies} ${replies === 1 ? 'reply' : 'replies'}`);
    if (!onRepliesTab()) parts.push(`${catchup.posts} ${catchup.posts === 1 ? 'post' : 'posts'}`);
    const back = catchup.oldest ? `, back to ${fmtDay(catchup.oldest)}` : '';
    const rebuilt = rebuiltN ? ` ${rebuiltN} reply ${rebuiltN === 1 ? 'score' : 'scores'} rebuilt.` : '';
    return `${parts.join(' and ')}${back}.${rebuilt}`;
  }

  function startCatchup({ days, after = null }) {
    const meL = state.settings.myHandle.toLowerCase();
    const path = location.pathname;
    if (!meL || (path.split('/')[1] || '').toLowerCase() !== meL) return; // only your own profile
    Object.assign(catchup, {
      active: true, days, path, until: Date.now() - days * 864e5, startedAt: Date.now(),
      ids: new Set(), replies: 0, posts: 0, rebuilt: 0, oldest: null, idle: 0, lastCount: 0, after,
    });
    UI.catchup.show(() => stopCatchup('stopped'));
    UI.catchup.update(onRepliesTab() ? `Reading your replies from the past ${days} days (your posts are next)…`
      : `Reading your posts from the past ${days} days…`);
    catchup.timer = setTimeout(catchupStep, CATCHUP_START_MS);
  }

  function catchupStep() {
    catchup.timer = 0;
    if (!catchup.active) return;
    if (location.pathname !== catchup.path) return stopCatchup('left');
    if (catchup.oldest != null && catchup.oldest <= catchup.until) return stopCatchup('reached');
    if (Date.now() - catchup.startedAt > CATCHUP_MAX_MS) return stopCatchup('time');
    if (document.hidden) {
      // X loads nothing in a background tab: wait without counting it as the end.
      UI.catchup.update(`Paused while this tab is in the background. Read so far: ${catchupSummary()}`);
    } else {
      catchup.idle = catchup.ids.size === catchup.lastCount ? catchup.idle + 1 : 0;
      catchup.lastCount = catchup.ids.size;
      if (catchup.idle >= CATCHUP_IDLE_STEPS) return stopCatchup('end');
      window.scrollTo(0, document.documentElement.scrollHeight);
      UI.catchup.update(`Reading… ${catchupSummary()}`);
    }
    catchup.timer = setTimeout(catchupStep, CATCHUP_STEP_MS);
  }

  function stopCatchup(reason) {
    if (!catchup.active) return;
    catchup.active = false;
    clearTimeout(catchup.timer);
    catchup.timer = 0;
    // Replies done (not stopped by you): save everything, then read the Posts tab for the same period.
    if (onRepliesTab() && reason !== 'stopped' && reason !== 'left') {
      const posts = catchup.path.slice(0, -REPLIES_TAB.length);
      UI.catchup.update(`Replies done: ${catchupSummary()} Opening your Posts tab…`);
      // Without a key (it couldn't be saved) the Posts tab asks before it carries on.
      store.flush()
        .then(() => Settings.authorizeLink())
        .catch(() => '')
        .then((k) => location.replace(`${posts}#rr-catchup=${catchup.days}&after=${catchup.replies}.${catchup.rebuilt}${k ? '&k=' + k : ''}`));
      return;
    }
    store.flush(['replyLog', 'postLog', 'relevance']);
    scheduleRefit(500);
    if (reason !== 'left') finishOnboarding('imported', { keepBox: true });
    if (reason === 'left') {
      UI.catchup.hide();
      return;
    }
    const why = {
      reached: `Reached ${catchup.days} days back.`,
      end: 'X has nothing older to show.',
      time: 'Stopped after 20 minutes; open it again to read further back.',
      stopped: 'Stopped.',
    }[reason] || '';
    UI.catchup.finish(`Done: ${catchupSummary()} ${why}`.replace(/\s+/g, ' ').trim());
  }

  // ------------------------------------------- first run and one-click import --
  // The first time Reply Radar runs (Settings.onboardingPending), X shows one prompt, before any
  // badge or panel: import your history, or not now. Import, and the insights page's
  // "Import from X", open X with "#rr-import=<days>": the account logged in is read off X's side
  // bar (your handle in settings is set to it, so the default can't import someone else), then
  // its Replies tab is caught up, followed by its Posts tab.

  const holdUi = () => Settings.onboardingPending(state.onboarding, D);

  function finishOnboarding(how, { keepBox = false } = {}) {
    const was = holdUi();
    if (!(state.onboarding && state.onboarding.done)) {
      state.onboarding = { done: true, how, at: Date.now() };
      storageSet({ onboarding: state.onboarding });
    }
    if (!keepBox) UI.catchup.hide();
    if (was) repaintAll();
  }

  function welcomePrompt() {
    UI.catchup.ask('Welcome to Reply Radar. First, import your replies and posts from the last 6 months, including ones made in the X app? ' +
      'It scrolls your Replies and Posts tabs for you and takes a few minutes.', [
      { label: 'Import', primary: true, onClick: () => runImport(Settings.IMPORT_DAYS) },
      { label: 'Not now', onClick: () => { finishOnboarding('skipped'); detectHandle(); } },
    ]);
  }

  // An import or catch-up link Reply Radar didn't open itself (no valid one-time key): ask first.
  function confirmLink(req) {
    const what = req.kind === 'import'
      ? `A link asked Reply Radar to import your replies and posts from the last ${req.days} days. It finds the account logged in, sets it as yours and scrolls your Replies and Posts tabs for you.`
      : `A link asked Reply Radar to read your replies and posts from the last ${req.days} days by scrolling this page for you.`;
    UI.catchup.ask(`${what} Start?`, [
      { label: 'Start', primary: true, onClick: () => (req.kind === 'import' ? runImport(req.days) : startCatchup(req)) },
      { label: 'Not now', onClick: () => UI.catchup.hide() },
    ]);
  }

  // No handle yet (setup skipped, or settings reset): the account logged in on this page is yours,
  // so replies and followers are logged from now on. A handle you set yourself is never replaced.
  async function detectHandle() {
    for (let waited = 0; waited < IMPORT_FIND_MS; waited += IMPORT_POLL_MS) {
      if (state.settings.myHandle) return;
      const handle = Dom.accountHandle(document);
      if (handle) {
        saveSettings({ myHandle: handle });
        repaintAll();
        return;
      }
      await new Promise((r) => setTimeout(r, IMPORT_POLL_MS));
    }
  }

  async function runImport(days) {
    UI.catchup.show(() => UI.catchup.hide());
    UI.catchup.update('Finding your account…');
    let handle = null;
    for (let waited = 0; !(handle = Dom.accountHandle(document)) && waited < IMPORT_FIND_MS; waited += IMPORT_POLL_MS) {
      await new Promise((r) => setTimeout(r, IMPORT_POLL_MS));
    }
    if (!handle) {
      UI.catchup.finish('Log in to X in this tab, then use Import from X again.');
      return;
    }
    if (handle.toLowerCase() !== state.settings.myHandle.toLowerCase()) {
      state.settings = Settings.normalize({ ...state.settings, myHandle: handle });
      await storageSet({ settings: state.settings }); // the next page reads it at load
    }
    const path = `/${handle}/with_replies`;
    UI.catchup.update(`Found @${handle}. Opening your Replies tab…`);
    if (location.pathname.toLowerCase() === path.toLowerCase()) startCatchup({ days });
    else location.replace(`${path}#rr-catchup=${days}&k=${await Settings.authorizeLink()}`);
  }

  // ------------------------------------------------------- DOM observation --

  // Added nodes that can't be a new post: text nodes and our own badges, copy buttons, panel,
  // tooltip and toast (rendering adds those, so counting them would re-trigger rendering).
  function isOwnNode(n) {
    return n.nodeType !== 1 || n.classList.contains('clout-badge') || n.classList.contains('clout-copy') ||
      n.id === 'clout-panel' || n.id === 'clout-tooltip' || n.id === 'clout-catchup' || n.id === 'clout-toast' ||
      !!n.closest('#clout-panel, #clout-tooltip, #clout-catchup, #clout-toast');
  }

  // Chrome doesn't re-inject an updated or reloaded extension into open tabs: this copy keeps
  // running but can no longer save anything. Stop it and say so once, rather than keep drawing
  // badges while silently dropping everything it collects.
  const timers = { intervals: [], observer: null, orphaned: false };
  function checkAlive() {
    if (timers.orphaned) return false;
    if (alive()) return true;
    timers.orphaned = true;
    for (const id of timers.intervals) clearInterval(id);
    if (timers.observer) timers.observer.disconnect();
    try {
      UI.removeAll();
      UI.removeCopyButtons();
      document.getElementById('clout-panel')?.remove();
      UI.catchup.ask('Reply Radar was updated or reloaded. Reload this tab to keep using it.', [
        { label: 'Reload', primary: true, onClick: () => location.reload() },
        { label: 'Not now', onClick: () => UI.catchup.hide() },
      ]);
    } catch (_) { /* the page may already be going away */ }
    return false;
  }

  function startDom() {
    const go = () => {
      timers.observer = new MutationObserver((records) => {
        for (const r of records) {
          for (const n of r.addedNodes) {
            if (!isOwnNode(n)) { scheduleRender(); return; }
          }
        }
      });
      timers.observer.observe(document.body, { childList: true, subtree: true });
      UI.setHandlers(handlers);
      UI.installTooltipHandlers();
      UI.installCopyHandlers();
      UI.panel.mount(handlers);
      updatePanel();
      scheduleRender();
      timers.intervals.push(
        setInterval(scheduleRender, RESCORE_INTERVAL_MS),
        setInterval(updatePanel, PANEL_INTERVAL_MS),
        setInterval(refit, REFIT_INTERVAL_MS),
      );
      if (hashRequest && !hashRequest.trusted) confirmLink(hashRequest);
      else if (hashRequest && hashRequest.kind === 'import') runImport(hashRequest.days);
      else if (hashRequest) startCatchup(hashRequest);
      else if (holdUi()) welcomePrompt();
      else if (!state.settings.myHandle) detectHandle();
    };
    if (document.body) go();
    else document.addEventListener('DOMContentLoaded', go, { once: true });
  }

  // ---------------------------------------------------------------- wiring --

  const modelSignature = (S) => JSON.stringify(MODEL_SETTINGS.map((k) => S[k]));

  ext.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    store.applyChanges(changes);
    if (changes.settings) {
      const before = modelSignature(state.settings);
      state.settings = Settings.normalize(changes.settings.newValue);
      if (!state.settings.showBadges) UI.removeAll();
      if (!state.settings.showCopyButton) UI.removeCopyButtons();
      if (modelSignature(state.settings) !== before) scheduleRefit(500);
    }
    if (changes.profile) state.profile = changes.profile.newValue || {};
    if (changes.onboarding) {
      // Imported or skipped in another tab or on the insights page.
      const was = holdUi();
      state.onboarding = changes.onboarding.newValue || null;
      if (was && !holdUi()) {
        if (!catchup.active) UI.catchup.hide();
        repaintAll();
      }
    }
    if (changes.replyLog) {
      refreshReplied();
      scheduleRefit();
    }
    if (changes.postLog || changes.followerLog) scheduleRefit();
    // X tabs flush these all the time (with the writer key); the options page
    // replaces them on "Reset models" and imports.
    if ((changes.curveTracks || changes.threadObs) && !changes[NS.store.WRITER_KEY]) scheduleRefit();
    if (changes.settings || changes.profile || changes.relevance) repaintAll();
  });

  // ------------------------------------------------------------------ boot --

  (async function boot() {
    let data = {};
    if (alive()) {
      try { data = await ext.storage.local.get(['settings', 'profile', 'onboarding', Settings.LINK_KEY]); } catch (_) { /* reloaded */ }
    }
    if (hashRequest && hashRequest.key) {
      hashRequest.trusted = Settings.linkKeyValid(data[Settings.LINK_KEY], hashRequest.key);
      if (hashRequest.trusted) storageRemove(Settings.LINK_KEY); // one use only
    }
    state.settings = Settings.normalize(data.settings);
    state.profile = data.profile || {};
    state.onboarding = data.onboarding || null;
    await store.load();
    // Copy own posts from the old myPosts store (view counts only) into postLog as
    // kind 'unknown'. myPosts is left in place; see NS.reach.withLegacy.
    if (Object.keys(D.myPosts || {}).length) {
      const legacy = NS.reach.withLegacy(D);
      store.mutate('postLog', (log) => {
        for (const [id, p] of Object.entries(legacy)) {
          if (!ownGet(log, id)) log[id] = p;
        }
      });
    }
    refreshReplied();
    try {
      state.models = Learn.fitAll(D, state.settings);
    } catch (err) {
      console.debug('[Reply Radar] initial fit failed', err);
    }
    state.ready = true;
    for (const d of state.pending.splice(0)) ingest(d);
    startDom();
  })();
})();
