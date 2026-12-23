// Content-script entry point: receives captured API data, keeps a cache of
// posts you have scrolled past, scores them, decorates the page, and collects
// the datasets the learning models are fitted on.
(function () {
  'use strict';
  // Firefox's browser namespace provides promises; older Chromium uses chrome.
  const ext = globalThis.browser ?? globalThis.chrome;
  const NS = globalThis.Clout;
  const {
    util: U, settings: Settings, parser: Parser, scoring: Scoring, learn: Learn, dom: Dom, ui: UI,
    curves: Curves, field: Field, relevance: Relevance, coach: Coach,
  } = NS;

  const MAX_CACHE = 2500;
  const MAX_AUTHORS = 3000;
  const MAX_MY_POSTS = 1500; // per account
  const MAX_POST_SAMPLES = 12;
  const MAX_REPLIERS = 100;
  const MAX_FEEDBACK = 2000;
  const MAX_SEEN = 20000;
  const RECENT_PER_AUTHOR = 30; // post ids remembered per author so posting hours aren't double-counted
  const MAX_BG_IDS = 3000;
  // Settings that change what the learned models are; other settings only need a repaint.
  const MODEL_SETTINGS = ['useLearning', 'useRelevance', 'lifespanMin', 'replyShare', 'competitionK', 'competitionExp', 'premiumCompetitionFactor', 'myHandle', 'nicheKeywords', 'topicFocus', 'myFollowersOverride'];
  const MAX_FOLLOWER_POINTS = 5000; // per account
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
  const MAX_WAITING = 12; // responses with posts in them held while the welcome prompt waits for an answer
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
  const HINT_WITHIN_MS = 7 * 864e5; // after setup, what the badges mean is explained once
  const IMPORT_BEAT_MS = 30 * 1000; // how often a first import says it is still running
  const BG_SAMPLE_RATE = 15; // 1 in 15 newly seen posts is a background example for the interest model

  const store = NS.store.createStore({
    // What you'd miss comes first: when several are to be saved, that is the order.
    defaults: {
      replyLog: {}, relevance: Relevance.empty(), postLog: {}, followerLog: [], myPosts: {},
      authorStats: {}, curveTracks: {}, threadObs: {},
    },
    // The logs you'd miss (a new reply, a vote) are flushed at once where they change; these are for the rest.
    delays: { curveTracks: 15000, threadObs: 15000, authorStats: 15000, relevance: 5000, replyLog: 5000, postLog: 5000 },
  });
  const D = store.data;
  // Drop entries (ids as Data.partsFor takes them), each in an edit of its own.
  const dropEntries = (key, ids, still = () => true) => {
    for (const id of ids) store.mutate(key, (all) => { if (hasOwn(all, id) && still(all[id])) delete all[id]; }, [id]);
  };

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
    shown: new Set(), // ids of posts that were on the page in this tab: the panel ranks these
    own: new Map(), // your posts X sent this tab, id -> { kind: 'reply' | 'post' | 'part', rebuilt }
    notedL: null, // the handle whose follower count this tab has read from X's data
    batches: 0,
    onPage: false, // the page can be drawn on (startDom ran)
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
  // Takes effect here at once. It is stored twice, for you may close this tab the next moment: Chrome still does what
  // a page has asked of storage (without reading first), and in Firefox what background.js was told arrives.
  async function saveSettings(patch) {
    state.settings = Settings.normalize({ ...state.settings, ...patch });
    if (!alive()) return;
    const stored = storageSet({ settings: state.settings });
    try { ext.runtime.sendMessage({ saveSettings: patch }).catch(() => {}); } catch (_) { /* extension reloaded */ }
    await stored;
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

  // Your data without what other accounts of yours made.
  const mine = () => Learn.forAccount(D, me());

  function refreshReplied() {
    state.replied = new Set(Object.values(mine().replyLog).map((e) => e && e.parentId).filter(Boolean));
  }

  let refitTimer = 0;
  function scheduleRefit(delay = 3000) {
    clearTimeout(refitTimer);
    refitTimer = setTimeout(() => refit(), delay);
  }
  // With a lot of data a fit takes half a second, which would freeze the page. So it is done in slices, and X gets
  // its turn in between. One that is asked for meanwhile comes after it, or a busy page would never finish any.
  const FIT_PAUSE_MS = 12;
  let fitting = false;
  let refitAgain = false;
  async function refit(pause = FIT_PAUSE_MS) {
    refitTimer = 0;
    if (fitting) {
      refitAgain = true;
      return;
    }
    fitting = true;
    try {
      state.models = await U.paced(Learn.fitSteps(mine(), state.settings), pause);
    } catch (err) {
      console.debug('[Reply Radar] fit failed', err);
    }
    fitting = false;
    repaintAll();
    if (refitAgain) scheduleRefit();
    refitAgain = false;
  }

  // --------------------------------------------- bridge from the page hook --

  document.addEventListener('clout:payload', (e) => {
    if (typeof e.detail !== 'string' || !checkAlive()) return;
    const now = Date.now();
    if (state.ready && agreed()) return ingest(e.detail, now);
    // A page makes dozens of requests as it opens; before the prompt is answered only posts are worth holding.
    if (state.ready && !e.detail.includes('"full_text"')) return;
    state.pending.push([e.detail, now]); // its counts are from now, however long the prompt stays open
    if (state.pending.length > (state.ready ? MAX_WAITING : MAX_PENDING)) state.pending.shift();
  });
  const announce = () => document.dispatchEvent(new CustomEvent('clout:content-ready'));
  document.addEventListener('clout:hook-ready', announce);
  announce();

  // ------------------------------------------------- captured API payloads --

  /** One captured response, as sent by src/inject/hook.js at `now`: operation name + NUL + raw JSON text. */
  function ingest(detail, now) {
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
      for (const u of out.users) noteUser(u, now);
      if (!out.tweets.length) return;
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
        state.shown.delete(k);
      }
    }
  }

  /** Keep a follower history for attribution (readings at least FOLLOWER_LOG_GAP_MS apart). */
  function logFollowers(n, id = null, now = Date.now()) {
    const ours = (p) => !id || !p[2] || p[2] === id;
    const due = (log) => {
      const last = log.findLast(ours);
      return !last || now - last[0] >= FOLLOWER_LOG_GAP_MS;
    };
    if (!due(D.followerLog)) return;
    store.mutate('followerLog', (log) => {
      if (due(log)) log.push(id ? [now, n, id] : [now, n]);
      if (log.length > MAX_FOLLOWER_POINTS && log.filter(ours).length > MAX_FOLLOWER_POINTS) log.splice(log.findIndex(ours), 1);
    });
  }

  /**
   * The stored profile if it is about this handle. Else a new one: what the account before it left without a name is
   * marked as that one's, and its number is kept with its handle (`known`), for when you switch back.
   */
  function profileOf(handleL) {
    const p = state.profile || {};
    if (!p.handleL || p.handleL === handleL) return p;
    tagEntries(p.id || `@${p.handleL}`);
    const known = p.id ? { ...p.known, [p.handleL]: p.id } : p.known;
    return known ? { known } : {};
  }

  /** Auto-detect your follower count and Premium status; keep a follower history. */
  function noteUser(u, now = Date.now()) {
    const handleL = state.settings.myHandle.toLowerCase();
    if (!handleL || u.handle.toLowerCase() !== handleL) return;
    const p = profileOf(handleL);
    const same = p.handleL === handleL;
    const followers = u.followers ?? p.followers ?? null;
    const followersFrom = u.followers != null ? 'api' : p.followersFrom;
    const premium = u.hasVerification ? u.verified : same ? p.premium : u.verified;
    if (u.followers != null) {
      logFollowers(u.followers, u.id, now);
      state.notedL = handleL;
    }
    const avatar = u.avatar || p.avatar || null;
    const id = u.id || p.id || null;
    if (same && p.id === id && p.followers === followers && p.followersFrom === followersFrom && p.premium === premium && p.avatar === avatar) return;
    state.profile = {
      handleL, handle: u.handle, id, name: u.name, avatar,
      followers, followersFrom, premium, updatedAt: Date.now(), ...(p.known && { known: p.known }),
    };
    storageSet({ profile: state.profile });
    if (id !== p.id) { // now it is known which entries are this account's
      tagEntries();
      refreshReplied();
      scheduleRefit();
    }
    schedulePanel();
  }

  let viewer; // undefined until the page has loaded
  /** The account logged in as X wrote it into this page (Dom.pageViewer), or null. */
  function pageViewer() {
    if (viewer === undefined && document.readyState !== 'loading') viewer = Dom.pageViewer(document);
    return viewer || null;
  }
  const accountHandle = () => Dom.accountHandle(document) || (pageViewer() || {}).handle || null;

  // Your follower count and Premium status come with the page. X's later responses have them only
  // where your own posts or profile are shown; those are newer, so they win.
  function noteViewer() {
    const v = pageViewer();
    if (v && v.handle.toLowerCase() !== state.notedL) noteUser(v);
  }

  /**
   * Entries logged before Reply Radar told accounts apart belong to the account it was logging, the one the stored
   * profile is about. `by` is its id, or "@handle" when it is left before its id was known.
   */
  function tagEntries(by = (state.profile || {}).id) {
    if (!by) return;
    const mark = `@${state.profile.handleL}`;
    const due = (was) => was !== by && (!was || was === mark);
    const keys = [];
    for (const key of ['replyLog', 'postLog']) {
      const ids = Object.keys(D[key]).filter((id) => D[key][id] && due(D[key][id].by));
      for (const id of ids) store.mutate(key, (log) => { if (log[id] && due(log[id].by)) log[id].by = by; }, [id]);
      if (ids.length) keys.push(key);
    }
    if (D.followerLog.some((p) => Array.isArray(p) && due(p[2]))) {
      store.mutate('followerLog', (log) => { for (const p of log) if (Array.isArray(p) && due(p[2])) p[2] = by; });
      keys.push('followerLog');
    }
    if (keys.length) store.flush(keys); // before a tab opened now takes them for the next account's
  }

  /** Fallback for when X's data carries no follower count: read it off your profile header. */
  function noteFollowersFromPage() {
    const handleL = state.settings.myHandle.toLowerCase();
    if (!handleL || location.pathname.split('/')[1].toLowerCase() !== handleL) return;
    const p = { handle: state.settings.myHandle, ...profileOf(handleL), handleL };
    if (p.followers != null && p.followersFrom !== 'page') return; // an exact API count wins
    const n = Dom.profileFollowers(document, handleL);
    if (n == null) return;
    logFollowers(n, p.id);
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

  function pruneAuthors() {
    const stats = D.authorStats;
    const handles = Object.keys(stats);
    if (handles.length <= MAX_AUTHORS + 200) return;
    const at = (a) => (a && a.updatedAt) || 0;
    const drop = handles.sort((a, b) => at(stats[a]) - at(stats[b])).slice(0, handles.length - MAX_AUTHORS);
    const newest = at(stats[drop[drop.length - 1]]);
    dropEntries('authorStats', drop, (a) => at(a) <= newest); // unless another tab has seen them since
  }

  // On your topic: one of your niche keywords is in the post or, with the optional AI and
  // research topic switched on, the built-in classifier says it is about AI or academia.
  let nicheMatch = { list: null, match: null };
  function onYourTopic(t) {
    const S = state.settings;
    if (nicheMatch.list !== S.nicheKeywords) nicheMatch = { list: S.nicheKeywords, match: U.keywordMatcher(S.nicheKeywords) };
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
        if (catchup.active && t.createdAt) mineAt.push(t.createdAt);
        const own = { kind: 'post', rebuilt: false };
        if (t.inReplyToId) {
          if ((t.inReplyToHandle || '').toLowerCase() === meL || (t.inReplyToUserId && t.inReplyToUserId === t.authorId)) {
            own.kind = 'part'; // you continuing your own thread
            noteThreadPart(t);
          } else {
            own.kind = 'reply';
            own.rebuilt = recordMyReply(t, isCreate, batch, earlier) || !!(state.own.get(t.id) || {}).rebuilt;
            noteOwnConversationReply(t); // answering a commenter under one of your posts
          }
        }
        if (state.own.size < MAX_SEEN) state.own.set(t.id, own);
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
        store.mutate('replyLog', (log) => { if (log[mine.id]) log[mine.id].replyBack = true; }, [mine.id]);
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

    for (const [postId, handleL] of repliersSeen) {
      store.mutate('postLog', (log) => {
        const e = ownGet(log, postId);
        if (!e) return;
        e.repliers = e.repliers || [];
        if (!e.repliers.includes(handleL) && e.repliers.length < MAX_REPLIERS) e.repliers.push(handleL);
      }, [postId]);
    }

    for (const t of curveRecs) store.mutate('curveTracks', (tracks) => { Curves.addSample(tracks, t, now); }, [t.id]);
    if (prune) dropEntries('curveTracks', Curves.excess(D.curveTracks, { now }));

    // A root post cached long ago has stale views relative to its replies, so only use recent ones.
    const rows = Field.collect(batch, (id) => {
      const root = state.cache.get(id);
      return root && now - root.capturedAt < 10 * 60000 ? root : undefined;
    });
    for (const row of rows) store.mutate('threadObs', (s) => { Field.merge(s, [row], { max: Infinity }); }, [row.id]);
    if (rows.length) dropEntries('threadObs', Field.excess(D.threadObs, { slack: 200 }));

    for (const t of fresh) {
      store.mutate('authorStats', (stats) => {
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
        if (a.recent.includes(t.id)) return;
        a.recent.push(t.id);
        a.n = (a.n || 0) + 1; // posts seen, and how many were on your topic
        if (info.onTopic) a.nTopic = (a.nTopic || 0) + 1;
        if (a.recent.length > RECENT_PER_AUTHOR) a.recent.splice(0, a.recent.length - RECENT_PER_AUTHOR);
        const hour = new Date(t.createdAt).getUTCHours();
        a.hours = a.hours || {};
        a.hours[hour] = (a.hours[hour] || 0) + 1;
      }, [t.handleL]);
    }
    for (const [handleL, convId] of engaged) {
      store.mutate('authorStats', (stats) => {
        const a = touchAuthor(stats, handleL, now);
        a.convos = [...new Set([...(a.convos || []), convId])].slice(-5);
      }, [handleL]);
    }
    if (fresh.length || engaged.length) pruneAuthors();

    const background = fresh.filter((t) => hashId(t.id) % BG_SAMPLE_RATE === 0);
    if (background.length && state.settings.useRelevance) {
      for (const { id, text } of background) {
        const words = Relevance.tokenize(text);
        store.mutate('relevance', (m) => {
          m.bgIds = m.bgIds || [];
          if (m.bgIds.includes(id)) return; // already sampled in another tab or session
          m.bgIds.push(id);
          Relevance.add(m, words, 'bg');
          if (m.bgIds.length > MAX_BG_IDS) m.bgIds.splice(0, m.bgIds.length - MAX_BG_IDS);
        }, { words, lists: ['bgIds'] });
      }
      const over = prune ? Relevance.excess(D.relevance) : null;
      if (over && (over.words.length || over.handles.length)) store.mutate('relevance', (m) => { Relevance.drop(m, over); }, over);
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
    }, [handleL]);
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
        store.mutate('replyLog', (log) => { if (log[id]) log[id].authorLiked = true; }, [id]);
        noteReplyBack(parentL, id);
      }
    }
  }

  /** Log one of your replies. True if its reply-time score had to be rebuilt just now. */
  function recordMyReply(t, isCreate, batch, earlier = new Map()) {
    const prev = ownGet(D.replyLog, t.id);
    // What is noted as you reply can't be read again later, unlike what an import finds.
    const justNow = !prev && (isCreate || Date.now() - t.createdAt < LATE_SNAPSHOT_MS);
    const log = (op, args, ids) => {
      const { key, run } = NS.edits.OPS[op];
      if (justNow) store.record(op, args, ids);
      else store.mutate(key, (v) => run(v, args), ids);
    };
    const parent = batch.get(t.inReplyToId) || state.cache.get(t.inReplyToId);
    const text = t.displayText != null ? t.displayText : t.text || '';
    const patch = {
      id: t.id,
      by: t.authorId,
      parentId: t.inReplyToId,
      parentHandle: t.inReplyToHandle,
      createdAt: t.createdAt,
      text: Parser.readable(text, t.links).slice(0, 280),
      style: Coach.styleOf(text, { hasMedia: t.hasMedia, urlCount: t.urlCount || 0 }),
      metrics: { views: t.views, likes: t.likes, replies: t.replies, retweets: t.retweets, observedAt: t.capturedAt },
    };
    if (parent && !(prev && prev.parent)) {
      patch.parent = { handle: parent.handle, followers: parent.followers, verified: parent.verified };
    }
    if (!(prev && prev.snapshot)) {
      const snapshot = replySnapshot(t, parent, earlier.get(t.inReplyToId), isCreate);
      if (snapshot) patch.snapshot = snapshot;
    }
    // Replying is the strongest "I want posts like this" signal.
    if (!prev && parent && state.settings.useRelevance) {
      const tokens = Relevance.tokenize(parent.text);
      log('interest', { id: t.id, tokens, handle: parent.handle }, { words: tokens, handles: [Relevance.handleKey(parent.handle)], lists: ['posIds'] });
    }
    log('reply', { id: t.id, patch }, [t.id]);
    dropEntries('replyLog', Learn.excess(D.replyLog));
    if (patch.parentId) state.replied.add(patch.parentId);
    if (!prev || patch.snapshot) {
      // The first capture (snapshot, interest signal) is never retaken: save it
      // now rather than on the delayed timer, in case the tab closes soon.
      store.flush(['replyLog', 'relevance']);
      scheduleRefit();
    }
    return !!(patch.snapshot && patch.snapshot.est);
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
    const replyBacks = a.replyBacks.filter((id) => (U.snowflakeTime(id) || Infinity) < at);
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
      by: t.authorId,
      kind: t.isQuote ? 'quote' : 'post',
      createdAt: t.createdAt,
      text: Parser.readable(text, t.links).slice(0, 4000),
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
    }, [t.id]);
    dropEntries('postLog', Learn.excess(D.postLog, MAX_MY_POSTS));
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
    }, [rootId]);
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
    }, [rootId]);
  }

  // -------------------------------------------------------------- feedback --

  function onFeedback(id, action) {
    const t = state.cache.get(id);
    if (action === 'favorite' || action === 'ignore') {
      // Both switch off again on a second click, and an author is never on both lists.
      if (!t) return;
      const S = state.settings;
      const [key, other] = action === 'favorite' ? ['favoriteAuthors', 'ignoredAuthors'] : ['ignoredAuthors', 'favoriteAuthors'];
      const without = (list) => list.filter((h) => h.toLowerCase() !== t.handle.toLowerCase());
      const on = without(S[key]).length < S[key].length;
      saveSettings(on ? { [key]: without(S[key]) } : { [key]: [...S[key], t.handle], [other]: without(S[other]) });
      repaintAll();
      return;
    }
    const prev = feedbackMap()[id];
    const v = action === 'up' ? 1 : action === 'down' ? -1 : 0;
    if ((prev ? prev.v : 0) === v) return;
    if (!t && !prev) return; // post no longer cached and nothing to undo
    const at = Date.now();
    const entry = v ? { v, t: at, h: t ? t.handle : prev.h, tok: t ? Relevance.tokenize(t.text) : prev.tok || [] } : null;
    store.record('vote', { id, v, at, entry }, {
      votes: [id],
      words: [...(prev ? prev.tok || [] : []), ...(entry ? entry.tok : [])],
      handles: [prev, entry].map((e) => e && Relevance.handleKey(e.h)),
    });
    const { fb } = D.relevance;
    const votes = Object.keys(fb).length > MAX_FEEDBACK ? Object.keys(fb).sort((a, b) => fb[b].t - fb[a].t).slice(MAX_FEEDBACK) : [];
    if (votes.length) store.mutate('relevance', (m) => { for (const k of votes) if (m.fb) delete m.fb[k]; }, { votes });
    store.flush(['relevance']); // a vote shouldn't wait out the relevance delay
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

  // Some ads carry no link to their post, so there is no id to look them up by.
  const AD = { id: 'ad' };
  const AD_RESULT = { excluded: 'promoted', excludedLabel: 'Ad', score: null, est: 0, flags: [] };

  function render() {
    if (!state.ready || !document.body || !checkAlive()) return;
    if (agreed()) {
      noteViewer();
      noteFollowersFromPage();
    }
    if (holdUi()) { // first run: the welcome prompt comes before badges
      welcome();
      return;
    }
    adoptHandle();
    checkAccount();
    if (panelInTheWay() !== overlay) updatePanel();
    else UI.panel.relayout(); // another page of X's can have other columns
    const c = ctx();
    const shown = state.shown.size;
    let scored = false;
    for (const article of document.querySelectorAll('article[data-testid="tweet"]')) {
      if (state.settings.showCopyButton) UI.addCopyButton(article);
      const ident = Dom.tweetIdentity(article);
      if (!ident) {
        if (Dom.isPromoted(article)) UI.decorate(article, AD, AD_RESULT, state.settings);
        else UI.undecorate(article);
        continue;
      }
      const rec = recordFor(article, ident);
      if (!rec) continue;
      state.shown.add(rec.id);
      const res = Scoring.scoreTweet(rec, c);
      if (!res.excluded) res.quoteHistory = NS.reach.estimateQuote(state.models.quote, rec, c.now);
      UI.decorate(article, rec, res, state.settings);
      scored = scored || !res.excluded;
    }
    if (scored) explainOnce();
    if (state.shown.size > shown) schedulePanel(); // its list ranks what has been on screen
  }

  /** New installs only, and once: what the numbers on the posts are. */
  function explainOnce() {
    const o = state.onboarding;
    if (!o || !o.done || o.explained || Date.now() - o.at > HINT_WITHIN_MS) return;
    if (!state.settings.showBadges || document.hidden || UI.catchup.el) return;
    state.onboarding = { ...o, explained: true };
    storageSet({ onboarding: state.onboarding });
    UI.explainBadges();
  }

  /** Best posts seen so far, plus one "wildcard" from territory the model knows little about. */
  function topList(limit) {
    const c = ctx();
    const scored = [];
    for (const t of state.cache.values()) {
      // X sends more posts than it shows (whole conversations, the next page): rank what you could have seen.
      if (!state.shown.has(t.id) || state.replied.has(t.id)) continue;
      const r = Scoring.scoreTweet(t, c);
      // Below the score at which posts are dimmed, one isn't worth a reply, however short the list.
      if (!r.excluded && !r.muted && r.score >= state.settings.dimThreshold) scored.push({ t, r });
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

  let overlay = false; // something of X's is open that the panel would sit on top of
  // The photo viewer, a dialog, a page without posts, or (unless you moved the panel somewhere else) Grok or Chat in
  // its corner.
  const panelInTheWay = () => Dom.overlayOpen(document, location.pathname) || Dom.noPosts(location.pathname) || (Dom.drawerOpen(document) && !UI.panel.isPlaced(state.settings));

  function updatePanel() {
    if (!state.ready || !state.onPage || timers.orphaned) return;
    const S = state.settings;
    overlay = panelInTheWay();
    const hidden = overlay || holdUi(); // first run: the welcome prompt comes before the panel
    UI.panel.apply(S, { hidden });
    if (hidden || !S.showPanel || UI.panel.folded || document.hidden) return;
    const { items, candidates } = topList(PANEL_SIZE);
    UI.panel.update(items, { candidates, tracked: state.shown.size, models: state.models, note: panelNote() });
  }

  /** What the panel's last line has to say about whose numbers these are. */
  function panelNote() {
    const who = me();
    const here = (accountHandle() || '').toLowerCase();
    if (who.handleL && here && here !== who.handleL) return `logging @${who.handle} only`;
    return who.followersSource === 'default' ? 'open your profile once so it learns your follower count' : '';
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
      updatePanel(); // the list isn't kept up to date while it is folded
    },
    onMove(pos) {
      saveSettings({ panelPos: pos });
    },
    // The list is on screen again.
    onShow: updatePanel,
    /** Goes to the post on this page and returns it, or opens it in a new tab. */
    onSelect(id, handle, ev) {
      const article = findArticle(id);
      if (article && !ev.metaKey && !ev.ctrlKey) {
        article.scrollIntoView({ block: 'center', behavior: 'smooth' });
        UI.flash(article);
        return article;
      }
      window.open(`https://x.com/${encodeURIComponent(handle)}/status/${encodeURIComponent(id)}`, '_blank', 'noopener');
      return null;
    },
    onFeedback,
    /** All of the text of the post that this one quotes, as X shows text. Null if there is none, or X hasn't sent it here. */
    quotedText(id) {
      const t = state.cache.get(id);
      const q = t && t.quotedId ? state.cache.get(t.quotedId) : null;
      return q && q.source === 'gql' ? Parser.readable(q.displayText, q.links) : null;
    },
  };

  // -------------------------------------------------------------- catch-up --
  // Reading your history without scrolling by hand: on your own Replies tab or profile, scroll
  // down at a reading pace so X loads older posts, until they are `days` old, X has nothing
  // older, 20 minutes pass, or you press Stop. X makes the same requests as when you scroll
  // yourself. Each reply read this way gets its views and, from the post it answers, a
  // rebuilt reply-time score (replySnapshot); your posts get their latest views.
  // The Replies tab doesn't list your standalone posts, so once it is done the same catch-up
  // runs on your Posts tab (the profile itself), and that pass reports both.

  const catchup = { active: false, hop: false, oldest: null, idle: 0, lastCount: 0, timer: 0, after: null };
  const REPLIES_TAB = '/with_replies';
  const onRepliesTab = () => catchup.path.toLowerCase().endsWith(REPLIES_TAB);

  // How far back the scroll has got: the median age of your posts in the newest batch. A pinned
  // post, or an old post of yours shown above a new reply in its thread, is older than the rest
  // of its page; the median ignores it, where the oldest post would end the catch-up at once.
  function catchupPosition(times) {
    const at = U.median(times);
    if (catchup.oldest == null || at < catchup.oldest) catchup.oldest = at;
  }

  const fmtDay = (t) => new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });

  // Everything of yours X has sent this tab, the page it opened with included. Later parts of your own
  // threads are neither replies to someone nor posts of their own.
  function catchupCounts() {
    const n = { reply: 0, post: 0, part: 0, rebuilt: 0 };
    for (const o of state.own.values()) {
      n[o.kind]++;
      if (o.rebuilt) n.rebuilt++;
    }
    return n;
  }

  // Replies come from the Replies tab, posts from the Posts tab: a pass reports only what its tab lists
  // (the Replies tab also shows a few posts, and the Posts tab a few thread replies, which would double up).
  function catchupSummary() {
    const { countOf } = NS.util;
    const n = catchupCounts();
    const replies = catchup.after ? catchup.after.replies : n.reply;
    const rebuiltN = n.rebuilt + (catchup.after ? catchup.after.rebuilt : 0);
    const parts = [];
    if (onRepliesTab() || catchup.after) parts.push(countOf(replies, 'reply', 'replies'));
    if (!onRepliesTab()) parts.push(countOf(n.post, 'post', 'posts'));
    const back = catchup.oldest ? `, back to about ${fmtDay(catchup.oldest)}` : '';
    const rebuilt = rebuiltN ? ` ${countOf(rebuiltN, 'reply score', 'reply scores')} rebuilt.` : '';
    return `${parts.join(' and ')}${back}.${rebuilt}`;
  }

  function startCatchup({ days, after = null }) {
    const meL = state.settings.myHandle.toLowerCase();
    const path = location.pathname;
    if (!meL || (path.split('/')[1] || '').toLowerCase() !== meL) return; // only your own profile
    Object.assign(catchup, {
      active: true, hop: false, days, path, until: Date.now() - days * 864e5, startedAt: Date.now(),
      oldest: null, idle: 0, lastCount: 0, after,
    });
    importBeat();
    UI.catchup.show(() => (catchup.hop ? cancelHop() : stopCatchup('stopped')));
    UI.catchup.update(onRepliesTab() ? `Reading your replies from the past ${days} days (your posts are next)…`
      : `Reading your posts from the past ${days} days…`);
    catchup.timer = setTimeout(catchupStep, CATCHUP_START_MS);
  }

  function catchupStep() {
    catchup.timer = 0;
    if (!catchup.active || !checkAlive()) return;
    if (location.pathname !== catchup.path) return stopCatchup('left');
    if (catchup.oldest != null && catchup.oldest <= catchup.until) return stopCatchup('reached');
    if (Date.now() - catchup.startedAt > CATCHUP_MAX_MS) return stopCatchup('time');
    importBeat();
    if (document.hidden) {
      // X loads nothing in a background tab: wait without counting it as the end.
      UI.catchup.update(`Paused while this tab is in the background. Read so far: ${catchupSummary()}`);
    } else {
      catchup.idle = state.own.size === catchup.lastCount ? catchup.idle + 1 : 0;
      catchup.lastCount = state.own.size;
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
      const n = catchupCounts();
      catchup.hop = true; // Stop still works until the tab has moved on
      UI.catchup.update(`Replies done: ${catchupSummary()} Opening your Posts tab…`);
      // Without a key (it couldn't be saved) the Posts tab asks before it carries on.
      store.flush()
        .then(() => (catchup.hop ? Settings.authorizeLink() : ''))
        .catch(() => '')
        .then((k) => { if (catchup.hop) location.replace(`${posts}#rr-catchup=${catchup.days}&after=${n.reply}.${n.rebuilt}${k ? '&k=' + k : ''}`); });
      return;
    }
    endCatchup(reason);
  }

  // Leave this page where it is, although it may already be on its way to the next one.
  function stopMoving() {
    storageRemove(Settings.LINK_KEY);
    try { window.stop(); } catch (_) { /* nothing was loading */ }
  }

  function cancelHop() {
    catchup.hop = false;
    stopMoving();
    endCatchup('stopped');
  }

  // Stop at once without saving or reporting anything: everything was deleted, or this copy of the
  // extension is cut off. True if it was reading.
  function dropCatchup() {
    const was = catchup.active || catchup.hop;
    importRun++;
    catchup.active = catchup.hop = false;
    clearTimeout(catchup.timer);
    return was;
  }

  function endCatchup(reason) {
    store.flush(['replyLog', 'postLog', 'relevance']);
    scheduleRefit(500);
    finishOnboarding('imported', { keepBox: true });
    const n = catchupCounts();
    const nothing = !n.reply && !n.post && !(catchup.after && catchup.after.replies);
    const read = catchupSummary();
    UI.catchup.finish({
      reached: `Done: read ${read} That covers the past ${catchup.days} days.`,
      end: nothing ? 'Done: X showed no replies or posts of yours to read.' : `Done: read ${read} X has nothing older to show.`,
      time: `Done: read ${read} It stops after 20 minutes.`,
      stopped: `Stopped. Read ${read}`,
      left: `Stopped, because you opened another page. Read ${read}`,
    }[reason]);
  }

  // ------------------------------------------- first run and one-click import --
  // The first time Reply Radar runs (Settings.onboardingPending), X shows one prompt, before any
  // badge or panel: import your history, or not now. Import, and the insights page's
  // "Import from X", open X with "#rr-import=<days>": the account logged in is read off the page
  // (your handle in settings is set to it, so the default can't import someone else), then
  // its Replies tab is caught up, followed by its Posts tab.

  const holdUi = () => Settings.onboardingPending(state.onboarding, D);

  // The prompt says what Reply Radar reads and keeps, so nothing is before you answer it. What X sends
  // meanwhile waits in memory (state.pending): the posts on screen count as soon as you do.
  const agreed = () => !holdUi() || Settings.importing(state.onboarding);
  function takeIn() {
    if (state.ready && agreed()) for (const [detail, at] of state.pending.splice(0)) ingest(detail, at);
  }

  function finishOnboarding(how, { keepBox = false } = {}) {
    const was = holdUi();
    if (!(state.onboarding && state.onboarding.done)) {
      state.onboarding = { done: true, how, at: Date.now() };
      storageSet({ onboarding: state.onboarding });
      adoptHandle(); // first, so your own posts are known as yours
      takeIn();
    }
    if (!keepBox) UI.catchup.hide();
    if (was) repaintAll();
  }

  // While the first import runs, setup isn't over: no badges or panel in any tab, though replies are
  // coming in. This is renewed as it goes, so an import whose tab was closed soon stops counting.
  let beatAt = 0;
  const importState = (at) => ({ done: false, how: 'importing', at, handle: state.settings.myHandle });
  function importBeat() {
    if (!holdUi() || Date.now() - beatAt < IMPORT_BEAT_MS) return;
    beatAt = Date.now();
    state.onboarding = importState(beatAt);
    storageSet({ onboarding: state.onboarding });
    takeIn();
  }

  // The tab is closed, reloaded or sent elsewhere in the middle of the first import: say so at once, so the
  // welcome page doesn't go on asking to wait for it.
  function importLeft() {
    if (!catchup.active || !holdUi()) return;
    beatAt = 0;
    state.onboarding = importState(0);
    storageSet({ onboarding: state.onboarding });
  }

  let welcomed = false; // once per page; not over an import you started, or while another tab imports
  let welcomeOpen = false; // its box is on screen
  function welcome() {
    if (welcomed || (hashRequest && hashRequest.trusted) || Settings.importing(state.onboarding)) return;
    welcomed = true;
    welcomeOpen = true;
    UI.catchup.ask('Welcome to Reply Radar. It reads the posts, profiles and notifications X shows you, and logs your replies, your posts, your follower count and ' +
      'what it learns from the posts you scroll past. All of that stays in this browser. Start by importing the last 6 months? ' +
      'That scrolls your Replies and Posts tabs for you and takes a few minutes. Either choice turns Reply Radar on.', [
      { label: 'Import', primary: true, onClick: () => runImport(Settings.IMPORT_DAYS) },
      { label: 'Start without importing', onClick: () => finishOnboarding('skipped') },
    ], { label: 'Privacy policy', url: Settings.PRIVACY_URL });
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

  let importRun = 0; // counts imports, so a stopped one can tell
  let wiped = false; // everything was deleted while this page was open: X won't send it the posts it already has again
  async function runImport(days) {
    const run = ++importRun;
    welcomeOpen = false;
    const stopped = () => run !== importRun;
    UI.catchup.show(() => {
      importRun++;
      stopMoving();
      finishOnboarding('skipped', { keepBox: true });
      UI.catchup.finish('Import stopped. Use Import from X in the Reply Radar popup to start it again.');
    });
    UI.catchup.update('Finding your account…');
    let handle = null;
    for (let waited = 0; !(handle = accountHandle()) && waited < IMPORT_FIND_MS; waited += IMPORT_POLL_MS) {
      await new Promise((r) => setTimeout(r, IMPORT_POLL_MS));
      if (stopped()) return;
    }
    if (!handle) {
      if (holdUi()) storageSet({ onboarding: { done: false, how: 'login', at: Date.now() } }); // the welcome page says so too
      UI.catchup.finish('Log in to X in this tab, then use Import from X again.');
      return;
    }
    if (handle.toLowerCase() !== state.settings.myHandle.toLowerCase()) await setAccount(handle); // the next page reads it at load
    importBeat();
    const path = `/${handle}/with_replies`;
    UI.catchup.update(`Found @${handle}. Opening your Replies tab…`);
    if (stopped()) return;
    const here = location.pathname.toLowerCase() === path.toLowerCase();
    if (here && !wiped) {
      startCatchup({ days });
      return;
    }
    const k = await Settings.authorizeLink();
    if (stopped()) return;
    const url = `${path}#rr-catchup=${days}&k=${k}`;
    if (!here) return location.replace(url);
    history.replaceState(history.state, '', url);
    location.reload();
  }

  // -------------------------------------------------------- which account --
  // Reply Radar logs one account at a time. Each entry names the account that made it (`by`), so
  // the numbers of two accounts never mix and switching back finds everything again.

  function setAccount(handle) {
    const others = state.settings.otherAccounts.filter((h) => h.toLowerCase() !== handle.toLowerCase());
    const saved = saveSettings({ myHandle: handle, otherAccounts: others });
    accountChanged();
    return saved;
  }

  function accountChanged() {
    state.own.clear();
    state.notedL = null;
    noteViewer();
    refreshReplied();
    scheduleRefit(500);
    repaintAll();
  }

  // No handle yet (setup skipped, settings reset, or the field emptied): the account logged in on this
  // page is yours, so replies and followers are logged from now on. A handle you set is never replaced.
  function adoptHandle() {
    if (state.settings.myHandle || catchup.active) return;
    const handle = accountHandle();
    if (handle) setAccount(handle);
  }

  // Logged in with another account than the one being logged: nothing would be recorded, so ask once.
  let accountAsked = false;
  let accountOpen = false; // that question is on screen
  let handleGiven = false; // the handle was changed outside this tab since it opened
  // What it asked about may have changed elsewhere: ask anew if it still needs an answer.
  function recheckAccount() {
    if (!accountOpen) return;
    accountOpen = accountAsked = false;
    UI.catchup.hide();
  }
  function checkAccount() {
    const { myHandle, otherAccounts } = state.settings;
    if (accountAsked || !myHandle || catchup.active || catchup.hop || UI.catchup.el) return;
    const here = accountHandle();
    const hereL = (here || '').toLowerCase();
    if (!here || hereL === myHandle.toLowerCase() || otherAccounts.some((h) => h.toLowerCase() === hereL)) return;
    const v = pageViewer();
    if (v && v.handle.toLowerCase() === hereL && v.id === me().id) { // the same account under a new handle
      // Unless another tab or Settings gave the handle: then it is this page that is behind, still naming the old one.
      if (!handleGiven) setAccount(here);
      return;
    }
    accountAsked = accountOpen = true;
    const close = () => { accountOpen = false; UI.catchup.hide(); };
    UI.catchup.ask(`You're logged in to X as @${here}, but Reply Radar logs the replies and posts of @${myHandle}. ` +
      `Log @${here} instead? What it has on @${myHandle} is kept.`, [
      { label: `Switch to @${here}`, primary: true, onClick: () => { close(); setAccount(here); } },
      { label: `Keep @${myHandle}`, onClick: () => {
        close();
        saveSettings({ otherAccounts: [...state.settings.otherAccounts, here] });
        schedulePanel();
        UI.say(`Reply Radar keeps logging @${myHandle} and won't ask about @${here} again. To change that, open its Settings, Your account.`);
      } },
    ]);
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
    const reading = dropCatchup();
    for (const id of timers.intervals) clearInterval(id);
    if (timers.observer) timers.observer.disconnect();
    try {
      UI.removeAll();
      UI.removeCopyButtons();
      document.getElementById('clout-panel')?.remove();
      UI.catchup.ask(`Reply Radar was updated, reloaded or removed${reading ? ', so it stopped reading your history' : ''}. Reload this tab to carry on.`, [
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
          if (overlay && r.removedNodes.length) { scheduleRender(); return; } // the photo viewer, dialog or drawer may have closed
        }
      });
      timers.observer.observe(document.body, { childList: true, subtree: true });
      state.onPage = true;
      UI.setHandlers(handlers);
      UI.installTooltipHandlers();
      UI.installCopyHandlers();
      UI.watchTheme();
      UI.catchup.hide(); // one left by an instance from before an update (Firefox re-injects into open tabs)
      updatePanel();
      scheduleRender();
      timers.intervals.push(
        setInterval(scheduleRender, RESCORE_INTERVAL_MS),
        setInterval(updatePanel, PANEL_INTERVAL_MS),
        setInterval(() => refit(), REFIT_INTERVAL_MS),
      );
      // A background tab skips the panel, so bring it up to date (or say the extension was updated) on return.
      window.addEventListener('pagehide', importLeft);
      document.addEventListener('visibilitychange', () => {
        if (document.hidden || !checkAlive()) return;
        scheduleRender();
        updatePanel();
      });
      if (holdUi() && !(hashRequest && hashRequest.trusted)) welcome();
      else if (hashRequest && !hashRequest.trusted) confirmLink(hashRequest);
      else if (hashRequest && hashRequest.kind === 'import') runImport(hashRequest.days);
      else if (hashRequest) startCatchup(hashRequest);
    };
    if (document.body) go();
    else document.addEventListener('DOMContentLoaded', go, { once: true });
  }

  // ---------------------------------------------------------------- wiring --

  const modelSignature = (S) => JSON.stringify(MODEL_SETTINGS.map((k) => S[k]));

  ext.storage.onChanged.addListener((changes, area) => { if (area === 'local') takeOver(changes); });
  // A page back from the back/forward cache hasn't heard of what was changed meanwhile. (store.js sees to the datasets.)
  window.addEventListener('pageshow', async (e) => {
    if (!e.persisted || !state.ready || !alive()) return;
    let now;
    try { now = await ext.storage.local.get(['settings', 'profile', 'onboarding']); } catch (_) { return; }
    const have = { settings: state.settings, profile: state.profile, onboarding: state.onboarding };
    const read = { settings: Settings.normalize(now.settings), profile: now.profile || {}, onboarding: now.onboarding || null };
    const other = Object.keys(have).filter((k) => JSON.stringify(have[k]) !== JSON.stringify(read[k]));
    if (other.length) takeOver(Object.fromEntries(other.map((k) => [k, { newValue: now[k] }])));
  });

  /** Changes in what is stored, as storage.onChanged has them. */
  function takeOver(changes) {
    const held = holdUi();
    const changed = store.applyChanges(changes); // the datasets
    // Nothing but "Delete everything" removes these two.
    const deleted = [NS.store.WRITER_KEY, 'onboarding'].some((k) => changes[k] && changes[k].newValue == null);
    if (deleted) {
      wiped = true;
      store.forget();
      state.own.clear();
      dropCatchup();
      if (hashRequest) hashRequest.trusted = false; // the link that opened this page is done with
      welcomeOpen = false;
      UI.catchup.hide();
    }
    if (changes.profile) {
      const { id } = me();
      state.profile = changes.profile.newValue || {};
      if (me().id !== id) {
        recheckAccount();
        refreshReplied();
        scheduleRefit();
      }
    }
    if (changes.settings) {
      const before = modelSignature(state.settings);
      const handleL = state.settings.myHandle.toLowerCase();
      state.settings = Settings.normalize(changes.settings.newValue);
      const S = state.settings;
      if (!S.showBadges) UI.removeAll();
      if (!S.showCopyButton) UI.removeCopyButtons();
      if (!S.showBadges && !S.showCopyButton && !S.showPanel) UI.dropTheme();
      recheckAccount();
      if (S.myHandle.toLowerCase() !== handleL) {
        handleGiven = true;
        accountChanged();
      }
      else if (modelSignature(S) !== before) scheduleRefit(500);
    }
    // A restored backup may be from before entries named their account: they are the restored account's, not
    // that of the next one you switch to.
    if (!changes[NS.store.WRITER_KEY] && ['replyLog', 'postLog', 'followerLog'].some((k) => changed.has(k))) tagEntries();
    if (changes.onboarding) {
      state.onboarding = changes.onboarding.newValue || null;
      scheduleRender();
      if (agreed()) {
        if (!holdUi()) adoptHandle();
        takeIn();
      }
      if (welcomeOpen && Settings.importing(state.onboarding)) { // another tab took it from here
        welcomeOpen = false;
        welcomed = false; // ask again if that one is given up
        UI.catchup.hide();
      }
      if (held && !holdUi()) { // imported or skipped in another tab or on the insights page
        if (!catchup.active && !catchup.hop) UI.catchup.hide();
        repaintAll();
      }
    }
    if (deleted || (!held && holdUi())) { // back to the start
      UI.removeAll();
      UI.removeCopyButtons();
      welcomed = false;
      repaintAll();
    }
    if (changed.has('replyLog')) {
      refreshReplied();
      scheduleRefit();
    }
    if (changed.has('postLog') || changed.has('followerLog')) scheduleRefit();
    // X tabs flush these all the time (with the writer key); the options page
    // replaces them on "Reset models" and imports.
    if ((changed.has('curveTracks') || changed.has('threadObs')) && !changes[NS.store.WRITER_KEY]) scheduleRefit();
    if (changes.settings || changes.profile || changed.has('relevance')) repaintAll();
  }

  // ------------------------------------------------------------------ boot --

  // The first posts scored take much longer than the rest, since the browser only then prepares the patterns that
  // are looked for in them. So it does that by itself, not in one go with the posts on the page.
  function* warmUp() {
    const c = ctx();
    for (let i = 0; i < 3; i++) {
      Scoring.scoreTweet({ id: '1', handle: 'x', text: 'What do you think?', createdAt: c.now - 36e5, capturedAt: c.now, views: 1000, followers: 1000 }, c);
      yield;
    }
  }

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
      for (const [id, p] of Object.entries(NS.reach.withLegacy(D))) {
        if (!ownGet(D.postLog, id)) store.mutate('postLog', (log) => { if (!ownGet(log, id)) log[id] = p; }, [id]);
      }
    }
    tagEntries();
    refreshReplied();
    await refit(0); // the scores need it: without a pause, but X still gets its turn
    await U.paced(warmUp()).catch(() => {});
    state.ready = true;
    takeIn();
    startDom();
  })();
})();
