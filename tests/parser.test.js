const test = require('node:test');
const assert = require('node:assert/strict');
const { parser, util } = require('./load');
const F = require('./fixtures');

test('quote metadata distinguishes external URLs and note entities', () => {
  const author = F.user({ id: '55', handle: 'writer' });
  const quoted = F.tweet({ id: F.idAt(Date.now() - 60000), author });
  const t = F.tweet({ id: F.idAt(Date.now()), author, quoted, note: 'Long note #topic' });
  t.note_tweet.note_tweet_results.result.entity_set = {
    urls: [{ expanded_url: `https://x.com/writer/status/${quoted.rest_id}` }, { expanded_url: 'https://example.com/article' }],
    hashtags: [{ text: 'topic' }], user_mentions: [{ screen_name: 'reader' }],
  };
  t.legacy.extended_entities = { media: [{ type: 'photo' }, { type: 'video' }] };
  delete t.legacy.bookmark_count;
  const p = globalThis.Clout.parser.extract(F.timeline([F.entry(t)])).tweets.find((r) => r.id === t.rest_id);
  assert.equal(p.quotedId, quoted.rest_id);
  assert.equal(p.urlCount, 1);
  assert.equal(p.hashtagCount, 1);
  assert.equal(p.mentionCount, 1);
  assert.equal(p.isNote, true);
  assert.deepEqual(p.mediaTypes, ['photo', 'video']);
  assert.equal(p.bookmarks, null);
});

const NOW = Date.UTC(2026, 9, 24, 12, 0, 0);

test('snowflake IDs round-trip to their timestamp', () => {
  const id = F.idAt(NOW - 5 * 60000, 7);
  assert.equal(util.snowflakeTime(id), NOW - 5 * 60000);
  assert.equal(util.snowflakeTime('abc'), null);
});

test('extracts posts and authors from a home timeline (2025+ user schema)', () => {
  const big = F.user({ id: '111', handle: 'bigacct', followers: 250000, blue: true, bio: 'Building AI startups', following: true, followedBy: true });
  const id = F.idAt(NOW - 10 * 60000);
  const json = F.timeline([F.entry(F.tweet({ id, author: big, text: 'What is the best AI tool?', likes: 800, retweets: 60, replies: 40, views: 52000 }))]);
  const { tweets, users } = parser.extract(json);
  assert.equal(tweets.length, 1);
  const t = tweets[0];
  assert.equal(t.id, id);
  assert.equal(t.handle, 'bigacct');
  assert.equal(t.followers, 250000);
  assert.equal(t.verified, true);
  assert.equal(t.youFollow, true);
  assert.equal(t.followsYou, true);
  assert.equal(t.views, 52000);
  assert.equal(t.likes, 800);
  assert.equal(t.replies, 40);
  assert.equal(t.createdAt, NOW - 10 * 60000);
  assert.equal(t.promoted, false);
  assert.equal(t.avatar, 'https://pbs.twimg.com/profile_images/111/a_normal.jpg');
  assert.equal(users.length, 1);
  assert.equal(users[0].handle, 'bigacct');
});

test('reads follower counts from both the 2026 and 2025 locations', () => {
  const now = F.user({ id: '8', handle: 'counts2026', followers: 4321 });
  const before = F.user({ id: '9', handle: 'counts2025', followers: 765, schema: '2025' });
  assert.equal(now.legacy.followers_count, undefined);
  const json = F.timeline([F.entry(F.tweet({ id: F.idAt(NOW), author: now })), F.entry(F.tweet({ id: F.idAt(NOW, 1), author: before }))]);
  const { tweets, users } = parser.extract(json);
  const byHandle = Object.fromEntries(tweets.map((t) => [t.handle, t.followers]));
  assert.deepEqual(byHandle, { counts2026: 4321, counts2025: 765 });
  assert.deepEqual(users.map((u) => u.followers).sort(), [4321, 765]);
  // A typename-less user object is still recognised by its counts.
  const bare = { rest_id: '10', core: { screen_name: 'bare' }, relationship_counts: { followers: '12' } };
  assert.equal(parser.extract({ data: { user: { result: bare } } }).users[0].followers, 12);
});

test('reads the older user schema (screen_name in legacy)', () => {
  const u = F.user({ id: '5', handle: 'oldschema', followers: 1234, schema: 'old', following: true });
  const { tweets } = parser.extract(F.timeline([F.entry(F.tweet({ id: F.idAt(NOW), author: u }))]));
  assert.equal(tweets[0].handle, 'oldschema');
  assert.equal(tweets[0].followers, 1234);
  assert.equal(tweets[0].youFollow, true);
});

