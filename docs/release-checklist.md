# Release checklist

Reply Radar has to work for someone who installs it fresh, on an X account it has never seen. The
automated checks cover most of that; the last step needs a person, an X login and about 15 minutes.

## 1. Automated (CI runs these on every push)

```bash
npm test                                            # unit and integration tests (Node 20+)
python3 scripts/package.py                          # build the ZIPs (GitHub, Chrome store, Mozilla's store)
node scripts/smoke.mjs                              # fresh install in headless Firefox (Node 22+)
npm run lint:firefox                                # Mozilla's addons-linter
```

The smoke test installs the Firefox ZIP into an empty profile whose browser languages are German and
French, then checks that the welcome page opens, that only the browser's languages are saved (no
handle, keywords or data), that the popup and every insights view render with no data, that **Start
without importing** finishes setup, and that nothing logs an error. It never visits X. Set `SMOKE_SHOTS=1` to
save a screenshot of each page in `dist/smoke/`.

## 2. By hand, on live X

Use a **fresh browser profile** (in Chrome: profile menu → Add; in Firefox: `about:profiles` →
Create a new profile) so nothing from your own install carries over. Ideally sign in to X with an
account other than the one you develop with, or ask someone else to run through this.

Install the ZIP the release will ship (from the CI run's artifacts or `dist/`), the way the README
says: unzip it and **Load unpacked** in Chrome or Brave. In Firefox, load the ZIP with **Load Temporary Add-on** (`about:debugging`); the signed `.xpi` only exists once the release is published.

**First run**

- [ ] The welcome page opens on install. Enter a couple of niche keywords and choose **Import from X**.
- [ ] X opens, the import finds the logged-in account, scrolls the Replies tab, then the Posts tab, and says **Done** with counts that look right.
- [ ] The insights page shows that account's handle at the top right and its replies under **Replies**.

**On the timeline**

- [ ] Badges appear under avatars on Home, a search and a profile; hovering one opens the tooltip.
- [ ] The floating panel lists top posts; clicking one scrolls to it and flashes it.
- [ ] **More like this**, **Not for me**, **Favorite** and **Ignore** in the tooltip take effect after a moment.
- [ ] The camera button copies a post as an image (paste it somewhere to check): a post with a photo, one with a long quoted post, and an opened post.
- [ ] Open a post, then a photo in it: the badge sits beside the More button, and the panel is gone while the photo is open.
- [ ] Ads read **Ad** and are dimmed.
- [ ] Switch X between Light, Dim and Lights out (Settings → Display): badges, tooltip and panel follow.

**Logging**

- [ ] Reply to a post: within a minute the popup's reply count goes up and the badge reads **Replied**.
- [ ] Reload a tab, open X in a second tab, and check the reply isn't counted twice.

**Another account** (if you have one)

- [ ] Switch accounts on X: a box asks whether to log the new one. **Switch**, then switch back: each account's numbers are its own.

**Skipped setup**

- [ ] In another fresh profile, choose **Start without importing** on the welcome page, then open X: the account becomes yours within a few seconds (the insights page shows its handle) and replies are logged from then on.

**Updates**

- [ ] With X open, reload the extension from the extensions page: the X tab says Reply Radar was updated and offers **Reload**; after reloading, badges come back.

If anything fails, open an issue with the browser, its version, and what you saw before tagging.

## 3. Tag the release

See [CONTRIBUTING.md](../CONTRIBUTING.md#releasing-maintainers): update `CHANGELOG.md`, set the version in
`manifest.json` and `package.json`, then push a `vX.Y.Z` tag. The Release workflow has Mozilla sign the
Firefox add-on, publishes the `.xpi`, the ZIPs and `updates.json`, and sends the version to Mozilla's store once
the add-on is listed there.

## 4. After publishing

- [ ] The release has `reply-radar-firefox-X.Y.Z.xpi`, both ZIPs, `updates.json` and `SHA256SUMS.txt`.
- [ ] In Firefox, drag the `.xpi` into a window: it installs without a warning about an unverified add-on, and is still there after a restart.
- [ ] `about:addons` → gear menu → **Check for Updates** finishes without an error. A Firefox with the previous version installs this one.
- [ ] Once the add-on is in Mozilla's store: the workflow's **Send to Mozilla's store** job is green, and the version shows up in the [Developer Hub](https://addons.mozilla.org/developers/addons).
