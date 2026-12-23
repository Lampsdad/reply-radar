<p align="center">
  <img src="assets/logo.svg" width="112" height="112" alt="Reply Radar logo: a green radar scope with a sweep and one blip">
</p>

<h1 align="center">Reply Radar</h1>

<p align="center">
  <b>Find the X posts worth replying to, and learn what grows your reach.</b><br>
  A browser extension for Chrome, Brave and Firefox. Everything stays in your browser.
</p>

<p align="center">
  <a href="https://github.com/Lampsdad/reply-radar/releases/latest"><img alt="Latest release" src="https://img.shields.io/github/v/release/Lampsdad/reply-radar?color=74f56a&labelColor=050f07"></a>
  <a href="https://github.com/Lampsdad/reply-radar/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/Lampsdad/reply-radar/actions/workflows/ci.yml/badge.svg"></a>
  <a href="LICENSE"><img alt="MIT license" src="https://img.shields.io/badge/license-MIT-74f56a?labelColor=050f07"></a>
</p>

<p align="center">
  <img src="assets/screenshots/on-x.png" width="860" alt="Score badges on posts, a pinned breakdown of one score, and the floating Reply Radar panel ranking the best posts to reply to">
</p>

Replying to the right posts at the right moment is one of the fastest ways to grow on X, but it's hard to tell which posts still have an audience coming and which are already buried under hundreds of replies. Reply Radar scores every post you scroll past by **how many people are likely to see your reply**, ranks the best ones in a small panel, and then **learns from your own results**: which authors, post ages, topics and reply styles actually got you views.

- **Score badges** on every post: 0–100, plus the estimated views on your reply. Hover for the full breakdown.
- **A ranked panel** of the best posts you've scrolled past, with a dot on fresh ones to reply to now.
- **It learns from you.** View curves, reply visibility, calibration and your interests are fitted to your own data once there's enough of it.
- **Insights** on your replies, your reply style and timing, and your own original and quote posts.
- **Reply targets**: accounts worth following closely, turned into one-click custom timelines.
- **Copy a post as an image** to send to someone who doesn't use X.
- **Private by design.** No account, no server, no analytics. It reads what X already sends your browser, and never posts, likes or follows.

> Reply Radar is an independent project. It is not affiliated with, endorsed by or sponsored by X Corp.

## Install

Reply Radar isn't in the browser stores yet. Install it from a release ZIP (or from source) in a couple of minutes.

### Chrome, Brave, Edge and other Chromium browsers

