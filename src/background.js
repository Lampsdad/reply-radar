// On a fresh install it opens the insights page on its welcome screen, which asks what you post about and offers to
// import your history from X before anything else (see options.js, welcome). And it stores what an X page may not get
// done itself, because you can close it the next moment.
// Firefox's browser namespace provides promises; older Chromium uses chrome.
const ext = globalThis.browser ?? globalThis.chrome;
// Firefox loads these by the manifest.
if (typeof importScripts === 'function') importScripts('shared/util.js', 'shared/settings.js');

// Changes made quickly one after another are stored in one go: they can all have been waiting for this script to start,
// and the page has stored the last of them itself by now.
const TOGETHER_MS = 50;
let waiting = null; // { patch, saved: a promise }
function saveSettings(patch) {
  if (waiting) Object.assign(waiting.patch, patch);
  else {
    const all = { ...patch };
    const saved = new Promise((resolve) => setTimeout(resolve, TOGETHER_MS)).then(() => {
      waiting = null;
      return Clout.settings.save(all);
    });
    waiting = { patch: all, saved };
  }
  return waiting.saved;
}

/** Messages from X pages: true once it is stored. */
const REQUESTS = {
  putAside: (edits) => ext.storage.local.set(edits), // edits you would miss (shared/edits.js), under keys of their own
  saveSettings,
};
ext.runtime.onMessage.addListener((message, sender, respond) => {
  const [name] = Object.keys(message || {});
  if (!Object.hasOwn(REQUESTS, name)) return undefined;
  REQUESTS[name](message[name]).then(() => respond(true), () => respond(false));
  return true; // the answer follows
});

// A new install also starts "Languages you reply in" at the browser's language(s), so posts in
// other languages score lower; Settings can change or clear it.
function browserLanguages() {
  const out = [];
  for (const tag of [...(navigator.languages || []), navigator.language || '']) {
    const code = String(tag).toLowerCase().split(/[-_]/)[0];
    if (/^[a-z]{2,3}$/.test(code) && !out.includes(code)) out.push(code);
  }
  return out.length ? out.slice(0, 2) : ['en'];
}

// An update ends every script it had running in X tabs, so a first import that was under way has stopped:
// mark it as cut off (see main.js, importLeft) for the insights page to say so.
async function importCutOff() {
  const { onboarding: o } = await ext.storage.local.get('onboarding');
  if (o && !o.done && o.how === 'importing') await ext.storage.local.set({ onboarding: { ...o, at: 0 } });
}

ext.runtime.onInstalled.addListener(async ({ reason }) => {
  if (reason === 'update') await importCutOff();
  if (reason !== 'install') return;
  try {
    const { settings } = await ext.storage.local.get('settings');
    if (!settings) await ext.storage.local.set({ settings: { languages: browserLanguages() } });
  } catch (_) { /* the welcome screen still opens */ }
  ext.tabs.create({ url: ext.runtime.getURL('src/options/options.html#welcome') });
});
