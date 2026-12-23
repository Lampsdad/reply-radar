'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { execFileSync, spawnSync } = require('node:child_process');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');

const root = join(__dirname, '..');
const python = (...args) => execFileSync('python3', args, { encoding: 'utf8' });
const LIST = 'import json,sys,zipfile; z=zipfile.ZipFile(sys.argv[1]); print(json.dumps({"names": z.namelist(), "manifest": json.loads(z.read("manifest.json"))}))';

const skip = spawnSync('python3', ['--version']).status !== 0 && 'needs python3';

test('each ZIP has the runtime files and a manifest that only holds what its browser or store reads', { skip }, () => {
  const out = mkdtempSync(join(tmpdir(), 'reply-radar-zips-'));
  try {
    const { version, browser_specific_settings: { gecko } } = require('../manifest.json');
    python(join(root, 'scripts/package.py'), out);
    const read = (name) => JSON.parse(python('-c', LIST, join(out, name)));
    const firefox = read(`reply-radar-firefox-${version}.zip`);
    const chrome = read(`reply-radar-chrome-${version}.zip`);
    const amo = read(`store/reply-radar-amo-${version}.1.zip`);

    assert.deepStrictEqual(firefox.manifest.background, { scripts: ['src/shared/util.js', 'src/shared/settings.js', 'src/background.js'] });
    assert.deepStrictEqual(firefox.manifest.browser_specific_settings.gecko, gecko);
    assert.deepStrictEqual([firefox.manifest.version, chrome.manifest.version], [version, version]);

    // The same add-on without the self-hosted update address, which Mozilla's store refuses, and with a
    // number of its own: Mozilla signs each one once, and the GitHub release's .xpi has this one.
    const { update_url: updateUrl, ...listed } = gecko;
    assert.match(updateUrl, /^https:/);
    assert.deepStrictEqual(amo.manifest, { ...firefox.manifest, version: `${version}.1`, browser_specific_settings: { gecko: listed } });

    assert.deepStrictEqual(chrome.manifest.background, { service_worker: 'src/background.js' });
    assert.ok(!('browser_specific_settings' in chrome.manifest));
    assert.strictEqual(chrome.manifest.minimum_chrome_version, '111');

    for (const { names, manifest } of [firefox, chrome, amo]) {
      assert.deepStrictEqual(names, firefox.names);
      assert.ok(names.every((n) => /^(manifest\.json|LICENSE|src\/|icons\/)/.test(n)), names.join());
      const used = [manifest.action.default_popup, manifest.options_ui.page, ...Object.values(manifest.icons),
        ...(manifest.background.scripts || [manifest.background.service_worker]), ...manifest.content_scripts.flatMap((c) => [...c.js, ...(c.css || [])])];
      for (const file of used) assert.ok(names.includes(file), `${file} is missing`);
    }
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});