test('skips repost wrappers but keeps the original post', () => {
  const orig = F.tweet({ id: F.idAt(NOW - 60000), author: F.user({ id: '1', handle: 'orig' }), likes: 5 });
  const wrapper = F.tweet({ id: F.idAt(NOW), author: F.user({ id: '2', handle: 'reposter' }), retweetOf: orig });
  const { tweets } = parser.extract(F.timeline([F.entry(wrapper)]));
  assert.deepEqual(tweets.map((t) => t.handle), ['orig']);
});

test('flags promoted posts but not the post they quote', () => {
  const quoted = F.tweet({ id: F.idAt(NOW - 3600e3), author: F.user({ id: '3', handle: 'quoted' }) });
  const ad = F.tweet({ id: F.idAt(NOW), author: F.user({ id: '4', handle: 'brand' }), quoted });
  const json = F.timeline([F.entry(ad, 'promoted-tweet-123', { promotedMetadata: { advertiser_results: {} } })]);
  const byHandle = Object.fromEntries(parser.extract(json).tweets.map((t) => [t.handle, t]));
  assert.equal(byHandle.brand.promoted, true);
  assert.equal(byHandle.brand.isQuote, true);
  assert.equal(byHandle.quoted.promoted, false);
});

test('an organic sighting overrides a promoted one for the same post', () => {
  const t = F.tweet({ id: F.idAt(NOW), author: F.user({ id: '4', handle: 'brand' }) });
  const json = F.timeline([F.entry(t, 'promoted-tweet-1', { promotedMetadata: {} }), F.entry(t)]);
  assert.equal(parser.extract(json).tweets[0].promoted, false);
});

test('detects reply limits from visibility wrappers and conversation controls', () => {
  const inner = F.tweet({ id: F.idAt(NOW), author: F.user({ id: '6', handle: 'limited' }), typename: false });
  const wrapped = {
    __typename: 'TweetWithVisibilityResults',
    tweet: inner,
    limitedActionResults: { limited_actions: [{ action: 'Reply', prompt: {} }] },
  };
  const controlled = F.tweet({ id: F.idAt(NOW, 1), author: F.user({ id: '7', handle: 'controlled' }), conversationControl: 'Community' });
  const byHandle = Object.fromEntries(
    parser.extract(F.timeline([F.entry(wrapped, 'tweet-x'), F.entry(controlled)])).tweets.map((t) => [t.handle, t])
  );
  assert.equal(byHandle.limited.replyLimited, true);
  assert.equal(byHandle.controlled.replyLimited, false);
  assert.equal(byHandle.controlled.replyPolicy, 'Community');
});

test('uses the full text of long posts', () => {
  const t = F.tweet({ id: F.idAt(NOW), author: F.user({ id: '8', handle: 'longform' }), text: 'truncated…', note: 'The whole long post' });
  assert.equal(parser.extract(F.timeline([F.entry(t)])).tweets[0].text, 'The whole long post');
});

test('captures reply metadata from a conversation (TweetDetail)', () => {
  const author = F.user({ id: '9', handle: 'host' });
  const rootId = F.idAt(NOW - 3600e3);
  const root = F.tweet({ id: rootId, author });
  const reply = F.tweet({
    id: F.idAt(NOW - 60e3),
    author: F.user({ id: '10', handle: 'fan' }),
    inReplyTo: { id: rootId, userId: '9', handle: 'host', conversationId: rootId },
  });
  const json = {
    data: { threaded_conversation_with_injections_v2: { instructions: [{ type: 'TimelineAddEntries', entries: [F.entry(root), F.entry(reply)] }] } },
  };
  const fan = parser.extract(json).tweets.find((t) => t.handle === 'fan');
  assert.equal(fan.inReplyToId, rootId);
  assert.equal(fan.inReplyToHandle, 'host');
  assert.equal(fan.inReplyToUserId, '9');
  assert.equal(fan.conversationId, rootId);
});

test('a later partial user object does not erase a known follower count', () => {
  const full = F.user({ id: '11', handle: 'me', followers: 4321 });
  const partial = { __typename: 'User', rest_id: '11', core: { screen_name: 'me' }, legacy: {} };
  const { users } = parser.extract({ a: full, b: partial });
  assert.equal(users[0].followers, 4321);
});

test('decodes HTML entities before cutting the display text', () => {
  const t = F.tweet({ id: F.idAt(NOW), author: F.user({ id: '12', handle: 'qa' }), text: '@host Q&amp;A time? 1 &lt; 2' });
  t.legacy.display_text_range = [6, 22]; // indices count the unescaped text: "Q&A time? 1 < 2"
  const out = parser.extract(F.timeline([F.entry(t)])).tweets[0];
  assert.equal(out.text, '@host Q&A time? 1 < 2');
  assert.equal(out.displayText, 'Q&A time? 1 < 2');
});

