// The edits you would miss if they got lost: a vote, and what is noted at the moment you reply (nothing of it can be
// read again later). With several X tabs open a save can take a moment, and it ends when you close the tab. So a copy
// of such an edit goes to background.js at once, which stays when the page goes, and that stores it under a key
// of its own ("late:..."). The save that has the edit in it clears the copy; if none does, another X tab makes the edit,
// or the next one that opens (content/store.js).
//
// So each is written here as data that any tab can carry out. It can be made twice: the second time changes nothing.
(function (root) {
  'use strict';
  const NS = (root.Clout = root.Clout || {});
  const own = (o, k) => !!o && Object.prototype.hasOwnProperty.call(o, k);

  const PREFIX = 'late:';
  const MAX_POS_IDS = 3000; // replies already counted as "posts like this", across tabs and sessions

  // name -> { key: the dataset, run(dataset, args): makes the edit in it }
  const OPS = {
    /**
     * Your vote on a post, or taking it back: v (1, -1 or 0), at (when) and for a vote entry, what is kept of it.
     * The vote and its effect on the counts live in one key, and the change is worked out against the stored vote,
     * so tabs can't double-apply it. 👍/👎 count double compared to the implicit signal of replying.
     */
    vote: {
      key: 'relevance',
      run(m, { id, v, at, entry }) {
        m.fb = m.fb || {};
        const old = own(m.fb, id) ? m.fb[id] : null;
        if ((old ? old.v : 0) === v || (old && old.t > at)) return;
        if (old) NS.relevance.remove(m, old.tok || [], old.v > 0 ? 'pos' : 'neg', old.h, 2);
        if (entry) {
          NS.relevance.add(m, entry.tok, v > 0 ? 'pos' : 'neg', entry.h, 2);
          m.fb[id] = entry;
        } else {
          delete m.fb[id];
        }
      },
    },
    /** The words and author of a post you replied to. Two tabs can both see the reply before either has saved it: it counts once. */
    interest: {
      key: 'relevance',
      run(m, { id, tokens, handle }) {
        m.posIds = Array.isArray(m.posIds) ? m.posIds : [];
        if (m.posIds.includes(id)) return;
        m.posIds.push(id);
        if (m.posIds.length > MAX_POS_IDS) m.posIds.splice(0, m.posIds.length - MAX_POS_IDS);
        NS.relevance.add(m, tokens, 'pos', handle, 1);
      },
    },
    /** One of your replies, with the score its post had. */
    reply: {
      key: 'replyLog',
      run(log, { id, patch }) { log[id] = NS.learn.mergeReply(log[id], patch); },
    },
  };

  const isLate = (name) => name.startsWith(PREFIX);
  /** The edits put aside in what storage.get returned, oldest first: [[storage key, edit]]. */
  const lateIn = (got) => Object.entries(got).filter(([name, e]) => isLate(name) && e && own(OPS, e.op)).sort(([, a], [, b]) => a.at - b.at);

  NS.edits = { PREFIX, OPS, isLate, lateIn };
  if (typeof module === 'object' && module.exports) module.exports = NS.edits;
})(typeof globalThis !== 'undefined' ? globalThis : this);
