// Sends this version to Mozilla's store (addons.mozilla.org). The Release workflow runs it after the
// GitHub release is published.
//
// The first version has to be submitted by hand: see docs/store-listing.md. Until Mozilla has accepted
// it, the store has no public page for the add-on and this script does nothing.
//
// Needs the ZIP from `python3 scripts/package.py`, and the store's API credentials in WEB_EXT_API_KEY and
// WEB_EXT_API_SECRET. AMO_BASE_URL is for tests against a stand-in server.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REPO = 'https://github.com/Lampsdad/reply-radar';
const LIMIT = 3000; // Mozilla's limit for release notes, and for notes to the reviewer

// That version's section of CHANGELOG.md. The store takes Markdown, but has no files for relative links
// to point at, and too long a text is refused: whole entries are left out at the end then.
export function releaseNotes(changelog, version) {
  const lines = changelog.split('\n');
  const start = lines.indexOf(`## ${version}`);
  if (start < 0) throw new Error(`CHANGELOG.md has no '## ${version}' section`);
  const length = lines.slice(start + 1).findIndex((line) => line.startsWith('## '));
  const text = lines.slice(start + 1, length < 0 ? undefined : start + 1 + length).join('\n').trim()
    .replace(/\]\((?![a-z]+:|#)([^)]+)\)/g, `](${REPO}/blob/v${version}/$1)`);
  if (!text) throw new Error(`The '## ${version}' section of CHANGELOG.md is empty`);
  if (text.length <= LIMIT) return text;
  const more = `\n\nThe full list: ${REPO}/releases/tag/v${version}`;
  const entries = text.split(/\n(?=- )/);
  while (entries.length > 1 && entries.join('\n').length + more.length > LIMIT) entries.pop();
  const kept = entries.join('\n').trimEnd();
  return (kept.length + more.length > LIMIT ? '' : kept) + more;
}

// The quoted texts under the two "notes" headings of docs/store-listing.md.
export function reviewerNotes(listing) {
  const quote = (label) => {
    const [, after] = listing.split(label);
    const text = after && after.match(/\n\n((?:>.*\n?)+)/);
    if (!text) throw new Error(`docs/store-listing.md has no quoted text after "${label}"`);
    return text[1].replace(/^> ?/gm, '').trim();
  };
  const text = `${quote('**Notes for the reviewer**')}\n\n${quote('**Notes to reviewer:**')}`;
  if (text.length > LIMIT) throw new Error(`The notes to the reviewer are ${text.length} characters long; the store takes ${LIMIT}`);
  return text;
}

// The version the store offers, or null while the add-on has no public page there.
export async function storeVersion(id, base, { tries = 4, wait = 5000 } = {}) {
  let problem;
  for (let i = 0; i < tries; i += 1) {
    if (i) await new Promise((done) => setTimeout(done, wait));
    try {
      const response = await fetch(new URL(`addons/addon/${encodeURIComponent(id)}/`, base), { signal: AbortSignal.timeout(20000) });
      if (response.ok) return (await response.json()).current_version?.version ?? null;
      if ([401, 403, 404].includes(response.status)) return null;
      problem = `it answered ${response.status}`;
    } catch (error) {
      problem = error.message;
    }
  }
  throw new Error(`Could not ask ${new URL(base).host} about the add-on: ${problem}`);
}

async function main() {
  const base = process.env.AMO_BASE_URL || 'https://addons.mozilla.org/api/v5/';
  const read = (name) => fs.readFileSync(path.join(ROOT, name), 'utf8');
  const manifest = JSON.parse(read('manifest.json'));
  const version = `${manifest.version}.1`; // the number scripts/package.py gives the store's build
  const zip = path.join(ROOT, 'dist', 'store', `reply-radar-amo-${version}.zip`);
  if (!fs.existsSync(zip)) throw new Error(`${path.relative(ROOT, zip)} is missing: run python3 scripts/package.py first`);
  const metadata = {
    version: {
      license: 'MIT',
      release_notes: { 'en-US': releaseNotes(read('CHANGELOG.md'), manifest.version) },
      approval_notes: reviewerNotes(read('docs/store-listing.md')),
    },
  };

  const current = await storeVersion(manifest.browser_specific_settings.gecko.id, base);
  if (!current) {
    console.log(`::notice::Not sent to Mozilla's store: Reply Radar has no public page there yet. Submit the first version by hand (docs/store-listing.md).`);
    return;
  }
  if (current === version) {
    console.log(`Mozilla's store already has ${version}.`);
    return;
  }

  const build = path.join(ROOT, 'build', 'store');
  fs.rmSync(build, { recursive: true, force: true });
  fs.mkdirSync(build, { recursive: true });
  const run = (command, ...args) => {
    const { status, error } = spawnSync(command, args, { stdio: 'inherit' });
    if (status !== 0) throw new Error(`${command} failed${error ? `: ${error.message}` : ''}`);
  };
  run('unzip', '-q', zip, '-d', path.join(build, 'source'));
  fs.writeFileSync(path.join(build, 'metadata.json'), JSON.stringify(metadata, null, 2));
  // No waiting for approval: the store publishes the version by itself once Mozilla is done with it.
  run('npx', '--yes', 'web-ext@8', 'sign', '--channel', 'listed', '--approval-timeout', '0', '--amo-base-url', base,
    '--source-dir', path.join(build, 'source'), '--artifacts-dir', path.join(build, 'signed'), '--amo-metadata', path.join(build, 'metadata.json'));
  console.log(`::notice::Sent ${version} to Mozilla's store (it had ${current}). It appears there once Mozilla has checked it.`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.log(`::error::${error.message}`);
    process.exitCode = 1;
  });
}
