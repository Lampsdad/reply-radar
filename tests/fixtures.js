// Builders for X GraphQL-shaped test data.
const EPOCH = 1288834974657n;

/** A snowflake ID whose embedded timestamp is `ms`. */
function idAt(ms, seq = 0) {
  return String(((BigInt(Math.round(ms)) - EPOCH) << 22n) + BigInt(seq));
}

function user({ id = '100', handle, name, followers = 1000, blue = false, bio = '', following = false, followedBy = false, schema = 'new' }) {
  if (schema === 'old') {
    return {
      __typename: 'User',
      rest_id: id,
      is_blue_verified: blue,
      legacy: { screen_name: handle, name: name || handle, followers_count: followers, description: bio, following, followed_by: followedBy },
    };
  }
  const u = {
    __typename: 'User',
    rest_id: id,
    is_blue_verified: blue,
    core: { screen_name: handle, name: name || handle, created_at: 'Mon Jan 01 00:00:00 +0000 2018' },
    avatar: { image_url: `https://pbs.twimg.com/profile_images/${id}/a_normal.jpg` },
    legacy: { description: bio },
    relationship_perspectives: { following, followed_by: followedBy },
  };
  // 2025 kept counts in legacy; since 2026 they live in relationship_counts.
  if (schema === '2025') Object.assign(u.legacy, { followers_count: followers, friends_count: 10 });
  else u.relationship_counts = { followers, following: 10 };
  return u;
}

function tweet({ id, author, text = 'hello', likes = 0, retweets = 0, replies = 0, quotes = 0, views, lang = 'en', inReplyTo, conversationId, retweetOf, quoted, note, conversationControl, typename = true }) {
  const t = {
    rest_id: id,
    core: { user_results: { result: author } },
    legacy: {
      id_str: id,
      created_at: 'Thu Oct 24 12:00:00 +0000 2026',
      full_text: text,
      favorite_count: likes,
      retweet_count: retweets,
      reply_count: replies,
      quote_count: quotes,
      bookmark_count: 0,
      lang,
      conversation_id_str: conversationId || (inReplyTo ? inReplyTo.conversationId : id),
      user_id_str: author.rest_id,
      entities: {},
    },
  };
  if (typename) t.__typename = 'Tweet';
  if (views != null) t.views = { count: String(views), state: 'EnabledWithCount' };
  if (inReplyTo) {
    t.legacy.in_reply_to_status_id_str = inReplyTo.id;
    t.legacy.in_reply_to_user_id_str = inReplyTo.userId;
    t.legacy.in_reply_to_screen_name = inReplyTo.handle;
  }
  if (retweetOf) t.legacy.retweeted_status_result = { result: retweetOf };
  if (quoted) {
    t.legacy.is_quote_status = true;
    t.quoted_status_result = { result: quoted };
  }
  if (note) t.note_tweet = { note_tweet_results: { result: { text: note } } };
  if (conversationControl) t.legacy.conversation_control = { policy: conversationControl };
  return t;
}

const entry = (result, entryId, extra = {}) => ({
  entryId: entryId || `tweet-${result.rest_id || (result.tweet && result.tweet.rest_id)}`,
  content: {
    entryType: 'TimelineTimelineItem',
    __typename: 'TimelineTimelineItem',
    itemContent: { itemType: 'TimelineTweet', __typename: 'TimelineTweet', tweet_results: { result }, ...extra },
  },
});

const timeline = (entries) => ({
  data: { home: { home_timeline_urt: { instructions: [{ type: 'TimelineAddEntries', entries }] } } },
});

module.exports = { idAt, user, tweet, entry, timeline };
