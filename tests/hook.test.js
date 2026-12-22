const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');

// Run the real page hook against a stand-in page; answers(url) is what X's servers return.
function makePage(answers) {
  const listeners = {};
  const got = [];
  class CustomEvent { constructor(type, init = {}) { this.type = type; this.detail = init.detail; } }
  class XMLHttpRequest {
    open(method, url) { this.url = url; }
    addEventListener(_n, fn) { (this.onload ||= []).push(fn); }
    send() { Object.assign(this, { status: 200, responseType: '', responseText: answers(this.url) }); for (const fn of this.onload || []) fn.call(this); }
  }
  const document = {
    addEventListener(n, fn) { (listeners[n] ||= []).push(fn); },
    dispatchEvent(e) { if (e.type === 'clout:payload') got.push(e.detail); for (const fn of listeners[e.type] || []) fn(e); },
  };
  const window = { fetch: async (url) => ({ ok: true, clone: () => ({ text: async () => answers(url) }), url }) };
  const c = vm.createContext({ window, document, CustomEvent, XMLHttpRequest, URL });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../src/inject/hook.js'), 'utf8'), c);
  return { window, XMLHttpRequest, got, ready() { document.dispatchEvent(new CustomEvent('clout:content-ready')); }, settle: () => new Promise(setImmediate) };
}
const gql = (op) => `https://x.com/i/api/graphql/AbC-123/${op}?variables=%7B%7D`;

test('timeline and notification responses are copied to the extension, and the page gets its own untouched', async () => {
  const p = makePage((url) => JSON.stringify({ url }));
  const res = await p.window.fetch(gql('HomeTimeline'));
  assert.equal(res.url, gql('HomeTimeline'));
  const x = new p.XMLHttpRequest();
  x.open('GET', 'https://x.com/i/api/2/notifications/all.json');
  x.send();
  await p.settle();
  assert.deepEqual(p.got, [], 'held until the content script is ready');
  p.ready();
  assert.deepEqual(p.got.map((d) => d.split('\0')[0]).sort(), ['HomeTimeline', 'Notifications_all']);
  assert.deepEqual(JSON.parse(p.got.find((d) => d.startsWith('Home')).split('\0')[1]), { url: gql('HomeTimeline') });
});

test('private messages, chats and other requests are never passed on', async () => {
  const p = makePage(() => '{"secret":1}');
  p.ready();
  for (const url of [gql('DmInboxTimeline'), gql('DMMessageSearchSlice'), gql('GetInitialXChatPageQuery'), gql('GetInboxPageRequestQuery'),
    gql('GetConversationPageQuery'), gql('ConversationListQuery'),
    'https://x.com/i/api/1.1/dm/inbox_initial_state.json', 'https://x.com/i/api/1.1/account/settings.json', 'https://example.com/data.json']) {
    await p.window.fetch(url);
    const x = new p.XMLHttpRequest();
    x.open('GET', url);
    x.send();
  }
  await p.settle();
  assert.deepEqual(p.got, []);
  // Conversations under a post are public.
  await p.window.fetch(gql('ConversationTimeline'));
  await p.settle();
  assert.equal(p.got.length, 1);
});