1. Download `reply-radar-chrome-<version>.zip` from the [latest release](https://github.com/Lampsdad/reply-radar/releases/latest) and unzip it.
2. Open `chrome://extensions` (or `brave://extensions`, `edge://extensions`).
3. Turn on **Developer mode** (top right), click **Load unpacked** and pick the unzipped folder (the one with `manifest.json` in it). It needs version 111 or newer.
4. Reload any open x.com tabs.

Keep the folder where it is: the browser loads the extension from it. To update, replace the folder's contents with a newer release and click the reload icon on the extension's card. Your data stays.

### Firefox (140 or newer)

1. Download `reply-radar-firefox-<version>.xpi` from the [latest release](https://github.com/Lampsdad/reply-radar/releases/latest).
2. Drag the file into a Firefox window (or open `about:addons`, click the gear menu → **Install Add-on From File…** and pick it), then click **Add**.
3. If it doesn't run on X, open `about:addons` → **Reply Radar for X** → **Permissions** and allow `x.com`.

The `.xpi` is signed by Mozilla, so it stays installed, and Firefox updates it by itself when a new release comes out (`about:addons` → gear menu → **Check for Updates** checks now). The release's `.zip` is the same add-on unsigned: Firefox loads that only as a temporary add-on, until it restarts (`about:debugging#/runtime/this-firefox` → **Load Temporary Add-on…**), which is handy for testing a change.

### From source

Clone the repository and load the folder itself in place of the unzipped release (steps above). To build the release ZIPs yourself:

```bash
git clone https://github.com/Lampsdad/reply-radar.git
cd reply-radar
python3 scripts/package.py   # writes dist/reply-radar-{chrome,firefox}-<version>.zip (and the build for Mozilla's store)
```

No npm install or build step is needed; the extension is plain JavaScript.

## Getting started

<img src="assets/screenshots/welcome.png" width="380" align="right" alt="The welcome screen: niche keywords, an optional AI and research topic, and Import from X">

Installing opens a short welcome screen. It says what Reply Radar reads and keeps; nothing is read or logged until you import or skip.

1. **Tell it what you post about.** Type a few niche keywords (say `sourdough, home baking, bread*`). Posts and authors that mention them score higher, because views from people in your niche turn into followers far more often. If you post about AI or academic research, you can also switch on the built-in **AI and research topic**, which recognizes that kind of post without keywords.
2. **Import your history.** **Import from X** opens X in a new tab, finds the account you're logged in to, and scrolls your Replies and Posts tabs back six months for you, reading the views of everything you posted, including replies made in the X app. Keep that tab in front until its box says *Done*. You can skip this and run it later from the top of the insights page.

Then just browse X as usual. Reply Radar logs each reply you make and gets more accurate as your replies age (a reply's views are compared with its prediction once it's 12 hours old). Revisit your profile's Replies tab now and then, or press **Refresh stats** in the popup, so it can read your latest view counts.

Everything is adjustable later under **Insights → Settings**: your handle, follower count, Premium, niche keywords, muted words, favorite and ignored authors, the languages you reply in, and the model's defaults.

**More than one account?** Reply Radar logs one at a time. When X is open with another account it asks once whether to switch or keep the first one; each account's replies and posts are kept apart, so switching back finds everything again.

<br clear="right">

## What you see on X

- **The badge under each avatar** shows the score (0–100) and `~N`, the estimated views your reply would get.
  - Solid green: 70+, reply-worthy · green on a tint: 45–69, good · neutral: 25–44, marginal · faint: under 25, skip.
  - A dot on the corner means it scores high **and** is under an hour old: reply now.
  - `Replied` means you already did. `Ad`, `Old`, `Off` (an ignored author), `Closed` (you can't reply) and `Hidden` (you chose *Not for me*) aren't scored.
- On an opened post the badge sits beside the **More** (…) button.
- **Hover a badge** for the breakdown: how much of the post's audience is still to come, how many replies are ahead of yours, every boost or penalty (learned ones are marked) and a likely range.
- **Click a badge** to pin it and teach it: **More like this**, **Not for me** (also hides the post), **Favorite** or **Ignore** the author. A second click takes each of them back.
- **Dimming** fades posts below the threshold (25 by default) so good ones stand out.
- **The Reply Radar panel** ranks the best posts you've scrolled past. Click one to jump to it (Ctrl/⌘-click opens it in a new tab); drag the header to move it. In a window too narrow for it, it shrinks to a small button with the number of posts worth a reply, and in a very narrow one to a slim tab between X's menu and the posts: click it for the list, and pick a post, click elsewhere or press Escape to put it away. One slot may be a *Wildcard*, a decent post of a kind you rarely reply to, so the model keeps learning.
- **The camera button** at the end of each post's action bar copies the post as a PNG, drawn in the tab from what X already loaded, without Reply Radar's badge. If X cuts a long post off, it presses X's own **Show more** first, so the picture has all of the text; the post stays unfolded on the page. A quoted post that X cuts off is whole in the picture too.

The badges, panel and tooltip follow X's Light, Dim or Lights out theme. Every piece can be switched off in the popup or in Settings.

## The insights page

<p align="center">
  <img src="assets/screenshots/insights.png" width="860" alt="The insights page's Replies view: median views, score vs views correlation, views by score at reply time and the authors where replies do best">
</p>

Open it from the popup's **Insights** button. Each area is its own view:

| View | What it answers |
| --- | --- |
| **Replies** | Are my replies reaching people, and do higher scores really get more views? Views by score, post age, author size and competition; the authors where your replies do best. |
| **Coaching** | What should I change? How your reply length, questions, media, links, emoji, speed and timing perform against what the model expected for each post, and when your top authors usually post. |
| **Posts** | What helps my own posts? Original and quote posts compared by style, topic and timing, engagement per 1,000 views, and a rough estimate for a draft. |
| **Targets** | Whose posts should I watch? Accounts that post on your topic or answered you, ranked for your size, turned into one-click custom timelines. |
| **Learning** | What has the model learned from my data so far, and what does it still need? |
| **Settings** | Your account, niche, display, model defaults, backups and resets. |

All of it is exploratory: the comparisons are associations in your own history, not proven causes. [How Reply Radar works](docs/how-it-works.md) explains the score, what it learns from and how the reports read your data.

## How the score works, briefly

```
remaining views  = projected total post views − views so far
visibility       = 1 / (1 + replies ahead of you / K) ^ exponent
est. reply views = remaining × reply share × visibility × reach modifiers × calibration
score            = log scale of (est. reply views × value modifiers), where 100 ≈ 10× your followers (3,000 to 300,000 views)
```

Fresh posts from bigger accounts with few replies score highest; posts whose audience has mostly come and gone, or that are crowded with replies, score low. Every part starts from sensible defaults and switches to values learned from your own data once there's enough of it. The full write-up, including every modifier and the safeguards against overfitting, is in [docs/how-it-works.md](docs/how-it-works.md).

## Privacy

- **Read-only.** Reply Radar reads the data X already sends your browser to show your timeline, profile and notifications. It makes no extra requests to X (copying a post as an image re-reads the pictures and fonts X is already showing, and the panel shows the authors' profile pictures), and never posts, likes, follows or messages. The only automation is the optional import, which scrolls your own profile at a reading pace while you watch, and the camera button, which unfolds a cut-off post with X's own **Show more** when you copy it.
- **Local.** Everything is stored in your browser's extension storage. There's no server, account, analytics or telemetry; nothing is sent anywhere. Firefox's manifest declares that no data is collected. (If you installed the `.xpi` from GitHub, Firefox checks this project's releases for updates; nothing of yours goes with that request.)
- **Yours.** **Settings → Data → Export backup** saves everything to a JSON file; **Restore a backup** loads it in any supported browser. Browser storage doesn't sync between computers, so use a backup to move your data. **Settings → Delete or reset → Delete everything** starts over as if just installed.
- **Permissions:** `storage` and `unlimitedStorage` (for the local logs, usually a few MB), and access to `x.com` and `twitter.com` only.

The [privacy policy](PRIVACY.md) has the details.

## Tips

- Reply where the badge has a dot: fresh posts from bigger accounts with few replies. Speed beats almost everything.
- Keep a list or a **Targets** timeline of accounts 10–500× your size open with the panel. A **Latest** search such as `your-topic min_faves:20` works well too.
- After a week or two, check **Replies → By author size** and **By post age**, and lean into what worked for you.

## Development

```bash
npm test                          # or: node --test   (Node 20+; no dependencies)
python3 scripts/package.py        # release ZIPs for Chrome/Brave and Firefox in dist/
npm run smoke                     # build, then install the Firefox ZIP fresh in headless Firefox (Node 22+)
python3 scripts/make_icons.py     # regenerate the icons and logo files (needs Pillow)
python3 -m http.server 8765       # then open the harness pages below
```

The `tests/*.html` harnesses render the extension's UI with synthetic data and a `chrome.*` shim, without logging in to X:

- `tests/harness.html`: a mock X timeline with badges, tooltip and panel (`?tooltip=0&feedback=up` pins the first badge and clicks More like this; `?firstrun` shows the welcome prompt; `?theme=light` or `?theme=dim`; `?quotes` adds quote history; `?snapshot=N` renders the Nth post the way the copy-as-image button does).
- `tests/popup-harness.html`: the popup (`?empty=1` for a new install).
- `tests/options-harness.html`: the insights page (`?show=replies`, `coaching`, `posts`, `targets`, `learning` or `settings`; `?welcome` for a new install's first-run screen; `?show=posts&empty=1` and `?show=posts&exercise=1` exercise the post report).

See [CONTRIBUTING.md](CONTRIBUTING.md) for the code layout and how to send a change, [docs/release-checklist.md](docs/release-checklist.md) for how a release is checked, and [CHANGELOG.md](CHANGELOG.md) for what changed in each version.

## License

[MIT](LICENSE). The bundled [Inter](https://rsms.me/inter/) typeface is under the [SIL Open Font License](src/fonts/OFL.txt), and the wordmark's monospace, a subset of [DejaVu Sans Mono](https://dejavu-fonts.github.io/), under the [Bitstream Vera license](src/fonts/LICENSE-DejaVu.txt).
