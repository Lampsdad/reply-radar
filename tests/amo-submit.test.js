'use strict';
const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

const read = (name) => readFileSync(join(__dirname, '..', name), 'utf8');
const load = () => import('../scripts/amo-submit.mjs');
const section = (entries) => `# Changelog\n\n## Unreleased\n\n- Not yet.\n\n## 2.0.0\n\nIntro.\n\n${entries.join('\n')}\n\n## 1.0.0\n\n- Old.\n`;

test('the store gets that version\'s changelog, with links that work outside the repository', async () => {
  const { releaseNotes } = await load();
  const notes = releaseNotes(section(['- See [the policy](PRIVACY.md) and [X](https://x.com/home).', '- Two.']), '2.0.0');
  assert.strictEqual(notes, 'Intro.\n\n- See [the policy](https://github.com/Lampsdad/reply-radar/blob/v2.0.0/PRIVACY.md) and [X](https://x.com/home).\n- Two.');
  assert.strictEqual(releaseNotes(section(['- Two.']), '1.0.0'), '- Old.');
  assert.throws(() => releaseNotes(section(['- Two.']), '3.0.0'), /no '## 3\.0\.0' section/);
  assert.throws(() => releaseNotes('## 1.0.0\n\n## 0.9.0\n\n- Old.\n', '1.0.0'), /is empty/);
});

test('notes over the store\'s limit lose whole entries at the end and link to the full list', async () => {
  const { releaseNotes } = await load();
  const entries = Array.from({ length: 40 }, (_, i) => `- Entry ${i} ${'x'.repeat(150)}`);
  const notes = releaseNotes(section(entries), '2.0.0');
  assert.ok(notes.length <= 3000 && notes.length > 2700, String(notes.length));
  const [text, more] = notes.split('\n\nThe full list: ');
  assert.strictEqual(more, 'https://github.com/Lampsdad/reply-radar/releases/tag/v2.0.0');
  const kept = text.split('\n').filter((line) => line.startsWith('- '));
  assert.deepStrictEqual(kept, entries.slice(0, kept.length));
  assert.ok(releaseNotes(section([`- ${'x'.repeat(5000)}`]), '2.0.0').length <= 3000);
});

test('this version\'s notes, and the ones for the reviewer in the listing text, fit the store', async () => {
  const { releaseNotes, reviewerNotes } = await load();
  assert.ok(releaseNotes(read('CHANGELOG.md'), require('../manifest.json').version).length <= 3000);
  const notes = reviewerNotes(read('docs/store-listing.md'));
  assert.match(notes, /^Reply Radar works on x\.com/);
  assert.match(notes, /The only innerHTML uses/);
  assert.doesNotMatch(notes, /^>/m);
  assert.throws(() => reviewerNotes('nothing here'), /has no quoted text/);
});

test('an add-on without a public page is told apart from a store that doesn\'t answer', async () => {
  const { storeVersion } = await load();
  const answers = [];
  const asked = [];
  const server = http.createServer((request, response) => {
    asked.push(request.url);
    const [status, body] = answers.shift();
    response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body || {}));
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  const ask = () => storeVersion('a@b', `http://127.0.0.1:${server.address().port}/api/v5/`, { tries: 2, wait: 1 });
  try {
    for (const status of [401, 403, 404]) {
      answers.push([status]);
      assert.strictEqual(await ask(), null);
    }
    answers.push([200, { current_version: { version: '1.7.0.1' } }]);
    assert.strictEqual(await ask(), '1.7.0.1');
    answers.push([503], [200, { current_version: { version: '1.7.0.1' } }]);
    assert.strictEqual(await ask(), '1.7.0.1');
    answers.push([503], [503]);
    await assert.rejects(ask(), /it answered 503/);
    assert.strictEqual(asked[0], '/api/v5/addons/addon/a%40b/');
  } finally {
    server.close();
  }
});
