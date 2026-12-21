#!/usr/bin/env python3
"""Build the release ZIPs (Firefox, and Chrome/Brave) from runtime files only (Python standard library).

Both browsers load the same manifest and source; Chromium ignores the gecko-only
browser_specific_settings key. The ZIPs are unsigned.

Usage: python3 scripts/package.py
"""
import json
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

TARGETS = ("firefox", "chrome")


def runtime_files(root):
    # Allowlist the distributable files: never ship personal data, backups,
    # tests, repository metadata, or a previous build in the add-on.
    files = [root / "manifest.json", root / "LICENSE"]
    for folder, suffixes in (("src", {".js", ".html", ".css", ".woff2", ".txt"}), ("icons", {".png"})):
        files.extend(p for p in (root / folder).rglob("*") if p.is_file() and p.suffix in suffixes)
    return sorted(files)


def build(root):
    root = Path(root)
    manifest = json.loads((root / "manifest.json").read_text(encoding="utf-8"))
    (root / "dist").mkdir(exist_ok=True)
    files = runtime_files(root)
    outputs = []
    for target in TARGETS:
        output = root / "dist" / f"reply-radar-{target}-{manifest['version']}.zip"
        with ZipFile(output, "w", compression=ZIP_DEFLATED) as archive:
            for source in files:
                # Fixed timestamps and permissions so the same source gives the same ZIP.
                info = ZipInfo(source.relative_to(root).as_posix(), date_time=(2020, 1, 1, 0, 0, 0))
                info.compress_type = ZIP_DEFLATED
                info.external_attr = 0o100644 << 16
                archive.writestr(info, source.read_bytes())
        outputs.append(output)
    return outputs


if __name__ == "__main__":
    for path in build(Path(__file__).resolve().parent.parent):
        print(path)
