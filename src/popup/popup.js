(async function () {
  'use strict';
  // Firefox's browser namespace provides promises; older Chromium uses chrome.
  const ext = globalThis.browser ?? globalThis.chrome;
  const { util: U, settings: Settings, learn: Learn } = window.Clout;
  const $ = (sel) => document.querySelector(sel);
  const esc = U.escapeHtml;

  const data = await ext.storage.local.get(['settings', 'profile', 'replyLog', 'postLog', 'onboarding']);
  const S = Settings.normalize(data.settings);
  const me = Settings.effectiveMe(S, data.profile);

  // The scope line: who this is for. A note appears only when the follower count needs attention.
  const followersNote = {
    manual: ' <span class="faint">(set by you)</span>',
    detected: '',
    default: ' <span class="bad">(not detected yet: open your profile on X)</span>',
  }[me.followersSource] || '';
  // Before setup (or with no handle yet) the follower count is only a placeholder, so it stays out.
  const onboarding = Settings.onboardingPending(data.onboarding, data);
  $('#who').innerHTML = !S.myHandle ? (onboarding ? '' : 'No account set yet')
    : onboarding ? `@${esc(S.myHandle)}`
      : `@${esc(S.myHandle)} · ${U.fmtNum(me.followers)} followers${followersNote}` + (me.premium ? ' · Premium' : '');

  for (const cb of document.querySelectorAll('input[data-key]')) {
    cb.checked = !!S[cb.dataset.key];
    cb.addEventListener('change', () => Settings.save({ [cb.dataset.key]: cb.checked }));
  }

  // Wired before anything that reads stored data, so the buttons work whatever that data holds.
  $('#open-options').addEventListener('click', () => ext.runtime.openOptionsPage());
  $('#open-targets').addEventListener('click', (e) => {
    e.preventDefault();
    ext.tabs.create({ url: ext.runtime.getURL('src/options/options.html#targets') });
  });

  // Reply performance: median views lead; a missing value is a dash, a real zero prints as 0.
  const ins = Learn.insights(data.replyLog, S);
  const dash = '<span class="dash">–</span>';
  // Until 5 live scores exist, the correlation comes from rebuilt ones and is marked est.
  const corr = ins.correlation == null ? dash : ins.correlation.toFixed(2) + (ins.accuracyRebuilt ? '<small>est.</small>' : '');
  const kpi = (label, value, extra = '', title = '') =>
    `<div class="kpi${extra}"${title ? ` title="${esc(title)}"` : ''}><div class="kpi-label">${label}</div><div class="kpi-value">${value}</div></div>`;
  // With no replies yet the block keeps its header and says one sentence instead of a strip of dashes.
  $('#perf').innerHTML = ins.total ? `
    <div class="kpis">
      ${kpi('Median views', ins.settled ? U.fmtNum(ins.medianViews) : dash, ' lead', 'Median views per settled reply. A reply settles once it is 12h old.')}
      ${kpi('Settled', `${ins.settled}<small>of ${ins.total}</small>`, '', `${ins.pending} logged ${ins.pending === 1 ? 'reply is' : 'replies are'} still under 12h old.`)}
      ${kpi('Score vs views', corr, '', 'Rank correlation between the score at reply time and the views you got. Above 0.3 means the score is working for you.' +
        (ins.correlation == null ? ` Needs 5 settled replies with a reply-time score; ${ins.scored} so far. Refresh stats rebuilds them for replies made in the X app.`
          : ins.accuracyRebuilt ? ' Estimated from rebuilt scores, which partly know how each post did; live ones will read lower.' : ''))}
    </div>`
    : `<p class="empty">Reply to posts as usual. Reply Radar logs each reply and learns what works for you.
      Replied a lot already? <a href="${esc(Settings.importUrl())}" data-keyed="import" target="_blank" rel="noopener">Import from X</a>.</p>`;

  // First run: one prompt, import your history or skip, before everything else.
  if (onboarding) {
    for (const el of document.querySelectorAll('body > section, body > footer')) el.hidden = true;
    const welcome = document.createElement('section');
    welcome.className = 'block welcome';
    welcome.innerHTML = `<h2 class="block-title">Welcome to Reply Radar</h2>
      <p class="muted">Start by importing your replies and posts from the last 6 months, including ones you made in the X app. Reply Radar opens X and scrolls your Replies and Posts tabs for you; it takes a few minutes.</p>
      <div class="welcome-actions"><a class="btn small primary" href="${esc(Settings.importUrl())}" data-keyed="import" target="_blank" rel="noopener">Import from X</a>
        <button type="button" class="btn small" id="welcome-skip">Skip for now</button></div>`;
    document.querySelector('header').after(welcome);
    $('#welcome-skip').addEventListener('click', async () => {
      await ext.storage.local.set({ onboarding: { done: true, how: 'skipped', at: Date.now() } });
      location.reload();
    });
  }

  // "#rr-catchup=14": the X tab scrolls back two weeks for you (content/main.js, catch-up). It reads
  // your Replies tab, then your Posts tab, so this refreshes both. Without a handle there is no
  // profile to open, so it imports instead: that finds the account logged in to X.
  const REFRESH_DAYS = 14;
  const refresh = $('#refresh');
  refresh.dataset.keyed = S.myHandle ? 'catchup' : 'import';
  refresh.href = S.myHandle ? Settings.catchupUrl(S.myHandle, REFRESH_DAYS) : Settings.importUrl();

  // These links scroll X for you, so they carry a one-time key saved first (Settings.authorizeLink);
  // X asks before following one without it.
  document.addEventListener('click', async (e) => {
    const a = e.target.closest && e.target.closest('a[data-keyed]');
    if (!a) return;
    e.preventDefault();
    const k = await Settings.authorizeLink();
    await ext.tabs.create({ url: a.dataset.keyed === 'catchup' ? Settings.catchupUrl(S.myHandle, REFRESH_DAYS, k) : Settings.importUrl(undefined, k) });
    window.close();
  });
})();
