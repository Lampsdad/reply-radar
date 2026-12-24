# Contributing to Reply Radar

Thanks for helping! Bug reports, ideas and pull requests are all welcome. For anything bigger than a small fix, please open an issue first so we can agree on the approach.

## Ground rules

Reply Radar's promise to its users is that it is **read-only and local**. Changes need to keep it that way:

- No new network requests, analytics, remote code or third-party services. Data stays in `storage.local`.
- No posting, liking, following or other actions on the user's behalf. The only automation is the user-started import, which scrolls the user's own profile.
- No new permissions unless there is no other way; explain why in the pull request.
- Anything X sends (or a page script could forge) is untrusted: escape it before it goes into HTML (`U.escapeHtml`), validate ids and handles, and never use it as an object key without the existing guards.
- Never commit real people's data. Tests and harnesses use fictional accounts.

## Setup

You need **Node 20+** for the tests and **Python 3** for packaging. There are no dependencies to install.

```bash
npm test                         # node --test: parser, scoring, learning, storage and browser API tests
python3 scripts/package.py       # dist/reply-radar-{chrome,firefox}-<version>.zip, and the build for Mozilla's store
npm run smoke                    # build, then install the Firefox ZIP into a fresh headless Firefox (Node 22+)
npm run lint:firefox             # Mozilla's addons-linter (downloads web-ext via npx)
python3 scripts/make_icons.py    # icons and logo files from one geometry (needs Pillow)
```

Load the repository folder as an unpacked extension (see the [README](README.md#install)) and reload it from the browser's extensions page after each change, then reload your X tabs.

The UI can also be checked without X: run `python3 -m http.server 8765` and open the harness pages listed in the README's [Development](README.md#development) section. They use synthetic data and never touch the extension's real storage.

## Code layout

| Path | Role |
| --- | --- |
| `src/inject/hook.js` | Runs in the page; copies X's GraphQL and notification responses to the extension (read-only) |
| `src/shared/util.js` | Small shared helpers: post-ID timestamps, medians, number and age formatting, HTML escaping, list parsing and keyword matching |
| `src/shared/settings.js` | Setting defaults and validation, loading and saving them, and who "you" are (handle, followers, Premium) |
| `src/shared/parser.js` | Finds posts, users and notifications anywhere in those responses |
| `src/shared/scoring.js` | The score ([docs/how-it-works.md](docs/how-it-works.md)) |
| `src/shared/curves.js` | Learns view curves and views-per-follower |
| `src/shared/field.js` | Learns reply visibility from other people's replies |
| `src/shared/weights.js` | Cross-validated ridge regression for calibration, modifiers and error range |
| `src/shared/relevance.js` | Interest model (token lift) and keyword suggestions |
| `src/shared/topic.js` | The optional AI and research topic: a post and author classifier |
| `src/shared/coach.js` | Style/timing coaching, author schedules, follower attribution |
| `src/shared/reach.js` | Original/quote comparisons, early signals, draft estimates and quote history |
| `src/shared/learn.js` | Fits everything together; insights |
| `src/shared/data.js` | How the data is laid out in the browser's storage: the big datasets are spread over many small keys, so that saving doesn't hold up X. Read and write them through it |
| `src/content/store.js` | Storage that merges writes from several open X tabs |
| `src/content/*` | Badges, tooltip, panel, copy-as-image (`snapshot.js`), page reading (`dom.js`) and data collection (`main.js`) |
| `src/popup`, `src/options` | Popup and the insights page (one view per area) |
| `src/shared/base.css`, `src/fonts` | Shared look for both: tokens, components, the bundled Inter typeface (SIL OFL) and the wordmark font |

Everything is plain browser JavaScript, loaded in the order `manifest.json` lists it; the shared modules attach themselves to one `globalThis.Clout` namespace and also export themselves for the Node tests. There is no bundler.

## Style

- Match the code around you: 2-space indentation, single quotes, semicolons, `'use strict'`, small pure functions in `src/shared`.
- Comments explain *why* (a quirk of X, a statistical choice, a browser difference), not what the next line does.
- User-facing text is plain and short, in sentence case, and says what happens rather than what to do.
- Keep Firefox in mind: use `globalThis.browser ?? globalThis.chrome`, and remember content scripts see page objects through Xray wrappers.

## Pull requests

1. Add or update tests for behaviour changes (`tests/*.test.js`); `npm test` must pass.
2. Try anything visual in a browser or a harness page, in X's light and dark themes.
3. Add a line under **Unreleased** in [CHANGELOG.md](CHANGELOG.md) if users will notice the change.
4. Describe what changed and why; screenshots help for UI changes.

## Releasing (maintainers)

1. Run through [docs/release-checklist.md](docs/release-checklist.md): the automated checks, then a fresh install on live X.
2. Move the **Unreleased** notes in `CHANGELOG.md` under a new `## x.y.z` heading, and set the same version in `manifest.json` and `package.json`.
3. Commit, then tag and push: `git tag vX.Y.Z && git push origin vX.Y.Z`.
4. The **Release** workflow runs the tests and the smoke test, builds both ZIPs, has Mozilla sign the Firefox add-on (unlisted, using the `AMO_JWT_ISSUER` and `AMO_JWT_SECRET` repository secrets), and publishes a GitHub release with the signed `.xpi`, both ZIPs, `updates.json` and checksums. That version's changelog section becomes the notes.
5. The workflow then sends the version to Mozilla's store, once the add-on is listed there. The first version for each store, and every version for the Chrome Web Store, is uploaded by hand: see [docs/store-listing.md](docs/store-listing.md).

Mozilla signs each version number once. If the workflow fails before the signing step, fix it, delete the tag and push it again. If it fails after signing, don't re-tag: download the signed file from the [Add-on Developer Hub](https://addons.mozilla.org/developers/addons), or release the next patch version. If only **Send to Mozilla's store** fails, choose **Re-run failed jobs**: the release itself is out.