test('a "__proto__" handle cannot pollute prototypes or break parsing', () => {
  const evil = F.user({ id: '13', handle: '__proto__' });
  const json = F.timeline([F.entry(F.tweet({ id: F.idAt(NOW), author: evil }))]);
  const { tweets, users } = parser.extract(json);
  assert.equal(tweets[0].handle, '__proto__');
  assert.equal(users.length, 1);
  assert.equal({}.hours, undefined);
  // A JSON-parsed "__proto__" key is an own property; walking it must not recurse into Object.prototype.
  const tricky = JSON.parse('{"__proto__": {"x": 1}, "data": {}}');
  assert.doesNotThrow(() => parser.extract(tricky));
});

test('posts and notification targets with non-numeric ids are ignored', () => {
  const author = F.user({ id: '15', handle: 'forger' });
  const forged = F.tweet({ id: '__proto__', author });
  const quoted = F.tweet({ id: 'constructor', author });
  const real = F.tweet({ id: F.idAt(NOW), author, quoted });
  real.legacy.quoted_status_id_str = 'constructor';
  const { tweets } = parser.extract(F.timeline([F.entry(forged), F.entry(real)]));
  assert.deepEqual(tweets.map((t) => t.id), [real.rest_id]);
  assert.equal(tweets[0].quotedId, null);
  const notes = parser.extractNotifications({
    icon: { id: 'heart_icon' }, message: { text: 'forger liked your reply' },
    template: { aggregateUserActionsV1: { targetObjects: [{ tweet: { id: '__proto__' } }, { tweet: { id: '1234' } }], fromUsers: [{ user: { id: '15' } }] } },
  });
  assert.deepEqual(notes[0].targetIds, ['1234']);
});

test('partial user objects report that verification is unknown', () => {
  const partial = { __typename: 'User', rest_id: '14', core: { screen_name: 'me' }, legacy: {} };
  const full = F.user({ id: '14', handle: 'me', blue: true });
  assert.equal(parser.parseUser(partial).hasVerification, false);
  assert.equal(parser.parseUser(full).hasVerification, true);
});

// Regression: a page script could send a post whose author handle was an object; it was cached
// and every later render threw on handle.toLowerCase(), freezing badges and the panel.
test('forged users and posts without a real handle are skipped', () => {
  const now = Date.now();
  const forged = F.user({ id: '9', handle: 'placeholder' });
  forged.core.screen_name = {};
  delete forged.__typename;
  const bad = F.tweet({ id: F.idAt(now), author: forged });
  const spaced = F.tweet({ id: F.idAt(now, 1), author: F.user({ id: '10', handle: 'not a handle' }) });
  const good = F.tweet({ id: F.idAt(now, 2), author: F.user({ id: '11', handle: 'real_one' }) });
  good.legacy.full_text = { evil: true };
  good.legacy.in_reply_to_screen_name = '<b>';
  const { tweets } = parser.extract(F.timeline([bad, spaced, good].map((t) => F.entry(t))));
  assert.deepEqual(tweets.map((t) => t.handle), ['real_one']);
  assert.equal(typeof tweets[0].text, 'string');
  assert.equal(tweets[0].inReplyToHandle, null);
});

test('readable text shows links the way X does, not as t.co addresses', () => {
  const author = F.user({ id: '16', handle: 'linker' });
  const quoted = F.tweet({ id: F.idAt(NOW, 5), author });
  const t = F.tweet({ id: F.idAt(NOW, 6), author, quoted, text: 'Read this https://t.co/aaa and look https://t.co/pic https://t.co/quo' });
  t.legacy.entities.urls = [
    { url: 'https://t.co/aaa', display_url: 'example.com/a-long-arti…', expanded_url: 'https://example.com/a-long-article' },
    { url: 'https://t.co/quo', display_url: 'x.com/linker/status/…', expanded_url: `https://x.com/linker/status/${quoted.rest_id}` },
  ];
  t.legacy.extended_entities = { media: [{ type: 'photo', url: 'https://t.co/pic' }] };
  const p = parser.extract(F.timeline([F.entry(t)])).tweets.find((x) => x.id === t.rest_id);
  assert.equal(parser.readable(p.displayText, p.links), 'Read this example.com/a-long-arti… and look');
  assert.equal(parser.readable('see https://t.co/zzz', p.links), 'see https://t.co/zzz', 'an unknown link stays');
  assert.equal(parser.readable('see https://t.co/zzz', undefined), 'see https://t.co/zzz');
});

test('a post in a form it cannot read does not cost the others in the response', () => {
  const author = F.user({ id: '17', handle: 'writer' });
  const odd = F.tweet({ id: F.idAt(NOW, 7), author });
  odd.legacy.extended_entities = { media: { type: 'photo' } };
  const good = F.tweet({ id: F.idAt(NOW, 8), author });
  const { tweets } = parser.extract(F.timeline([odd, good].map((t) => F.entry(t))));
  assert.deepEqual(tweets.map((t) => t.id), [good.rest_id]);
});
