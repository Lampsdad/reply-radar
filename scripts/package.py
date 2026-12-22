#!/usr/bin/env python3
"""Build the release ZIPs from runtime files only (Python standard library).

  dist/reply-radar-firefox-VERSION.zip      for GitHub releases: updates itself from there (update_url)
  dist/reply-radar-chrome-VERSION.zip       for GitHub releases and the Chrome Web Store
  dist/store/reply-radar-amo-VERSION.1.zip  for Mozilla's store, which does the updating and refuses an update_url

The source is the same in each; only manifest.json is trimmed to what that browser reads. The folder itself
also loads unpacked in both browsers. The ZIPs are unsigned.

Usage: python3 scripts/package.py [output folder]
"""
import json
import sys
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo


def firefox_manifest(manifest):
    del manifest["background"]["service_worker"]
    return manifest


def amo_manifest(manifest):
    del manifest["browser_specific_settings"]["gecko"]["update_url"]
    # Mozilla signs each version number of an add-on once, in the store or outside it, and the
    # GitHub release's .xpi takes VERSION itself.
    manifest["version"] += ".1"
    return firefox_manifest(manifest)


def chrome_manifest(manifest):
    del manifest["background"]["scripts"]
    del manifest["browser_specific_settings"]
    manifest["minimum_chrome_version"] = "111"  # content scripts in the page's own world ("world": "MAIN")
    return manifest


TARGETS = (
    ("reply-radar-firefox-{}.zip", firefox_manifest),
    ("reply-radar-chrome-{}.zip", chrome_manifest),
    ("store/reply-radar-amo-{}.zip", amo_manifest),
)


def runtime_files(root):
    # Allowlist the distributable files: never ship personal data, backups,
    # tests, repository metadata, or a previous build in the add-on.
    files = [root / "manifest.json", root / "LICENSE"]
    for folder, suffixes in (("src", {".js", ".html", ".css", ".woff2", ".txt"}), ("icons", {".png"})):
        files.extend(p for p in (root / folder).rglob("*") if p.is_file() and p.suffix in suffixes)
    return sorted(files)


def build(root, out=None):
    root = Path(root)
    out = Path(out) if out else root / "dist"
    source_manifest = (root / "manifest.json").read_text(encoding="utf-8")
    files = runtime_files(root)
    outputs = []
    for name, trim in TARGETS:
        manifest = trim(json.loads(source_manifest))
        output = out / name.format(manifest["version"])
        output.parent.mkdir(parents=True, exist_ok=True)
        with ZipFile(output, "w", compression=ZIP_DEFLATED) as archive:
            for source in files:
                path = source.relative_to(root).as_posix()
                # Fixed timestamps and permissions so the same source gives the same ZIP.
                info = ZipInfo(path, date_time=(2020, 1, 1, 0, 0, 0))
                info.compress_type = ZIP_DEFLATED
                info.external_attr = 0o100644 << 16
                content = source.read_bytes()
                if path == "manifest.json":
                    content = (json.dumps(manifest, indent=2, ensure_ascii=False) + "\n").encode("utf-8")
                archive.writestr(info, content)
        outputs.append(output)
    return outputs


if __name__ == "__main__":
    for path in build(Path(__file__).resolve().parent.parent, *sys.argv[1:2]):
        print(path)
