// User settings: defaults, validation and extension storage helpers.
(function (root) {
  'use strict';
  const NS = (root.Clout = root.Clout || {});

  const DEFAULTS = Object.freeze({
    // Your account
    myHandle: '', // set by Import from X (or by hand in Settings)
    myFollowersOverride: 0, // 0 = auto-detect from X
    premium: 'auto', // auto | yes | no

    // Niche / relevance
    nicheKeywords: [],
    nicheMode: 'boost', // boost = favour matches; strict = heavily penalise non-matches
    nicheBoost: 1.5,
    // Optional built-in AI and research topic (topic.js), for people who post about AI or academia.
    // Off by default: your niche keywords describe your interests. boost | strict | off
    topicFocus: 'off',
    topicBoost: 1.8, // multiplier for a clearly AI/academic post when topicFocus is on
    mutedKeywords: ['giveaway', 'airdrop', 'f4f', 'follow for follow', 'follow back', 'like and retweet'],
    favoriteAuthors: [],
    ignoredAuthors: [],
    languages: [], // language codes you reply in; empty allows all (background.js starts a new install at the browser's)

    // Display
    showBadges: true,
    dimLowScores: true,
    dimThreshold: 25,
    showPanel: true,
    showCopyButton: true, // camera button that copies a post as an image
    panelCollapsed: false,
    panelPos: null, // { right, bottom } in px
    maxAgeHours: 24,

    // Model (advanced)
    lifespanMin: 240, // time constant of a post's view curve
    replyShare: 0.05, // share of a post's viewers who see a top reply
    competitionK: 10, // replies ahead of you before visibility starts dropping
    competitionExp: 1.4, // how steeply visibility drops with replies ahead of you
    premiumCompetitionFactor: 0.5, // Premium replies rank as if half as many replies were ahead
    useLearning: true, // learn view curves, reply visibility and modifier weights
    useRelevance: true, // learn which posts you like to reply to (replies and More like this / Not for me)
    exploration: true, // reserve one panel slot for a "wildcard" that helps the model learn
  });

  const NUM_RANGES = {
    myFollowersOverride: [0, 1e9],
    nicheBoost: [1, 5],
    topicBoost: [1, 5],
    dimThreshold: [0, 100],
    maxAgeHours: [1, 168],
    lifespanMin: [30, 2880],
    replyShare: [0.001, 1],
    competitionK: [1, 1000],
    competitionExp: [0.1, 3],
    premiumCompetitionFactor: [0.05, 1],
  };
  const LIST_KEYS = ['nicheKeywords', 'mutedKeywords', 'favoriteAuthors', 'ignoredAuthors', 'languages'];
  const HANDLE_RE = /^[A-Za-z0-9_]{1,15}$/;
  // x.com/<this> pages that are not profiles, in case one is pasted as a handle.
  const RESERVED_PATHS = new Set(['home', 'explore', 'search', 'notifications', 'messages', 'settings', 'i', 'compose', 'login', 'logout', 'signup', 'tos', 'privacy']);

  /** Language codes as X tags posts: "en-US" counts as "en"; separators may be commas or spaces. */
  function normLanguages(list) {
    const out = [];
    for (const item of list.join(' ').split(/[\s,;]+/)) {
      const code = item.trim().toLowerCase().split(/[-_]/)[0];
      if (/^[a-z]{2,3}$/.test(code) && !out.includes(code)) out.push(code);
    }
    return out;
  }

  const HANDLE_LISTS = new Set(['favoriteAuthors', 'ignoredAuthors']);

  function normalize(raw) {
    const s = { ...DEFAULTS, ...(raw && typeof raw === 'object' ? raw : {}) };
    for (const [k, [lo, hi]] of Object.entries(NUM_RANGES)) {
      // Only numbers and numeric text count: '' or null (a cleared field) must not become 0.
      const v = s[k];
      const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v) : NaN;
      s[k] = Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : DEFAULTS[k];
    }
    for (const k of LIST_KEYS) {
      const opts = { handles: HANDLE_LISTS.has(k) };
      if (Array.isArray(s[k])) s[k] = NS.util.parseList(s[k].join('\n'), opts);
      else if (typeof s[k] === 'string') s[k] = NS.util.parseList(s[k], opts);
      else s[k] = [...DEFAULTS[k]];
    }
    s.languages = normLanguages(s.languages);
    // Only something that can be an X handle; anything else (a typo, a pasted page URL) means "not set".
    s.myHandle = NS.util.normHandle(s.myHandle || '');
    if (!HANDLE_RE.test(s.myHandle) || RESERVED_PATHS.has(s.myHandle.toLowerCase())) s.myHandle = '';
    if (!['auto', 'yes', 'no'].includes(s.premium)) s.premium = 'auto';
    if (!['boost', 'strict'].includes(s.nicheMode)) s.nicheMode = 'boost';
    if (!['boost', 'strict', 'off'].includes(s.topicFocus)) s.topicFocus = DEFAULTS.topicFocus;
    for (const k of ['showBadges', 'dimLowScores', 'showPanel', 'showCopyButton', 'panelCollapsed', 'useLearning', 'useRelevance', 'exploration']) s[k] = !!s[k];
    const pos = s.panelPos;
    s.panelPos = pos && Number.isFinite(pos.right) && Number.isFinite(pos.bottom) ? { right: pos.right, bottom: pos.bottom } : null;
    return s;
  }

  async function load() {
    // Resolve on use: test harnesses can install their API shim after this module.
    const ext = globalThis.browser ?? globalThis.chrome;
    const { settings } = await ext.storage.local.get('settings');
    return normalize(settings);
  }

  async function save(patch) {
    const ext = globalThis.browser ?? globalThis.chrome;
    const next = normalize({ ...(await load()), ...patch });
    await ext.storage.local.set({ settings: next });
    return next;
  }

  /** Who "you" are for scoring: handle, follower count and Premium status. */
  function effectiveMe(S, profile) {
    const handle = S.myHandle || '';
    const handleL = handle.toLowerCase();
    const p = profile && profile.handleL === handleL ? profile : {};
    // A brand-new account really can have 0 followers: that is a reading too.
    const detected = Number.isFinite(p.followers) && p.followers >= 0 ? p.followers : null;
    const followers = S.myFollowersOverride > 0 ? S.myFollowersOverride : detected ?? 1000;
    const premium = S.premium === 'yes' ? true : S.premium === 'no' ? false : !!p.premium;
    return {
      handle,
      handleL,
      followers,
      followersSource: S.myFollowersOverride > 0 ? 'manual' : detected != null ? 'detected' : 'default',
      detectedFollowers: detected,
      premium,
      premiumDetected: p.premium == null ? null : !!p.premium,
    };
  }

  /**
   * First run: the welcome prompt to import your history shows until you import or skip
   * (storage key `onboarding`, { done, how, at }). An install that already has replies or
   * posts logged, such as one updated from an older version, never sees it.
   */
  function onboardingPending(onboarding, { replyLog, postLog } = {}) {
    if (onboarding && onboarding.done) return false;
    return !Object.keys(replyLog || {}).length && !Object.keys(postLog || {}).length;
  }

  // The import link: X finds the account that is logged in (content/main.js, import), so
  // a wrong or default handle in settings can't import someone else's profile.
  const IMPORT_DAYS = 180;
  const importUrl = (days = IMPORT_DAYS, key = '') => `https://x.com/home#rr-import=${days}${key ? '&k=' + key : ''}`;
  // "Refresh stats": your Replies tab, scrolled back `days` for you, then your Posts tab.
  const catchupUrl = (handle, days, key = '') =>
    `https://x.com/${encodeURIComponent(handle)}/with_replies#rr-catchup=${days}${key ? '&k=' + key : ''}`;

  // Import and catch-up links scroll X for you (and import sets your handle), so only links Reply
  // Radar opened itself start on their own. Each carries a one-time key saved here just before it
  // opens; X checks it, removes it, and asks first if a link has no valid key (a web page's, say).
  const LINK_KEY = 'linkKey';
  const LINK_KEY_TTL_MS = 10 * 60 * 1000;
  async function authorizeLink() {
    const bytes = new Uint8Array(12);
    globalThis.crypto.getRandomValues(bytes);
    const k = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    const ext = globalThis.browser ?? globalThis.chrome;
    await ext.storage.local.set({ [LINK_KEY]: { k, at: Date.now() } });
    return k;
  }
  const linkKeyValid = (stored, k, now = Date.now()) =>
    !!(stored && typeof stored.k === 'string' && k && stored.k === k && now - stored.at >= 0 && now - stored.at < LINK_KEY_TTL_MS);

  NS.settings = {
    DEFAULTS, normalize, load, save, effectiveMe, onboardingPending, importUrl, catchupUrl, IMPORT_DAYS,
    LINK_KEY, authorizeLink, linkKeyValid,
  };
  if (typeof module === 'object' && module.exports) module.exports = NS.settings;
})(typeof globalThis !== 'undefined' ? globalThis : this);
