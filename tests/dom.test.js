const test = require('node:test');
const assert = require('node:assert/strict');
require('../src/shared/util.js');
const Dom = require('../src/content/dom.js');

const link = (href, text) => ({ getAttribute: (k) => (k === 'href' ? href : null), textContent: text });
const page = (links) => ({ querySelectorAll: () => links });

test('reads your follower count from the profile header', () => {
  const doc = page([
    link('/someoneelse/verified_followers', '9,999 Followers'),
    link('/DemoUser/followers_you_follow', '3 Followers you know'),
    link('/DemoUser/verified_followers', '1,234 Followers'),
  ]);
  assert.equal(Dom.profileFollowers(doc, 'demouser'), 1234);
  assert.equal(Dom.profileFollowers(page([link('/DemoUser/followers', '12.5K Followers')]), 'DemoUser'), 12500);
  assert.equal(Dom.profileFollowers(page([link('/someoneelse/followers', '50 Followers')]), 'DemoUser'), null);
  assert.equal(Dom.profileFollowers(doc, ''), null);
});

// An article whose action bar carries these aria-labels (group, per-button testids, analytics link).
const article = (labels) => ({
  querySelector(sel) {
    let v = null;
    if (sel === '[role="group"][aria-label]') v = labels.group;
    else if (sel === 'a[href$="/analytics"]') v = labels.analytics;
    else {
      const m = /^\[data-testid="(\w+)"\]$/.exec(sel);
      if (m) v = labels[m[1]];
    }
    return v == null ? null : { getAttribute: () => v, textContent: v };
  },
});

test('reads English action-bar counts with K/M suffixes', () => {
  const m = Dom.readMetrics(article({ group: '1,234 replies, 1.2K reposts, 12.5M likes, 3 bookmarks, 1.2K views' }));
  assert.deepEqual({ ...m }, { replies: 1234, retweets: 1200, likes: 12500000, bookmarks: 3, views: 1200 });
  const b = Dom.readMetrics(article({ reply: '1.2K replies. Reply', like: '12.5M Likes. Like', retweet: '1,234 reposts. Repost', analytics: '1.2k views' }));
  assert.deepEqual({ ...b }, { replies: 1200, retweets: 1234, likes: 12500000, bookmarks: null, views: 1200 });
  assert.equal(Dom.profileFollowers(page([link('/DemoUser/followers', '1.2M Followers')]), 'DemoUser'), 1200000);
});

test("a word after the count isn't read as a K/M/B suffix (\"40 Me gusta\" is 40, not 40M)", () => {
  const es = Dom.readMetrics(article({
    group: '12 respuestas, 3 reposts, 40 Me gusta, 900 reproducciones',
    reply: '12 Respuestas. Responder', like: '40 Me gusta. Me gusta', analytics: '900 reproducciones. Ver estadísticas',
  }));
  assert.equal(es.replies, 12);
  assert.equal(es.retweets, 3);
  assert.equal(es.likes, 40);
  assert.equal(es.views, 900);
  assert.equal(Dom.readMetrics(article({ like: '40 Mi piace. Mi piace' })).likes, 40);
  assert.equal(Dom.readMetrics(article({ retweet: '7 Mal geteilt' })).retweets, 7);
  assert.equal(Dom.readMetrics(article({ reply: '5 Kommentare' })).replies, 5);
});

// Regression: "1.234 Follower" on a German page read as 1, and "12,5 k abonnés" as 125,000.
test('counts on a page in another language stay unknown instead of misread', () => {
  const de = { documentElement: { lang: 'de' }, querySelectorAll: () => [link('/DemoUser/followers', '1.234 Follower')] };
  assert.equal(Dom.profileFollowers(de, 'DemoUser'), null);
  const enGb = { documentElement: { lang: 'en-GB' }, querySelectorAll: () => [link('/DemoUser/followers', '1,234 Followers')] };
  assert.equal(Dom.profileFollowers(enGb, 'DemoUser'), 1234);
  const fr = { ...article({ like: '12,5 k J’aime' }), ownerDocument: { documentElement: { lang: 'fr' } } };
  assert.equal(Dom.readMetrics(fr).likes, null);
});

