# Store listings

What to upload and paste when Reply Radar goes on the Chrome Web Store and addons.mozilla.org (AMO), and for each update after that. The forms must match [PRIVACY.md](../PRIVACY.md) and what the extension does, so change them together.

## Files

`python3 scripts/package.py` writes both:

| Store | File |
| --- | --- |
| Chrome Web Store (also serves Brave, Edge and Opera users) | `dist/reply-radar-chrome-X.Y.Z.zip` |
| addons.mozilla.org | `dist/store/reply-radar-amo-X.Y.Z.1.zip` |

Mozilla's store gets its own build. It refuses the `update_url` that the self-hosted `.xpi` needs, and it accepts each version number of an add-on only once, whether listed or not. The GitHub release's `.xpi` uses `X.Y.Z`, so the store build is `X.Y.Z.1`.

Both keep the add-on ID, so on AMO the listed version goes under the existing add-on (**Upload New Version → On this site**). People who installed the `.xpi` from GitHub keep getting updates from GitHub.

**Later versions reach AMO by themselves.** Once Mozilla has accepted the first one, the Release workflow submits each new version (`scripts/amo-submit.mjs`) with that version's changelog as its release notes, shortened if it is over AMO's 3,000 characters, and the notes to the reviewer below. Changes to the summary, description or screenshots are still made by hand on AMO. The Chrome Web Store has no such step: upload each version there.

Images: `assets/store/` has five 1280×800 screenshots, numbered in the order to upload them, and the 440×280 tile. They show made-up accounts and example numbers, taken from the test pages in a 1280×800 window (`npm run serve`, then `tests/harness.html?demo`, `?demo&tooltip=0`, and `tests/options-harness.html?shot&show=replies`, `coaching` or `targets`). The icon is `icons/icon128.png`.

## Text for both

**Name:** Reply Radar for X

**Summary** (132 characters at most):

> Finds the X posts worth replying to and learns what grows your reach. Everything stays in your browser.

**Description:**

> Replying to the right posts at the right moment is one of the fastest ways to grow on X. Reply Radar scores every post you scroll past by how many people are likely to see your reply, and learns from your own results.
>
> • Score badges: 0–100 on every post, with the views your reply can expect. Hover for the full breakdown.
> • A ranked panel of the best posts you have scrolled past, with a dot on fresh ones.
> • It learns from you: which authors, post ages, topics and reply styles actually got you views.
> • Insights on your replies, your timing and your own posts.
> • Reply targets: accounts worth watching, turned into one-click searches.
> • Copy a post as an image, to send to someone who doesn't use X.
>
> Private by design. Reply Radar reads the posts, profiles and notifications X already shows you, and keeps a log of your replies and posts and statistics on what you scroll past. All of it stays in your browser: no account, no server, no analytics. It never posts, likes, follows or messages.
>
> The scores are estimates from public counts, not promises. The screenshots show example data.
>
> Free and open source (MIT): https://github.com/Lampsdad/reply-radar
>
> Reply Radar is an independent project. It is not affiliated with, endorsed by or sponsored by X Corp.

**Privacy policy:** `https://github.com/Lampsdad/reply-radar/blob/main/PRIVACY.md`
**Support:** `https://github.com/Lampsdad/reply-radar/issues`
**Homepage:** `https://github.com/Lampsdad/reply-radar`

## Chrome Web Store: Privacy tab

**Category:** Social Networking. **Language:** English.

**Single purpose:**

> Helps you decide which posts on X to reply to: it scores the posts you scroll past by the views your reply can expect, and shows how your own replies and posts did so those scores improve.

**Permission justifications:**

- `storage`: Keeps your settings, the log of your own replies and posts with their view counts, and what the scoring has learned from them. All of it is local.
- `unlimitedStorage`: That log grows with use and can pass the default 10 MB limit. Losing part of it would make the scores and reports wrong.
- Host access to `x.com` and `twitter.com` (content scripts): Reads the posts, counts and profiles X shows you, and draws the score badges, the panel and the copy button on the page. It runs on no other site.

**Remote code:** No, I am not using remote code.

**Data usage.** Chrome counts reading and storing data on the user's own computer as handling it, so tick:

- *Personally identifiable information*: the X handle and name of the user's own account, and those of the authors of posts X shows them.
- *Personal communications*: no (private messages are never read).
- *Web history*: no.
- *User activity*: yes, to be on the safe side. No clicks, keystrokes or mouse movements are recorded, but it reads the responses X's page receives (Chrome's own example is "network monitoring") and logs the replies and posts the user makes.
- *Website content*: yes, the posts, profiles and notifications X shows.

Then certify all three statements: data is not sold or transferred, not used for anything unrelated to the single purpose, and not used for creditworthiness or lending.

**Where the user is told:** the welcome screen (and the matching prompts on X and in the popup) says what is read and kept before anything is, and links the privacy policy. Nothing is stored or scored until the user picks **Import from X** or **Start without importing**. The privacy link opens PRIVACY.md on `main`, so merge changes to it before submitting.

**Notes for the reviewer** (reviewers without an X account see no badges, so add a test login under *Test instructions*, or a link to a short screen recording):

> Reply Radar works on x.com and needs a logged-in X account to show most of its features. After installing, choose "Start without importing" on the welcome page, open x.com/home and scroll: each post gets a score badge under its avatar, and the panel at the bottom right ranks the best ones. "Import from X" scrolls your own profile to read how your past replies did; it only scrolls. The extension makes no requests to any server of ours. The code is plain, unminified JavaScript with no build step.

## addons.mozilla.org

- **Categories:** Social & Communication.
- **License:** MIT.
- **Data collection:** the manifest declares `none`: nothing leaves the browser.
- **Source code:** not needed; the files are the source, neither minified nor bundled.
- **Notes to reviewer:** the text above, plus:

> The only innerHTML uses are in the popup, the insights page and our own elements on X. Every value that comes from X or from storage goes through escapeHtml (src/shared/util.js) or is a formatted number. `src/inject/hook.js` runs in the page's world to read the responses X's own app requests; it passes them through unchanged and sends nothing.

## Before each upload

1. The [release checklist](release-checklist.md), including the part on live X.
2. Retake the screenshots if the look changed.
3. Compare the text above and the store forms with PRIVACY.md.
