// Several tabs editing, saving and being reset at once, with random delays: whatever the order, storage ends up right
// and every tab holds the same.
const test = require('node:test');
const assert = require('node:assert/strict');
const { data: Data, relevance: Relevance } = require('./load.js');
const { wait, makeWorld, openSplitTab, stored, same, logReply, count, interest } = require('./fake-browser.js');

for (let seed = 1; seed <= 6; seed++) {
  test(`several tabs at once lose and double nothing (${seed})`, async () => {
    const b = makeWorld(seed);
    const tabs = [await openSplitTab(b), await openSplitTab(b), await openSplitTab(b)];
    const words = ['a', 'b', 'c', 'd', 'e', 'f'];
    let n = 0;
    for (let i = 0; i < 150; i++) {
      const t = tabs[Math.floor(b.random() * 3)];
      const pick = Math.floor(b.random() * 5);
      if (pick === 0) logReply(t, 'r' + i, { t: i });
      if (pick === 1) logReply(t, 'r' + Math.floor(b.random() * i), { ['k' + i]: i });
      if (pick === 2) interest(t, [words[i % 6], words[(i * 5) % 6]], 'h' + (i % 9), 'r' + i);
      if (pick === 3) t.mutate('followerLog', (log) => { log.push(i); });
      count(t, 'h' + Math.floor(b.random() * 40));
      n++;
      if (b.random() < 0.1) t.flush();
      if (b.random() < 0.3) await wait(b.random() * 10);
    }
    await Promise.all(tabs.map((t) => t.flush()));
    await b.quiet();
    tabs.forEach((t, i) => same(b, t, 'tab ' + i));
    const now = stored(b);
    assert.equal(Object.values(now.authorStats).reduce((sum, a) => sum + a.n, 0), n);
    assert.equal(now.relevance.nPos, now.relevance.posIds.length);
    assert.equal(Object.values(now.relevance.authors).reduce((sum, a) => sum + a[0], 0), now.relevance.nPos);
    assert.equal(new Set(now.followerLog).size, now.followerLog.length);
  });

  test(`what a reset, a backup or "Delete everything" replaced stays away (${seed})`, async () => {
    const b = makeWorld(seed + 100);
    const tabs = [await openSplitTab(b), await openSplitTab(b), await openSplitTab(b)];
    // Entries made after a tab heard of the reset are named after the round.
    const heard = tabs.map(() => 0);
    let round = 0;
    let wiped = false;
    tabs.forEach((t, i) => {
      const { applyChanges } = t;
      t.applyChanges = (changes) => {
        const out = applyChanges(changes);
        const reset = changes.replyLog || Object.entries(changes).some(([k, c]) => k.startsWith('replyLog:') && !changes.__rrWriter && c);
        if (reset || (changes.__rrWriter && changes.__rrWriter.newValue == null)) heard[i] = round;
        return out;
      };
    });
    b.listeners.length = 0;
    tabs.forEach((t) => b.listen(t));
    const edit = (i, n) => {
      logReply(tabs[i], `r${heard[i]}-${n}`, { n });
      logReply(tabs[i], `r${heard[i]}-${n % 7}`, { n });
      count(tabs[i], `h${heard[i]}-${n % 20}`);
      if (n % 5 === 0) interest(tabs[i], [`w${heard[i]}-${n % 11}`], 'h' + heard[i], `r${heard[i]}-${n}`);
    };
    for (round = 1; round <= 3; round++) {
      for (let n = 0; n < 60; n++) {
        edit(Math.floor(b.random() * 3), n);
        if (b.random() < 0.15) tabs[Math.floor(b.random() * 3)].flush();
        if (b.random() < 0.3) await wait(b.random() * 8);
      }
      wiped = round === 2;
      if (wiped) {
        await b.storage.clear();
        await wait(100);
        await b.storage.clear();
      } else {
        await b.storage.set(Data.toStorage({ replyLog: { kept: { id: 'kept' } }, authorStats: {}, relevance: Relevance.empty(), followerLog: [] }));
      }
      await b.quiet();
      if (wiped) assert.deepEqual(Object.keys(b.db), [], 'nothing is left after deleting everything');
      else assert.deepEqual(stored(b).replyLog, { kept: { id: 'kept' } });
      assert.deepEqual(heard, [round, round, round]);
      tabs.forEach((t, i) => same(b, t, 'tab ' + i));
    }
    edit(0, 1);
    await tabs[0].flush();
    await b.quiet();
    const ids = Object.keys(stored(b).replyLog);
    assert.ok(ids.includes('r3-1') && ids.every((id) => id === 'kept' || id.startsWith('r3-')), ids.join());
    tabs.forEach((t, i) => same(b, t, 'tab ' + i));
  });
}
