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