const script = (text) => ({ querySelectorAll: () => [{ textContent: 'var other = 1' }, { textContent: text }] });
const stateOf = (viewer, id = '77') => `window.__INITIAL_STATE__=${JSON.stringify({
  note: 'a "quoted" brace } and \\ slash', session: { user_id: id }, entities: { users: { entities: viewer ? { 77: viewer } : {} } },
})};window.__META_DATA__={"env":"prod"};`;

test('reads the account logged in from the state X wrote into the page', () => {
  const v = Dom.pageViewer(script(stateOf({
    id_str: '77', screen_name: 'DemoUser', name: 'Demo', followers_count: 59, is_blue_verified: true, profile_image_url_https: 'https://pbs.twimg.com/a.jpg',
  })));
  assert.deepEqual(v, {
    id: '77', handle: 'DemoUser', name: 'Demo', avatar: 'https://pbs.twimg.com/a.jpg', followers: 59, verified: true, hasVerification: true,
  });
  assert.equal(Dom.pageViewer(script(stateOf({ screen_name: 'DemoUser' }))).followers, null, 'no count: unknown, not 0');
});

test('a page without a readable account says so instead of failing', () => {
  for (const text of [stateOf(null), stateOf({ screen_name: { evil: 1 } }), stateOf({ screen_name: 'not a handle' }), stateOf(null, null),
    'window.__INITIAL_STATE__={"cut off', 'window.__INITIAL_STATE__=null;', '']) {
    assert.equal(Dom.pageViewer(script(text)), null, text.slice(0, 40));
  }
});

test('knows when a photo or a dialog of X\'s covers the page', () => {
  const doc = (open) => ({ querySelector: () => (open ? {} : null) });
  assert.equal(Dom.overlayOpen(doc(false), '/writer/status/123/photo/1'), true);
  assert.equal(Dom.overlayOpen(doc(false), '/writer/status/123'), false);
  assert.equal(Dom.overlayOpen(doc(true), '/home'), true);
});

test('knows an open Grok or Chat drawer from its round button', () => {
  const doc = (...heights) => ({ querySelectorAll: () => heights.map((offsetHeight) => ({ offsetHeight })) });
  assert.equal(Dom.drawerOpen(doc()), false);
  assert.equal(Dom.drawerOpen(doc(55, 55)), false);
  assert.equal(Dom.drawerOpen(doc(603, 55)), true);
});

test('everything put on the page is hidden without content.css, which Firefox removes with the extension', () => {
  const { readFileSync } = require('node:fs');
  const read = (file) => readFileSync(require.resolve(`../src/content/${file}`), 'utf8');
  const css = read('content.css').replace(/\/\*[\s\S]*?\*\//g, '');
  const shown = (selector) => [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .some(([, selectors, rules]) => selectors.split(',').some((s) => s.trim() === selector) && /(?:^|[;\s])display:/.test(rules));
  const parts = [...read('ui.js').matchAll(/(\w+(?:\.\w+)?) = document\.createElement\('(\w+)'\)/g)]
    .filter(([, , tag]) => tag !== 'button'); // the toast's button, inside the toast
  assert.equal(parts.length, 7, 'badge, tooltip, panel, both catch-up boxes, camera, toast');
  for (const [whole, name] of parts) {
    const after = read('ui.js').split(whole).slice(1).map((s) => s.slice(0, 200));
    assert.ok(after.every((s) => s.includes(`${name}.hidden = true`)), whole);
  }
  for (const s of ['.clout-badge', '.clout-copy', '#clout-tooltip', '#clout-panel', '#clout-toast', '#clout-catchup']) {
    assert.ok(shown(s), `${s} has no display of its own`);
  }
});
