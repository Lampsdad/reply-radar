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
    otherAccounts: [], // your other X accounts that you chose not to log (main.js, checkAccount)
    languages: [], // language codes you reply in; empty allows all (background.js starts a new install at the browser's)

    // Display
    showBadges: true,
    dimLowScores: true,
    dimThreshold: 25,
    showPanel: true,
    showCopyButton: true, // camera button that copies a post as an image
    panelCollapsed: false,
    panelPos: null, // where you dragged the panel: { right, bottom } in px, beside: it was next to the posts, not on top of them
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
  const LIST_KEYS = ['nicheKeywords', 'mutedKeywords', 'favoriteAuthors', 'ignoredAuthors', 'otherAccounts', 'languages'];
  const HANDLE_RE = /^[A-Za-z0-9_]{1,15}$/;
  // x.com/<this> pages that are not profiles, in case one is pasted as a handle.
  const RESERVED_PATHS = new Set(['home', 'explore', 'search', 'notifications', 'messages', 'settings', 'i', 'compose', 'login', 'logout', 'signup', 'tos', 'privacy']);

  // The languages X tags posts with. People also write a language's name, in English or in the language itself.
  const LANG_CODES = ('am ar bg bn bo bs ca ckb cs cy da de dv el en es et eu fa fi fr gu he hi hr ht hu hy id is it ja ka km kn ko ' +
    'lo lt lv ml mr my ne nl no or pa pl ps pt ro ru sd si sk sl sr sv ta te th tl tr ug uk ur vi zh').split(' ');
  // Codes a browser uses for a language X tags with another one, and country codes people type for a language.
  const LANG_ALIAS = { fil: 'tl', nb: 'no', nn: 'no', jp: 'ja', kr: 'ko', cn: 'zh', tw: 'zh', vn: 'vi', cz: 'cs', dk: 'da', se: 'sv', gr: 'el', ua: 'uk', br: 'pt' };
  let langNames = null; // lower-case name -> code, built the first time a name is typed
  function langCode(item) {
    const s = item.trim().toLowerCase();
    if (/^[a-z]{2,3}(?:[-_][a-z0-9]+)*$/.test(s)) {
      const typed = s.split(/[-_]/)[0];
      if (LANG_ALIAS[typed]) return LANG_ALIAS[typed];
      if (LANG_CODES.includes(typed)) return typed;
      try { // "eng" and "ger" stand for "en" and "de"; "abc" for nothing
        const code = Intl.getCanonicalLocales(typed)[0].split('-')[0];
        return new Intl.DisplayNames(['en'], { type: 'language', fallback: 'none' }).of(code) ? LANG_ALIAS[code] || code : null;
      } catch (_) {
        return null;
      }
    }
    if (!langNames) {
      langNames = new Map([['mandarin', 'zh'], ['cantonese', 'zh'], ['farsi', 'fa'], ['filipino', 'tl'], ['tagalog', 'tl']]);
      for (const code of LANG_CODES) langNames.set(code, code);
      const learn = (locale, codes) => {
        try {
          const names = new Intl.DisplayNames([locale], { type: 'language' });
          for (const code of codes) {
            const name = (names.of(code) || '').toLowerCase();
            if (name && !langNames.has(name)) langNames.set(name, code);
          }
        } catch (_) { /* a browser without those names */ }
      };
      learn('en', LANG_CODES);
      for (const code of LANG_CODES) learn(code, [code]);
      // and in the browser's own languages: "Englisch" and "Spanisch" in a German one
      for (const locale of (typeof navigator !== 'undefined' && navigator.languages) || []) learn(locale, LANG_CODES);
    }
    return langNames.get(s) || null;
  }

  // "And" and "or" in the languages most people browse in. Not the Dutch "en": leaving English out would be worse.
  const CONNECTING = /^(?:and|or|und|oder|et|ou|y|e|o|u|of|och|eller|og|ve|veya|i|lub|dan|atau|и|или)$/i;

  /**
   * Language codes as X tags posts: "en-US" counts as "en", and "German" or "Deutsch" as "de".
   * Separators may be commas or spaces. Whatever isn't a language is left out and added to `bad`.
   */
  function normLanguages(list, bad = []) {
    const out = [];
    const add = (code) => { if (!out.includes(code)) out.push(code); };
    for (const item of list.join('\n').split(/[\n,;，、；،]+/)) {
      if (!item.trim()) continue;
      const whole = langCode(item); // before splitting on spaces, for names such as "Haitian Creole"
      if (whole) {
        add(whole);
        continue;
      }
      const words = item.split(/\s+/).filter(Boolean);
      const prose = words.some((w) => w.length > 3); // "English and German", where "or" isn't Odia
      for (const [i, word] of words.entries()) {
        if (prose && i > 0 && i < words.length - 1 && CONNECTING.test(word)) continue;
        const code = langCode(word);
        if (code) add(code);
        else bad.push(word);
      }
    }
    return out;
  }

  const HANDLE_LISTS = new Set(['favoriteAuthors', 'ignoredAuthors', 'otherAccounts']);
  const isHandle = (h) => HANDLE_RE.test(h) && !RESERVED_PATHS.has(h.toLowerCase());

  /** What of the text typed into a list setting can't be used: the words left out by normalize(). */
  function badEntries(key, list) {
    if (key === 'languages') {
      const bad = [];
      normLanguages(list, bad);
      return bad;
    }
    return HANDLE_LISTS.has(key) ? list.filter((h) => !isHandle(h)) : [];
  }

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
      if (opts.handles) s[k] = s[k].filter(isHandle);
    }
    s.myFollowersOverride = Math.round(s.myFollowersOverride);
    s.languages = normLanguages(s.languages);
    // Only something that can be an X handle; anything else (a typo, a pasted page URL) means "not set".
    s.myHandle = NS.util.normHandle(s.myHandle || '');
    s.otherAccounts = s.otherAccounts.filter((h) => h.toLowerCase() !== s.myHandle.toLowerCase()); // the one being logged isn't left out
    if (!isHandle(s.myHandle)) s.myHandle = '';
    if (!['auto', 'yes', 'no'].includes(s.premium)) s.premium = 'auto';
    if (!['boost', 'strict'].includes(s.nicheMode)) s.nicheMode = 'boost';
    if (!['boost', 'strict', 'off'].includes(s.topicFocus)) s.topicFocus = DEFAULTS.topicFocus;
    for (const k of ['showBadges', 'dimLowScores', 'showPanel', 'showCopyButton', 'panelCollapsed', 'useLearning', 'useRelevance', 'exploration']) s[k] = !!s[k];
    const pos = s.panelPos;
    s.panelPos = pos && Number.isFinite(pos.right) && Number.isFinite(pos.bottom) ? { right: pos.right, bottom: pos.bottom, beside: pos.beside === true } : null;
    return s;
  }

  async function load() {
    // Resolve on use: test harnesses can install their API shim after this module.
    const ext = globalThis.browser ?? globalThis.chrome;
    const { settings } = await ext.storage.local.get('settings');
    return normalize(settings);
  }

  // One save at a time per page, each on what is stored by then, so two quick changes (or a change made in
  // another tab or the popup) can't undo each other.
  let saving = Promise.resolve();
  function save(patch) {
    const run = async () => {
      const ext = globalThis.browser ?? globalThis.chrome;
      const next = normalize({ ...(await load()), ...patch });
      await ext.storage.local.set({ settings: next });
      return next;
    };
    const done = saving.then(run, run);
    saving = done.catch(() => {});
    return done;
  }

  /**
   * Who "you" are for scoring: handle, follower count and Premium status.
   * `other`: the stored profile is still about another account of yours (this handle was typed in Settings, and
   * X hasn't been opened with it since), so entries that name no account are that one's.
   */
  function effectiveMe(S, profile) {
    const handle = S.myHandle || '';
    const handleL = handle.toLowerCase();
    const p = profile && profile.handleL === handleL ? profile : {};
    // Another of your accounts, typed here before X was opened with it: its number is known from last time.
    const known = (profile && profile.known) || {};
    const id = p.id || (Object.prototype.hasOwnProperty.call(known, handleL) && known[handleL]);
    // A brand-new account really can have 0 followers: that is a reading too.
    const detected = Number.isFinite(p.followers) && p.followers >= 0 ? p.followers : null;
    const followers = S.myFollowersOverride > 0 ? S.myFollowersOverride : detected ?? 1000;
    const premium = S.premium === 'yes' ? true : S.premium === 'no' ? false : !!p.premium;
    return {
      handle,
      handleL,
      id: id || null, // X's number for the account: it stays the same when the handle changes
      other: !!(handleL && profile && profile.handleL && profile.handleL !== handleL),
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
   * posts logged, such as one updated from an older version, never sees it. While the first
   * import runs ({ done: false, how: 'importing', at }) setup isn't over, although replies are
   * coming in. The importing tab renews `at` as it goes (main.js, importBeat), so an import whose
   * tab was closed stops counting soon.
   */
  const IMPORT_STALE_MS = 3 * 60 * 1000; // a background tab's timers run about once a minute
  const importing = (onboarding, now = Date.now()) =>
    !!(onboarding && !onboarding.done && onboarding.how === 'importing' && Math.abs(now - onboarding.at) < IMPORT_STALE_MS);
  function onboardingPending(onboarding, { replyLog, postLog } = {}, now = Date.now()) {
    if (onboarding && onboarding.done) return false;
    if (importing(onboarding, now)) return true;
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

  const PRIVACY_URL = 'https://github.com/Lampsdad/reply-radar/blob/main/PRIVACY.md';

  NS.settings = {
    DEFAULTS, NUM_RANGES, normalize, badEntries, load, save, effectiveMe, onboardingPending, importing, IMPORT_STALE_MS, importUrl, catchupUrl, IMPORT_DAYS,
    LINK_KEY, authorizeLink, linkKeyValid, PRIVACY_URL,
  };
  if (typeof module === 'object' && module.exports) module.exports = NS.settings;
})(typeof globalThis !== 'undefined' ? globalThis : this);
